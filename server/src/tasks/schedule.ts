/**
 * What is worked on first when there is more work than a day holds.
 *
 * Ten thousand documents make more than a hundred thousand pages, and writing them takes
 * days. The order decides what the wiki is worth in the meantime, so it is one explicit list
 * (BAND), not numbers scattered over the places that queue work:
 *
 *   1. what an administrator ordered;
 *   2. pages that are wrong until rewritten: their source was revised, removed, closed;
 *   3. reading files in, last step first, so that a file read is a file found by search
 *      before the next one is opened;
 *   4. the pages of documents somebody is using right now (demand, see `pullDemanded`);
 *   5. one overview page per document, then the plan of the next document, so that every
 *      document has a page early and cheaply;
 *   6. the pages inside documents and the pages across them;
 *   7. upkeep: second attempts, rewriting under new instructions.
 *
 * Inside a band nobody is served twice before everybody is served once (`turn`): a document of
 * six hundred pages takes turns with a document of three, a collection of five thousand files
 * with a collection of ten. A new arrival joins at the turn being served now, not at the
 * beginning, so a steady stream of small documents cannot hold a large one back for ever.
 *
 * A daily token budget (settings) closes the lower bands first and keeps a share for the
 * first two; reading files in is never closed, because it is what makes them searchable.
 */

import { sql, type Tx } from '../db.ts';
import { lift } from '../popularity.ts';
import { getSetting, setSetting } from '../settings.ts';
import { agedPerRound, HOUSEKEEPING_MS, LANES, type Lane, laneCaps, laneOf } from './lanes.ts';
import { type EnqueueOptions, enqueue } from './queue.ts';
import { readState, writeState } from './state.ts';

/** The `priority` of each class of work. Lower is sooner; the gaps leave room, the order is what matters. */
export const BAND = {
  order: 1,
  correct: 10,
  // Reading in, downstream first: a file is linked and indexed before another is parsed.
  index: 20,
  link: 22,
  parse: 24,
  pulled: 30,
  overview: 40,
  // Pages that waited past their patience behind the plans of further documents (promoteAged).
  pageAged: 44,
  plan: 45,
  // Upkeep that waited past its patience behind the pages.
  upkeepAged: 59,
  page: 60,
  upkeep: 90,
  patrol: 200,
} as const;

export type WorkClass = 'order' | 'correct' | 'intake' | 'pulled' | 'overview' | 'plan' | 'page' | 'upkeep';
export const WORK_CLASSES: readonly WorkClass[] = [
  'order',
  'correct',
  'intake',
  'pulled',
  'overview',
  'plan',
  'page',
  'upkeep',
];

/** The class a queued task is in, from its priority (and whether a person ordered it). */
export function classOf(priority: number, ordered = false): WorkClass {
  if (ordered || priority <= BAND.order) return 'order';
  if (priority <= BAND.correct) return 'correct';
  if (priority <= BAND.parse) return 'intake';
  if (priority <= BAND.pulled) return 'pulled';
  if (priority <= BAND.overview) return 'overview';
  // Work moved up for having waited is still the work it was.
  if (priority === BAND.pageAged) return 'page';
  if (priority <= BAND.plan) return 'plan';
  if (priority === BAND.upkeepAged) return 'upkeep';
  if (priority <= BAND.page) return 'page';
  return 'upkeep';
}

/** Reasons that make a published page wrong, as opposed to improvable. */
// A source corrected, withdrawn or replaced by another (ingest/relations.ts) is a correction too, and so is such a relation taken back.
const CORRECTING = new Set([
  'modified',
  'added',
  'removed',
  'replanned',
  'access',
  'kept_back',
  'source_removed',
  'instruction',
  'corrected',
  'retracted',
  'superseded',
  'relation_withdrawn',
]);

export interface WriteSubject {
  kind: string;
  /** The topic is still wanted. A retired one only has its pages withdrawn. */
  active: boolean;
  /** A page of this topic is published. */
  hasPage: boolean;
  reasons: Array<{ type?: unknown }>;
}

/** The band a page's writing belongs in. */
export function writeBand(s: WriteSubject): number {
  if (!s.active) return BAND.correct;
  if (s.hasPage) return s.reasons.some((r) => CORRECTING.has(String(r.type))) ? BAND.correct : BAND.page;
  return s.kind === 'doc' || s.kind === 'changes' ? BAND.overview : BAND.page;
}

