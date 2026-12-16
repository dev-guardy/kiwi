/**
 * What a document's memo (memo.ts) is used for when its pages are written.
 *
 * 1. Context evidence. A section page is written from the passages the planner gave its subject.
 *    The passages those rely on elsewhere in the document (a definition, an exception, a
 *    condition, an annex, the table a claim rests on) are added to its evidence with the origin
 *    'context'. The writer sees them marked as coming from elsewhere in the same document and may
 *    cite them; the page does not owe them coverage. Because they are evidence like any other, a
 *    change to a definition dirties the pages that relied on it through the machinery that
 *    carries any amendment (plan.ts), and the page is amended where it used it.
 * 2. Background. Every writer of a document's pages is told what the memo says of the whole:
 *    what the document is, what it covers, the terms it defines and where, how it is laid out.
 *    It is not a source: nothing may be cited from it, and the verifier never sees it.
 * 3. The overview. Its evidence is what the memo names as saying what the document is, whom it
 *    is for, when it holds, what it concludes, and one passage from each part, so that an
 *    overview of a forty-slide deck is written from the whole deck and not from its first slides.
 */
import { config } from '../config.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { currentPause } from '../pause.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND, budgetState } from '../tasks/schedule.ts';
import { log } from '../util/log.ts';
import { ASIDE_VERSION } from './aside.ts';
import { type Dependency, type DependencyKind, MEMO_VERSION, type Memo } from './memo.ts';

/** The share of a page's evidence budget that passages from elsewhere in the document may take. */
export const CONTEXT_SHARE = 0.25;

/**
 * Which kind of reliance is served first when not all fit: a term whose meaning is not known
 * makes a sentence wrong, an exception or a condition makes a rule wrong, a missing table leaves
 * a reference unexplained.
 */
const FIRST: Record<DependencyKind, number> = { definition: 0, exception: 1, condition: 2, reference: 3, support: 3 };

interface Sized {
  tokens: number;
  ordinal: number;
}

/**
 * The passages a section's own passages rely on, within `budget` tokens: by kind of reliance,
 * then by how many of its passages rely on the same one, then in the document's order. A passage
 * larger than what is left is passed over for smaller ones. Returned in the document's order.
 */
export function chooseContext(
  own: Set<string>,
  depends: Dependency[],
  sizes: Map<string, Sized>,
  budget: number,
): string[] {
  const wanted = new Map<string, { first: number; uses: number }>();
  for (const d of depends) {
    if (!own.has(d.segment) || own.has(d.on) || !sizes.has(d.on)) continue;
    const w = wanted.get(d.on) ?? { first: Number.MAX_SAFE_INTEGER, uses: 0 };
    w.first = Math.min(w.first, FIRST[d.kind] ?? FIRST.reference);
    w.uses++;
    wanted.set(d.on, w);
  }
  const ordinal = (id: string) => sizes.get(id)!.ordinal;
  const ranked = [...wanted].sort(([a, x], [b, y]) => x.first - y.first || y.uses - x.uses || ordinal(a) - ordinal(b));
  const chosen: string[] = [];
  let left = budget;
  for (const [id] of ranked) {
    const tokens = sizes.get(id)!.tokens;
    if (tokens > left) continue;
    chosen.push(id);
    left -= tokens;
  }
  return chosen.sort((a, b) => ordinal(a) - ordinal(b));
}

/**
 * Bring the context evidence of a document's section topics in line with its memo. A topic that
 * gains or loses a passage this way is marked to be written again, with the reason 'context'.
 * Returns the topics changed.
 */
export async function attachContext(
  documentId: string,
  versionId: string,
  memo: Memo,
): Promise<{ topics: string[]; added: number; removed: number }> {
  const segs = await sql<{ id: string; tokens: number; ordinal: number }[]>`
    select s.id, s.tokens, vs.ordinal from version_segments vs join segments s on s.id = vs.segment_id where vs.version_id = ${versionId}`;
  const sizes = new Map(segs.map((s) => [s.id, { tokens: s.tokens, ordinal: s.ordinal }]));
  const rows = await sql<{ topic_id: string; segment_id: string; origin: string }[]>`
    select te.topic_id, te.segment_id, te.origin from topics t join topic_evidence te on te.topic_id = t.id
    where t.kind = 'section' and t.status = 'active' and t.document_id = ${documentId}`;
  const own = new Map<string, Set<string>>();
  const had = new Map<string, Set<string>>();
  for (const r of rows) {
    const into = r.origin === 'context' ? had : own;
    if (!into.has(r.topic_id)) into.set(r.topic_id, new Set());
    into.get(r.topic_id)!.add(r.segment_id);
  }
  const budget = Math.floor(config.compile.articleEvidenceTokens * CONTEXT_SHARE);
  const changed: string[] = [];
  let added = 0;
  let removed = 0;
  for (const topicId of new Set([...own.keys(), ...had.keys()])) {
    const want = new Set(chooseContext(own.get(topicId) ?? new Set(), memo.depends, sizes, budget));
    const have = had.get(topicId) ?? new Set();
    const add = [...want].filter((id) => !have.has(id));
    const drop = [...have].filter((id) => !want.has(id));
    if (add.length === 0 && drop.length === 0) continue;
    if (add.length)
      await sql`insert into topic_evidence ${sql(add.map((segment_id) => ({ topic_id: topicId, segment_id, document_id: documentId, origin: 'context' })))} on conflict do nothing`;
    if (drop.length)
      await sql`delete from topic_evidence where topic_id = ${topicId} and segment_id = any(${drop}) and origin = 'context'`;
    const reason = { type: 'context', version_id: versionId, added: add.length, removed: drop.length };
    await sql`update topics set dirty = true, updated_at = now(), dirty_reasons = dirty_reasons || ${sql.json([reason] as never)} where id = ${topicId}`;
    changed.push(topicId);
    added += add.length;
    removed += drop.length;
  }
  return { topics: changed, added, removed };
}

