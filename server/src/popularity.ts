/**
 * What people actually read, and what they open after searching for something.
 *
 * Two signals, both kept without keeping who:
 *   readers   a page shown to a visitor counts once per visitor per day. The browser says so
 *             once the page is on screen (POST /api/seen), so a crawler, a link preview or a
 *             prefetch that never shows the page is not a reader.
 *   clicks    a search result that was opened, with the position it was shown at. A result
 *             lower on the page is looked at by fewer people, so a click there says more.
 *
 * Both are kept as decayed sums: a reader today counts 1, a reader one half-life ago counts
 * a half. The sums are stored "forward decayed" (Cormode et al., 2009): each event is added
 * as 2^((t - EPOCH) / HALF_LIFE), which never has to be rewritten as time passes; dividing
 * by the same factor for "now" gives the decayed value, and the order of the stored
 * weights is already the order of recent use. Recording is one upsert per batch, and
 * reading the most read pages is an index scan, at any number of pages.
 *
 * Visitors are told apart by a hash of their session or address, salted with a value that is
 * thrown away with the day's rows. No address, no user id and no per-person history is stored.
 *
 * The routes, and the lists a person sees, are in api/popular.ts.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Viewer } from './auth/acl.ts';
import { sql } from './db.ts';
import { KEEP_DAYS as SEARCH_KEEP_DAYS, READER_DAYS as SEARCH_READER_DAYS } from './search/query-log.ts';
import { errorMessage, log } from './util/log.ts';
import { normName } from './util/text.ts';

/**
 * Interest in a regulation follows the calendar: an inspection, a deadline, a revision. Two
 * weeks keeps what the organisation is busy with this month on top and lets last quarter's
 * subject go: after two months a reader counts for a twentieth.
 */
export const HALF_LIFE_DAYS = 14;
const DAY_MS = 86_400_000;
const HALF_LIFE_MS = HALF_LIFE_DAYS * DAY_MS;
/**
 * Where forward decay counts from. A double holds 2^1023, which is 39 years of 14-day
 * half-lives; long before that, one UPDATE dividing every weight by a constant moves the epoch.
 */
const EPOCH_MS = Date.UTC(2026, 0, 1);
/** A decayed sum below this is one reader two months ago or less: the row is dropped. */
const FORGET_BELOW = 0.05;
/** Position bias is corrected up to here; further down the page it is noise. */
const MAX_POSITION = 10;
/** Daily counts and the search log are kept this long: a year, to compare with the same season, and a month. */
const HISTORY_DAYS = 400;
const FLUSH_MS = 4000;
const UPKEEP_MS = 3_600_000;

/** What one event at time `at` adds to a stored weight. */
export const lift = (at: number = Date.now()): number => 2 ** ((at - EPOCH_MS) / HALF_LIFE_MS);
/** A stored weight as the decayed number of readers (or clicks) it stands for at time `at`. */
export const decayed = (weight: number, at: number = Date.now()): number => weight / lift(at);

/**
 * How much a click at a position counts. People look at the first result far more often than
 * the fifth, so the fifth being opened is stronger evidence; without this the first result
 * would collect clicks for being first and stay first for having clicks. The examination
 * curve 1 / log2(1 + position) is the discount DCG uses for the same reason.
 */
export const clickWeight = (position: number): number =>
  Math.log2(1 + Math.max(1, Math.min(MAX_POSITION, Math.round(position) || 1)));

export type Subject = 'article' | 'document';
/** What can be seen: a page, a file, or a thread of the community, whose count of readers is shown under it. */
export type Seeable = Subject | 'thread';
const ID = /^[a-z0-9_]{4,64}$/i;
const utcDay = (at: number = Date.now()): string => new Date(at).toISOString().slice(0, 10);

/* ───────────────────────── who, without saying who ───────────────────────── */

let salt: { day: string; value: Buffer } | undefined;

async function saltFor(day: string): Promise<Buffer> {
  if (salt?.day === day) return salt.value;
  // Several API processes may arrive at a new day together; the first to insert decides.
  await sql`insert into visit_salts (day, salt) values (${day}::date, ${randomBytes(16)}) on conflict (day) do nothing`;
  const [row] = await sql<{ salt: Buffer }[]>`select salt from visit_salts where day = ${day}::date`;
  salt = { day, value: row!.salt };
  return salt.value;
}

