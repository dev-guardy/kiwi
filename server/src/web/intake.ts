/**
 * Collecting web pages into a collection: the run of a web source, the fetch of one page,
 * and the politeness owed to the sites they come from.
 *
 *   web_run (lane light)  a web source's start addresses, and the pages it knows, queued to
 *                         be fetched; asked for by a person, or due by its re-check interval
 *   fetch   (lane web)    one page: robots.txt, the fetch, and what became of it
 *
 * What is fetched comes only from an administrator's configuration (the web source's start
 * addresses) and, in `follow` mode, from link targets inside its allow-list. Nothing a model
 * writes and nothing a page's text says can add an address or widen a rule.
 *
 * A fetched page goes in through the same door as an upload (ingest/upload.ts), so its
 * extraction, states and quality are the same as a file's. Its identity is its canonical
 * address: different bytes from a known address become a new version of the same source;
 * the same bytes become nothing, only `last_checked_at`; a page that stops answering is
 * marked gone, never deleted.
 *
 * Politeness is kept in the database, so it holds over every worker process: each request
 * books the next free moment of its host (web_hosts.next_at, at the source's rate or the
 * site's Crawl-delay if longer), and at most WEB_HOST_CONCURRENCY requests run at once per
 * host (web_host_leases). A fetch that has to wait is put back in the queue for that moment
 * (Defer); it does not hold a runner while it waits.
 */
import { readFileSync } from 'node:fs';
import type { BlockList } from 'node:net';
import { config } from '../config.ts';
import { sql, type Tx, withLock } from '../db.ts';
import { registerUpload } from '../ingest/upload.ts';
import { decodeText } from '../parse/encoding.ts';
import { declaredCharset } from '../parse/html.ts';
import { detectFormat, type FileFormat } from '../parse/index.ts';
import { formatSpec } from '../parse/registry.ts';
import { UnsupportedFormat } from '../parse/types.ts';
import { Defer, enqueue } from '../tasks/queue.ts';
import { BAND } from '../tasks/schedule.ts';
import { randomId, sha256 } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { networkList, type Resolver, systemResolver } from './address.ts';
import { type Fetched, type FetchPolicy, type FetchReason, FetchRefused, safeFetch } from './fetch.ts';
import { charsetOf, fileNameFor, readPage, robotsHeader } from './page.ts';
import { ROBOTS_MAX_BYTES, type Robots, robotsAllow, robotsFrom } from './robots.ts';
import { type AllowRules, allowedBy, canonicalUrl, hostKey, originOf, parseWebUrl } from './url.ts';

// ───────────────────────── who is asking ─────────────────────────

/** The product token robots.txt groups are matched against. */
export const PRODUCT_TOKEN = 'KiWiBot';
const VERSION = (() => {
  try {
    return (
      (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version?: string })
        .version ?? '0'
    );
  } catch {
    return '0';
  }
})();

/** Generic on purpose: the software and where the install says it lives, never a person. */
export const userAgent = (): string =>
  config.web.userAgent ?? `${PRODUCT_TOKEN}/${VERSION}${config.publicUrl ? ` (+${config.publicUrl})` : ''}`;
const ROBOTS_NAME = PRODUCT_TOKEN.toLowerCase();

let resolver: Resolver = systemResolver;
/** Answer host names some other way: tests, and installs whose DNS for crawling is not the system's. Every answer is still checked. */
export function useResolver(r: Resolver | undefined): void {
  resolver = r ?? systemResolver;
}

let opened: BlockList | undefined;
const openedNetworks = (): BlockList | undefined => {
  if (!config.web.privateNetworks.length) return undefined;
  opened ??= networkList(config.web.privateNetworks);
  return opened;
};

// ───────────────────────── sources ─────────────────────────

export interface WebSource {
  id: string;
  collection_id: string;
  name: string;
  origins: string[];
  path_prefixes: string[];
  start_urls: string[];
  mode: 'pages' | 'follow';
  max_depth: number;
  max_pages: number;
  max_bytes: number;
  per_minute: number;
  recheck_hours: number | null;
  enabled: boolean;
}

export const rulesOf = (s: Pick<WebSource, 'origins' | 'path_prefixes'>): AllowRules => ({
  origins: s.origins,
  path_prefixes: s.path_prefixes,
});

