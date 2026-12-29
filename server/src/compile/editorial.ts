/**
 * The editorial decision: whether a candidate found by discovery (discover.ts) becomes a page.
 *
 * A model reads a few candidates at a time, each with its passages, what each document is and
 * who speaks in it (document-facts.ts), and the existing pages closest to it, and answers five
 * questions: would a reader look for this; is there enough evidence; does a page already explain
 * it; which action fits; would holding be better. It returns one action with its reasons:
 * new_page, extend (more sources for an existing page), dated_section (an existing page gets what
 * a later source says, as of its date, beside what earlier ones said), link, merge (two concept
 * pages are one thing under two names: proposed to a person, never done by the editors) or hold.
 * No source is owed a page of any kind: most candidates are held.
 *
 * The model proposes; the code disposes. Whatever the model says:
 *   - a new page needs passages from at least `minSources` independent documents (copies and
 *     editions of one document count once), a title no other page has, and a confidence at or
 *     above the assertiveness in force (discovery-params.ts); otherwise the candidate is held or
 *     refused, and the reason is kept;
 *   - a page can be extended only if it is a page across documents (concept or synthesis) the
 *     model was shown, and only with passages it does not rest on yet; material added as of a
 *     date must come from sources whose date is known;
 *   - a title another page has is refused, whatever kind of page that is: two subjects with one
 *     name are told apart by a title that says which, never joined because of the name;
 *   - a merge names exactly two concept pages that were shown, and waits for a person;
 *   - a proposed new page whose documents an existing synthesis page mostly draws on already
 *     becomes an extension of that page (extendOverlap); a concept page never takes it over;
 *   - only passages and pages that were shown can be named: numbers are mapped back to what they
 *     stood for, and anything else is dropped.
 *
 * Every question asked is stored with the fingerprint of its inputs (the candidate's documents and
 * passages, the pages shown, the instructions, the model). The same fingerprint is never asked
 * again, and neither is a candidate on the same sources in the same editions with no new page
 * beside it (answeredBefore), so a held or refused candidate comes back only when its evidence
 * changes.
 */

import { z } from 'zod';
import { workingAs } from '../agents/current.ts';
import { discoveryChoice } from '../agents/params.ts';
import type { Scope } from '../agents/profiles.ts';
import { allAgents } from '../agents/store.ts';
import { config } from '../config.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { chatJson, writerModel } from '../llm/client.ts';
import { currentPause, stopIfPaused } from '../pause.ts';
import { vectorsFor } from '../search/vectors.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND, budgetState, enqueueWrite, importQuiet } from '../tasks/schedule.ts';
import { randomId, sha256 } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { normName, truncate } from '../util/text.ts';
import { type Candidate, findCandidates, indexNearness, type Nearness, type StartPoint, urgency } from './discover.ts';
import { type DiscoveryParams, discoveryParams } from './discovery-params.ts';
import { type DocumentFacts, factsOf, independentGroups } from './document-facts.ts';
import { exploreCollections } from './patrol.ts';
import { mergeConcepts } from './resolve.ts';

/**
 * Bumped when the decision's instructions or rules change: every candidate may then be asked again.
 * 5: several authors' own values for one item of one thing are the subject of a comparison page, the one item chosen
 * from a candidate that mixes several; before, candidates of exactly that kind were held "because each estimate is its
 * author's own", or because the passages gathered were on more than one item.
 * 6: a page decided on but not published yet is shown among the nearby pages, and a page on the same item of the same
 * things is extended, not made again under other words.
 */
export const EDITORIAL_VERSION = '6';

export type Action = 'new_page' | 'extend' | 'dated_section' | 'link' | 'merge' | 'hold';
export const ACTIONS: readonly Action[] = ['new_page', 'extend', 'dated_section', 'link', 'merge', 'hold'];

/** The kinds of page across documents the writer has a structure for (content packs, synthesis.kinds). Others are named by the model. */
export const PAGE_KINDS = [
  'outlook_over_time',
  'comparison',
  'concept_across_sources',
  'change_history',
  'findings_across_studies',
  'briefing',
  'explainer',
  'roundup',
] as const;

/** A passage's text as the model is shown it. Enough to see what it is about; the writer later reads it whole. */
const PASSAGE_CHARS = 700;
/** Passages added to a new page from each of its documents, closest to its subject first. */
export const EXPAND_PER_DOCUMENT = 4;

// ───────────────────────── asking ─────────────────────────

/** What a candidate's numbers stand for in one request. */
export interface Numbering {
  documents: string[];
  passages: string[];
  pages: string[];
}

