/**
 * Coverage: how much of each document the published pages carry, measured again as the wiki changes
 * and repaired where it is low.
 *
 * A wiki is worth what it holds of its sources. How many pages a document made says nothing of that: a
 * document of thirty pages with one overview has a tenth of itself on a page. So what is measured is the
 * document, by the measure the writing step holds each page to (write/carried.ts, linesCarried):
 *
 *   cited     of its passages with something to say, those a published page cites or shows whole;
 *   lines     of their lines (a paragraph, an item, a table row), those the lines citing them carry;
 *   rows      of those lines, the rows of tables;
 *   figures   of their figures a reader acts on (an amount, a period, a rate), those the citing lines state.
 *
 * Messages people wrote one another (parse/chat.ts) are owed what they came to: each of their passages is one line,
 * carried where a page cites it. What is about the document itself (its cover, notices, contacts: the memo's `aside` and the plan's) is
 * owed a mention at most and is counted apart.
 *
 * The measure is kept for every document (document_coverage) and is never a run that is over. Whatever
 * changes what is carried marks the document stale: a page citing it published, replaced or withdrawn, a
 * new edition (both by triggers, so that no way of publishing is missed), a plan made or taken back. The
 * patrol measures what is stale, a bounded number per round and without a model, keeps the wiki's total
 * for the day (coverage_history), and then repairs: the documents carried least and under the target are
 * taken in that order, a few per round, in quiet time and while the day's budget is open to upkeep.
 *
 *   - Passages no page holds are placed (the plan is queued).
 *   - An overview that holds more than one page carries can only summarise it: the document is planned
 *     again (replan.ts).
 *   - Otherwise the pages that owe the passages carried least are written again; a rewrite is published
 *     only if it carries more than the page it replaces (write/task.ts).
 *
 * A repair is recorded with the state it was made for (the edition, the rule for pages, the writers'
 * instructions and model). The same state is repaired COVER_TRIES times at most, so a document that will
 * not come out better is left for a person and not written again every round. Reaching the target ends
 * nothing: the measure goes on being taken, and a document that falls under it later is repaired then.
 */
import { config } from '../config.ts';
import { sql } from '../db.ts';
import { writerModel } from '../llm/client.ts';
import { currentPause } from '../pause.ts';
import { listedIn, withoutListed } from '../people/listed.ts';
import { getSetting } from '../settings.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND, budgetState, collectionOf, enqueueWrite } from '../tasks/schedule.ts';
import { log } from '../util/log.ts';
import { ASIDE_VERSION } from './aside.ts';
import { confirmedAside } from './memo.ts';
import { ASIDE_CONFIRMED_SINCE, PAGE_RULE_VERSION } from './page-rule.ts';
import { overviewHold } from './plan.ts';
import { KIND_VERSION, PROMPT_VERSION } from './prompts.ts';
import { oversizedPages, replan } from './replan.ts';
import { messagesOnly } from './trust.ts';
import { citedLines, linesCarried } from './write/carried.ts';

export interface Counts {
  /** Passages with something to say, without those about the document itself. */
  passages: number;
  cited: number;
  lines: number;
  carried: number;
  rows: number;
  rowsCarried: number;
  figures: number;
  figuresCarried: number;
  /** Of the lines carried, those a page carries only by showing its passage whole: the writer did not say them. */
  shown: number;
  /** Passages about the document itself: not counted above. */
  aside: number;
}

export const COUNT_FIELDS = [
  'passages',
  'cited',
  'lines',
  'carried',
  'rows',
  'rowsCarried',
  'figures',
  'figuresCarried',
  'shown',
  'aside',
] as const;
const NONE: Counts = {
  passages: 0,
  cited: 0,
  lines: 0,
  carried: 0,
  rows: 0,
  rowsCarried: 0,
  figures: 0,
  figuresCarried: 0,
  shown: 0,
  aside: 0,
};

/** One passage as it was found carried. */
export interface PassageCarried {
  id: string;
  lines: number;
  carried: number;
}

/** The counts of several documents together. Pure. */
export function together(docs: Counts[]): Counts {
  const out = { ...NONE };
  for (const d of docs) for (const f of COUNT_FIELDS) out[f] += d[f];
  return out;
}