/** What tells one visitor from another: the account when signed in, otherwise the address and browser. */
export const visitorOf = (viewer: Viewer, address: string, userAgent: string): string =>
  viewer.userId ? `u:${viewer.userId}` : `g:${address}\n${userAgent}`;

const hashOf = (dailySalt: Buffer, visitor: string): string =>
  createHash('sha256').update(dailySalt).update(visitor).digest('hex').slice(0, 32);

/* ───────────────────────── recording ───────────────────────── */

interface Seen {
  type: Seeable;
  id: string;
  visitor: string;
}
interface Click extends Seen {
  type: Subject;
  searchId: string;
  position: number;
}
const seenPending = new Map<string, Seen>();
const clickPending = new Map<string, Click>();
let timer: NodeJS.Timeout | undefined;

const soon = () => {
  timer ??= setTimeout(() => void flushVisits(), FLUSH_MS);
  timer.unref();
};

/** A page was shown to a visitor. Returns at once; counted within a few seconds, once per visitor per day. */
export function seen(visitor: string, type: Seeable, id: string): void {
  if (!ID.test(id)) return;
  seenPending.set(`${type}\t${id}\t${visitor}`, { type, id, visitor });
  soon();
}

/** A search result was opened. The query is taken from the search's own log line, not from the browser. */
export function clicked(visitor: string, searchId: string, type: Subject, id: string, position: number): void {
  if (!ID.test(id) || !/^\d{1,18}$/.test(searchId)) return;
  clickPending.set(`${searchId}\t${type}\t${id}\t${visitor}`, { type, id, visitor, searchId, position });
  soon();
}

export async function flushVisits(): Promise<void> {
  if (timer) clearTimeout(timer);
  timer = undefined;
  if (seenPending.size === 0 && clickPending.size === 0) return;
  const views = [...seenPending.values()];
  const clicks = [...clickPending.values()];
  seenPending.clear();
  clickPending.clear();
  try {
    const day = utcDay();
    const dailySalt = await saltFor(day);
    const unit = lift();
    if (views.length) {
      const rows = views.map((v) => ({
        subject_type: v.type,
        subject_id: v.id,
        visitor: hashOf(dailySalt, v.visitor),
      }));
      // One statement: remember who is new today, count them by page, add them to the day's
      // count and to the decayed sum. Ids that name nothing are dropped by the joins.
      await sql`
        with v as (
          select distinct r.subject_type, r.subject_id, r.visitor
          from jsonb_to_recordset(${sql.json(rows as never)}) as r(subject_type text, subject_id text, visitor text)
          where (r.subject_type = 'article' and exists (select 1 from articles a where a.id = r.subject_id and a.status <> 'retired'))
             or (r.subject_type = 'document' and exists (select 1 from documents d where d.id = r.subject_id))
             or (r.subject_type = 'thread' and exists (select 1 from community_threads t where t.id = r.subject_id))
        ), fresh as (
          insert into visits_seen (day, key, visitor)
          select ${day}::date, 'v:' || subject_type || ':' || subject_id, decode(visitor, 'hex') from v
          on conflict do nothing returning key
        ), n as (
          select split_part(key, ':', 2) as subject_type, split_part(key, ':', 3) as subject_id, count(*)::int as n from fresh group by 1, 2
        ), threads as (
          -- A thread shows how many have read it: each reader once a day, as counted here.
          update community_threads t set views = t.views + n.n from n where n.subject_type = 'thread' and t.id = n.subject_id
        ), daily as (
          insert into usage_daily (subject_type, subject_id, kind, day, n)
          select subject_type, subject_id, 'reader', ${day}::date, n from n
          on conflict (subject_type, subject_id, kind, day) do update set n = usage_daily.n + excluded.n
        )
        insert into popularity (subject_type, subject_id, weight, touched)
        select subject_type, subject_id, n * ${unit}::double precision, ${day}::date from n
        on conflict (subject_type, subject_id) do update set weight = popularity.weight + excluded.weight, touched = excluded.touched`;
    }
    if (clicks.length) {
      const rows = clicks.map((c) => ({
        search_id: c.searchId,
        subject_type: c.type,
        subject_id: c.id,
        weight: clickWeight(c.position) * unit,
        visitor: hashOf(dailySalt, c.visitor),
      }));
      // One visitor opening the same result of the same query again the same day adds nothing.
      await sql`
        with c as (
          select distinct on (s.q_norm, r.subject_type, r.subject_id, r.visitor) s.q_norm, r.subject_type, r.subject_id, r.visitor, r.weight
          from jsonb_to_recordset(${sql.json(rows as never)}) as r(search_id bigint, subject_type text, subject_id text, weight double precision, visitor text)
          join search_log s on s.id = r.search_id
          where s.q_norm <> ''
        ), fresh as (
          insert into visits_seen (day, key, visitor)
          select ${day}::date, 'c:' || md5(q_norm) || ':' || subject_type || ':' || subject_id, decode(visitor, 'hex') from c
          on conflict do nothing returning key, visitor
        )
        insert into query_clicks (q_norm, subject_type, subject_id, weight, touched)
        select c.q_norm, c.subject_type, c.subject_id, sum(c.weight), ${day}::date
        from c join fresh f on f.key = 'c:' || md5(c.q_norm) || ':' || c.subject_type || ':' || c.subject_id and f.visitor = decode(c.visitor, 'hex')
        group by 1, 2, 3
        on conflict (q_norm, subject_type, subject_id) do update set weight = query_clicks.weight + excluded.weight, touched = excluded.touched`;
    }
  } catch (e) {
    // A lost count is not worth a failed request; say so and go on.
    log.warn('visits not recorded', { error: errorMessage(e), views: views.length, clicks: clicks.length });
  }
}

