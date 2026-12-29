/**
 * The passages a page is written from, its evidence: chosen by the kind of page (a document's own passages, one
 * section's, a concept's across documents, an amendment's changes) and rendered as the numbered sources that the
 * writer and the verifier read.
 */

import { isKept } from '../../auth/acl.ts';
import { config } from '../../config.ts';
import { prompts, words } from '../../content/index.ts';
import { sql } from '../../db.ts';
import { profileLine, profilesOf, saidIn, tellsItsTime, yearGoneBy } from '../../ingest/profile.ts';
import { blankPictures } from '../../parse/cell-pictures.ts';
import { looseSlideText } from '../../parse/office.ts';
import { formatSpec } from '../../parse/registry.ts';
import { type Listing, listedIn, numbersIn } from '../../people/listed.ts';
import { casesAround } from '../../records/around.ts';
import { rewordings } from '../../segment/reworded.ts';
import { figureForReader, isFigureText } from '../../segment/segmenter.ts';
import { tableFacts } from '../../tables/facts.ts';
import { columnsOfTally, isTallyText } from '../../tables/tally.ts';
import { CONCEPT_MAX_DOCUMENTS } from '../../tasks/schedule.ts';
import { localDay } from '../../util/day.ts';
import { yearsElsewhere } from '../../util/months.ts';
import { decimalComma } from '../../util/notation.ts';
import { normName } from '../../util/text.ts';
import { notOurs } from '../../util/tongue.ts';
import { listsWorks, unlessMost } from '../aside.ts';
import { overviewEvidence, pagePassage } from '../context.ts';
import { citedIds } from '../markup.ts';
import type { Memo } from '../memo.ts';
import { asideSegments, heldBlocks } from '../page-rule.ts';
import { OVERSIZED } from '../plan.ts';
import { untrustedNumbers } from '../trust.ts';
import { isTableRow } from './lines.ts';
import type { DocInfo, Ev, Topic } from './types.ts';

/** The name of the page about a document, or that its section pages begin with: its title, whether the document is shown or not. */
export const pageTitle = (d: Pick<DocInfo, 'title' | 'kept'> | undefined): string => d?.kept ?? d?.title ?? '';

/** What may be said of a document beside its passages: its title, number and date. Numbers a line takes from these were not made up. */
export const docFacts = (d: DocInfo): string[] => [d.title, d.issued ?? '', d.rule_no ?? ''].filter(Boolean);

/** A deck, by what its reading found, or for a version read before that was kept, by its format's family. */
const isDeck = (d: Pick<DocInfo, 'format' | 'unit'> | undefined): boolean =>
  d?.unit ? d.unit === 'slide' : formatSpec(d?.format ?? '')?.reads.pages === 'slides';

/**
 * A passage as the numbers on a page are looked up in it: its text, and the label it is shown
 * under, which is the document's own heading ("부칙 <제117호 2026.9.1.>", "제4조(당직 편성)").
 * Numbers the system adds to a label (the piece of a long clause, "(2/3)") are left out; so is
 * the label of a picture, whose caption is already the first line of its text.
 */
export const numberSource = (e: Pick<Ev, 'label' | 'text' | 'counted' | 'untrusted'>): string =>
  isFigureText(e.text) ? e.text : `${e.label.replace(/\s\(\d+\/\d+\)$/, '')}\n${e.text}${countedOf(e)}`;

/** Each passage with the way its source writes its numbers, where that is not the page's: a table alone does not say it. */
export function withNotation(ev: Ev[]): Ev[] {
  const whole = new Map<string, string>();
  for (const e of ev) whole.set(e.document_id, `${whole.get(e.document_id) ?? ''}${e.text}\n`);
  return ev.map((e) => (decimalComma(e.text, whole.get(e.document_id)) ? { ...e, comma: true } : e));
}

/** What the tables of a passage come to, where they were read reliably. */
const countedOf = (e: Pick<Ev, 'counted' | 'untrusted'>): string => (e.counted && !e.untrusted ? `\n${e.counted}` : '');