/**
 * One document's coverage. `passages` are those of its current edition with something to say; `citing` gives,
 * for a passage, the text of every published line that cites it, and `shown` says a page shows it whole. Pure.
 */
export function coverageOf(
  passages: Array<{ id: string; text: string; aside: boolean; talk?: boolean }>,
  citing: (id: string) => string | undefined,
  shown: (id: string) => boolean,
): Counts & { each: PassageCarried[] } {
  const out = { ...NONE };
  const each: PassageCarried[] = [];
  for (const p of passages) {
    if (p.aside) {
      out.aside++;
      continue;
    }
    out.passages++;
    const said = citing(p.id);
    const whole = shown(p.id);
    if (said !== undefined || whole) out.cited++;
    // Messages people wrote one another are owed what they came to, as one thing said.
    if (p.talk) {
      const carried = said !== undefined || whole ? 1 : 0;
      out.lines++;
      out.carried += carried;
      each.push({ id: p.id, lines: 1, carried });
      continue;
    }
    // A passage shown whole is carried word for word.
    const c = linesCarried(p.text, whole ? p.text : (said ?? ''));
    out.lines += c.lines;
    out.carried += c.carried;
    out.rows += c.rows;
    out.rowsCarried += c.rowsCarried;
    out.figures += c.figures;
    out.figuresCarried += c.figuresCarried;
    if (whole) out.shown += c.carried;
    each.push({ id: p.id, lines: c.lines, carried: c.carried });
  }
  return { ...out, each };
}

/** The share of a document's lines its pages must carry for the patrol to leave it alone. */
export const coverageTarget = (): number => Math.min(1, Math.max(0, config.coverage.target));

/** Documents the patrol repairs per round: what an administrator set, or the configured number. 0 pauses the repairs; the measuring goes on. */
export const COVER_KEY = 'patrol.coverPerRound';
export const COVER_MAX = 50;
export async function coverPerRound(): Promise<number> {
  const n = Number((await getSetting<number | null>(COVER_KEY, null)) ?? config.coverage.perRound);
  return Number.isFinite(n) ? Math.min(COVER_MAX, Math.max(0, Math.floor(n))) : 0;
}

/** Documents measured per round: no model is asked, and one takes a few milliseconds. */
export const MEASURE_PER_ROUND = 500;
/** Repairs of one document in one state (edition, rule, instructions, model): the first may be a new plan, the second the pages it left short. */
export const COVER_TRIES = 2;
/** Pages of one document written again in one repair: those that leave out most. */
export const COVER_PAGES = 3;
/** The passages carried least that are kept with a document's measure, for whoever looks into it. */
const LEAST_KEPT = 8;
/** Documents read from the database at a time. */
const BATCH = 100;

/** The state a document is repaired in, but for its edition: the rule for pages, the writers' instructions and their model. */
export const basisRest = (): string =>
  `|${PAGE_RULE_VERSION}|${PROMPT_VERSION}|${JSON.stringify(KIND_VERSION)}|${writerModel()}`;

/** The state a document is repaired in: a repair is not made twice for the same. */
export const basisOf = (versionId: string | null): string => `${versionId ?? ''}${basisRest()}`;

interface Passage {
  document_id: string;
  id: string;
  label: string;
  text: string;
  tokens: number;
  aside: boolean;
  talk: boolean;
}

export interface Measured extends Counts {
  document_id: string;
  version_id: string | null;
  heldTokens: number;
  sectionPages: number;
  /** Section pages planned from more than one page carries. */
  oversized: number;
  /** The document's marks when the measure began (migrations/042_coverage.sql): a later one leaves it stale. */
  marks: number;
  each: Array<PassageCarried & { label: string }>;
}