export function policyFor(
  s: Pick<WebSource, 'origins' | 'path_prefixes' | 'max_bytes'>,
  extra: Partial<FetchPolicy> = {},
): FetchPolicy {
  return {
    rules: rulesOf(s),
    resolver,
    opened: openedNetworks(),
    maxBytes: Math.min(s.max_bytes, config.web.maxBytes),
    maxRedirects: config.web.maxRedirects,
    connectMs: config.web.connectMs,
    totalMs: config.web.totalMs,
    userAgent: userAgent(),
    ...extra,
  };
}

/** An address as a page of this source would be known by, or undefined when the source does not allow it. */
export function pageAddress(
  s: Pick<WebSource, 'origins' | 'path_prefixes'>,
  href: string,
  base?: string,
): string | undefined {
  const p = parseWebUrl(href, base);
  if (!p.ok || !allowedBy(rulesOf(s), p.url)) return undefined;
  return canonicalUrl(p.url);
}

// ───────────────────────── robots.txt ─────────────────────────

const ROBOTS_KEEP_MS = 24 * 3600_000;
/** A robots.txt that could not be read is asked for again sooner: until then, nothing on that site is fetched. */
const ROBOTS_RETRY_MS = 10 * 60_000;

/** The kept robots.txt of an origin, while fresh. */
export async function keptRobots(origin: string): Promise<Robots | undefined> {
  const [r] = await sql<{ status: number | null; body: string | null; age_ms: number }[]>`
    select status, body, (extract(epoch from now() - fetched_at) * 1000)::float8 as age_ms from web_robots where origin = ${origin}`;
  if (!r) return undefined;
  const robots = robotsFrom(r.status, r.body, ROBOTS_NAME);
  return r.age_ms < (robots.kind === 'unavailable' ? ROBOTS_RETRY_MS : ROBOTS_KEEP_MS) ? robots : undefined;
}

/**
 * Fetch an origin's robots.txt, under the same rules as any fetch: its redirects stay inside
 * the source's origins. Returned with the status and text to keep; nothing is stored here.
 */
export async function fetchRobots(
  origin: string,
  s: Pick<WebSource, 'origins'>,
): Promise<{ robots: Robots; status: number | null; body: string | null }> {
  try {
    const r = await safeFetch(
      `${origin}/robots.txt`,
      policyFor(
        { origins: s.origins, path_prefixes: ['/'], max_bytes: ROBOTS_MAX_BYTES },
        { accept: 'text/plain,*/*;q=0.5' },
      ),
    );
    const body = r.status >= 200 && r.status < 300 ? Buffer.from(r.body).toString('utf8') : null;
    return { robots: robotsFrom(r.status, body, ROBOTS_NAME), status: r.status, body };
  } catch (e) {
    // A redirect out of the allow-list, a refused address, a failed connection: not readable, so nothing is fetched there.
    log.info('web: robots.txt not readable', { origin, error: errorMessage(e) });
    return { robots: { kind: 'unavailable' }, status: null, body: null };
  }
}

async function keepRobots(origin: string, status: number | null, body: string | null): Promise<void> {
  await sql`
    insert into web_robots (origin, status, body, fetched_at) values (${origin}, ${status}, ${body}, now())
    on conflict (origin) do update set status = excluded.status, body = excluded.body, fetched_at = now()`;
}

// ───────────────────────── politeness ─────────────────────────

/** The longest wait a site's Crawl-delay or Retry-After is honoured up to. */
const MAX_WAIT_MS = 3600_000;

/**
 * Book this page's turn at its host, or wait for the turn booked earlier. Returns when the
 * page may start now; otherwise throws Defer for the time left, and the queue brings the
 * task back then without counting an attempt.
 */