export async function docInfos(ids: string[]): Promise<Map<string, DocInfo>> {
  if (ids.length === 0) return new Map();
  const rows = await sql<DocInfo[]>`
    select d.id, d.title, d.audience_id, d.level, d.rule_no, d.issuer,
           coalesce(v.issued_date, v.effective_date)::text as issued, v.revision_kind, v.format, v.extraction->>'unit' as unit
    from documents d left join document_versions v on v.id = d.current_version_id
    where d.id = any(${ids})`;
  const kept = new Set(rows.flatMap((r) => (isKept(r.audience_id) ? [r.id] : [])));
  const profiles = await profilesOf(ids);
  const today = localDay();
  return new Map(
    rows.map((r) => {
      const read = profiles.get(r.id);
      const profile = read && profileLine(read, kept.has(r.id));
      // Not of a source that is not shown: "according to a reply of 2018" would tell what it is.
      const year = read && !kept.has(r.id) ? saidIn(read, today) : undefined;
      return [
        r.id,
        {
          ...r,
          ...(kept.has(r.id) ? { title: '', rule_no: null, issuer: null, kept: r.title } : {}),
          ...(profile ? { profile } : {}),
          ...(read?.languages?.value.length && !read.languages.value.some((l) => l.startsWith(config.contentLang))
            ? { foreign: true as const }
            : {}),
          ...(year ? { said_in: year } : {}),
          ...(read && !kept.has(r.id) && tellsItsTime(read) ? { tells_its_time: true as const } : {}),
        },
      ];
    }),
  );
}

/**
 * The passages with the year of the case each tells. A year's replies bound in one book have the day of the book: pages
 * told a reply of 2018 as one of 2020, when the book came out.
 */
export async function withCaseYears(ev: Ev[], docs: Map<string, DocInfo>): Promise<Ev[]> {
  const cases = await casesAround(ev.filter((e) => docs.get(e.document_id)?.tells_its_time).map((e) => e.id));
  if (!cases.size) return ev;
  const today = localDay();
  return ev.map((e) => {
    const c = cases.get(e.id);
    const said = c?.outcome_on ?? c?.raised_on;
    return said ? { ...e, said_in: yearGoneBy(said, today) ?? null } : e;
  });
}

/** The year a passage is from, where that is years ago: its case's own, or else its source's. */
export const yearOf = (e: Ev | undefined, docs: Map<string, DocInfo>): string | undefined =>
  e && (e.said_in === undefined ? docs.get(e.document_id)?.said_in : (e.said_in ?? undefined));

/** The year of the passages a sentence rests on, where all of them are from years ago; of more than one, the latest. */
export function yearOfSentence(
  ev: readonly Ev[],
  docs: Map<string, DocInfo>,
): (sentence: string) => string | undefined {
  const byId = new Map(ev.map((e) => [e.id, e]));
  return (sentence) => {
    const years = citedIds(sentence).map((id) => yearOf(byId.get(id), docs));
    return years.length && years.every((y) => y !== undefined) ? years.sort().at(-1) : undefined;
  };
}

export interface SegRow {
  id: string;
  document_id: string;
  kind: string;
  label: string;
  path: string[];
  text: string;
  tokens: number;
  material: boolean;
  ordinal: number;
  origin?: string;
}

/** Evidence of a topic that is part of the current version of its document; of these documents only, when given. */
async function topicEvidence(topicId: string, documentIds?: string[]): Promise<SegRow[]> {
  const rows = await sql<SegRow[]>`
    select s.id, s.document_id, s.kind, vs.label, vs.path, s.text, s.tokens, s.material, vs.ordinal, te.origin
    from topic_evidence te
    join segments s on s.id = te.segment_id
    join documents d on d.id = s.document_id
    join version_segments vs on vs.version_id = d.current_version_id and vs.segment_id = s.id
    where te.topic_id = ${topicId} ${documentIds ? sql`and te.document_id = any(${documentIds})` : sql``}
    order by s.document_id, vs.ordinal`;
  const seen = new Set<string>();
  return rows.filter((r) => {
    if (seen.has(r.id)) return false;
    seen.add(r.id);
    return true;
  });
}