/**
 * How long a page across documents waits for more of the same before it is written, and the
 * longest it waits however much keeps arriving. Ten files that mention one concept within two
 * minutes of each other cause one rewrite, not ten.
 */
export const CONCEPT_SETTLE_MS = 2 * 60_000;
export const CONCEPT_SETTLE_MAX_MS = 30 * 60_000;

// ───────────────────────── pages across documents ─────────────────────────

/** A concept earns a page when this many documents speak of it (compile/write/task.ts plans its variants by the same number). */
export const CONCEPT_MIN_DOCUMENTS = 2;
/**
 * A concept's page is written from at most this many documents, the ones that say most about
 * it (compile/write/evidence.ts, chooseConceptDocuments); the others are listed under the page without
 * a model having read them. Twelve is where a document's share of the evidence budget
 * (CONCEPT_EVIDENCE_TOKENS, 20,000) reaches the 1,500 tokens it is never cut below: beyond it
 * the prompt grew by 1,500 tokens for every further document, without limit.
 */
export const CONCEPT_MAX_DOCUMENTS = 12;
/**
 * Past that, a concept's page is written again when the documents that speak of it have
 * doubled since it was last written: at 24, 48, 96. A concept that ten thousand documents
 * come to mention is rewritten some twenty times on the way, not ten thousand.
 */
export const CONCEPT_GROWTH = 2;
/** The longest a concept's news waits for the import to go quiet. An import that never pauses still brings its pages up to date daily. */
export const CONCEPT_HOLD_MAX_MS = 24 * 3600_000;
/**
 * Reasons kept on a topic that only say "another document mentions this". They are for the
 * note on the next revision, which names four; a concept every document mentions would
 * otherwise carry a list as long as the wiki and rewrite it with every mention.
 */
export const MORE_REASONS_KEPT = 50;

/** Reasons that say more documents speak of a concept, and nothing about what the page says being wrong or wanted. */
const MORE_OF_THE_SAME = new Set(['mention', 'evidence_added']);

/** What to do about a concept that more documents mention: write its page, ask again when the import is quiet, or leave the page as it is. */
export type ConceptCall = 'write' | 'hold' | 'rest';

/**
 * Whether a concept that more documents have come to mention is written now.
 *
 *   - Never looked at: write. The first look is also where documents read earlier are
 *     searched for its name; it costs no model call unless two documents speak of it.
 *   - One document: no page, nothing to do.
 *   - Twice the documents it was written from: write, whatever else is going on.
 *   - More documents than a page is written from: rest. The newcomer is on the page's list
 *     of documents (compile/mentions.ts, otherMentions) and would not have been shown to the
 *     model in any case.
 *   - Otherwise the page can hold everything, so it is written once the import is quiet:
 *     while files are still being read another mention is on its way.
 */
export function conceptCall(c: {
  looked: boolean;
  documents: number;
  writtenDocuments: number;
  quiet: boolean;
}): ConceptCall {
  if (!c.looked) return 'write';
  if (c.documents < CONCEPT_MIN_DOCUMENTS) return 'rest';
  if (c.documents >= CONCEPT_GROWTH * Math.max(1, c.writtenDocuments)) return 'write';
  if (c.documents > CONCEPT_MAX_DOCUMENTS) return 'rest';
  return c.quiet ? 'write' : 'hold';
}

/** Whether no file is being read in and no document is waiting to be planned: the moment held concepts are written. */
export async function importQuiet(tx: Tx | typeof sql = sql): Promise<boolean> {
  const [row] = await tx<{ busy: boolean }[]>`
    select exists (select 1 from tasks where status = 'queued' and lane = 'intake')
        or exists (select 1 from tasks where status = 'running' and lane = 'intake')
        or exists (select 1 from tasks where status in ('queued', 'running') and kind = 'plan') as busy`;
  return !row?.busy;
}

/** Concepts released per call: their pages are queued in batches, not all in one statement. */
const RELEASE_BATCH = 200;

/**
 * Ask again about the concepts whose news was waiting: all of them once the reading in has
 * gone quiet, and meanwhile those that have waited a day. Called when a file has been read
 * or a document planned, and with the housekeeping. Returns how many were asked about.
 */