async function takeTurn(pageId: string, host: string, intervalMs: number): Promise<void> {
  const [page] = await sql<{ wait_ms: number | null }[]>`
    select (extract(epoch from slot_at - now()) * 1000)::float8 as wait_ms from web_pages where id = ${pageId}`;
  let wait = page?.wait_ms ?? null;
  // No turn yet, or one booked so long ago that the task that booked it must have been lost.
  if (wait === null || wait < -10 * 60_000) {
    await sql`insert into web_hosts (host) values (${host}) on conflict (host) do nothing`;
    const [booked] = await sql<{ wait_ms: number }[]>`
      with b as (
        update web_hosts set next_at = greatest(next_at, now()) + make_interval(secs => ${intervalMs / 1000})
        where host = ${host}
        returning next_at - make_interval(secs => ${intervalMs / 1000}) as slot
      )
      update web_pages set slot_at = (select slot from b) where id = ${pageId}
      returning (extract(epoch from slot_at - now()) * 1000)::float8 as wait_ms`;
    wait = booked?.wait_ms ?? 0;
  }
  if (wait > 50) throw new Defer(Math.ceil(wait), 'web: waiting for the host');
  // The turn has come; a request to the same host may still be running past it.
  const got = await withLock(`kiwi:web-host:${host}`, async (tx) => {
    await tx`delete from web_host_leases where host = ${host} and until < now()`;
    const [busy] = await tx<
      { n: number }[]
    >`select count(*)::int as n from web_host_leases where host = ${host} and page_id <> ${pageId}`;
    if ((busy?.n ?? 0) >= Math.max(1, config.web.hostConcurrency)) return false;
    await tx`
      insert into web_host_leases (host, page_id, until) values (${host}, ${pageId}, now() + make_interval(secs => ${config.web.totalMs / 1000 + 30}))
      on conflict (host, page_id) do update set until = excluded.until`;
    return true;
  });
  if (!got) throw new Defer(1000 + Math.floor(Math.random() * 1000), 'web: host busy');
}

async function endTurn(pageId: string, host: string): Promise<void> {
  await sql`delete from web_host_leases where host = ${host} and page_id = ${pageId}`;
  await sql`update web_pages set slot_at = null where id = ${pageId}`;
}

/** A site that asked for time (429, 503 with Retry-After): nothing else goes to it before then. */
async function holdHost(host: string, retryAfter: string | undefined): Promise<void> {
  const seconds = Number(retryAfter);
  const ms = Number.isFinite(seconds)
    ? seconds * 1000
    : retryAfter && Number.isFinite(Date.parse(retryAfter))
      ? Date.parse(retryAfter) - Date.now()
      : 60_000;
  const wait = Math.max(1000, Math.min(MAX_WAIT_MS, ms));
  await sql`update web_hosts set next_at = greatest(next_at, now() + make_interval(secs => ${wait / 1000})) where host = ${host}`;
}

// ───────────────────────── runs ─────────────────────────

const pagePriority = BAND.parse;

/** Queue one page to be fetched. `by`: a person asked for it, and the first fetch is theirs. */
export async function queueFetch(
  pageId: string,
  url: string,
  opts: { runId?: string; by?: string } = {},
  tx: Tx | typeof sql = sql,
): Promise<void> {
  let host = 'web';
  try {
    host = hostKey(new URL(url));
  } catch {
    /* refused when fetched */
  }
  await enqueue(
    'fetch',
    pageId,
    { pageId, ...(opts.runId ? { runId: opts.runId } : {}), ...(opts.by ? { by: opts.by } : {}) },
    { priority: pagePriority, scope: `web:${host}` },
    tx,
  );
}

/** Whether a page's source is there, turned on, and allows the page's address as its rules are now: what a fetch of it checks first (fetchTask). */
export async function stillFetches(tx: Tx, sourceId: string | null, url: string): Promise<boolean> {
  if (!sourceId) return false;
  const [held] = await tx<
    Pick<WebSource, 'origins' | 'path_prefixes' | 'enabled'>[]
  >`select origins, path_prefixes, enabled from web_sources where id = ${sourceId}`;
  const p = parseWebUrl(url);
  return !!held?.enabled && p.ok && allowedBy(rulesOf(held), p.url);
}

/** Put a page in a collection under a source, unless it is known there already (by its address or as an alias). Returns its id if added. */
async function addPage(
  tx: Tx,
  s: WebSource,
  url: string,
  depth: number,
  from: string | null,
  by: string | null,
  runId: string | null,
): Promise<{ id: string; added: boolean } | undefined> {
  const [known] = await tx<{ id: string; url: string; source_id: string | null }[]>`
    select id, url, source_id from web_pages where collection_id = ${s.collection_id} and (url = ${url} or ${url} = any(aliases)) limit 1`;
  if (known) {
    // A page whose source would not fetch it (taken away, turned off, narrowed since) is taken up by
    // the next source that allows it: left where it is, every fetch of it would be skipped.
    if (known.source_id !== s.id && !(await stillFetches(tx, known.source_id, known.url)))
      await tx`update web_pages set source_id = ${s.id} where id = ${known.id}`;
    return { id: known.id, added: false };
  }
  const id = randomId('wpg');
  const [row] = await tx<{ id: string }[]>`
    insert into web_pages (id, collection_id, source_id, url, depth, found_from, added_by, run_id)
    values (${id}, ${s.collection_id}, ${s.id}, ${url}, ${depth}, ${from}, ${by}, ${runId})
    on conflict (collection_id, url) do nothing returning id`;
  return row ? { id: row.id, added: true } : undefined;
}

