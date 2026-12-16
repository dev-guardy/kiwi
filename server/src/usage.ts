/**
 * How often each document and page is actually drawn on.
 *
 * Counted by day and by kind of use, never by person: this answers "which files
 * does the organisation lean on, and which does nobody touch", not "who read what".
 * Counts are gathered in memory and written every few seconds in one statement, so
 * reading a page never waits on a counter.
 *
 * Two different things are kept apart on purpose:
 *  - cited: how many pages are written from a file, and in how many places. That is
 *    read from the citations of the pages in force.
 *  - used: how often people and assistants reached the file, directly (opened,
 *    downloaded, quoted in an answer) or through a page written from it.
 *
 * Uses are kept by kind and shown by kind, never added into one number (docs/GLOSSARY.md,
 * "Words not to use"): people reading the pages written from it, AI answers in search, the
 * source opened, the file downloaded, connected AI and external tools.
 *
 * A document's own page counts both live (documentUsageOf). Lists of documents read
 * counts taken for all documents at once and kept for a few minutes (usageCounted).
 */
import { sql } from './db.ts';
import { errorMessage, log } from './util/log.ts';

export type UseKind = 'view' | 'download' | 'answer' | 'agent' | 'click';
export type UseSubject = 'document' | 'article';

const pending = new Map<string, number>();
let timer: NodeJS.Timeout | undefined;

/** Note one use. Returns at once; the count reaches the database within a few seconds. */
export function used(type: UseSubject, id: string | null | undefined, kind: UseKind, n = 1): void {
  if (!id || !/^[a-z0-9_]{4,64}$/i.test(id)) return;
  const key = `${type}\t${id}\t${kind}`;
  pending.set(key, (pending.get(key) ?? 0) + n);
  timer ??= setTimeout(() => void flushUsage(), 4000);
  timer.unref();
}

export async function flushUsage(): Promise<void> {
  if (timer) clearTimeout(timer);
  timer = undefined;
  if (pending.size === 0) return;
  const rows = [...pending].map(([key, n]) => {
    const [subject_type, subject_id, kind] = key.split('\t') as [string, string, string];
    return { subject_type, subject_id, kind, n };
  });
  pending.clear();
  try {
    await sql`
      insert into usage_daily (subject_type, subject_id, kind, day, n)
      select r.subject_type, r.subject_id, r.kind, current_date, r.n
      from jsonb_to_recordset(${sql.json(rows as never)}) as r(subject_type text, subject_id text, kind text, n int)
      on conflict (subject_type, subject_id, kind, day) do update set n = usage_daily.n + excluded.n`;
  } catch (e) {
    // A lost count is not worth a failed request; say so and go on.
    log.warn('usage not recorded', { error: errorMessage(e), rows: rows.length });
  }
}

export interface DocumentUsage {
  /** Pages in force that are written from this file. */
  pages: number;
  /** Places in those pages that cite it. */
  citations: number;
  /** Uses in the window, by kind. */
  views: number;
  downloads: number;
  answers: number;
  agent: number;
  clicks: number;
  /** Uses of pages written from this file, in the window, by kind: read by a person, drawn on by an AI answer, fetched by a connected AI. */
  via_views: number;
  via_answers: number;
  via_agent: number;
  /**
   * The three above added together, and `total` that with the file's own uses. Different
   * events are not added up for a person to read (docs/GLOSSARY.md); these remain for the
   * order of lists and for readers of the old fields.
   */
  via_pages: number;
  total: number;
  last_used: string | null;
}

const EMPTY: DocumentUsage = {
  pages: 0,
  citations: 0,
  views: 0,
  downloads: 0,
  answers: 0,
  agent: 0,
  clicks: 0,
  via_views: 0,
  via_answers: 0,
  via_agent: 0,
  via_pages: 0,
  total: 0,
  last_used: null,
};

export const noUsage = (): DocumentUsage => ({ ...EMPTY });

/**
 * What counts as a use of a page when a document's uses through its pages are added up.
 * A click is how a use began and a reader is a person (popularity.ts counts those); adding
 * either to the uses they belong to would count the same visit twice.
 */
const PAGE_USE_KINDS = ['view', 'answer', 'agent'];

/**
 * One document, counted now. Everything is reached through an index (the document's
 * clauses, their citations, the pages whose text those belong to), so this stays a few
 * milliseconds however many documents there are.
 */