/** The inputs a decision is made from, as one hash. The order things were found in does not matter. Pure. */
export function fingerprintOf(c: Pick<Candidate, 'key' | 'passages' | 'pages'>, model: string): string {
  return sha256(
    JSON.stringify([
      EDITORIAL_VERSION,
      model,
      c.key,
      c.passages.map((p) => p.segment_id).sort(),
      c.pages.map((p) => p.topic_id).sort(),
    ]),
  );
}

/** An earlier decision, as far as needed to tell whether a candidate would ask it again. */
export interface EarlierDecision {
  documents: string[];
  /** The editions its documents were in when it was decided. */
  versions: string[];
  /** The pages shown with it. */
  pages: string[];
  model: string;
  /** EDITORIAL_VERSION when it was decided; missing on decisions made before it was kept. */
  instructions: string | null;
  created_at: Date;
}

/** What a candidate's sources and pages are now: each document's edition, and when each page was first written. */
export interface Now {
  editions: Map<string, string>;
  pagesWritten: Map<string, Date>;
}

/**
 * Whether an earlier decision already answers this candidate although its fingerprint differs:
 * the same sources, each still in the edition it was in, no page beside it that was written since,
 * and the same model and instructions. Which passages, and so which nearby pages, come up changes
 * from one start point to another (a search, a disagreement, a new source can all land on one pair
 * of reports); they are other views of the same evidence, and asking again would only repeat the
 * answer. A page written since is new to the question: it may now cover the subject, or be the
 * page to extend or link. Pure.
 */
export function answeredBefore(
  earlier: EarlierDecision,
  c: Pick<Candidate, 'documents' | 'pages'>,
  now: Now,
  model: string,
): boolean {
  const same = (a: string[], b: string[]) => a.length === b.length && new Set(a).size === new Set([...a, ...b]).size;
  const editions = c.documents.flatMap((d) => (now.editions.has(d) ? [now.editions.get(d)!] : []));
  const known = (topicId: string) =>
    earlier.pages.includes(topicId) || (now.pagesWritten.get(topicId) ?? new Date(8.64e15)) < earlier.created_at;
  return (
    earlier.model === model &&
    earlier.instructions === EDITORIAL_VERSION &&
    same([...new Set(earlier.documents)], [...new Set(c.documents)]) &&
    same([...new Set(earlier.versions)], [...new Set(editions)]) &&
    c.pages.every((p) => known(p.topic_id))
  );
}

/** Why a candidate was raised, in the content language, for the model. The words of a search are given here and kept nowhere. Pure. */
export function raisedWords(c: Pick<Candidate, 'raised' | 'query'>): string {
  const words = new Set<string>();
  for (const r of c.raised) {
    const w = prompts.editorial.raised[r.start];
    words.add(typeof w === 'function' ? w(c.query ?? '', r.searches ?? 0) : w);
  }
  return [...words].join(' · ');
}

/** The request for one batch, and what each candidate's numbers stand for. Pure. */
export function renderBatch(
  batch: Candidate[],
  facts: Map<string, DocumentFacts>,
): { user: string; numbering: Numbering[] } {
  const numbering: Numbering[] = [];
  const blocks = batch.map((c, i) => {
    const documents = [...c.documents];
    const passages = c.passages.map((p) => p.segment_id);
    const pages = c.pages.map((p) => p.topic_id);
    numbering.push({ documents, passages, pages });
    const docLines = documents.map((d, k) =>
      prompts.editorial.document(k + 1, facts.get(d)?.title ?? '', facts.get(d)?.line ?? '', facts.get(d)?.place ?? ''),
    );
    const passageLines = c.passages.map((p, k) =>
      prompts.editorial.passage(
        k + 1,
        documents.indexOf(p.document_id) + 1,
        p.label,
        truncate(p.text.trim(), PASSAGE_CHARS),
      ),
    );
    const pageLines = c.pages.map((p, k) =>
      prompts.editorial.page(
        k + 1,
        prompts.editorial.pageKind[p.kind] ?? p.kind,
        p.title,
        truncate(p.lead.replace(/\[@[a-z0-9_]+\]/g, '').trim(), 300),
        p.documents,
        p.shared,
        p.written,
      ),
    );
    return prompts.editorial.candidate(
      i + 1,
      raisedWords(c),
      docLines.join('\n'),
      passageLines.join('\n\n'),
      pageLines.join('\n') || prompts.editorial.none,
    );
  });
  return { user: prompts.editorial.user(blocks.join('\n\n')), numbering };
}

/** A list of numbers, or one number where a list was asked for. */
const numbers = (max: number) =>
  z.preprocess((v) => (typeof v === 'number' ? [v] : v), z.array(z.number().int()).max(max)).catch([]);