export async function loadSource(id: string): Promise<WebSource | undefined> {
  const [s] = await sql<WebSource[]>`
    select id, collection_id, name, origins, path_prefixes, start_urls, mode, max_depth, max_pages, max_bytes, per_minute, recheck_hours, enabled
    from web_sources where id = ${id}`;
  return s;
}

/** Ask for a run of a source now. */
export async function queueRun(sourceId: string, by?: string): Promise<void> {
  await enqueue('web_run', sourceId, { sourceId, ...(by ? { by } : {}) }, { priority: pagePriority });
}

/** Sources whose re-check is due, queued for a run. A source is checked on a schedule only after its first run, which a person starts. */
export async function queueDueRuns(): Promise<number> {
  const due = await sql<{ id: string }[]>`
    select s.id from web_sources s
    where s.enabled and s.recheck_hours is not null and s.last_run_at is not null and s.next_run_at <= now()
      and not exists (select 1 from tasks t where t.kind = 'web_run' and t.key = s.id and t.status in ('queued', 'running'))
    limit 100`;
  for (const s of due) await queueRun(s.id);
  return due.length;
}

/**
 * A run: the start addresses taken in as pages, and the pages the source checks queued to
 * be fetched, at most `max_pages`. In `pages` mode those are the start addresses and the
 * addresses added by hand; in `follow` mode also the pages found within `max_depth` links.
 */
export async function runTask(payload: Record<string, unknown>): Promise<unknown> {
  const s = await loadSource(String(payload.sourceId));
  if (!s) return { skipped: 'web source not found' };
  if (!s.enabled) return { skipped: 'web source turned off' };
  const runId = randomId('run');
  const queued = await withLock(`kiwi:web-source:${s.id}`, async (tx) => {
    await tx`
      update web_sources set last_run_id = ${runId}, last_run_at = now(),
        next_run_at = case when recheck_hours is null then null else now() + make_interval(hours => recheck_hours) end
      where id = ${s.id}`;
    for (const start of s.start_urls) {
      const url = pageAddress(s, start);
      if (url) await addPage(tx, s, url, 0, null, null, runId);
    }
    const pages = await tx<{ id: string; url: string }[]>`
      select id, url from web_pages
      where source_id = ${s.id} and (depth = 0 or (${s.mode} = 'follow' and depth <= ${s.max_depth}))
      order by depth, created_at limit ${s.max_pages}`;
    if (pages.length) await tx`update web_pages set run_id = ${runId} where id = any(${pages.map((p) => p.id)})`;
    for (const p of pages) await queueFetch(p.id, p.url, { runId }, tx);
    return pages.length;
  });
  return { run: runId, queued };
}

// ───────────────────────── one page ─────────────────────────

interface PageRow {
  id: string;
  collection_id: string;
  source_id: string | null;
  url: string;
  depth: number;
  sha256: string | null;
  version_id: string | null;
  etag: string | null;
  last_modified: string | null;
  final_url: string | null;
  misses: number;
}

type Outcome = {
  state: 'fetched' | 'unchanged' | 'skipped' | 'failed' | 'gone';
  reason?: string | null;
  detail?: string | null;
};

/** Refusals that a rule or a limit made: the same fetch would be refused again. */
const RULE_REFUSALS = new Set<FetchReason>([
  'invalid',
  'scheme',
  'credentials',
  'odd_address',
  'port',
  'not_allowed',
  'redirect_not_allowed',
  'redirects',
  'private',
  'loopback',
  'link_local',
  'reserved',
  'mapped',
  'multicast',
  'unspecified',
  'too_large',
  'encoding',
]);