export async function releaseHeld(): Promise<number> {
  const [any] = await sql<{ x: number }[]>`select 1 as x from topics where held_at is not null limit 1`;
  if (!any) return 0;
  const due = (await importQuiet())
    ? sql``
    : sql`and held_at < now() - make_interval(secs => ${CONCEPT_HOLD_MAX_MS / 1000})`;
  const rows = await sql<{ id: string }[]>`
    update topics set held_at = null
    where id in (select id from topics where held_at is not null ${due} order by held_at limit ${RELEASE_BATCH} for update skip locked)
    returning id`;
  for (const r of rows) await enqueueWrite(r.id, {}, { quiet: true });
  return rows.length;
}

/**
 * Queue the writing of a topic in the band it belongs in. `band` overrides the choice (upkeep
 * knows why it asks); an order is queued by the caller with its own options.
 *
 * A concept that only has more of the same to say (another document mentions it) goes
 * through `conceptCall` first, and may be held or left as it is instead of queued. A
 * correction, an order, a forced rewrite and a page readers searched for are always queued.
 * `quiet` says the import is to be taken as quiet (a concept that has waited its day).
 */
export async function enqueueWrite(
  topicId: string,
  payload: Record<string, unknown> = {},
  opts: Pick<EnqueueOptions, 'agentId' | 'orderedBy' | 'delayMs'> & { band?: number; quiet?: boolean } = {},
  tx: Tx | typeof sql = sql,
): Promise<void> {
  const [t] = await tx<
    {
      kind: string;
      page_kind: string | null;
      status: string;
      document_id: string | null;
      collection_id: string | null;
      has_page: boolean;
      reasons: Array<{ type?: unknown }>;
      documents: number | null;
      written_documents: number;
    }[]
  >`
    select t.kind, t.page_kind, t.status, t.document_id, d.collection_id, t.dirty_reasons as reasons, t.written_documents,
           exists (select 1 from articles a where a.topic_id = t.id and a.status <> 'retired' and a.current_revision_id is not null) as has_page,
           case when t.kind = 'concept' then (select count(distinct te.document_id)::int from topic_evidence te where te.topic_id = t.id) end as documents
    from topics t left join documents d on d.id = t.document_id where t.id = ${topicId}`;
  if (!t) return;
  const reasons = t.reasons ?? [];
  if (t.kind === 'post') {
    // A post is its blogger's to bring up to date (social/blog.ts), never the wiki's writer's: a source it rests on
    // changed, or an order to write it again.
    const [by] = await tx<{ id: string | null }[]>`
      select r.meta->'post'->>'by' as id from articles a join revisions r on r.id = a.current_revision_id
      where a.topic_id = ${topicId} and a.status <> 'retired' order by a.updated_at desc limit 1`;
    await enqueue(
      'post',
      `revise:${topicId}`,
      { topicId, revise: 'sources' },
      { priority: opts.orderedBy ? BAND.order : BAND.page, orderedBy: opts.orderedBy, forProfile: by?.id ?? null },
      tx,
    );
    return;
  }
  const band = opts.orderedBy
    ? BAND.order
    : (opts.band ?? writeBand({ kind: t.kind, active: t.status === 'active', hasPage: t.has_page, reasons }));
  const moreOnly = reasons.every((r) => MORE_OF_THE_SAME.has(String(r.type)));
  if (
    t.kind === 'concept' &&
    t.status === 'active' &&
    band === BAND.page &&
    opts.band === undefined &&
    payload.force !== true &&
    moreOnly
  ) {
    const call = conceptCall({
      looked: t.has_page || t.written_documents > 0,
      documents: t.documents ?? 0,
      writtenDocuments: t.written_documents,
      quiet: opts.quiet ?? (await importQuiet(tx)),
    });
    if (call === 'hold') {
      await tx`update topics set held_at = now() where id = ${topicId} and held_at is null`;
      return;
    }
    if (call === 'rest') {
      // Nothing is owed: what arrived is listed under the page, and the next mention asks again.
      await tx`update topics set dirty = false, dirty_reasons = '[]', held_at = null where id = ${topicId}`;
      return;
    }
  }
  // Pages take turns by document; a document's overview takes turns by collection, like the reading in.
  const scope = band === BAND.overview ? t.collection_id : t.document_id;
  const settles = t.kind === 'concept' && band >= BAND.page && !opts.orderedBy;
  await enqueue(
    'write',
    topicId,
    { topicId, ...payload },
    {
      priority: band,
      scope,
      agentId: opts.agentId,
      orderedBy: opts.orderedBy,
      ...(settles ? { settleMs: CONCEPT_SETTLE_MS, settleMaxMs: CONCEPT_SETTLE_MAX_MS } : { delayMs: opts.delayMs }),
    },
    tx,
  );
  if (t.kind === 'concept') await tx`update topics set held_at = null where id = ${topicId} and held_at is not null`;
}