/** Measure these documents as they stand, without keeping anything. */
export async function measure(documentIds: string[]): Promise<Measured[]> {
  const ids = [...new Set(documentIds)];
  if (ids.length === 0) return [];
  // First of all, the marks: whatever changes after this is measured again.
  const docs = await sql<{ id: string; version_id: string | null; pages: number; marks: number }[]>`
    select d.id, d.current_version_id as version_id, coalesce(c.marks, 0)::bigint as marks,
           (select count(*) from topics t where t.kind = 'section' and t.status = 'active' and t.document_id = d.id)::int as pages
    from documents d left join document_coverage c on c.document_id = d.id where d.id = any(${ids})`;
  const oversized = await oversizedPages(ids);
  const rows = await sql<Omit<Passage, 'aside' | 'talk'>[]>`
    select d.id as document_id, s.id, vs.label, s.text, s.tokens
    from documents d join version_segments vs on vs.version_id = d.current_version_id join segments s on s.id = vs.segment_id
    where d.id = any(${ids}) and s.material order by d.id, vs.ordinal`;
  // About the document itself: what its memo marked and a second reading confirmed (aside.ts), and what its plan judged so on confirmed passages.
  const aside = new Set<string>();
  for (const set of (await confirmedAside(ids)).values()) for (const id of set) aside.add(id);
  for (const p of await sql<{ segments: string[] }[]>`
    select segments from (
      select distinct on (document_id, lower(title)) document_id, segments, why, rule from plan_decisions
      where document_id = any(${ids}) order by document_id, lower(title), created_at desc
    ) latest where why = 'aside' and rule >= ${ASIDE_CONFIRMED_SINCE}
      -- A memo confirmed under the current instructions says so itself (page-rule.ts, asideSegments).
      and not exists (select 1 from documents d join document_memos m on m.version_id = d.current_version_id
                      where d.id = latest.document_id and m.status = 'done' and m.stats->>'aside_checked' = ${ASIDE_VERSION})`)
    for (const id of p.segments) aside.add(id);
  // Whoever a list of people names is looked up: a page owes nothing of their lines (people/listed.ts).
  const lists = await listedIn(rows.map((r) => r.id));
  const talk = await messagesOnly(rows.map((r) => r.id));
  const passages: Passage[] = rows.map((r) => ({
    ...r,
    text: withoutListed(r.text, lists.get(r.id)?.people),
    aside: aside.has(r.id),
    talk: talk.has(r.id),
  }));
  const current = new Set(passages.map((p) => p.id));

  // Every line readers are shown that cites a passage of these documents (a page published, or published while its
  // checks are open), by the passage as it stands now: a page may still cite an earlier reading of it (passage_now).
  const pages = await sql<{ summary: string; body: string }[]>`
    select r.summary, r.body from revisions r
    where r.id in (
      select c.revision_id from citations c join segments s on s.id = c.segment_id join articles a on a.current_revision_id = c.revision_id
      where s.document_id = any(${ids}) and a.status in ('published', 'needs_review'))`;
  const cite = /\[@([a-z0-9_]+)\]|\{\{원문:([a-z0-9_]+)\}\}/g;
  const earlier = new Set<string>();
  for (const p of pages)
    for (const m of `${p.summary}\n${p.body}`.matchAll(cite))
      if (!current.has((m[1] ?? m[2])!)) earlier.add((m[1] ?? m[2])!);
  const now = new Map(
    (earlier.size
      ? await sql<
          { id: string; now: string }[]
        >`select id, passage_now(id) as now from unnest(${[...earlier]}::text[]) as t(id)`
      : []
    ).map((r) => [r.id, r.now]),
  );
  const said = new Map<string, string[]>();
  const whole = new Set<string>();
  for (const p of pages) {
    const standing = (id: string) => now.get(id) ?? id;
    const text = `${p.summary}\n${p.body}`;
    for (const m of text.matchAll(cite)) if (m[2] && current.has(standing(m[2]))) whole.add(standing(m[2]));
    for (const { line, ids } of citedLines(text))
      for (const id of new Set(ids.map(standing))) if (current.has(id)) said.set(id, [...(said.get(id) ?? []), line]);
  }
  const held = new Map<string, number>();
  for (const r of await sql<{ document_id: string; segment_id: string; tokens: number }[]>`
    select t.document_id, te.segment_id, s.tokens from topics t join topic_evidence te on te.topic_id = t.id and te.origin <> 'context'
    join segments s on s.id = te.segment_id
    where t.kind = 'doc' and t.status = 'active' and t.document_id = any(${ids}) and s.material`) {
    if (current.has(r.segment_id) && !aside.has(r.segment_id))
      held.set(r.document_id, (held.get(r.document_id) ?? 0) + r.tokens);
  }
  return docs.map((d) => {
    const own = passages.filter((p) => p.document_id === d.id);
    const label = new Map(own.map((p) => [p.id, p.label]));
    const c = coverageOf(
      own,
      (id) => said.get(id)?.join('\n'),
      (id) => whole.has(id),
    );
    return {
      document_id: d.id,
      version_id: d.version_id,
      heldTokens: held.get(d.id) ?? 0,
      sectionPages: d.pages,
      oversized: oversized.get(d.id) ?? 0,
      marks: Number(d.marks),
      ...c,
      each: c.each.map((e) => ({ ...e, label: label.get(e.id) ?? '' })),
    };
  });
}