/** The coverage group of a passage that stands for a page in its source's overview: the overview owes the page a mention. */
export const PAGE_GROUP = 'page:';

export const asEv = (r: SegRow, group?: string): Ev => ({
  id: r.id,
  document_id: r.document_id,
  label: r.label,
  path: r.path,
  // A picture in a table's cell is not for the writer (parse/cell-pictures.ts): it is put back when the page is read
  // (compile/table-pictures.ts). Blanked, the cell keeps its place and every offset a quote is found at.
  text: blankPictures(r.text),
  shown: figureForReader(blankPictures(r.text)),
  tokens: r.tokens,
  role: 'current',
  group,
  kind: r.kind,
  counted: tableFacts(r, words.parse.facts),
});

/**
 * Passages with what is known of the people they list (people/listed.ts). Whoever writes from one or checks a line against
 * it is told the same: a reviewer who saw the rows of a department's list and not that they come to 26 took every line
 * out that said so.
 */
export async function withListings(ev: Ev[]): Promise<{ ev: Ev[]; lists: Map<string, Listing> }> {
  const lists = await listedIn(ev.map((e) => e.id));
  // Of a list of a few, the table is told by what it comes to, but not which of its telephone numbers is the largest.
  const numbers = await numbersIn([
    ...new Set(ev.flatMap((e) => (e.counted && !lists.has(e.id) ? [e.document_id] : []))),
  ]);
  if (!lists.size && !numbers.size) return { ev, lists };
  const told = ev.map((e) => {
    const l = lists.get(e.id);
    if (!l)
      return e.counted && numbers.has(e.document_id)
        ? { ...e, counted: tableFacts(e, words.parse.facts, numbers.get(e.document_id)) }
        : e;
    // A tally goes through every column, and a page written from it did: so many schools, so many empty cells.
    const shown = isTallyText(e.text) ? columnsOfTally(e.text) : e.shown;
    return { ...e, shown, lists: l.people, units: l.units, counted: words.parse.listed(l) };
  });
  return { ev: told, lists };
}

/**
 * "Part 1" of a source without a second is what its passage is called where the source gives it no name: it names
 * nothing, and a writer told it made it the heading of the page. Pure.
 */
export const namesNothing = (label: string, all: readonly string[]): boolean =>
  label === words.segment.body(1) && !all.includes(words.segment.body(2));

/** Whether a passage is what a list of people comes to (tables/tally.ts): "Tally" is no name of the list. */
export const countsPeople = (e: Ev): boolean => !!e.lists && isTallyText(e.text);

/** The kinds of passage that are the text of a rule: a clause, an addendum, an annex. */
const RULE_KINDS = new Set(['article', 'addendum', 'appendix']);

/**
 * Whether a passage is to be written out rather than shown whole (editorial rule 4): it is not a picture, not the
 * text of a rule, and not mostly a table. A writer told to carry everything a passage says may show a long passage
 * word for word instead of writing it: on 64 Korean sources, 322 passages of explanation (175,000 tokens) stood on
 * topic pages so, a third of all they carried. Showing the wording is right for a clause, a definition or a table,
 * and is no way to carry an explanation. Pure.
 */
export function writtenOut(e: { kind?: string; text: string }): boolean {
  if (e.kind === 'figure' || isFigureText(e.text)) return false;
  // What a register comes to is there to be told: shown whole, it is a sheet of figures nobody asked for.
  if (isTallyText(e.text)) return true;
  if (e.kind && RULE_KINDS.has(e.kind)) return false;
  return !mostlyTable(e.text);
}

/** Whether a passage is a table more than it is anything else. */
export function mostlyTable(text: string): boolean {
  const lines = text.split('\n').filter((l) => l.trim());
  return lines.length > 0 && lines.filter((l) => isTableRow(l)).length / lines.length >= 0.5;
}