/** The collection a document is in: the scope its reading in and planning take turns by. */
export async function collectionOf(documentId: string, tx: Tx | typeof sql = sql): Promise<string | null> {
  const [d] = await tx<
    { collection_id: string | null }[]
  >`select collection_id from documents where id = ${documentId}`;
  return d?.collection_id ?? null;
}

// ───────────────────────── budget ─────────────────────────

export interface Budget {
  /** Tokens (read and written, every model) the pipeline may use in one day. 0: no limit. */
  tokensPerDay: number;
  /** The share of the day's budget only orders and corrections may use, in percent. */
  reservePercent: number;
}

export const BUDGET_DEFAULT: Budget = { tokensPerDay: 0, reservePercent: 20 };
const BUDGET_KEY = 'budget';
export const RESERVE_MAX_PERCENT = 90;

/** Which work the budget still lets start: everything, only orders and corrections, or only orders. */
export type BudgetOpen = 'all' | 'corrections' | 'orders';

export function budgetOpen(budget: Budget, spent: number): BudgetOpen {
  if (budget.tokensPerDay <= 0) return 'all';
  if (spent >= budget.tokensPerDay) return 'orders';
  return spent >= budget.tokensPerDay * (1 - budget.reservePercent / 100) ? 'corrections' : 'all';
}

/** The highest priority a model-using task may have to start now. Orders start whatever this says. */
export const openUpTo = (open: BudgetOpen): number =>
  open === 'all' ? 2_147_483_647 : open === 'corrections' ? BAND.correct : BAND.order;

export function cleanBudget(raw: unknown): Budget {
  const b = (raw ?? {}) as Partial<Budget>;
  const tokens = Number(b.tokensPerDay);
  const reserve = Number(b.reservePercent);
  return {
    tokensPerDay: Number.isFinite(tokens) && tokens > 0 ? Math.floor(tokens) : 0,
    reservePercent: Number.isFinite(reserve)
      ? Math.min(RESERVE_MAX_PERCENT, Math.max(0, Math.round(reserve)))
      : BUDGET_DEFAULT.reservePercent,
  };
}

export const getBudget = async (): Promise<Budget> =>
  cleanBudget(await getSetting<unknown>(BUDGET_KEY, BUDGET_DEFAULT));
export const setBudget = async (budget: unknown, by: string | null): Promise<Budget> => {
  const clean = cleanBudget(budget);
  await setSetting(BUDGET_KEY, clean, by);
  spentCache = undefined;
  return clean;
};

/** The day a budget covers is the server's own day: it starts at its midnight. */
export function dayStart(now = new Date()): Date {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d;
}

export interface BudgetState extends Budget {
  spent: number;
  open: BudgetOpen;
  /** When the day's budget is whole again. */
  resumesAt: string;
}

/** How stale the day's total may be when deciding what to start. A few tasks may start past the line; none run for long. */
const SPENT_TTL_MS = 10_000;
let spentCache: { at: number; state: BudgetState } | undefined;

export async function budgetState(fresh = false): Promise<BudgetState> {
  if (!fresh && spentCache && Date.now() - spentCache.at < SPENT_TTL_MS) return spentCache.state;
  const budget = await getBudget();
  const from = dayStart();
  // From the hourly totals written with each call (llm/client.ts): at most a day of rows, where
  // the calls themselves are a few hundred thousand a day during a large import.
  const [row] = await sql<
    { spent: string }[]
  >`select coalesce(sum(tokens), 0)::text as spent from spend_hourly where hour >= ${from}`;
  const spent = Number(row?.spent ?? 0);
  const state: BudgetState = {
    ...budget,
    spent,
    open: budgetOpen(budget, spent),
    resumesAt: new Date(from.getTime() + 24 * 3600_000).toISOString(),
  };
  spentCache = { at: Date.now(), state };
  return state;
}