/** Measure these documents and keep the measure. */
export async function measureDocuments(documentIds: string[]): Promise<Measured[]> {
  const out: Measured[] = [];
  for (let i = 0; i < documentIds.length; i += BATCH) {
    const measured = await measure(documentIds.slice(i, i + BATCH));
    for (const m of measured) {
      const least = [...m.each]
        .filter((e) => e.carried < e.lines)
        .sort((a, b) => b.lines - b.carried - (a.lines - a.carried))
        .slice(0, LEAST_KEPT);
      // Stale still if it was marked since the measure began: what changed then may not be in it.
      await sql`
        insert into document_coverage (document_id, version_id, passages, cited, lines, carried, table_rows, table_rows_carried, figures, figures_carried, shown_lines, aside,
                                       held_tokens, section_pages, oversized_pages, least, stale, measured_at)
        values (${m.document_id}, ${m.version_id}, ${m.passages}, ${m.cited}, ${m.lines}, ${m.carried}, ${m.rows}, ${m.rowsCarried}, ${m.figures}, ${m.figuresCarried}, ${m.shown}, ${m.aside},
                ${m.heldTokens}, ${m.sectionPages}, ${m.oversized}, ${sql.json(least as never)}, false, now())
        on conflict (document_id) do update set version_id = excluded.version_id, passages = excluded.passages, cited = excluded.cited, lines = excluded.lines, carried = excluded.carried,
          table_rows = excluded.table_rows, table_rows_carried = excluded.table_rows_carried, figures = excluded.figures, figures_carried = excluded.figures_carried,
          shown_lines = excluded.shown_lines, aside = excluded.aside, held_tokens = excluded.held_tokens, section_pages = excluded.section_pages,
          oversized_pages = excluded.oversized_pages, least = excluded.least, stale = document_coverage.marks <> ${m.marks}, measured_at = now()`;
    }
    out.push(...measured);
  }
  return out;
}

/** Measure the documents whose measure is out of date or was never taken, `limit` at most. Returns how many. */
export async function measureStale(limit = MEASURE_PER_ROUND): Promise<number> {
  const ids = (
    await sql<{ id: string }[]>`
      select d.id from documents d left join document_coverage c on c.document_id = d.id
      where d.current_version_id is not null and (c.document_id is null or c.stale)
      order by c.measured_at nulls first, d.id limit ${limit}`
  ).map((r) => r.id);
  await measureDocuments(ids);
  return ids.length;
}

export interface Totals extends Counts {
  documents: number;
}

const TOTALS = sql`
  count(*)::int as documents, coalesce(sum(c.passages), 0)::int as passages, coalesce(sum(c.cited), 0)::int as cited, coalesce(sum(c.lines), 0)::int as lines,
  coalesce(sum(c.carried), 0)::int as carried, coalesce(sum(c.table_rows), 0)::int as rows, coalesce(sum(c.table_rows_carried), 0)::int as "rowsCarried",
  coalesce(sum(c.figures), 0)::int as figures, coalesce(sum(c.figures_carried), 0)::int as "figuresCarried", coalesce(sum(c.shown_lines), 0)::int as shown,
  coalesce(sum(c.aside), 0)::int as aside`;