/**
 * Passages by id, as the writer and the verifier read them, with their documents: for another
 * agent's review of a proposal (review/task.ts), which checks and fixes lines with the same
 * verifier. A passage is read in the edition of its document where it stands now, else in the last it stood in, and
 * is then said to be of that edition: a source is introduced as it now stands, and a clause amended since would read
 * as the one in force.
 */
export async function passagesAsEvidence(ids: string[]): Promise<{ ev: Ev[]; docs: Map<string, DocInfo> }> {
  if (ids.length === 0) return { ev: [], docs: new Map() };
  const rows = await sql<Array<SegRow & { former: boolean; rule_no: string | null; issued: string | null }>>`
    select distinct on (s.id) s.id, s.document_id, s.kind, coalesce(vs.label, '') as label, coalesce(vs.path, '{}') as path, s.text, s.tokens, s.material, coalesce(vs.ordinal, 0) as ordinal,
           coalesce(v.version_seq < cv.version_seq, false) as former, v.meta->'header'->>'rule_no' as rule_no, coalesce(v.issued_date, v.effective_date)::text as issued
    from segments s join documents d on d.id = s.document_id
    left join document_versions cv on cv.id = d.current_version_id
    left join version_segments vs on vs.segment_id = s.id
    left join document_versions v on v.id = vs.version_id
    where s.id = any(${ids})
    order by s.id, (vs.version_id = d.current_version_id) desc nulls last, v.version_seq desc nulls last, vs.ordinal`;
  const docs = await docInfos([...new Set(rows.map((r) => r.document_id))]);
  const byId = new Map(
    rows.map((r) => {
      // Of a source that is not shown, the date alone: its number is a name of it.
      const edition = [docs.get(r.document_id)?.kept ? null : r.rule_no, r.issued].filter(Boolean).join(', ');
      return [r.id, { ...asEv(r), ...(r.former ? { former: edition } : {}) }];
    }),
  );
  const { ev } = await withListings(ids.flatMap((id) => byId.get(id) ?? []));
  return { ev: await withCaseYears(ev, docs), docs };
}

/**
 * A section's own passages, each owed coverage, and the passages they rely on elsewhere in the
 * document (origin 'context'), which are not.
 */
export async function sectionEvidence(topic: Topic): Promise<Ev[]> {
  return (await topicEvidence(topic.id)).map((r) =>
    r.origin === 'context' ? { ...asEv(r), context: true } : asEv(r, r.material ? r.id : undefined),
  );
}

/** What one document has to say about a concept, without its text. */
export interface ConceptDocument {
  document_id: string;
  /** Passages the planner chose for the concept when it read the document: where it is defined or governed. */
  planned: number;
  /** All its passages on the concept, those a name search found included. */
  passages: number;
}

/** The documents that speak of a concept in their current edition. Counts only: a concept ten thousand documents mention is not loaded to be weighed. */
export async function conceptDocuments(topicId: string): Promise<ConceptDocument[]> {
  return sql<ConceptDocument[]>`
    select s.document_id, count(distinct s.id) filter (where te.origin <> 'retrieval')::int as planned, count(distinct s.id)::int as passages
    from topic_evidence te
    join segments s on s.id = te.segment_id
    join documents d on d.id = s.document_id
    join version_segments vs on vs.version_id = d.current_version_id and vs.segment_id = s.id
    where te.topic_id = ${topicId} and s.material
    group by s.document_id`;
}

/**
 * The documents a concept's page is written from, when more speak of it than a page can
 * draw on: those where the planner found the concept defined before those that only mention
 * it, the ones with more to say first. The id settles the rest, so the same documents are
 * chosen on every pass and a page whose sources did not change is not written again.
 */
export function chooseConceptDocuments(documents: ConceptDocument[], max = CONCEPT_MAX_DOCUMENTS): string[] {
  return [...documents]
    .sort((a, b) => b.planned - a.planned || b.passages - a.passages || (a.document_id < b.document_id ? -1 : 1))
    .slice(0, max)
    .map((d) => d.document_id)
    .sort();
}