const Item = z.object({
  candidate: z.number().int(),
  action: z.enum(ACTIONS as [Action, ...Action[]]).catch('hold'),
  kind: z.string().max(60).nullish().catch(null),
  title: z.string().max(200).nullish().catch(null),
  subject: z.string().max(800).nullish().catch(null),
  segments: numbers(60),
  pages: numbers(12),
  reader: z.boolean().catch(false),
  enough: z.boolean().catch(false),
  covered: z.number().int().nullish().catch(null),
  confidence: z.number().catch(0),
  reason: z.string().max(2000).catch(''),
});
export const Reply = z.object({
  editorial: z
    .array(
      Item.catch({
        candidate: -1,
        action: 'hold',
        segments: [],
        pages: [],
        reader: false,
        enough: false,
        confidence: 0,
        reason: '',
      }),
    )
    .max(40)
    .catch([]),
});
export type ReplyItem = z.infer<typeof Item>;

/** What the model proposed for one candidate, with its numbers turned back into ids. */
export interface Proposal {
  action: Action;
  pageKind: string | null;
  title: string;
  subject: string;
  segments: string[];
  pages: string[];
  reader: boolean;
  enough: boolean;
  covered: string | null;
  confidence: number;
  reason: string;
}

/** A page kind as stored: one of PAGE_KINDS, or the model's own name reduced to snake_case. Pure. */
export function pageKindOf(kind: string | null | undefined): string | null {
  const k = (kind ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return k || null;
}

/** Each candidate's proposal, read from the reply; a candidate the reply skipped is held. Pure. */
export function readReply(items: ReplyItem[], numbering: Numbering[]): Proposal[] {
  return numbering.map((n, i) => {
    const it = items.find((x) => x.candidate === i + 1);
    const pick = (nums: number[], ids: string[]) => [
      ...new Set(nums.map((k) => ids[k - 1]).filter((x): x is string => !!x)),
    ];
    if (!it)
      return {
        action: 'hold',
        pageKind: null,
        title: '',
        subject: '',
        segments: [],
        pages: [],
        reader: false,
        enough: false,
        covered: null,
        confidence: 0,
        reason: '',
      };
    let pages = pick(it.pages, n.pages);
    // An extension that names its page only as the one that already covers the subject (question 3).
    if ((it.action === 'extend' || it.action === 'dated_section') && pages.length === 0 && it.covered)
      pages = pick([it.covered], n.pages);
    return {
      action: it.action,
      pageKind: pageKindOf(it.kind),
      title: (it.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 80),
      subject: (it.subject ?? '').trim(),
      segments: pick(it.segments, n.passages),
      pages,
      reader: it.reader,
      enough: it.enough,
      covered: it.covered ? (n.pages[it.covered - 1] ?? null) : null,
      confidence: Math.min(1, Math.max(0, it.confidence)),
      reason: it.reason.trim(),
    };
  });
}

// ───────────────────────── checking ─────────────────────────

export type Refusal =
  | 'below_assertiveness'
  | 'not_wanted'
  | 'covered'
  | 'no_title'
  | 'thin'
  | 'title_taken'
  | 'not_extendable'
  | 'nothing_new'
  | 'undated'
  | 'no_pages'
  | 'not_mergeable';

/** What is done about a candidate after the checks. `proposed`: a merge, waiting for a person. */
export interface Verdict {
  action: Action;
  status: 'applied' | 'held' | 'refused' | 'proposed';
  refusal: Refusal | null;
  /** The page extended, the pages linked, or for a merge [the page that goes, the page it goes into] (topic ids). */
  targets: string[];
  segments: string[];
  documents: string[];
  independent: number;
  /** A new page that became an extension of an existing one. */
  converted: boolean;
}

/** What the checks need to know about the pages and documents involved. */
export interface CheckContext {
  /** Evidence documents and passages of each page shown (topic id → …). */
  pageEvidence: Map<string, { kind: string; documents: string[]; segments: string[] }>;
  /** Groups of the chosen documents that are one source (document-facts.ts, independentGroups). */
  groups: string[][];
  /** The date each chosen document speaks as of, null when unknown (document-facts.ts). */
  dates: Map<string, string | null>;
  /** Whether a page, or a page across documents not written yet, already has the proposed title or one of its names. */
  titleTaken: boolean;
}

const across = (kind: string | undefined) => kind === 'concept' || kind === 'synthesis';

/**
 * The rules the code applies to what the model proposed. Pure: the context is gathered by
 * `checkContext`. Returns what is to be done and, when it is not what was proposed, why.
 */
export function check(
  p: Proposal,
  c: Pick<Candidate, 'passages'>,
  params: Pick<DiscoveryParams, 'assertiveness' | 'extendOverlap' | 'minSources'>,
  ctx: CheckContext,
): Verdict {
  const docOf = new Map(c.passages.map((x) => [x.segment_id, x.document_id]));
  const documents = [...new Set(p.segments.map((s) => docOf.get(s)).filter((d): d is string => !!d))];
  const base: Verdict = {
    action: p.action,
    status: 'applied',
    refusal: null,
    targets: [],
    segments: p.segments,
    documents,
    independent: ctx.groups.length,
    converted: false,
  };
  const refuse = (refusal: Refusal, status: 'held' | 'refused' = 'refused'): Verdict => ({ ...base, status, refusal });
  if (p.action === 'hold') return { ...base, status: 'held' };
  if (p.confidence < params.assertiveness) return refuse('below_assertiveness', 'held');

  if (p.action === 'link') {
    const pages = p.pages.filter((t) => ctx.pageEvidence.has(t));
    return pages.length >= 2 ? { ...base, targets: pages, segments: [], documents: [] } : refuse('no_pages');
  }

  if (p.action === 'merge') {
    // Joining is done by the concepts' own merge (resolve.ts), and only after a person agrees.
    const pages = p.pages.filter((t) => ctx.pageEvidence.get(t)?.kind === 'concept');
    if (pages.length !== 2 || p.pages.length !== 2) return refuse('not_mergeable');
    // The page more sources speak of stays; the other goes into it.
    const size = (t: string) => ctx.pageEvidence.get(t)!.documents.length;
    const [into, from] = [...pages].sort((x, y) => size(y) - size(x) || (x < y ? -1 : 1));
    return { ...base, status: 'proposed', targets: [from!, into!], segments: [], documents: [] };
  }

  const extend = (topicId: string, converted: boolean, action: 'extend' | 'dated_section' = 'extend'): Verdict => {
    const page = ctx.pageEvidence.get(topicId);
    if (!page || !across(page.kind)) return refuse('not_extendable');
    let fresh = p.segments.filter((s) => !page.segments.includes(s));
    if (fresh.length === 0) return refuse('nothing_new');
    if (action === 'dated_section') {
      // What was said at a date needs the date it was said at.
      fresh = fresh.filter((s) => !!ctx.dates.get(docOf.get(s)!));
      if (fresh.length === 0) return refuse('undated');
    }
    return {
      ...base,
      action,
      targets: [topicId],
      segments: fresh,
      documents: [...new Set(fresh.map((s) => docOf.get(s)!))],
      converted,
    };
  };
  if (p.action === 'extend' || p.action === 'dated_section')
    return p.pages.length === 1
      ? extend(p.pages[0]!, false, p.action)
      : refuse(p.pages.length ? 'not_extendable' : 'no_pages');

  // A new page.
  if (!p.reader || !p.enough) return refuse('not_wanted');
  if (p.covered) return refuse('covered');
  if (!p.title) return refuse('no_title');
  if (ctx.groups.length < Math.max(2, params.minSources)) return refuse('thin');
  if (ctx.titleTaken) return refuse('title_taken');
  // An existing page of the editors' own that already draws on most of these documents is the
  // place for this. Only theirs: a concept page about a company is not a page comparing what
  // several authors said of it over time, and its writer is not told to keep each view with
  // its author and date (writer.role.synthesis is).
  if (params.extendOverlap < 1) {
    let best: { id: string; share: number } | null = null;
    for (const [id, page] of ctx.pageEvidence) {
      if (page.kind !== 'synthesis') continue;
      const share = documents.filter((d) => page.documents.includes(d)).length / Math.max(1, documents.length);
      if (share >= params.extendOverlap && (!best || share > best.share || (share === best.share && id < best.id)))
        best = { id, share };
    }
    if (best) return extend(best.id, true);
  }
  return base;
}

/** What `check` needs, read from the database. */
async function checkContext(p: Proposal, c: Candidate, facts: Map<string, DocumentFacts>): Promise<CheckContext> {
  const pageIds = c.pages.map((x) => x.topic_id);
  const rows = pageIds.length
    ? await sql<{ id: string; kind: string; documents: string[] | null; segments: string[] | null }[]>`
        select t.id, t.kind, array_agg(distinct te.document_id) filter (where te.document_id is not null) as documents,
               array_agg(te.segment_id) filter (where te.segment_id is not null) as segments
        from topics t left join topic_evidence te on te.topic_id = t.id
        where t.id = any(${pageIds}) group by t.id, t.kind`
    : [];
  const pageEvidence = new Map(
    rows.map((r) => [r.id, { kind: r.kind, documents: r.documents ?? [], segments: r.segments ?? [] }]),
  );
  const docOf = new Map(c.passages.map((x) => [x.segment_id, x.document_id]));
  const chosen = [...new Set(p.segments.map((s) => docOf.get(s)).filter((d): d is string => !!d))];
  const groups = await independentGroups(chosen);
  const dates = new Map(chosen.map((d) => [d, facts.get(d)?.date ?? null]));
  let titleTaken = false;
  if (p.action === 'new_page' && p.title) {
    // The title and every other name a page answers to (its aliases), and the names of concepts
    // and of pages across documents not written yet.
    const norm = normName(p.title);
    const [taken] = await sql<{ x: number }[]>`
      select 1 as x from article_names n join articles a on a.id = n.article_id join topics t on t.id = a.topic_id
      where n.norm = ${norm} and a.status <> 'retired' and t.space_id is null
      union all select 1 from topics where name_norm = ${norm} and status = 'active' and space_id is null and kind in ('concept', 'synthesis')
      union all select 1 from topic_names tn join topics t on t.id = tn.topic_id where tn.norm = ${norm} and t.status = 'active' and t.space_id is null
      limit 1`;
    titleTaken = !!taken;
  }
  return { pageEvidence, groups, dates, titleTaken };
}

// ───────────────────────── carrying out ─────────────────────────

/** Two pages shown as "see also" on each other, without either being written again. */
async function seeAlso(a: string, b: string): Promise<void> {
  if (a === b) return;
  await sql`insert into topic_relations (topic_id, related_id, relation) values (${a}, ${b}, 'see_also'), (${b}, ${a}, 'see_also') on conflict do nothing`;
}

/** The passages of these documents closest in meaning to what a page is about. */
async function closestPassages(
  text: string,
  documentIds: string[],
  near: Nearness,
): Promise<Array<{ segment_id: string; document_id: string }>> {
  const [vector] = await vectorsFor([text]);
  if (!vector || documentIds.length === 0) return [];
  const out: Array<{ segment_id: string; document_id: string }> = [];
  for (const d of documentIds) {
    const [hits = []] = await near.nearest([vector], { exclude: [], only: [d], k: EXPAND_PER_DOCUMENT });
    for (const h of hits)
      if (h.cosine >= config.embedding.minCosine && h.document_id === d)
        out.push({ segment_id: h.segment_id, document_id: d });
  }
  return out;
}

/** Evidence attached by an editorial decision: a distinct origin, so where it came from stays known. */
export const EDITORIAL_ORIGIN = 'editorial';

async function attach(topicId: string, passages: Array<{ segment_id: string; document_id: string }>): Promise<number> {
  if (passages.length === 0) return 0;
  const rows = [...new Map(passages.map((p) => [p.segment_id, p])).values()].map((p) => ({
    topic_id: topicId,
    segment_id: p.segment_id,
    document_id: p.document_id,
    origin: EDITORIAL_ORIGIN,
  }));
  const added = await sql`insert into topic_evidence ${sql(rows)} on conflict do nothing returning segment_id`;
  return added.length;
}

/** Mark a page to be written for this decision, one reason per document it brings. */
async function dirty(topicId: string, decisionId: string, documents: string[], dated = false): Promise<void> {
  const reasons = (documents.length ? documents : [null]).map((d) => ({
    type: 'editorial',
    decision_id: decisionId,
    ...(d ? { document_id: d } : {}),
    ...(dated ? { dated: true } : {}),
  }));
  await sql`update topics set dirty = true, updated_at = now(), dirty_reasons = dirty_reasons || ${sql.json(reasons as never)} where id = ${topicId}`;
}

export interface Applied {
  topicId: string | null;
  /** Whether a page now waits to be written (queued, or to be written by the caller). */
  write: boolean;
}

/**
 * Carry out what passed the checks. A new page becomes a topic of kind 'synthesis' resting on the
 * chosen passages and on the passages of its documents closest to its subject; an extension adds
 * the passages to the page's evidence; links are relations shown on both pages. Writing is queued
 * unless `queue` is false (cli discover writes in its own process).
 */
async function carryOut(
  decisionId: string,
  p: Proposal,
  v: Verdict,
  c: Candidate,
  near: Nearness,
  queue: boolean,
): Promise<Applied> {
  const docOf = new Map(c.passages.map((x) => [x.segment_id, x.document_id]));
  if (v.action === 'link') {
    for (let i = 0; i < v.targets.length; i++)
      for (let j = i + 1; j < v.targets.length; j++) await seeAlso(v.targets[i]!, v.targets[j]!);
    return { topicId: null, write: false };
  }
  // An extension, or material added as of its date: the writer is told which (synthesis.ts, datedAbout).
  if (v.action === 'extend' || v.action === 'dated_section') {
    const topicId = v.targets[0]!;
    const added = await attach(
      topicId,
      v.segments.map((s) => ({ segment_id: s, document_id: docOf.get(s)! })),
    );
    if (added === 0) return { topicId, write: false };
    await dirty(topicId, decisionId, v.documents, v.action === 'dated_section');
    if (queue) await enqueueWrite(topicId);
    return { topicId, write: true };
  }
  // A new page across documents. Written by the caller (queue false), it is not left marked for
  // the queue meanwhile: a worker that does not know this kind of page must not take it up.
  const topicId = randomId('top');
  await sql`
    insert into topics (id, kind, name, name_norm, descriptor, page_kind, dirty, dirty_reasons)
    values (${topicId}, 'synthesis', ${p.title}, ${normName(p.title)}, ${p.subject || p.title}, ${p.pageKind}, true, '[]')`;
  const closest = await closestPassages(`${p.title}\n${p.subject}`, v.documents, near).catch((e) => {
    log.warn('editorial: could not widen the evidence', { error: errorMessage(e) });
    return [];
  });
  await attach(topicId, [...v.segments.map((s) => ({ segment_id: s, document_id: docOf.get(s)! })), ...closest]);
  await dirty(topicId, decisionId, v.documents);
  if (!queue) await sql`update topics set dirty = false where id = ${topicId}`;
  for (const page of p.pages) if (c.pages.some((x) => x.topic_id === page)) await seeAlso(topicId, page);
  if (queue) await enqueueWrite(topicId);
  return { topicId, write: true };
}

// ───────────────────────── one round ─────────────────────────

/** The editions of a candidate's documents and the revisions of the pages shown with it, as they are now. */
async function editionsOf(c: Candidate): Promise<{ versions: string[]; revisions: string[] }> {
  const versions = await sql<
    { id: string }[]
  >`select current_version_id as id from documents where id = any(${c.documents}) and current_version_id is not null order by id`;
  const pages = c.pages.map((x) => x.topic_id);
  const revisions = pages.length
    ? await sql<
        { id: string }[]
      >`select current_revision_id as id from articles where topic_id = any(${pages}) and status <> 'retired' and current_revision_id is not null order by id`
    : [];
  return { versions: versions.map((r) => r.id), revisions: revisions.map((r) => r.id) };
}

/** The candidates an earlier decision already answers (answeredBefore), by key. */
async function answeredAlready(candidates: Candidate[], model: string): Promise<Set<string>> {
  const docs = [...new Set(candidates.flatMap((c) => c.documents))];
  if (docs.length === 0) return new Set();
  const earlier = await sql<EarlierDecision[]>`
    select documents, versions, pages, model, answers->>'instructions' as instructions, created_at
    from editorial_decisions where documents <@ ${docs}::text[]`;
  if (earlier.length === 0) return new Set();
  const pages = [...new Set(candidates.flatMap((c) => c.pages.map((p) => p.topic_id)))];
  const now: Now = {
    editions: new Map(
      (
        await sql<
          { id: string; v: string }[]
        >`select id, current_version_id as v from documents where id = any(${docs}) and current_version_id is not null`
      ).map((r) => [r.id, r.v]),
    ),
    pagesWritten: new Map(
      pages.length
        ? (
            await sql<
              { topic_id: string; at: Date }[]
            >`select topic_id, min(created_at) as at from articles where topic_id = any(${pages}) group by topic_id`
          ).map((r) => [r.topic_id, r.at])
        : [],
    ),
  };
  return new Set(candidates.filter((c) => earlier.some((e) => answeredBefore(e, c, now, model))).map((c) => c.key));
}

export interface RoundResult {
  round: string;
  looked: Partial<Record<StartPoint, number>>;
  candidates: number;
  asked: number;
  decisions: Array<{
    id: string;
    action: Action;
    status: string;
    refusal: string | null;
    title: string | null;
    topicId: string | null;
    targets: string[];
    documents: number;
    independent: number;
    raised: string;
    reason: string;
    confidence: number;
  }>;
  /** Pages to write when the caller writes them itself. */
  toWrite: string[];
  stopped: string | null;
}

/**
 * One round: find candidates, ask about those never asked with the same inputs, check and carry
 * out the answers, record everything. Stops early when the agents are paused (pause.ts) or the
 * day's budget is closed to this class of work.
 */
export async function discoveryRound(
  opts: {
    taskId?: string | null;
    params?: Partial<DiscoveryParams>;
    near?: Nearness;
    queue?: boolean;
    seed?: string;
    starts?: StartPoint[];
    within?: Scope;
  } = {},
): Promise<RoundResult> {
  const params = await discoveryParams(opts.params);
  const near = opts.near ?? indexNearness;
  const model = writerModel();
  const found = await findCandidates({ params, near, seed: opts.seed, starts: opts.starts, within: opts.within });
  const roundId = randomId('drd');
  await sql`insert into discovery_rounds (id, seed, params, looked, candidates, task_id) values (${roundId}, ${found.seed}, ${sql.json(params as never)}, ${sql.json(found.looked as never)}, ${found.candidates.length}, ${opts.taskId ?? null})`;
  const result: RoundResult = {
    round: roundId,
    looked: found.looked,
    candidates: found.candidates.length,
    asked: 0,
    decisions: [],
    toWrite: [],
    stopped: null,
  };

  // Never ask the same question twice.
  const prints = new Map(found.candidates.map((c) => [c.key, fingerprintOf(c, model)]));
  const asked = new Set(
    (
      await sql<
        { fingerprint: string }[]
      >`select fingerprint from editorial_decisions where fingerprint = any(${[...prints.values()]})`
    ).map((r) => r.fingerprint),
  );
  const unasked = found.candidates.filter((c) => !asked.has(prints.get(c.key)!));
  // Nor ask again about the same sources in the same editions with other passages of them.
  const answered = await answeredAlready(unasked, model);
  const fresh = unasked
    .filter((c) => !answered.has(c.key))
    .sort((a, b) => urgency(a) - urgency(b))
    .slice(0, params.candidates);
  const facts = await factsOf([...new Set(fresh.flatMap((c) => c.documents))]);

  for (let i = 0; i < fresh.length; i += params.batch) {
    if (await currentPause()) {
      result.stopped = 'paused';
      break;
    }
    if ((await budgetState()).open !== 'all') {
      result.stopped = 'budget';
      break;
    }
    await stopIfPaused();
    const batch = fresh.slice(i, i + params.batch);
    const { user, numbering } = renderBatch(batch, facts);
    let items: ReplyItem[];
    try {
      const reply = await chatJson(
        {
          purpose: 'compile.editorial',
          taskId: opts.taskId ?? undefined,
          system: prompts.editorial.system,
          user,
          maxTokens: 400 + 450 * batch.length,
          temperature: 0,
        },
        Reply,
      );
      items = reply.editorial;
    } catch (e) {
      // Not recorded: the same candidates are asked again next round.
      log.warn('editorial: decision call failed', { error: errorMessage(e) });
      result.stopped = 'model';
      break;
    }
    result.asked += batch.length;
    const proposals = readReply(items, numbering);
    for (const [k, c] of batch.entries()) {
      const p = proposals[k]!;
      const ctx = await checkContext(p, c, facts);
      const v = check(p, c, params, ctx);
      const id = randomId('edd');
      let applied: Applied = { topicId: null, write: false };
      const { versions, revisions } = await editionsOf(c);
      // Stored first, so a page made from it can name it as its reason.
      await sql`
        insert into editorial_decisions (id, round_id, candidate_key, fingerprint, raised, params, documents, segments, pages, versions, revisions, action, page_kind, title, subject, reason, answers,
          chosen_segments, chosen_documents, targets, independent_sources, status, refusal, model, task_id)
        values (${id}, ${roundId}, ${c.key}, ${prints.get(c.key)!}, ${sql.json(c.raised as never)},
          ${sql.json({ assertiveness: params.assertiveness, extendOverlap: params.extendOverlap, minSources: params.minSources, closeness: params.closeness } as never)},
          ${c.documents}, ${c.passages.map((x) => x.segment_id)}, ${c.pages.map((x) => x.topic_id)}, ${versions}, ${revisions}, ${v.action}, ${p.pageKind}, ${p.title || null}, ${p.subject}, ${p.reason},
          ${sql.json({ proposed: p.action, reader: p.reader, enough: p.enough, covered: p.covered, confidence: p.confidence, converted: v.converted, instructions: EDITORIAL_VERSION } as never)},
          ${v.segments}, ${v.documents}, ${v.targets}, ${v.independent}, ${v.status}, ${v.refusal}, ${model}, ${opts.taskId ?? null})
        on conflict (fingerprint) do nothing`;
      if (v.status === 'applied') {
        try {
          applied = await carryOut(id, p, v, c, near, opts.queue !== false);
          if (applied.topicId) await sql`update editorial_decisions set topic_id = ${applied.topicId} where id = ${id}`;
          if (applied.write && opts.queue === false && applied.topicId) result.toWrite.push(applied.topicId);
        } catch (e) {
          log.warn('editorial: could not carry out a decision', { decision: id, error: errorMessage(e) });
          await sql`update editorial_decisions set status = 'refused', refusal = 'failed' where id = ${id}`;
        }
      }
      result.decisions.push({
        id,
        action: v.action,
        status: v.status,
        refusal: v.refusal,
        title: p.title || null,
        topicId: applied.topicId,
        targets: v.targets,
        documents: c.documents.length,
        independent: v.independent,
        raised: raisedWords(c),
        reason: p.reason,
        confidence: p.confidence,
      });
    }
  }
  const outcome: Record<string, number> = {};
  for (const d of result.decisions)
    outcome[d.status === 'applied' ? d.action : d.status] =
      (outcome[d.status === 'applied' ? d.action : d.status] ?? 0) + 1;
  await sql`update discovery_rounds set asked = ${result.asked}, outcome = ${sql.json(outcome as never)}, ended_at = now() where id = ${roundId}`;
  return result;
}

// ───────────────────────── a person answers a merge ─────────────────────────

export type MergeAnswer = 'accepted' | 'dismissed' | 'missing' | 'decided' | 'gone';

/**
 * A person's answer to a merge the editors proposed. Accepted, the two concepts become one by
 * the concepts' own merge (resolve.ts, mergeConcepts): the page fewer sources speak of goes into
 * the other, which is written again and answers to both names. Dismissed, the proposal stays as a
 * record, and the same candidate is not asked about again until its evidence changes. `gone`: one
 * of the two is no longer an active concept, and nothing was done.
 */
export async function decideMerge(decisionId: string, accept: boolean, by: string): Promise<MergeAnswer> {
  const [d] = await sql<
    { status: string; action: string; targets: string[] }[]
  >`select status, action, targets from editorial_decisions where id = ${decisionId}`;
  if (d?.action !== 'merge') return 'missing';
  // Claimed first, so that two people answering at once do not both act on it.
  const claimed = await sql`
    update editorial_decisions set status = ${accept ? 'accepted' : 'dismissed'}, decided_by = ${by}, decided_at = now()
    where id = ${decisionId} and status = 'proposed' returning id`;
  if (claimed.length === 0) return 'decided';
  if (!accept) return 'dismissed';
  const [from, into] = d.targets;
  if (!from || !into || !(await mergeConcepts(from, into))) {
    await sql`update editorial_decisions set status = 'refused', refusal = 'gone' where id = ${decisionId}`;
    return 'gone';
  }
  await sql`update editorial_decisions set topic_id = ${into} where id = ${decisionId}`;
  return 'accepted';
}

// ───────────────────────── when it runs ─────────────────────────

export const DISCOVER_KEY = 'round';
/** Pages waiting to be written above which the writing model is not quiet enough to explore. */
export const QUIET_PAGES = 20;

/**
 * Whether a round of discovery is due now: rounds `everyMinutes` apart, only while the import is
 * quiet and few pages wait to be written, never while paused, never once the day's budget is
 * closed to ordinary work, never with no collection open to exploration. Called by the patrol;
 * queues the round in the writing model's lane, below the pages, so it is the first ordinary
 * work the budget closes.
 */
export async function queueDiscovery(): Promise<{ queued: boolean; why?: string }> {
  const params = await discoveryParams();
  if (params.everyMinutes <= 0 || params.candidates <= 0) return { queued: false, why: 'off' };
  if (!config.llm.model) return { queued: false, why: 'no model' };
  if (await currentPause()) return { queued: false, why: 'paused' };
  if ((await budgetState()).open !== 'all') return { queued: false, why: 'budget' };
  // Only an agent allowed to look for topics takes the round (agents/dispatch.ts): with none, it would wait for ever.
  if (!(await allAgents()).some((a) => a.status === 'active' && a.roles.includes('discover')))
    return { queued: false, why: 'no agent' };
  const explore = await exploreCollections();
  if (explore && explore.length === 0) return { queued: false, why: 'no scope' };
  const [last] = await sql<{ at: Date }[]>`select max(started_at) as at from discovery_rounds`;
  if (last?.at && Date.now() - last.at.getTime() < params.everyMinutes * 60_000)
    return { queued: false, why: 'not due' };
  if (!(await importQuiet())) return { queued: false, why: 'import' };
  const [pages] = await sql<
    { n: number }[]
  >`select count(*)::int as n from tasks where kind = 'write' and status = 'queued' and priority <= ${BAND.page}`;
  if ((pages?.n ?? 0) > QUIET_PAGES) return { queued: false, why: 'pages waiting' };
  await enqueue('discover', DISCOVER_KEY, {}, { priority: BAND.upkeep, maxAttempts: 2 });
  return { queued: true };
}

/** The task: one round, its pages queued for the writers. */
export async function discoverTask(_payload: Record<string, unknown>, task: { id: string }): Promise<unknown> {
  // As the agent taking the round leans (agents/params.ts): how wide it looks, from where, how sure
  // it must be; and only among the sources of its scope.
  const agent = await workingAs();
  const { params, starts } = discoveryChoice(agent.dispositions);
  const r = await discoveryRound({ taskId: task.id, params, starts, within: agent.scope });
  return {
    round: r.round,
    candidates: r.candidates,
    asked: r.asked,
    stopped: r.stopped,
    decided: r.decisions.map((d) => (d.status === 'applied' ? d.action : d.status)),
  };
}