// ───────────────────────── the overview ─────────────────────────

export interface OverviewSegment {
  id: string;
  ordinal: number;
  kind: string;
  tokens: number;
  material: boolean;
}

/** A passage that stands for a page in its source's overview is at most this long (a slide, a long clause), where the page has one that short. */
export const PAGE_PASSAGE_TOKENS = 700;

/**
 * The passage of a page that shows the overview's writer what the page is about: its first passage with
 * text of a modest length, in the document's order; where every one is long, the shortest; a picture
 * only where the page has nothing else. A passage whose figures were not read reliably (`unsure`,
 * compile/trust.ts) is passed over while the page has another: the writer may say nothing from it, and
 * would quote it whole instead. `passages` are the page's own, in the document's order.
 */
export function pagePassage(passages: OverviewSegment[], unsure: ReadonlySet<string> = new Set()): string | undefined {
  const material = passages.filter((s) => s.material);
  const all = material.filter((s) => s.kind !== 'figure');
  const sure = all.filter((s) => !unsure.has(s.id));
  const text = sure.length ? sure : all;
  const pick =
    text.find((s) => s.tokens <= PAGE_PASSAGE_TOKENS) ??
    [...text].sort((a, b) => a.tokens - b.tokens || a.ordinal - b.ordinal)[0] ??
    material[0];
  return pick?.id;
}

/**
 * The passages a document's overview is written from, within `budget` tokens, in the document's
 * order. A document that fits is given whole. Otherwise, with a memo: the first passage it names for
 * each thing it says of what the document is, what it covers and when it holds; one passage from each
 * of its parts (the first with text, a picture only where a part has nothing else); then its main
 * findings, its key figures and the passages that define its terms, and the further passages it named
 * for the first, as long as there is room. Without a memo (no
 * model to read it, or the reading failed), the opening of the document and its supplementary
 * provisions, newest first, as the segmenter marked them. The passages the planner left to the
 * overview (`held`: they have no page of their own) come right after what says what the document is,
 * except those about the document itself (memo.aside), which come last. Before them comes one
 * passage for each page written from the document (`pages`, see pagePassage): the overview says of
 * every page what it is about, which it can only do from something of that page.
 */
export function overviewEvidence(
  segs: OverviewSegment[],
  memo: Memo | undefined,
  budget: number,
  held: string[] = [],
  pages: string[] = [],
): string[] {
  const byId = new Map(segs.map((s) => [s.id, s]));
  const named = new Set(
    memo
      ? [...memo.about, ...memo.scope, ...memo.dates, ...memo.findings, ...memo.figures].flatMap((i) => i.segments)
      : [],
  );
  const usable = segs.filter((s) => s.material || named.has(s.id));
  if (usable.reduce((n, s) => n + s.tokens, 0) <= budget) return usable.map((s) => s.id);

  const order: string[] = [];
  // What is about the document itself (memo.aside) is held too, but read last.
  const aside = new Set((memo?.aside ?? []).flatMap((i) => i.segments));
  const late = held.filter((id) => aside.has(id));
  held = held.filter((id) => !aside.has(id));
  if (memo) {
    // What the document is, covers and when it holds, by the first passage each statement of the memo names: a statement
    // may name every passage it holds for ("covers seven companies", with their ninety pages), and those wait their turn.
    const said = [...memo.about, ...memo.scope, ...memo.dates];
    order.push(...said.flatMap((i) => i.segments.slice(0, 1)));
    order.push(...pages, ...held);
    for (const p of memo.parts) {
      const inPart = p.segments.map((id) => byId.get(id)).filter((s): s is OverviewSegment => !!s && s.material);
      const first = inPart.find((s) => s.kind !== 'figure') ?? inPart[0];
      if (first) order.push(first.id);
    }
    for (const i of [...memo.findings, ...memo.figures]) order.push(...i.segments);
    order.push(...memo.terms.map((t) => t.segment));
    order.push(...said.flatMap((i) => i.segments.slice(1)));
  } else {
    const body = segs.filter((s) => s.material && !['preamble', 'addendum', 'appendix', 'figure'].includes(s.kind));
    order.push(
      ...segs.filter((s) => s.kind === 'preamble' && s.material).map((s) => s.id),
      ...pages,
      ...held,
      ...body.slice(0, 3).map((s) => s.id),
    );
    order.push(
      ...segs
        .filter((s) => s.kind === 'addendum' && s.material)
        .reverse()
        .map((s) => s.id),
    );
  }
  order.push(...late);
  const chosen = new Set<string>();
  let left = budget;
  for (const id of order) {
    const s = byId.get(id);
    if (!s || chosen.has(id) || s.tokens > left) continue;
    chosen.add(id);
    left -= s.tokens;
  }
  return segs.filter((s) => chosen.has(s.id)).map((s) => s.id);
}