// ───────────────────────── demand ─────────────────────────

/**
 * A document counts as wanted from one reader within the last half-life of the reading signal:
 * the floor the list of most read pages uses (popularity.ts, api/popular.ts).
 */
const PULL_FLOOR = 0.5;
/** Pages of one document moved up at a time. The rest follow as these are written, so one reader does not reorder a whole collection's work. */
export const PULL_PAGES = 5;

/** Documents whose work is moved up in one round, the most read first. */
const PULL_DOCUMENTS = 100;

/**
 * The documents with bulk work waiting that people are reading, most wanted first. It starts
 * from what is read (popularity.ts: one row per document read lately, in order of reading)
 * and asks of each whether work for it waits, so a round costs what the readers read, not
 * what the queue holds; with nothing in the bulk classes it asks nothing.
 */
async function wantedDocuments(): Promise<string[]> {
  const bulk = sql`q.status = 'queued' and q.priority > ${BAND.pulled} and q.priority <= ${BAND.page} and q.ordered_by is null`;
  const [any] = await sql<{ x: number }[]>`select 1 as x from tasks q where q.lane = 'model' and ${bulk} limit 1`;
  if (!any) return [];
  const rows = await sql<{ id: string }[]>`
    select p.subject_id as id from popularity p
    where p.subject_type = 'document' and p.weight >= ${PULL_FLOOR * lift()}
      and (exists (select 1 from tasks q where q.scope = p.subject_id and ${bulk})
        or exists (select 1 from tasks q where q.kind = 'plan' and q.key = p.subject_id and ${bulk})
        or exists (select 1 from topics t join tasks q on q.kind = 'write' and q.key = t.id
                   where t.document_id = p.subject_id and t.kind in ('doc', 'changes') and ${bulk}))
    order by p.weight desc limit ${PULL_DOCUMENTS}`;
  return rows.map((r) => r.id);
}

/**
 * Move the waiting work of documents people are reading ahead of the bulk: their plan, their
 * overview and their next few pages, the most read document first in each round. Nothing is
 * created here and nothing is written sooner than it would have been for an order; reading
 * every document only puts everything back in one line. Returns how many tasks moved.
 */
export async function pullDemanded(): Promise<number> {
  const wanted = await wantedDocuments();
  if (wanted.length === 0) return 0;
  return sql.begin(async (tx) => {
    // One process at a time: two would hand the same turns to different tasks.
    const [lock] = await tx<
      { ok: boolean }[]
    >`select pg_try_advisory_xact_lock(hashtextextended('kiwi:pull', 0)) as ok`;
    if (!lock?.ok) return 0;
    const moved = await tx`
      with wanted as (
        select document_id, rank::int from unnest(${wanted}::text[]) with ordinality as w(document_id, rank)
      ), room as (
        select w.document_id, w.rank,
               ${PULL_PAGES}::int - (select count(*)::int from tasks k where k.status = 'queued' and k.scope = w.document_id and k.priority = ${BAND.pulled}) as n
        from wanted w
      ), waiting as (
        select k.id, r.document_id, r.rank, r.n, row_number() over (partition by r.document_id order by k.priority, k.turn, k.id)::int as nth
        from room r join lateral (
          select q.id, q.priority, q.turn from tasks q
          where q.status = 'queued' and q.priority > ${BAND.pulled} and q.priority <= ${BAND.page} and q.ordered_by is null
            and ((q.kind = 'plan' and q.key = r.document_id)
              or (q.kind = 'write' and q.scope = r.document_id)
              or (q.kind = 'write' and q.key in (select id from topics t where t.document_id = r.document_id and t.kind in ('doc', 'changes'))))
        ) k on true
        where r.n > 0
      )
      update tasks t set priority = ${BAND.pulled}, scope = w.document_id,
                         -- Round by round across the documents, the most read first within a round.
                         turn = coalesce((select min(f.turn) from tasks f where f.status = 'queued' and f.priority = ${BAND.pulled}), 0)
                                + (w.nth - 1) * ${wanted.length}::int + w.rank - 1
      from waiting w where t.id = w.id and w.nth <= w.n and t.status = 'queued'
      returning t.id`;
    return moved.length;
  }) as Promise<number>;
}

// ───────────────────────── nothing waits for ever ─────────────────────────