/**
 * A concept draws on several documents; each gets a fair share of the budget. `speaking` is
 * how many documents speak of the concept in all: the share is what it would be with that
 * many, down to the share at `CONCEPT_MAX_DOCUMENTS`, the most a page is written from.
 */
export async function conceptEvidence(topic: Topic, documentIds: string[], speaking: number): Promise<Ev[]> {
  const rows = await topicEvidence(topic.id, documentIds);
  const byDoc = new Map<string, SegRow[]>();
  for (const r of rows) {
    if (!r.material) continue;
    const list = byDoc.get(r.document_id) ?? [];
    list.push(r);
    byDoc.set(r.document_id, list);
  }
  const share = Math.max(
    1500,
    Math.floor(config.compile.conceptEvidenceTokens / Math.max(1, Math.min(speaking, CONCEPT_MAX_DOCUMENTS))),
  );
  const out: Ev[] = [];
  for (const [documentId, list] of byDoc) {
    // What the planner chose comes before what a name search found.
    const ranked = [...list].sort(
      (a, b) => Number(a.origin === 'retrieval') - Number(b.origin === 'retrieval') || a.ordinal - b.ordinal,
    );
    let used = 0;
    const kept: SegRow[] = [];
    for (const r of ranked) {
      if (kept.length && used + r.tokens > share) continue;
      kept.push(r);
      used += r.tokens;
    }
    kept.sort((a, b) => a.ordinal - b.ordinal);
    // Each document must be cited at least once, or it should not have been shown.
    for (const r of kept) out.push(asEv(r, `doc:${documentId}`));
  }
  return out;
}

/**
 * The passages an overview is written from: those the document's memo names for what the document
 * is, covers and concludes, and a passage of each of its parts (compile/context.ts). `parts` is
 * how many passages the document has in all, so that the writer knows what it was not shown (a deck
 * of forty slides is not "two slides"); `read` is whether a memo chose them.
 */