// ───────────────────────── background for the writers ─────────────────────────

/** How much of each list the background carries: a reminder of the whole, not a second copy of it. */
const BACKGROUND_LIMITS = { about: 4, scope: 4, dates: 4, terms: 40, parts: 40, findings: 8 } as const;

/**
 * What the writers of a document's pages are told of the whole document, by the labels of its
 * passages (never by source numbers: it is not a source). The overview's writer is told the main
 * findings as well, so that it knows what the document comes to.
 */
export function memoBackground(memo: Memo, labelOf: (id: string) => string | undefined, forOverview: boolean): string {
  const L = prompts.writer.memo;
  const where = (ids: string[]) => {
    const labels = [...new Set(ids.map(labelOf).filter((x): x is string => !!x))];
    if (labels.length === 0) return '';
    return ` (${labels.length > 2 ? `${labels[0]} … ${labels[labels.length - 1]}` : labels.join(', ')})`;
  };
  const items = (list: Memo['about'], max: number) => list.slice(0, max).map((i) => `${i.text}${where(i.segments)}`);
  const lines: string[] = [];
  const add = (label: string, entries: string[]) => {
    if (entries.length === 1) lines.push(`- ${label}: ${entries[0]}`);
    else if (entries.length > 1) lines.push(`- ${label}:`, ...entries.map((e) => `  · ${e}`));
  };
  add(L.about, items(memo.about, BACKGROUND_LIMITS.about));
  add(L.scope, items(memo.scope, BACKGROUND_LIMITS.scope));
  add(L.dates, items(memo.dates, BACKGROUND_LIMITS.dates));
  const terms = memo.terms.slice(0, BACKGROUND_LIMITS.terms).map((t) => `${t.term}${where([t.segment])}`);
  if (terms.length) lines.push(`- ${L.terms}: ${terms.join(', ')}`);
  add(
    L.parts,
    memo.parts.slice(0, BACKGROUND_LIMITS.parts).map((p) => `${p.role}${where(p.segments)}`),
  );
  if (forOverview) add(L.findings, items(memo.findings, BACKGROUND_LIMITS.findings));
  return lines.length ? L.note(lines.join('\n')) : '';
}

// ───────────────────────── documents read before memos existed ─────────────────────────

/** Documents a patrol round queues to be read whole, at most. */
export const UNDERSTAND_PER_ROUND = 2;

/**
 * The documents whose current version has no memo under the current instructions: read before
 * memos existed, or under older ones. A reading that failed is tried again after a day. The most
 * recently changed first.
 */
export async function documentsToUnderstand(limit: number): Promise<string[]> {
  const rows = await sql<{ id: string }[]>`
    select d.id from documents d join document_versions v on v.id = d.current_version_id
    where v.status = 'linked'
      -- Read under the current instructions, with what it marked as about the document itself confirmed (aside.ts); or tried within the day.
      and not exists (select 1 from document_memos m where m.version_id = d.current_version_id and m.recipe = ${MEMO_VERSION}
                      and ((m.status = 'done' and m.stats->>'aside_checked' = ${ASIDE_VERSION}) or m.created_at > now() - interval '1 day'))
    order by d.updated_at desc, d.id
    limit ${limit}`;
  return rows.map((r) => r.id);
}

/**
 * Queue a document to be planned again as upkeep. Planning a version that is already planned
 * places nothing (every passage has its page) and costs no model call but the memo; what it
 * adds is the memo, the sections' context evidence and an overview chosen from the memo, and
 * the pages that changes are queued as upkeep too (plan.ts).
 */
export async function queueUnderstanding(documentId: string, priority: number = BAND.upkeep): Promise<void> {
  await enqueue('plan', documentId, { documentId }, { priority });
}

/**
 * The patrol's share: a few documents per round, only while nothing else waits to be read,
 * planned or written, and only while the day's budget is open to upkeep. The reading itself is
 * a plan task in the model lane, not part of the patrol round, which must stay seconds long.
 */
export async function understandRound(limit = UNDERSTAND_PER_ROUND): Promise<number> {
  if (limit <= 0 || !config.llm.model) return 0;
  if ((await budgetState()).open !== 'all' || (await currentPause())) return 0;
  const [busy] = await sql<
    { x: number }[]
  >`select 1 as x from tasks where kind in ('parse', 'link', 'plan', 'write') and status in ('queued', 'running') limit 1`;
  if (busy) return 0;
  const docs = await documentsToUnderstand(limit);
  for (const id of docs) await queueUnderstanding(id);
  if (docs.length) log.info('patrol: documents queued to be read whole', { documents: docs.length });
  return docs.length;
}