async function record(
  page: PageRow,
  o: Outcome,
  f: Partial<{
    fetched: Fetched;
    sha256: string;
    versionId: string;
    changed: boolean;
    runId: string;
    url: string;
  }> = {},
): Promise<void> {
  const r = f.fetched;
  await sql`
    update web_pages set
      state = ${o.state}, reason = ${o.reason ?? null}, detail = ${o.detail?.slice(0, 500) ?? null},
      http_status = coalesce(${r?.status ?? null}::int, http_status),
      final_url = coalesce(${r?.finalUrl ?? null}, final_url),
      etag = case when ${!!r && r.status !== 304} then ${r?.headers.etag ?? null} else etag end,
      last_modified = case when ${!!r && r.status !== 304} then ${r?.headers.lastModified ?? null} else last_modified end,
      sha256 = coalesce(${f.sha256 ?? null}, sha256),
      version_id = coalesce(${f.versionId ?? null}, version_id),
      misses = case when ${o.state === 'gone' || (o.state === 'failed' && (r?.status === 404 || r?.status === 410))} then misses + 1 when ${!!r} then 0 else misses end,
      gone_at = case when ${o.state === 'gone'} then coalesce(gone_at, now()) when ${!!r && r.status < 400} then null else gone_at end,
      fetches = fetches + ${r ? 1 : 0},
      first_fetched_at = case when ${!!f.versionId} then coalesce(first_fetched_at, now()) else first_fetched_at end,
      last_checked_at = case when ${!!r} then now() else last_checked_at end,
      last_changed_at = case when ${!!f.changed} then now() else last_changed_at end,
      checked_run = coalesce(${f.runId ?? null}, checked_run)
    where id = ${page.id}`;
}

/** Fetch one page, and take in what it holds if it is new. */
export async function fetchTask(payload: Record<string, unknown>): Promise<unknown> {
  const pageId = String(payload.pageId);
  const by = typeof payload.by === 'string' ? payload.by : undefined;
  const runId = typeof payload.runId === 'string' ? payload.runId : undefined;
  const [page] = await sql<PageRow[]>`
    select id, collection_id, source_id, url, depth, sha256, version_id, etag, last_modified, final_url, misses from web_pages where id = ${pageId}`;
  if (!page) return { skipped: 'page not found' };
  const s = page.source_id ? await loadSource(page.source_id) : undefined;
  if (!s) {
    await record(page, { state: 'skipped', reason: 'no_source' }, { runId });
    return { skipped: 'no web source' };
  }
  if (!s.enabled) return { skipped: 'web source turned off' };
  // The rules as they are now: an administrator may have narrowed them since the page was found.
  const parsed = parseWebUrl(page.url);
  if (!parsed.ok || !allowedBy(rulesOf(s), parsed.url)) {
    await record(page, { state: 'skipped', reason: parsed.ok ? 'not_allowed' : parsed.why }, { runId });
    return { state: 'skipped', reason: 'not_allowed' };
  }
  const url = parsed.url;
  const host = hostKey(url);
  const origin = originOf(url);
  const kept = await keptRobots(origin);
  const delay =
    kept?.kind === 'rules' && kept.rules.crawlDelay ? Math.min(MAX_WAIT_MS, kept.rules.crawlDelay * 1000) : 0;
  const interval = Math.max(60_000 / Math.max(1, s.per_minute), delay);

  await takeTurn(page.id, host, interval);
  try {
    if (!kept) {
      // This turn goes to robots.txt; the page waits for the next one.
      const got = await fetchRobots(origin, s);
      await keepRobots(origin, got.status, got.body);
      throw new Defer(Math.ceil(interval), 'web: robots.txt read first');
    }
    const robots = kept;
    if (!robotsAllow(robots, `${url.pathname}${url.search}`)) {
      const reason = robots.kind === 'unavailable' ? 'robots_unavailable' : 'robots';
      await record(page, { state: 'skipped', reason }, { runId });
      return { state: 'skipped', reason };
    }
    let fetched: Fetched;
    try {
      fetched = await safeFetch(
        page.url,
        policyFor(s, {
          conditional: { url: page.final_url ?? page.url, etag: page.etag, lastModified: page.last_modified },
        }),
      );
    } catch (e) {
      if (!(e instanceof FetchRefused)) throw e;
      if (RULE_REFUSALS.has(e.reason)) {
        await record(page, { state: 'skipped', reason: e.reason, detail: e.detail }, { runId });
        return { state: 'skipped', reason: e.reason };
      }
      // Time, the network, DNS: worth another try, which the queue makes.
      await record(page, { state: 'failed', reason: e.reason, detail: e.detail }, { runId });
      throw e;
    }
    return await settle(s, page, fetched, { by, runId, host });
  } finally {
    await endTurn(page.id, host);
  }
}