export async function docEvidence(
  topic: Topic,
  memo: Memo | undefined,
): Promise<{
  ev: Ev[];
  parts: number;
  read: boolean;
  blocks: Array<{ title: string; labels: string[] }>;
  loose: string[];
  full: boolean;
  /** Whether no other page is written from the document and the plan told no parts of it apart. */
  whole: boolean;
  pages: Array<{ title: string; labels: string[] }>;
}> {
  const rows = await sql<SegRow[]>`
    select s.id, s.document_id, s.kind, vs.label, vs.path, s.text, s.tokens, s.material, vs.ordinal
    from documents d join version_segments vs on vs.version_id = d.current_version_id
    join segments s on s.id = vs.segment_id
    where d.id = ${topic.document_id} and s.kind <> 'rows' order by vs.ordinal`;
  // What the planner left to the overview has no page of its own (plan.ts): the overview reads it first.
  const held = (
    await sql<
      { segment_id: string }[]
    >`select segment_id from topic_evidence where topic_id = ${topic.id} and origin <> 'context'`
  ).map((r) => r.segment_id);
  // The pages written from the document, in its order, each with the passage that stands for it (context.ts).
  const byId = new Map(rows.map((r) => [r.id, r]));
  const unsure = await untrustedNumbers(rows.filter((r) => r.material).map((r) => r.id));
  const written = (
    await sql<{ id: string; name: string; segments: string[] }[]>`
      select t.id, t.name, array_agg(te.segment_id order by vs.ordinal) as segments
      from topics t join documents d on d.id = t.document_id
      join topic_evidence te on te.topic_id = t.id and te.origin <> 'context'
      join version_segments vs on vs.version_id = d.current_version_id and vs.segment_id = te.segment_id
      where t.kind = 'section' and t.status = 'active' and t.document_id = ${topic.document_id}
      group by t.id, t.name order by min(vs.ordinal), t.id`
  ).flatMap((p) => {
    const passage = pagePassage(
      p.segments.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])),
      unsure,
    );
    return passage ? [{ id: p.id, name: p.name, passage }] : [];
  });
  const chosen = new Set(
    overviewEvidence(
      rows,
      memo,
      config.compile.articleEvidenceTokens,
      held,
      written.map((p) => p.passage),
    ),
  );
  // The works it cites are told of on no page (aside.ts).
  const works = unlessMost(new Set(rows.filter((r) => listsWorks(r.text)).map((r) => r.id)), rows);
  const ev = rows.filter((r) => chosen.has(r.id) && !works.has(r.id));
  // The blocks the planner left to the overview (page-rule.ts), each to be a part of it under its own title.
  const every = rows.map((r) => r.label);
  const label = new Map(ev.map((r) => [r.id, namesNothing(r.label, every) ? '' : r.label]));
  const blocks = (
    await heldBlocks(
      topic.document_id ?? '',
      ev.map((r) => r.id),
    )
  ).map((b) => ({
    title: b.title,
    segments: b.segments,
    labels: [...new Set(b.segments.map((id) => label.get(id) ?? ''))].filter(Boolean),
  }));
  // What the overview holds is on no other page, so it owes every line of it, as a section owes its own (findGaps):
  // all but what is about the document itself, which is owed a mention at most.
  const aside = new Set([
    ...(memo?.aside ?? []).flatMap((i) => i.segments),
    ...(await asideSegments(topic.document_id ?? '')),
  ]);
  const holds = held.filter((id) => chosen.has(id) && byId.get(id)?.material && !aside.has(id));
  // An overview planned under an earlier rule may hold far more than one page carries. Asked to carry all of it,
  // it would run to several pages; it is written as before, from those passages, until the document is planned
  // again (replan.ts), which the coverage duty sees to.
  const full =
    holds.reduce((n, id) => n + (byId.get(id)?.tokens ?? 0), 0) <= config.compile.pageCarryTokens * OVERSIZED;
  const owed = new Set(full ? holds : []);
  // Held passages the planner put in no block have no name of their own: the writer is told of them all the same.
  const inBlock = new Set(blocks.flatMap((b) => b.segments));
  const loose = [
    ...new Set(ev.filter((r) => owed.has(r.id) && !inBlock.has(r.id)).map((r) => label.get(r.id) ?? '')),
  ].filter(Boolean);
  // The overview owes each page a mention, resting on that page's passage (a coverage group of its own).
  const shownPages = written.filter((p) => chosen.has(p.passage));
  const groupOf = new Map(shownPages.map((p) => [p.passage, `${PAGE_GROUP}${p.id}`]));
  return {
    ev: ev.map((r) => asEv(r, groupOf.get(r.id) ?? (owed.has(r.id) ? r.id : undefined))),
    parts: rows.filter((r) => r.material).length,
    read: !!memo,
    blocks: blocks.map((b) => ({ title: b.title, labels: b.labels })),
    loose,
    full,
    whole: full && owed.size > 0 && written.length === 0 && blocks.length <= 1,
    pages: shownPages.map((p) => ({ title: p.name, labels: [label.get(p.passage) ?? ''].filter(Boolean) })),
  };
}

/** Lines of `a` that do not occur in `b`, compared without spacing and punctuation. */
export function linesOnlyIn(a: string, b: string): string[] {
  const other = new Set(b.split('\n').map(normName));
  return a.split('\n').filter((l) => l.trim() && !other.has(normName(l)));
}

/** Places of one clause a writer is told word for word: past these, the clause was reworked throughout and its two texts say it better. */
const PLACES_TOLD = 16;

/** What an amendment took out of a clause and put in, word for word, as the writer is told it; nothing for a clause written anew. */
export function wordsChanged(before: string, after: string): string[] {
  const places = rewordings(before, after) ?? [];
  return places.length > PLACES_TOLD ? [] : places.map((w) => prompts.evidence.reworded(w.out, w.in));
}