/**
 * The classes are strict: a page is not written while a plan waits, upkeep not while a page
 * does. On a large import that is days, and work in a lower class is not less wanted for
 * having been queued behind a hundred thousand pages. So a task that has been ready for longer
 * than its class's patience moves up one step, a few per round (`agedPerRound`, a tenth of the
 * lane's throughput): the lower classes are sure of a small share whatever is ahead of them.
 * Orders and corrections are not on the ladder; nothing is promoted past them.
 */
const LADDER: ReadonlyArray<{ from: number; to: number; patienceMs: number }> = [
  // A page that could have been written an hour ago goes ahead of the plans of further documents.
  { from: BAND.page, to: BAND.pageAged, patienceMs: 3600_000 },
  // A second attempt at a doubted page, or a rewrite under new instructions, six hours behind the pages.
  { from: BAND.upkeep, to: BAND.upkeepAged, patienceMs: 6 * 3600_000 },
  { from: BAND.upkeepAged, to: BAND.pageAged, patienceMs: 6 * 3600_000 },
];
/** Tasks at the head of a class looked at to find those past their patience. */
const AGED_LOOK = 20;
const AGED_STATE = 'queue.aged';

/**
 * Move up the tasks that have waited past their patience, from the head of each class's line
 * (so the order inside a class is what it would have been). Once per housekeeping round over
 * all workers. Returns how many moved.
 */
export async function promoteAged(seconds = TYPICAL['write:section']!.seconds): Promise<number> {
  const perRound = agedPerRound(laneCaps().model, HOUSEKEEPING_MS, seconds);
  return sql.begin(async (tx) => {
    const [lock] = await tx<
      { ok: boolean }[]
    >`select pg_try_advisory_xact_lock(hashtextextended('kiwi:aged', 0)) as ok`;
    if (!lock?.ok) return 0;
    const last = await readState<{ at: string }>(AGED_STATE, tx);
    if (last && Date.now() - Date.parse(last.at) < HOUSEKEEPING_MS * 0.8) return 0;
    let moved = 0;
    for (const step of LADDER) {
      const rows = await tx`
        update tasks t set priority = ${step.to}, run_after = now(),
                           -- At the turn being served: it has waited enough.
                           turn = coalesce((select min(f.turn) from tasks f where f.status = 'queued' and f.lane = 'model' and f.priority = ${step.to}), 0)
        where t.id in (
          select h.id from (
            select q.id, q.run_after from tasks q
            where q.status = 'queued' and q.lane = 'model' and q.priority = ${step.from} and q.ordered_by is null
            order by q.turn, q.id limit ${perRound * AGED_LOOK}) h
          where h.run_after < now() - make_interval(secs => ${step.patienceMs / 1000})
          limit ${perRound})
          and t.status = 'queued'
        returning t.id`;
      moved += rows.length;
    }
    await writeState(AGED_STATE, { at: new Date().toISOString() }, tx);
    return moved;
  }) as Promise<number>;
}

// ───────────────────────── backlog ─────────────────────────

/** What one task of a kind costs when nothing has been measured here yet (docs/SCALING.md says where these come from). */
const TYPICAL: Record<string, { tokens: number; seconds: number }> = {
  parse: { tokens: 6_000, seconds: 16 },
  link: { tokens: 0, seconds: 1 },
  index_document: { tokens: 0, seconds: 2 },
  plan: { tokens: 17_000, seconds: 6 },
  'write:doc': { tokens: 10_000, seconds: 14 },
  'write:changes': { tokens: 32_000, seconds: 60 },
  'write:section': { tokens: 17_000, seconds: 25 },
  'write:concept': { tokens: 30_000, seconds: 40 },
};
/** Finished tasks looked at to learn what a task costs here. */
const COST_SAMPLE = 2000;

export interface BacklogLine {
  class: WorkClass;
  waiting: number;
  /** Of those, how many may not start until the budget is whole again. */
  held: number;
  tokens: number;
  seconds: number;
}

/** One lane as the console shows it: what runs, what waits, and what the waiting is for. */
export interface LaneLine {
  lane: Lane;
  running: number;
  cap: number;
  /** Queued and free to start now. */
  ready: number;
  /** Of those, how many may not start until the budget is whole again. */
  budget: number;
  /** Queued for a later moment: a page across documents waiting for more mentions to arrive. */
  settling: number;
  /** Queued for a later moment after an attempt that failed. */
  backoff: number;
  /** What the ready work is waiting on: room in the lane, a free agent, the budget. Null when nothing is ready or it is starting. */
  waitsOn: 'lane' | 'agents' | 'budget' | null;
}