/** The wiki's coverage as last measured: all of it, and by collection. `stale` counts the documents waiting to be measured again. */
export async function coverageTotals(): Promise<{
  all: Totals;
  collections: Array<Totals & { name: string }>;
  stale: number;
  under: number;
  replan: number;
}> {
  const [all] = await sql<Totals[]>`select ${TOTALS} from document_coverage c where c.measured_at is not null`;
  const collections = await sql<Array<Totals & { name: string }>>`
    select coalesce(k.name, '') as name, ${TOTALS}
    from document_coverage c join documents d on d.id = c.document_id left join collections k on k.id = d.collection_id
    where c.measured_at is not null group by 1 order by 1`;
  const [{ stale, under, replan: toReplan } = { stale: 0, under: 0, replan: 0 }] = await sql<
    { stale: number; under: number; replan: number }[]
  >`
    select (select count(*) from documents d left join document_coverage c on c.document_id = d.id where d.current_version_id is not null and (c.document_id is null or c.stale))::int as stale,
           (select count(*) from document_coverage c where c.lines > 0 and c.carried::float8 / c.lines < ${coverageTarget()})::int as under,
           (select count(*) from document_coverage c where c.held_tokens > ${overviewHold()} or c.oversized_pages > 0)::int as replan`;
  return { all: all!, collections: [...collections], stale, under, replan: toReplan };
}

/** Keep the wiki's totals for today, as last measured. */
export async function recordHistory(): Promise<void> {
  await sql`
    insert into coverage_history (day, documents, passages, cited, lines, carried, table_rows, table_rows_carried, figures, figures_carried, shown_lines)
    select current_date, count(*)::int, coalesce(sum(passages), 0)::int, coalesce(sum(cited), 0)::int, coalesce(sum(lines), 0)::int, coalesce(sum(carried), 0)::int,
           coalesce(sum(table_rows), 0)::int, coalesce(sum(table_rows_carried), 0)::int, coalesce(sum(figures), 0)::int, coalesce(sum(figures_carried), 0)::int,
           coalesce(sum(shown_lines), 0)::int
    from document_coverage where measured_at is not null
    on conflict (day) do update set documents = excluded.documents, passages = excluded.passages, cited = excluded.cited, lines = excluded.lines, carried = excluded.carried,
      table_rows = excluded.table_rows, table_rows_carried = excluded.table_rows_carried, figures = excluded.figures, figures_carried = excluded.figures_carried,
      shown_lines = excluded.shown_lines`;
}

export type Repair = 'place' | 'replan' | 'rewrite' | 'none';

/**
 * What to do about a document under the target. `unplaced`: passages with something to say that no page
 * holds; `heldTokens`: what its overview holds, against what one page carries (`hold`); `oversized`: its
 * section pages planned from more than one page carries; `pages`: the pages that owe the passages left short
 * and may be written again. A plan that cannot carry the document is made again before any page is written
 * again: a page cannot carry what is more than a page. Pure.
 */
export function repairFor(d: {
  unplaced: number;
  heldTokens: number;
  hold: number;
  oversized: number;
  pages: number;
}): Repair {
  if (d.unplaced > 0) return 'place';
  if (d.heldTokens > d.hold || d.oversized > 0) return 'replan';
  return d.pages > 0 ? 'rewrite' : 'none';
}

/** The pages of a document that owe passages left short and that the agents may write again, with how many lines each leaves out, most first. */
async function pagesShort(m: Measured): Promise<{ unplaced: number; pages: Array<{ topicId: string; lost: number }> }> {
  const short = m.each.filter((e) => e.carried < e.lines);
  if (short.length === 0) return { unplaced: 0, pages: [] };
  const owners = await sql<{ segment_id: string; topic_id: string; open: boolean }[]>`
    select te.segment_id, t.id as topic_id,
           coalesce(not t.dirty and a.status <> 'retired' and not (r.meta ? 'human') and a.ai_mode is distinct from 'locked', false) as open
    from topic_evidence te join topics t on t.id = te.topic_id
    left join articles a on a.topic_id = t.id and a.status <> 'retired'
    left join revisions r on r.id = a.current_revision_id
    where te.segment_id = any(${short.map((e) => e.id)}) and te.origin <> 'context' and t.kind in ('doc', 'section') and t.status = 'active' and t.document_id = ${m.document_id}`;
  const owned = new Set(owners.map((o) => o.segment_id));
  const lost = new Map<string, number>();
  for (const o of owners) {
    if (!o.open) continue;
    const e = short.find((x) => x.id === o.segment_id)!;
    lost.set(o.topic_id, (lost.get(o.topic_id) ?? 0) + (e.lines - e.carried));
  }
  return {
    unplaced: short.filter((e) => !owned.has(e.id)).length,
    pages: [...lost].map(([topicId, n]) => ({ topicId, lost: n })).sort((a, b) => b.lost - a.lost),
  };
}