/** Old and new text of every clause a revision touched. */
export async function changesEvidence(topic: Topic): Promise<{ ev: Ev[]; omitted: number; prevLabel: string }> {
  const [ver] = await sql<
    { id: string; version_seq: number }[]
  >`select id, version_seq from document_versions where id = ${topic.version_id}`;
  if (!ver) return { ev: [], omitted: 0, prevLabel: '' };
  const [prev] = await sql<{ id: string; issued: string | null; rule_no: string | null }[]>`
    select id, coalesce(issued_date, effective_date)::text as issued, meta->'header'->>'rule_no' as rule_no
    from document_versions where document_id = ${topic.document_id} and status = 'linked' and version_seq < ${ver.version_seq}
    order by version_seq desc limit 1`;
  if (!prev) return { ev: [], omitted: 0, prevLabel: '' };
  const changed = await sql<(SegRow & { change: string; similarity: number | null; prev_segment_id: string | null })[]>`
    select s.id, s.document_id, s.kind, vs.label, vs.path, s.text, s.tokens, s.material, vs.ordinal, vs.change, vs.similarity, vs.prev_segment_id
    from version_segments vs join segments s on s.id = vs.segment_id
    where vs.version_id = ${ver.id} and vs.change in ('modified', 'added') and s.kind <> 'rows' order by vs.ordinal`;
  const oldRows = await sql<SegRow[]>`
    select distinct on (s.id) s.id, s.document_id, s.kind, vs.label, vs.path, s.text, s.tokens, s.material, vs.ordinal
    from version_segments vs join segments s on s.id = vs.segment_id
    where vs.version_id = ${prev.id} and s.kind <> 'rows'
      and (s.id = any(${changed.map((c) => c.prev_segment_id).filter((x): x is string => !!x)})
           or s.id in (select segment_id from version_removed where version_id = ${ver.id}))
    order by s.id, vs.ordinal`;
  const oldById = new Map(oldRows.map((r) => [r.id, r]));
  const used = new Set<string>();
  const pairs: Ev[][] = [];
  for (const c of changed) {
    const group = `chg:${c.id}`;
    const old = c.change === 'modified' && c.prev_segment_id ? oldById.get(c.prev_segment_id) : undefined;
    if (old) {
      used.add(old.id);
      const o: Ev = { ...asEv(old, group), role: 'old', change: 'modified' };
      const n: Ev = { ...asEv(c, group), role: 'new', change: 'modified' };
      // Word for word, what the amendment took out and put in: the writer says what changed from this, not from reading two long clauses against each other.
      const differs = wordsChanged(old.text, c.text);
      if (differs.length) n.differs = differs;
      // A long clause with a small amendment: show the lines that differ.
      if (old.tokens + c.tokens > 1200 && (c.similarity ?? 0) >= 0.5) {
        const was = linesOnlyIn(old.text, c.text);
        const now = linesOnlyIn(c.text, old.text);
        if (was.length + now.length > 0) {
          o.shown = prompts.evidence.onlyChanged(was);
          n.shown = prompts.evidence.onlyChanged(now);
        }
      }
      pairs.push([o, n]);
    } else {
      pairs.push([{ ...asEv(c, group), role: 'new', change: 'added' }]);
    }
  }
  for (const r of oldRows.sort((a, b) => a.ordinal - b.ordinal)) {
    if (!used.has(r.id)) pairs.push([{ ...asEv(r, `chg:${r.id}`), role: 'old', change: 'removed' }]);
  }
  // A full rewrite of a regulation does not fit one article: the article describes
  // what fits, the rest is listed by rule below and shown in the comparison view.
  let budget = Math.floor(config.compile.conceptEvidenceTokens * 1.5);
  const ev: Ev[] = [];
  let omitted = 0;
  for (const pair of pairs) {
    for (const e of pair) if (e.shown.length > 2400) e.shown = `${e.shown.slice(0, 2400)}\n${prompts.evidence.cut}`;
    const cost = pair.reduce((n, e) => n + Math.ceil((e.shown.length + (e.differs?.join('').length ?? 0)) / 1.6), 0);
    if (budget - cost < 0 && ev.length) {
      omitted++;
      continue;
    }
    budget -= cost;
    ev.push(...pair);
  }
  return { ev, omitted, prevLabel: [prev.issued, prev.rule_no].filter(Boolean).join(' ') };
}