export interface Backlog {
  lines: BacklogLine[];
  lanes: LaneLine[];
  /** Concepts whose new mentions wait for the import to go quiet; no task is queued for them. */
  heldConcepts: number;
  seats: number;
  /** Tasks running now, over all lanes: as many agents are busy. */
  busy: number;
  budget: BudgetState;
  /** Hours until everything waiting is done at the present number of seats and the lanes' limits, and days at the present budget (null: no budget). */
  hoursAtSeats: number;
  daysAtBudget: number | null;
  /** Whether the costs are measured on this installation or the typical ones. */
  measured: boolean;
}

/** What one task of this sort costs: as measured here, or the typical figure. */
function costOf(
  w: { kind: string; topic_kind: string | null },
  cost: Map<string, { tokens: number; seconds: number }>,
): { tokens: number; seconds: number } {
  const key = w.kind === 'write' ? `write:${w.topic_kind ?? 'section'}` : w.kind;
  return cost.get(key) ?? TYPICAL[key] ?? { tokens: 0, seconds: 1 };
}

/** Sum what is waiting into lines per class. Pure: the queries are in `backlog`. */
export function backlogLines(
  waiting: Array<{ priority: number; ordered: boolean; kind: string; topic_kind: string | null; n: number }>,
  cost: Map<string, { tokens: number; seconds: number }>,
  open: BudgetOpen,
): BacklogLine[] {
  const cap = openUpTo(open);
  const lines = new Map<WorkClass, BacklogLine>(
    WORK_CLASSES.map((c) => [c, { class: c, waiting: 0, held: 0, tokens: 0, seconds: 0 }]),
  );
  for (const w of waiting) {
    const each = costOf(w, cost);
    const line = lines.get(classOf(w.priority, w.ordered))!;
    line.waiting += w.n;
    line.tokens += Math.round(each.tokens * w.n);
    line.seconds += Math.round(each.seconds * w.n);
    if ((w.kind === 'plan' || w.kind === 'write') && !w.ordered && w.priority > cap) line.held += w.n;
  }
  return [...lines.values()];
}

/** What runs and waits in each lane, and why. Pure: the queries are in `backlog`. */
export function laneLines(
  waiting: Waiting,
  running: Partial<Record<Lane, number>>,
  caps: Record<Lane, number>,
  open: BudgetOpen,
  seats: number,
): LaneLine[] {
  const ceiling = openUpTo(open);
  const busy = LANES.reduce((n, lane) => n + (running[lane] ?? 0), 0);
  return LANES.map((lane) => {
    const line: LaneLine = {
      lane,
      running: running[lane] ?? 0,
      cap: caps[lane],
      ready: 0,
      budget: 0,
      settling: 0,
      backoff: 0,
      waitsOn: null,
    };
    for (const w of waiting) {
      if (laneOf(w.kind) !== lane) continue;
      if (w.later) line[w.retried ? 'backoff' : 'settling'] += w.n;
      else {
        line.ready += w.n;
        if (lane === 'model' && !w.ordered && w.priority > ceiling) line.budget += w.n;
      }
    }
    if (line.ready > 0) {
      if (line.budget === line.ready) line.waitsOn = 'budget';
      else if (line.running >= line.cap) line.waitsOn = 'lane';
      else if (busy >= seats) line.waitsOn = 'agents';
    }
    return line;
  });
}

/**
 * Hours until everything waiting is done. The agents share all of it, and a lane goes no
 * faster than its limit: with twenty agents and a writing model that takes eight calls at
 * once, the pages take what eight take. Pure.
 */
export function hoursToClear(waiting: Waiting, cost: Costs, caps: Record<Lane, number>, seats: number): number {
  const seconds: Record<Lane, number> = { control: 0, light: 0, intake: 0, web: 0, model: 0 };
  for (const w of waiting) seconds[laneOf(w.kind)] += costOf(w, cost).seconds * w.n;
  const all = LANES.reduce((n, lane) => n + seconds[lane], 0);
  return (
    Math.max(
      all / Math.max(1, seats),
      ...LANES.map((lane) => seconds[lane] / Math.max(1, Math.min(caps[lane], seats))),
    ) / 3600
  );
}