export async function documentUsageOf(id: string, days = 30): Promise<DocumentUsage> {
  await flushUsage();
  const [[cite], [direct], [via]] = await Promise.all([
    sql<{ pages: number; citations: number }[]>`
      select count(distinct c.revision_id)::int as pages, coalesce(sum(c.uses), 0)::int as citations
      from segments s join citations c on c.segment_id = s.id
           join articles a on a.current_revision_id = c.revision_id and a.status = 'published'
      where s.document_id = ${id}`,
    sql<
      { views: number; downloads: number; answers: number; agent: number; clicks: number; last_day: string | null }[]
    >`
      select coalesce(sum(n) filter (where kind = 'view'), 0)::int as views, coalesce(sum(n) filter (where kind = 'download'), 0)::int as downloads,
             coalesce(sum(n) filter (where kind = 'answer'), 0)::int as answers, coalesce(sum(n) filter (where kind = 'agent'), 0)::int as agent,
             coalesce(sum(n) filter (where kind = 'click'), 0)::int as clicks, (max(day) filter (where kind <> 'click'))::text as last_day
      from usage_daily where subject_type = 'document' and subject_id = ${id} and day > current_date - ${days}::int`,
    sql<{ via_views: number; via_answers: number; via_agent: number; last_day: string | null }[]>`
      select coalesce(sum(u.n) filter (where u.kind = 'view'), 0)::int as via_views, coalesce(sum(u.n) filter (where u.kind = 'answer'), 0)::int as via_answers,
             coalesce(sum(u.n) filter (where u.kind = 'agent'), 0)::int as via_agent, max(u.day)::text as last_day
      from revisions r join articles a on a.current_revision_id = r.id and a.status = 'published'
           join usage_daily u on u.subject_type = 'article' and u.subject_id = a.id
      where r.evidence_document_ids @> ${[id]}::text[] and u.kind = any(${PAGE_USE_KINDS}) and u.day > current_date - ${days}::int`,
  ]);
  const d = direct ?? { views: 0, downloads: 0, answers: 0, agent: 0, clicks: 0, last_day: null };
  const split = { via_views: via?.via_views ?? 0, via_answers: via?.via_answers ?? 0, via_agent: via?.via_agent ?? 0 };
  const through = split.via_views + split.via_answers + split.via_agent;
  const days_used = [d.last_day, via?.last_day ?? null].filter((x): x is string => !!x).sort();
  return {
    pages: cite?.pages ?? 0,
    citations: cite?.citations ?? 0,
    views: d.views,
    downloads: d.downloads,
    answers: d.answers,
    agent: d.agent,
    clicks: d.clicks,
    ...split,
    via_pages: through,
    total: d.views + d.downloads + d.answers + d.agent + through,
    last_used: days_used.at(-1) ?? null,
  };
}

/* ───────────────────────── every document, counted ahead ───────────────────────── */

/** The windows uses are counted over. A list of documents shows the middle one. */
export const USAGE_WINDOWS = [7, 30, 90] as const;
export type UsageWindow = (typeof USAGE_WINDOWS)[number];
export const LIST_WINDOW: UsageWindow = 30;

/**
 * How old the counts of a window may be before they are taken again. Counting reads every
 * citation in force (see migrations/018_document_usage.sql), so it is done for all
 * documents at once and kept: ten minutes is short enough that a file uploaded this morning
 * is not still "never used" after lunch, and long enough that a busy list costs one count,
 * not one per reader.
 */
const COUNT_MAX_AGE_MS = 10 * 60_000;

/** Counts in progress in this process, by window, so that readers arriving together share one. */
const counting = new Map<UsageWindow, Promise<void>>();

/**
 * See that `document_usage` holds counts for the window, and say when they were taken.
 *
 * Counts that exist are served as they are; if they are old, a new count is started and
 * not waited for, so nobody's page waits on it and the next reader has fresh numbers. Only
 * when a window has never been counted does the caller wait.
 */
export async function usageCounted(days: UsageWindow): Promise<Date> {
  const last = async () =>
    (await sql<{ counted_at: Date }[]>`select counted_at from document_usage_counted where days = ${days}`)[0]
      ?.counted_at;
  const at = await last();
  if (at && Date.now() - at.getTime() < COUNT_MAX_AGE_MS) return at;
  let job = counting.get(days);
  if (!job) {
    job = countUsage(days).finally(() => counting.delete(days));
    counting.set(days, job);
  }
  if (at) {
    job.catch((e: unknown) => log.warn('usage not counted', { days, error: errorMessage(e) }));
    return at;
  }
  await job;
  return (await last()) ?? new Date();
}