/** What a fetch's answer means for the page. */
async function settle(
  s: WebSource,
  page: PageRow,
  r: Fetched,
  ctx: { by?: string; runId?: string; host: string },
): Promise<unknown> {
  const { runId } = ctx;
  if (r.status === 304) {
    await record(page, { state: 'unchanged' }, { fetched: r, runId });
    return { state: 'unchanged', status: 304 };
  }
  if (r.status === 404 || r.status === 410) {
    const gone = page.misses + 1 >= config.web.goneAfter;
    await record(
      page,
      gone
        ? { state: 'gone', reason: 'http', detail: String(r.status) }
        : { state: 'failed', reason: 'http', detail: String(r.status) },
      { fetched: r, runId },
    );
    return { state: gone ? 'gone' : 'failed', status: r.status };
  }
  if (r.status === 429 || r.status >= 500) {
    if (r.status === 429 || r.status === 503) await holdHost(ctx.host, r.headers.retryAfter);
    await record(page, { state: 'failed', reason: 'http', detail: String(r.status) }, { fetched: r, runId });
    throw new Error(`web: ${r.status} from ${ctx.host}`);
  }
  if (r.status < 200 || r.status >= 300) {
    await record(page, { state: 'failed', reason: 'http', detail: String(r.status) }, { fetched: r, runId });
    return { state: 'failed', status: r.status };
  }

  const mime = r.headers.contentType?.split(';')[0]?.trim().toLowerCase();
  if (mime && /^(?:video|audio|font)\//.test(mime)) {
    await record(page, { state: 'skipped', reason: 'type', detail: mime }, { fetched: r, runId });
    return { state: 'skipped', reason: 'type' };
  }
  const filename = fileNameFor(r.finalUrl, mime, r.headers.contentDisposition);
  let format: FileFormat;
  try {
    format = detectFormat(r.body, filename);
  } catch (e) {
    if (!(e instanceof UnsupportedFormat)) throw e;
    await record(page, { state: 'skipped', reason: 'format', detail: e.reason }, { fetched: r, runId });
    return { state: 'skipped', reason: 'format' };
  }
  // An archive or a mail would take in files of its own under this address: not from the web.
  if (formatSpec(format)?.container) {
    await record(page, { state: 'skipped', reason: 'container', detail: format }, { fetched: r, runId });
    return { state: 'skipped', reason: 'container' };
  }

  const header = robotsHeader(r.headers.robotsTag, ROBOTS_NAME);
  const signals =
    format === 'html'
      ? readPage(
          decodeText(r.body, declaredCharset(r.body) ?? charsetOf(r.headers.contentType)),
          r.finalUrl,
          ROBOTS_NAME,
        )
      : undefined;
  const noindex = header.noindex || !!signals?.noindex;
  const nofollow = header.nofollow || !!signals?.nofollow;
  let found: { added: number; over: number } | undefined;
  if (signals && !nofollow && s.mode === 'follow' && page.depth < s.max_depth)
    found = await addLinks(s, page, signals.links, runId ?? null);

  if (noindex) {
    await record(page, { state: 'skipped', reason: 'noindex' }, { fetched: r, runId });
    return { state: 'skipped', reason: 'noindex', ...found };
  }

  // The page's identity: its canonical link, else where its redirects ended, when the source allows that address.
  const preferred = [signals?.canonical, r.finalUrl]
    .map((u) => (u ? pageAddress(s, u) : undefined))
    .find((u) => u !== undefined);
  if (preferred && preferred !== page.url) {
    const [other] = await sql<{ id: string }[]>`
      select id from web_pages where collection_id = ${page.collection_id} and id <> ${page.id} and (url = ${preferred} or ${preferred} = any(aliases)) limit 1`;
    if (other) {
      await record(page, { state: 'skipped', reason: 'alias', detail: preferred }, { fetched: r, runId });
      return { state: 'skipped', reason: 'alias', of: other.id, ...found };
    }
    await sql`update web_pages set url = ${preferred}, aliases = array_append(array_remove(aliases, ${page.url}), ${page.url}) where id = ${page.id}`;
    page.url = preferred;
  }

  const hash = sha256(r.body);
  if (hash === page.sha256) {
    await record(page, { state: 'unchanged' }, { fetched: r, runId });
    return { state: 'unchanged', ...found };
  }
  // A new version of a known page joins the source its previous version is in now (a person may have moved it).
  let documentId: string | undefined;
  if (page.version_id) {
    const [prev] = await sql<
      { document_id: string | null; status: string }[]
    >`select document_id, status from document_versions where id = ${page.version_id}`;
    if (prev && !prev.document_id && (prev.status === 'uploaded' || prev.status === 'parsed'))
      throw new Defer(60_000, 'web: the previous version is still being read');
    documentId = prev?.document_id ?? undefined;
  }
  // Content its source had before and has no longer (A → B → A): taken in again as an edition of its own, so the
  // source says what the page says now. Named by the first version that had it; none when the source has it now.
  let sameAs: string | undefined;
  if (documentId) {
    const had = await sql<{ id: string; current: string | null }[]>`
      select v.id, d.current_version_id as current from document_versions v join documents d on d.id = v.document_id
      where v.collection_id = ${page.collection_id} and v.document_id = ${documentId} and v.sha256 = ${hash} and v.status = 'linked'
      order by v.created_at`;
    if (had.length && !had.some((v) => v.id === v.current)) sameAs = had[0]!.id;
  }
  const fetchedAt = new Date().toISOString();
  const taken = await registerUpload({
    collectionId: page.collection_id,
    filename,
    data: r.body,
    userId: ctx.by,
    // Fetched on a schedule or by a run, nobody handed it in: a file removed on purpose stays removed.
    unattended: !ctx.by,
    mime: r.headers.contentType,
    source: page.url,
    documentId,
    sameAs,
    web: {
      url: page.url,
      final_url: r.finalUrl,
      fetched_at: fetchedAt,
      status: r.status,
      etag: r.headers.etag ?? null,
      last_modified: r.headers.lastModified ?? null,
      content_type: r.headers.contentType ?? null,
    },
  });
  if (taken.removed) {
    await record(page, { state: 'skipped', reason: 'removed' }, { fetched: r, runId, sha256: hash });
    return { state: 'skipped', reason: 'removed', ...found };
  }
  if (taken.duplicate) {
    await record(
      page,
      { state: 'unchanged', reason: 'duplicate', detail: taken.versionId },
      { fetched: r, runId, sha256: hash, versionId: taken.versionId },
    );
    return { state: 'unchanged', duplicate: taken.versionId, ...found };
  }
  await record(
    page,
    { state: 'fetched', ...(sameAs ? { reason: 'returned', detail: sameAs } : {}) },
    { fetched: r, runId, sha256: hash, versionId: taken.versionId, changed: true },
  );
  log.info('web: page taken in', { page: page.id, version: taken.versionId, ...(sameAs ? { same_as: sameAs } : {}) });
  return { state: 'fetched', version: taken.versionId, ...(sameAs ? { same_as: sameAs } : {}), ...found };
}