type Waiting = Array<{
  priority: number;
  ordered: boolean;
  kind: string;
  topic_kind: string | null;
  later?: boolean;
  retried?: boolean;
  n: number;
}>;
type Costs = Map<string, { tokens: number; seconds: number }>;

/**
 * How long the two readings behind the backlog stand before they are taken again. What waits
 * moves by the minute and is read by every open console every half minute; what a task costs
 * moves by the day. Neither is worth a pass over the queue on every request.
 */
const WAITING_TTL_MS = 15_000;
const COSTS_TTL_MS = 5 * 60_000;
let waitingCache: { at: number; rows: Waiting } | undefined;
let costsCache: { at: number; costs: Costs } | undefined;

async function waitingNow(): Promise<Waiting> {
  if (waitingCache && Date.now() - waitingCache.at < WAITING_TTL_MS) return waitingCache.rows;
  const rows = await sql<Waiting>`
    select k.priority, k.ordered_by is not null as ordered, k.kind, t.kind as topic_kind,
           k.run_after > now() as later, k.attempts > 0 as retried, count(*)::int as n
    from tasks k left join topics t on k.kind = 'write' and t.id = k.key
    where k.status = 'queued' and k.kind <> 'patrol'
    group by 1, 2, 3, 4, 5, 6`;
  waitingCache = { at: Date.now(), rows };
  return rows;
}

async function costsNow(): Promise<Costs> {
  if (costsCache && Date.now() - costsCache.at < COSTS_TTL_MS) return costsCache.costs;
  const measured = await sql<{ key: string; tokens: number; seconds: number; n: number }[]>`
    with recent as (
      select k.id, k.kind, k.key, extract(epoch from k.finished_at - k.started_at) as seconds
      from tasks k where k.status = 'done' and k.kind in ('parse', 'plan', 'write') and k.started_at is not null
      order by k.finished_at desc limit ${COST_SAMPLE})
    select case when r.kind = 'write' then 'write:' || coalesce(t.kind, 'section') else r.kind end as key,
           avg(coalesce(c.tokens, 0))::float8 as tokens, avg(r.seconds)::float8 as seconds, count(*)::int as n
    from recent r left join topics t on r.kind = 'write' and t.id = r.key
    left join lateral (select sum(prompt_tokens + completion_tokens) as tokens from llm_calls c where c.task_id = r.id) c on true
    group by 1`;
  // A handful of finished tasks says little; the typical figures stand until there are enough.
  const costs: Costs = new Map(
    measured.filter((m) => m.n >= 10).map((m) => [m.key, { tokens: m.tokens, seconds: m.seconds }]),
  );
  costsCache = { at: Date.now(), costs };
  return costs;
}

/** Forget the readings kept between requests. For tests. */
export function forgetBacklog(): void {
  waitingCache = undefined;
  costsCache = undefined;
}

export async function backlog(): Promise<Backlog> {
  const [waiting, cost] = await Promise.all([waitingNow(), costsNow()]);
  const budget = await budgetState(true);
  const lines = backlogLines(waiting, cost, budget.open);
  const [seat] = await sql<{ n: number }[]>`select count(*)::int as n from agents where enabled`;
  const seats = Math.max(1, seat?.n ?? 1);
  const running = Object.fromEntries(
    (
      await sql<
        { lane: Lane; n: number }[]
      >`select lane, count(*)::int as n from tasks where status = 'running' group by lane`
    ).map((r) => [r.lane, r.n]),
  ) as Partial<Record<Lane, number>>;
  const [held] = await sql<{ n: number }[]>`select count(*)::int as n from topics where held_at is not null`;
  const caps = laneCaps();
  const lanes = laneLines(waiting, running, caps, budget.open, seats);
  const tokens = lines.reduce((n, l) => n + l.tokens, 0);
  return {
    lines,
    lanes,
    heldConcepts: held?.n ?? 0,
    seats,
    busy: lanes.reduce((n, l) => n + l.running, 0),
    budget,
    hoursAtSeats: hoursToClear(waiting, cost, caps, seats),
    daysAtBudget: budget.tokensPerDay > 0 ? tokens / budget.tokensPerDay : null,
    measured: cost.size > 0,
  };
}