export function renderEvidence(ev: Ev[], docs: Map<string, DocInfo>): string {
  const { before, beforeRemoved, after, afterAdded, loose: looseNote } = prompts.evidence;
  const out: string[] = [];
  const labels = new Map<string, string[]>();
  for (const e of ev) labels.set(e.document_id, [...(labels.get(e.document_id) ?? []), e.label]);
  const nameless = (e: Ev) => countsPeople(e) || namesNothing(e.label, labels.get(e.document_id)!);
  let last = '';
  ev.forEach((e, i) => {
    if (e.document_id !== last) {
      const d = docs.get(e.document_id);
      const info = [d?.issuer, d?.rule_no, d?.issued ? `${d.issued} ${d.revision_kind ?? ''}`.trim() : '']
        .filter(Boolean)
        .join(', ');
      out.push(prompts.evidence.document(d?.kept ? '' : (d?.title ?? ''), info, d?.profile ?? '', !!d?.kept));
      last = e.document_id;
    }
    const clause = e.restates ? ev.findIndex((x) => x.id === e.restates!.clause) + 1 : 0;
    const tag =
      e.role === 'old'
        ? ` ${e.change === 'removed' ? beforeRemoved : before}`
        : e.role === 'new'
          ? ` ${e.change === 'added' ? afterAdded : after}`
          : e.context
            ? ` ${prompts.evidence.elsewhere}`
            : e.former !== undefined
              ? ` ${prompts.evidence.former(e.former)}`
              : e.linked
                ? ` ${prompts.evidence.linking(e.linked.way, e.linked.said)}`
                : e.corrects
                  ? ` ${prompts.evidence.correcting(e.corrects)}`
                  : e.restates && clause > 0
                    ? ` ${prompts.evidence.restating(e.restates.name, e.restates.date, `S${clause}`)}`
                    : '';
    const where = e.path.length ? ` — ${e.path.join(' > ')}` : '';
    // A laid-out slide that nobody could look at: its lines are a heap, and the writer must not read an order into them.
    const loose = isDeck(docs.get(e.document_id)) && !isFigureText(e.text) && looseSlideText(e.text);
    const year = yearOf(e, docs);
    const years = yearsElsewhere(e.shown);
    const notes = [
      year ? prompts.evidence.saidIn(year) : '',
      years.length ? prompts.evidence.years(years) : '',
      loose ? looseNote : '',
      e.untrusted ? prompts.evidence.untrusted : '',
      e.heard ? prompts.evidence.heard : '',
    ]
      .filter(Boolean)
      .map((n) => `${n}\n`)
      .join('');
    out.push(
      `[S${i + 1}]${tag}${nameless(e) ? '' : ` ${e.label}`}${where}\n${notes}${e.shown}${countedOf(e)}${e.differs?.length ? `\n${prompts.evidence.differs(e.differs)}` : ''}`,
    );
  });
  // How a source that is not shown is written from: said with the sources, so that whoever checks the page reads it too.
  const unnamed = ev.flatMap((e, i) => (docs.get(e.document_id)?.kept ? [`S${i + 1}`] : []));
  if (unnamed.length) out.push(prompts.evidence.kept(unnamed.join(', ')));
  const past = ev.flatMap((e, i) => {
    const year = yearOf(e, docs);
    return year ? [{ mark: `S${i + 1}`, year }] : [];
  });
  if (past.length) out.push(prompts.evidence.past(past));
  const foreign = ev.flatMap((e, i) => (docs.get(e.document_id)?.foreign || notOurs(e.shown) ? [`S${i + 1}`] : []));
  if (foreign.length) out.push(prompts.evidence.foreign(foreign.join(', ')));
  return out.join('\n\n');
}