/** Whether work on a document is still on its way: its plan, or the writing of one of its pages. */
async function pending(documentId: string): Promise<boolean> {
  const [busy] = await sql<{ x: number }[]>`
    select 1 as x where exists (select 1 from tasks where kind = 'plan' and key = ${documentId} and status in ('queued', 'running'))
       or exists (select 1 from topics t where t.document_id = ${documentId} and t.status = 'active' and t.kind in ('doc', 'section')
                  and (t.dirty or exists (select 1 from tasks k where k.kind = 'write' and k.key = t.id and k.status in ('queued', 'running'))))`;
  return !!busy;
}

/** Repair one document as far as one step goes, and record the step. Returns what was done. */
export async function repair(documentId: string): Promise<Repair> {
  const [m] = await measureDocuments([documentId]);
  if (!m || m.lines === 0 || m.carried / m.lines >= coverageTarget()) return 'none';
  const { unplaced, pages } = await pagesShort(m);
  const action = repairFor({
    unplaced,
    heldTokens: m.heldTokens,
    hold: overviewHold(),
    oversized: m.oversized,
    pages: pages.length,
  });
  if (action === 'place')
    await enqueue('plan', documentId, { documentId }, { priority: BAND.upkeep, scope: await collectionOf(documentId) });
  else if (action === 'replan') await replan(documentId, BAND.upkeep);
  else if (action === 'rewrite')
    for (const p of pages.slice(0, COVER_PAGES))
      await enqueueWrite(p.topicId, { force: true, fresh: true, patrol: 'coverage' }, { band: BAND.upkeep });
  const basis = basisOf(m.version_id);
  await sql`
    update document_coverage set tries = case when tried_basis is not distinct from ${basis} then tries + 1 else 1 end,
      tried_basis = ${basis}, tried_action = ${action}, tried_at = now()
    where document_id = ${documentId}`;
  return action;
}

/**
 * The patrol's share: measure what is stale, keep the day's total, and repair the documents carried least,
 * a few per round, in quiet time and while the day's budget is open to upkeep.
 */
export async function coverageRound(): Promise<{ measured: number; repaired: Partial<Record<Repair, number>> }> {
  const measured = await measureStale();
  await recordHistory();
  const repaired: Partial<Record<Repair, number>> = {};
  const perRound = await coverPerRound();
  if (perRound <= 0 || !config.llm.model) return { measured, repaired };
  if ((await budgetState()).open !== 'all' || (await currentPause())) return { measured, repaired };
  const [busy] = await sql<
    { x: number }[]
  >`select 1 as x from tasks where kind in ('parse', 'link', 'plan', 'write') and status in ('queued', 'running') limit 1`;
  if (busy) return { measured, repaired };
  // Carried least first. A document tried COVER_TRIES times in its present state waits for a person, a new edition or new instructions.
  const candidates = await sql<
    { document_id: string; version_id: string | null; tried_basis: string | null; tries: number }[]
  >`
    select c.document_id, c.version_id, c.tried_basis, c.tries
    from document_coverage c
    where not c.stale and c.lines > 0 and c.carried::float8 / c.lines < ${coverageTarget()}
    order by c.carried::float8 / c.lines, c.lines desc, c.document_id limit ${perRound * 20}`;
  let done = 0;
  for (const c of candidates) {
    if (done >= perRound) break;
    if (c.tried_basis === basisOf(c.version_id) && c.tries >= COVER_TRIES) continue;
    if (await pending(c.document_id)) continue;
    const action = await repair(c.document_id);
    repaired[action] = (repaired[action] ?? 0) + 1;
    if (action !== 'none') done++;
  }
  if (done) log.info('patrol: documents carried least were repaired', { ...repaired });
  return { measured, repaired };
}