/** Count every document over the window and replace what `document_usage` holds for it. */
async function countUsage(days: UsageWindow): Promise<void> {
  await flushUsage();
  await sql.begin(async (tx) => {
    // Several API processes may find the counts old together. They take turns, and whoever
    // comes second finds them fresh and leaves.
    await tx`select pg_advisory_xact_lock(hashtextextended(${`kiwi:document-usage:${days}`}, 0))`;
    const [fresh] = await tx<{ ok: boolean }[]>`
      select counted_at > now() - make_interval(secs => ${COUNT_MAX_AGE_MS / 1000}) as ok from document_usage_counted where days = ${days}`;
    if (fresh?.ok) return;
    await tx`
      with cur as materialized (
        select a.id as article_id, a.current_revision_id as rid from articles a where a.status = 'published' and a.current_revision_id is not null
      ), cite as (
        select s.document_id as id, count(distinct c.revision_id)::int as pages, coalesce(sum(c.uses), 0)::int as citations
        from citations c join cur on cur.rid = c.revision_id join segments s on s.id = c.segment_id
        group by s.document_id
      ), direct as (
        select subject_id as id,
               coalesce(sum(n) filter (where kind = 'view'), 0)::int as views, coalesce(sum(n) filter (where kind = 'download'), 0)::int as downloads,
               coalesce(sum(n) filter (where kind = 'answer'), 0)::int as answers, coalesce(sum(n) filter (where kind = 'agent'), 0)::int as agent,
               -- A click is how a visit began, not a use: it does not make a source "used" on its day either.
               coalesce(sum(n) filter (where kind = 'click'), 0)::int as clicks, max(day) filter (where kind <> 'click') as last_day
        from usage_daily
        where subject_type = 'document' and day > current_date - ${days}::int
        group by subject_id
      ), via as (
        select e.id, coalesce(sum(u.n), 0)::int as via_pages, max(u.day) as last_day,
               coalesce(sum(u.n) filter (where u.kind = 'view'), 0)::int as via_views, coalesce(sum(u.n) filter (where u.kind = 'answer'), 0)::int as via_answers,
               coalesce(sum(u.n) filter (where u.kind = 'agent'), 0)::int as via_agent
        from usage_daily u join cur on cur.article_id = u.subject_id join revisions r on r.id = cur.rid
             cross join lateral unnest(r.evidence_document_ids) as e(id)
        where u.subject_type = 'article' and u.kind = any(${PAGE_USE_KINDS}) and u.day > current_date - ${days}::int
        group by e.id
      )
      insert into document_usage as du (days, document_id, pages, citations, views, downloads, answers, agent, clicks, via_views, via_answers, via_agent, via_pages, total, last_used)
      select ${days}::int, d.id, coalesce(cite.pages, 0), coalesce(cite.citations, 0),
             coalesce(direct.views, 0), coalesce(direct.downloads, 0), coalesce(direct.answers, 0), coalesce(direct.agent, 0), coalesce(direct.clicks, 0),
             coalesce(via.via_views, 0), coalesce(via.via_answers, 0), coalesce(via.via_agent, 0), coalesce(via.via_pages, 0),
             coalesce(direct.views, 0) + coalesce(direct.downloads, 0) + coalesce(direct.answers, 0) + coalesce(direct.agent, 0) + coalesce(via.via_pages, 0),
             greatest(direct.last_day, via.last_day)
      from documents d left join cite on cite.id = d.id left join direct on direct.id = d.id left join via on via.id = d.id
      on conflict (days, document_id) do update
        set pages = excluded.pages, citations = excluded.citations, views = excluded.views, downloads = excluded.downloads, answers = excluded.answers,
            agent = excluded.agent, clicks = excluded.clicks, via_views = excluded.via_views, via_answers = excluded.via_answers, via_agent = excluded.via_agent,
            via_pages = excluded.via_pages, total = excluded.total, last_used = excluded.last_used
        -- Most documents were not touched since the last count; their rows are left alone.
        where (du.pages, du.citations, du.views, du.downloads, du.answers, du.agent, du.clicks, du.via_views, du.via_answers, du.via_agent, du.via_pages, du.total, du.last_used)
              is distinct from
              (excluded.pages, excluded.citations, excluded.views, excluded.downloads, excluded.answers, excluded.agent, excluded.clicks,
               excluded.via_views, excluded.via_answers, excluded.via_agent, excluded.via_pages, excluded.total, excluded.last_used)`;
    await tx`
      insert into document_usage_counted (days, counted_at) values (${days}, now())
      on conflict (days) do update set counted_at = excluded.counted_at`;
  });
}