/* ───────────────────────── reading the signal ───────────────────────── */

/** Decayed readers of each given page, now. Pages nobody read lately are absent. */
export async function popularityOf(articleIds: string[]): Promise<Map<string, number>> {
  if (articleIds.length === 0) return new Map();
  const rows = await sql<{ id: string; weight: number }[]>`
    select subject_id as id, weight from popularity where subject_type = 'article' and subject_id = any(${articleIds})`;
  const now = Date.now();
  return new Map(rows.map((r) => [r.id, decayed(r.weight, now)]));
}

/** For one query: decayed, position-corrected clicks on each thing people opened after searching for it. Keys are "article:<id>" and "document:<id>". */
export async function clicksFor(q: string): Promise<Map<string, number>> {
  const norm = normName(q);
  if (!norm) return new Map();
  const rows = await sql<{ subject_type: string; subject_id: string; weight: number }[]>`
    select subject_type, subject_id, weight from query_clicks where q_norm = ${norm}`;
  const now = Date.now();
  return new Map(rows.map((r) => [`${r.subject_type}:${r.subject_id}`, decayed(r.weight, now)]));
}

/* ───────────────────────── upkeep ───────────────────────── */

/**
 * Forget what is over: yesterday's visitors and their salt, sums that have decayed to
 * nothing, and logs older than the history kept. Any API process may run it; a
 * transaction-level advisory lock makes the others skip.
 */
export async function upkeep(): Promise<void> {
  try {
    await sql.begin(async (tx) => {
      const [got] = await tx<
        { ok: boolean }[]
      >`select pg_try_advisory_xact_lock(hashtextextended('kiwi:popularity-upkeep', 0)) as ok`;
      if (!got?.ok) return;
      const today = utcDay();
      const gone = FORGET_BELOW * lift();
      await tx`delete from visits_seen where day < ${today}::date`;
      await tx`delete from visit_salts where day < ${today}::date`;
      await tx`delete from popularity where weight < ${gone}::double precision`;
      await tx`delete from query_clicks where weight < ${gone}::double precision`;
      await tx`delete from usage_daily where day < ${today}::date - ${HISTORY_DAYS}::int`;
      await tx`delete from click_log where at < now() - make_interval(days => ${HISTORY_DAYS})`;
      // What is kept of searches, and for how long, is search/query-log.ts's to say.
      await tx`update search_log set user_id = null where user_id is not null and at < now() - make_interval(days => ${SEARCH_READER_DAYS})`;
      await tx`delete from search_log where at < now() - make_interval(days => ${SEARCH_KEEP_DAYS})`;
    });
  } catch (e) {
    log.warn('popularity upkeep failed', { error: errorMessage(e) });
  }
}

/** Run the upkeep now and then every hour, for as long as this process lives. */
export function startUpkeep(): void {
  void upkeep();
  setInterval(() => void upkeep(), UPKEEP_MS).unref();
}