/** Links of a page in `follow` mode: inside the allow-list, one level deeper, while the source has room. */
async function addLinks(
  s: WebSource,
  page: PageRow,
  links: string[],
  runId: string | null,
): Promise<{ added: number; over: number }> {
  const urls = [...new Set(links.map((l) => pageAddress(s, l)).filter((u): u is string => !!u && u !== page.url))];
  if (!urls.length) return { added: 0, over: 0 };
  try {
    return await withLock(`kiwi:web-source:${s.id}`, async (tx) => {
      const [{ n } = { n: 0 }] = await tx<
        { n: number }[]
      >`select count(*)::int as n from web_pages where source_id = ${s.id}`;
      let room = s.max_pages - n;
      let added = 0;
      let over = 0;
      for (const u of urls) {
        if (room <= 0) {
          const [known] =
            await tx`select 1 from web_pages where collection_id = ${s.collection_id} and (url = ${u} or ${u} = any(aliases))`;
          if (!known) over++;
          continue;
        }
        const r = await addPage(tx, s, u, page.depth + 1, page.id, null, runId);
        if (r?.added) {
          added++;
          room--;
          await queueFetch(r.id, u, runId ? { runId } : {}, tx);
        }
      }
      return { added, over };
    });
  } catch (e) {
    log.warn('web: links not added', { page: page.id, error: errorMessage(e) });
    return { added: 0, over: 0 };
  }
}
