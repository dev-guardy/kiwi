/**
 * Web sources as an administrator manages them: their rules checked, stored and changed,
 * what a run did, a dry run that fetches no page, and one address added by hand.
 *
 * A web source belongs to a collection, so what it collects is read by that collection's
 * readers and nobody else. Web intake is off until a source exists: there is no default
 * allow-list, and no rule here widens one.
 */
import { config } from '../config.ts';
import { sql, withLock } from '../db.ts';
import { randomId } from '../util/ids.ts';
import { checkAddress, networkList, resolveHost } from './address.ts';
import {
  fetchRobots,
  keptRobots,
  pageAddress,
  policyFor,
  queueFetch,
  queueRun,
  rulesOf,
  stillFetches,
  type WebSource,
} from './intake.ts';
import { type Robots, robotsAllow } from './robots.ts';
import {
  allowedBy,
  canonicalUrl,
  normaliseOrigin,
  normalisePrefix,
  originOf,
  parseWebUrl,
  type RuleProblem,
} from './url.ts';

export const LIMITS = {
  origins: 20,
  prefixes: 20,
  startUrls: 100,
  maxDepth: 10,
  maxPages: 10_000,
  perMinute: 600,
  recheckHours: 8760,
} as const;

export const DEFAULTS = { mode: 'pages', max_depth: 1, max_pages: 50, max_mb: 10, per_minute: 12 } as const;

export type SourceRules = Omit<WebSource, 'id' | 'collection_id'>;

export type Problem =
  | RuleProblem
  | { field: 'name'; why: 'empty' | 'too_long' }
  | { field: 'mode'; why: 'invalid' }
  | {
      field: 'max_depth' | 'max_pages' | 'max_mb' | 'per_minute' | 'recheck_hours';
      why: 'range';
      min: number;
      max: number;
    };

const list = (v: unknown): string[] =>
  (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\r?\n/) : [])
    .filter((x): x is string => typeof x === 'string')
    .map((x) => x.trim())
    .filter(Boolean);

function int(v: unknown, fallback: number): number | undefined {
  if (v === undefined || v === null || v === '') return fallback;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isInteger(n) ? n : undefined;
}

/**
 * Check what an administrator typed, and put it in the form that is stored. `base` is the
 * stored source when changing one: what the input leaves out stays as it was.
 */
export function checkRules(
  input: Record<string, unknown>,
  base?: SourceRules,
): { ok: true; rules: SourceRules } | { ok: false; problems: Problem[] } {
  const problems: Problem[] = [];
  const has = (k: string) => input[k] !== undefined;

  const name = has('name') ? String(input.name ?? '').trim() : (base?.name ?? '');
  if (!name) problems.push({ field: 'name', why: 'empty' });
  else if (name.length > 120 || /[\u0000-\u001f\u007f]/.test(name)) problems.push({ field: 'name', why: 'too_long' });

  const origins: string[] = [];
  // Origins refused for their address: start addresses on them are not reported a second time as outside.
  const refusedOrigins = new Set<string>();
  const rawOrigins = has('origins') ? list(input.origins) : (base?.origins ?? []);
  if (!rawOrigins.length) problems.push({ field: 'origins', why: 'empty' });
  if (rawOrigins.length > LIMITS.origins) problems.push({ field: 'origins', why: 'too_many' });
  for (const o of rawOrigins.slice(0, LIMITS.origins)) {
    const n = normaliseOrigin(o);
    if (!n.ok) problems.push({ field: 'origins', why: n.why, value: o });
    else if (!origins.includes(n.origin)) {
      // An address written as a number has to be one the fetcher may connect to.
      const host = new URL(n.origin).hostname.replace(/^\[|\]$/g, '');
      if (/^[\d.]+$|:/.test(host) && !checkAddress(host, openedFor()).ok) {
        problems.push({ field: 'origins', why: 'invalid', value: o });
        refusedOrigins.add(n.origin);
      } else origins.push(n.origin);
    }
  }

  const rawPrefixes = has('path_prefixes') ? list(input.path_prefixes) : (base?.path_prefixes ?? ['/']);
  const path_prefixes: string[] = [];
  if (rawPrefixes.length > LIMITS.prefixes) problems.push({ field: 'path_prefixes', why: 'too_many' });
  for (const p of rawPrefixes.slice(0, LIMITS.prefixes)) {
    const n = normalisePrefix(p);
    if (!n) problems.push({ field: 'path_prefixes', why: 'invalid', value: p });
    else if (!path_prefixes.includes(n)) path_prefixes.push(n);
  }
  if (!path_prefixes.length && !rawPrefixes.length) path_prefixes.push('/');

  const rawStarts = has('start_urls') ? list(input.start_urls) : (base?.start_urls ?? []);
  const start_urls: string[] = [];
  if (!rawStarts.length) problems.push({ field: 'start_urls', why: 'empty' });
  if (rawStarts.length > LIMITS.startUrls) problems.push({ field: 'start_urls', why: 'too_many' });
  for (const u of rawStarts.slice(0, LIMITS.startUrls)) {
    const p = parseWebUrl(u);
    if (!p.ok) problems.push({ field: 'start_urls', why: p.why, value: u });
    else if (!allowedBy({ origins, path_prefixes }, p.url)) {
      if (!refusedOrigins.has(originOf(p.url))) problems.push({ field: 'start_urls', why: 'outside', value: u });
    } else {
      const c = canonicalUrl(p.url);
      if (!start_urls.includes(c)) start_urls.push(c);
    }
  }

  const mode = has('mode') ? input.mode : (base?.mode ?? DEFAULTS.mode);
  if (mode !== 'pages' && mode !== 'follow') problems.push({ field: 'mode', why: 'invalid' });

  const ranged = (
    field: 'max_depth' | 'max_pages' | 'max_mb' | 'per_minute',
    fallback: number,
    min: number,
    max: number,
  ): number => {
    const n = int(input[field], fallback);
    if (n === undefined || n < min || n > max) {
      problems.push({ field, why: 'range', min, max });
      return fallback;
    }
    return n;
  };
  const maxMb = Math.max(1, Math.floor(config.web.maxBytes / 1024 / 1024));
  const max_depth = ranged('max_depth', base?.max_depth ?? DEFAULTS.max_depth, 0, LIMITS.maxDepth);
  const max_pages = ranged('max_pages', base?.max_pages ?? DEFAULTS.max_pages, 1, LIMITS.maxPages);
  const max_mb = ranged(
    'max_mb',
    base ? Math.max(1, Math.round(base.max_bytes / 1024 / 1024)) : Math.min(DEFAULTS.max_mb, maxMb),
    1,
    maxMb,
  );
  const per_minute = ranged('per_minute', base?.per_minute ?? DEFAULTS.per_minute, 1, LIMITS.perMinute);

  let recheck_hours: number | null = base?.recheck_hours ?? null;
  if (has('recheck_hours')) {
    if (input.recheck_hours === null || input.recheck_hours === '' || input.recheck_hours === 0) recheck_hours = null;
    else {
      const n = int(input.recheck_hours, 0);
      if (n === undefined || n < 1 || n > LIMITS.recheckHours)
        problems.push({ field: 'recheck_hours', why: 'range', min: 1, max: LIMITS.recheckHours });
      else recheck_hours = n;
    }
  }
  const enabled = has('enabled') ? input.enabled !== false : (base?.enabled ?? true);
  if (problems.length) return { ok: false, problems };
  return {
    ok: true,
    rules: {
      name,
      origins,
      path_prefixes,
      start_urls,
      mode: mode as 'pages' | 'follow',
      max_depth,
      max_pages,
      max_bytes: max_mb * 1024 * 1024,
      per_minute,
      recheck_hours,
      enabled,
    },
  };
}

let opened: ReturnType<typeof networkList> | undefined;
const openedFor = () => {
  if (!config.web.privateNetworks.length) return undefined;
  opened ??= networkList(config.web.privateNetworks);
  return opened;
};

// ───────────────────────── stored ─────────────────────────

export async function createSource(collectionId: string, rules: SourceRules, by: string | null): Promise<string> {
  const id = randomId('wsrc');
  await sql`
    insert into web_sources (id, collection_id, name, origins, path_prefixes, start_urls, mode, max_depth, max_pages, max_bytes, per_minute, recheck_hours, enabled, created_by)
    values (${id}, ${collectionId}, ${rules.name}, ${rules.origins}, ${rules.path_prefixes}, ${rules.start_urls}, ${rules.mode}, ${rules.max_depth}, ${rules.max_pages},
            ${rules.max_bytes}, ${rules.per_minute}, ${rules.recheck_hours}, ${rules.enabled}, ${by})`;
  return id;
}

export async function updateSource(id: string, rules: SourceRules): Promise<void> {
  await sql`
    update web_sources set name = ${rules.name}, origins = ${rules.origins}, path_prefixes = ${rules.path_prefixes}, start_urls = ${rules.start_urls},
      mode = ${rules.mode}, max_depth = ${rules.max_depth}, max_pages = ${rules.max_pages}, max_bytes = ${rules.max_bytes}, per_minute = ${rules.per_minute},
      recheck_hours = ${rules.recheck_hours}, enabled = ${rules.enabled}, updated_at = now(),
      next_run_at = case when ${rules.recheck_hours}::int is null or last_run_at is null then null else last_run_at + make_interval(hours => ${rules.recheck_hours ?? 0}) end
    where id = ${id}`;
}

/** Take a web source away. Its pages and the versions taken in from them stay: they are sources of the wiki now, and keep their identity. */
export async function deleteSource(id: string): Promise<void> {
  await sql`delete from tasks where kind in ('web_run') and key = ${id} and status = 'queued'`;
  await sql`delete from tasks where kind = 'fetch' and status = 'queued' and key in (select id from web_pages where source_id = ${id})`;
  await sql`delete from web_sources where id = ${id}`;
}

export type PageState = 'queued' | 'fetched' | 'unchanged' | 'skipped' | 'failed' | 'gone';
export const PAGE_STATES: readonly PageState[] = ['fetched', 'unchanged', 'skipped', 'failed', 'gone', 'queued'];

export interface SourceStatus extends WebSource {
  created_at: string;
  last_run_at: string | null;
  next_run_at: string | null;
  pages: number;
  /** Every page by its last state. */
  states: Partial<Record<PageState, number>>;
  /** The last run: pages it checked, by what came of them; `waiting` not checked yet. */
  last_run: {
    id: string;
    at: string;
    checked: number;
    waiting: number;
    states: Partial<Record<PageState, number>>;
    reasons: Array<{ state: PageState; reason: string; detail: string | null; n: number }>;
  } | null;
  /** Whether a run is queued or running now. */
  running: boolean;
  full: boolean;
}

export async function listSources(collectionId: string): Promise<SourceStatus[]> {
  const rows = await sql<
    Array<
      WebSource & {
        created_at: Date;
        last_run_at: Date | null;
        next_run_at: Date | null;
        last_run_id: string | null;
        running: boolean;
      }
    >
  >`
    select s.id, s.collection_id, s.name, s.origins, s.path_prefixes, s.start_urls, s.mode, s.max_depth, s.max_pages, s.max_bytes, s.per_minute, s.recheck_hours, s.enabled,
           s.created_at, s.last_run_at, s.next_run_at, s.last_run_id,
           exists (select 1 from tasks t where t.status in ('queued', 'running') and ((t.kind = 'web_run' and t.key = s.id)
                   or (t.kind = 'fetch' and t.key in (select p.id from web_pages p where p.source_id = s.id)))) as running
    from web_sources s where s.collection_id = ${collectionId} order by s.created_at`;
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const states = await sql<{ source_id: string; state: PageState; n: number }[]>`
    select source_id, state, count(*)::int as n from web_pages where source_id = any(${ids}) group by source_id, state`;
  const lastRuns = rows.map((r) => r.last_run_id).filter((x): x is string => !!x);
  const last = lastRuns.length
    ? await sql<
        {
          run_id: string;
          state: PageState;
          reason: string | null;
          detail: string | null;
          checked: boolean;
          n: number;
        }[]
      >`
        select run_id, state, coalesce(reason, '') as reason, case when reason = 'http' then detail end as detail,
               checked_run is not distinct from run_id as checked, count(*)::int as n
        from web_pages where run_id = any(${lastRuns}) group by 1, 2, 3, 4, 5`
    : [];
  return rows.map((r) => {
    const own = states.filter((x) => x.source_id === r.id);
    const run = last.filter((x) => x.run_id === r.last_run_id);
    const byState: Partial<Record<PageState, number>> = {};
    for (const x of run.filter((x) => x.checked)) byState[x.state] = (byState[x.state] ?? 0) + x.n;
    const pages = own.reduce((n, x) => n + x.n, 0);
    const { last_run_id, ...rest } = r;
    return {
      ...rest,
      created_at: r.created_at.toISOString(),
      last_run_at: r.last_run_at?.toISOString() ?? null,
      next_run_at: r.next_run_at?.toISOString() ?? null,
      pages,
      states: Object.fromEntries(own.map((x) => [x.state, x.n])),
      last_run:
        last_run_id && r.last_run_at
          ? {
              id: last_run_id,
              at: r.last_run_at.toISOString(),
              checked: run.filter((x) => x.checked).reduce((n, x) => n + x.n, 0),
              waiting: run.filter((x) => !x.checked).reduce((n, x) => n + x.n, 0),
              states: byState,
              reasons: run
                .filter(
                  (x) => x.checked && x.reason && (x.state === 'skipped' || x.state === 'failed' || x.state === 'gone'),
                )
                .map((x) => ({ state: x.state, reason: x.reason!, detail: x.detail, n: x.n })),
            }
          : null,
      full: pages >= r.max_pages,
    };
  });
}

export interface PageView {
  id: string;
  url: string;
  depth: number;
  state: PageState;
  reason: string | null;
  detail: string | null;
  http_status: number | null;
  version_id: string | null;
  document_id: string | null;
  added_by: string | null;
  last_checked_at: string | null;
  last_changed_at: string | null;
  gone_at: string | null;
}

export async function listPages(
  sourceId: string,
  opts: { state?: PageState; offset?: number; limit?: number } = {},
): Promise<{ pages: PageView[]; total: number }> {
  const limit = Math.max(1, Math.min(200, opts.limit ?? 50));
  const offset = Math.max(0, opts.offset ?? 0);
  const state = opts.state ?? null;
  const [{ total } = { total: 0 }] = await sql<{ total: number }[]>`
    select count(*)::int as total from web_pages where source_id = ${sourceId} and (${state}::text is null or state = ${state})`;
  const rows = await sql<
    Array<
      Omit<PageView, 'last_checked_at' | 'last_changed_at' | 'gone_at'> & {
        last_checked_at: Date | null;
        last_changed_at: Date | null;
        gone_at: Date | null;
      }
    >
  >`
    select p.id, p.url, p.depth, p.state, p.reason, p.detail, p.http_status, p.version_id, v.document_id, p.added_by, p.last_checked_at, p.last_changed_at, p.gone_at
    from web_pages p left join document_versions v on v.id = p.version_id
    where p.source_id = ${sourceId} and (${state}::text is null or p.state = ${state})
    order by (p.state in ('failed', 'skipped', 'gone')) desc, p.depth, p.created_at
    limit ${limit} offset ${offset}`;
  return {
    total,
    pages: rows.map((p) => ({
      ...p,
      last_checked_at: p.last_checked_at?.toISOString() ?? null,
      last_changed_at: p.last_changed_at?.toISOString() ?? null,
      gone_at: p.gone_at?.toISOString() ?? null,
    })),
  };
}

/** Fetch again the pages of a source that failed, and those a robots.txt that could not be read held back. */
export async function retryFailed(sourceId: string): Promise<number> {
  const pages = await sql<{ id: string; url: string }[]>`
    select id, url from web_pages where source_id = ${sourceId} and (state = 'failed' or (state = 'skipped' and reason = 'robots_unavailable'))`;
  for (const p of pages) await queueFetch(p.id, p.url);
  return pages.length;
}

export { queueRun };

// ───────────────────────── a dry run ─────────────────────────

export interface PreviewItem {
  url: string;
  /** The address the page would be known by. */
  canonical?: string;
  outcome: 'fetch' | 'refused' | 'robots';
  /** Why not: a URL problem, outside the allow-list, an address refused, robots.txt. */
  reason?: string;
  /** The address the host resolved to, when the reason is about it. */
  address?: string;
}

export interface Preview {
  items: PreviewItem[];
  /** In follow mode, what happens after these: links inside the allow-list, to this depth, up to this many pages. */
  follow: { max_depth: number; max_pages: number } | null;
  robots: Array<{ origin: string; state: Robots['kind']; kept: boolean }>;
}

/**
 * What a run of these rules would fetch first, decided as a run would decide it: the
 * allow-list, the address each host resolves to, and each origin's robots.txt (the one kept
 * if fresh, else fetched now and not kept). No page is fetched and nothing is stored.
 */
export async function preview(
  rules: Pick<WebSource, 'origins' | 'path_prefixes' | 'start_urls' | 'mode' | 'max_depth' | 'max_pages' | 'max_bytes'>,
  extra: string[] = [],
): Promise<Preview> {
  const policy = policyFor(rules);
  const robotsByOrigin = new Map<string, { robots: Robots; kept: boolean }>();
  const items: PreviewItem[] = [];
  for (const raw of [...rules.start_urls, ...extra].slice(0, LIMITS.startUrls)) {
    const p = parseWebUrl(raw);
    if (!p.ok) {
      items.push({ url: raw, outcome: 'refused', reason: p.why });
      continue;
    }
    const canonical = canonicalUrl(p.url);
    if (!allowedBy(rulesOf(rules), p.url)) {
      items.push({ url: raw, canonical, outcome: 'refused', reason: 'not_allowed' });
      continue;
    }
    const resolved = await resolveHost(p.url.hostname, policy.resolver, policy.opened);
    if (!resolved.ok) {
      items.push({
        url: raw,
        canonical,
        outcome: 'refused',
        reason: resolved.why,
        ...(resolved.address ? { address: resolved.address } : {}),
      });
      continue;
    }
    const origin = originOf(p.url);
    if (!robotsByOrigin.has(origin) && robotsByOrigin.size < 10) {
      const kept = await keptRobots(origin);
      robotsByOrigin.set(
        origin,
        kept ? { robots: kept, kept: true } : { robots: (await fetchRobots(origin, rules)).robots, kept: false },
      );
    }
    const robots = robotsByOrigin.get(origin)?.robots ?? { kind: 'unavailable' };
    if (!robotsAllow(robots, `${p.url.pathname}${p.url.search}`))
      items.push({
        url: raw,
        canonical,
        outcome: 'robots',
        reason: robots.kind === 'unavailable' ? 'robots_unavailable' : 'robots',
      });
    else items.push({ url: raw, canonical, outcome: 'fetch' });
  }
  return {
    items,
    follow: rules.mode === 'follow' ? { max_depth: rules.max_depth, max_pages: rules.max_pages } : null,
    robots: [...robotsByOrigin].map(([origin, r]) => ({ origin, state: r.robots.kind, kept: r.kept })),
  };
}

// ───────────────────────── one address by hand ─────────────────────────

export type AddRefusal = 'invalid' | 'outside' | 'full';

/**
 * A person adds one address to a collection. It is taken only inside the allow-list of one
 * of the collection's web sources that is on, and counts against that source's pages.
 */
export async function addAddress(
  collectionId: string,
  input: string,
  by: string | null,
): Promise<{ ok: true; page_id: string; source_id: string; known: boolean } | { ok: false; why: AddRefusal }> {
  const p = parseWebUrl(input);
  if (!p.ok) return { ok: false, why: 'invalid' };
  const sources = await sql<WebSource[]>`
    select id, collection_id, name, origins, path_prefixes, start_urls, mode, max_depth, max_pages, max_bytes, per_minute, recheck_hours, enabled
    from web_sources where collection_id = ${collectionId} and enabled order by created_at`;
  const s = sources.find((x) => allowedBy(rulesOf(x), p.url));
  if (!s) return { ok: false, why: 'outside' };
  const url = pageAddress(s, input)!;
  const r = await withLock(`kiwi:web-source:${s.id}`, async (tx) => {
    const [known] = await tx<{ id: string; url: string; source_id: string | null }[]>`
      select id, url, source_id from web_pages where collection_id = ${collectionId} and (url = ${url} or ${url} = any(aliases)) limit 1`;
    if (known && (known.source_id === s.id || (await stillFetches(tx, known.source_id, known.url))))
      return { id: known.id, known: true, source: known.source_id! };
    const [{ n } = { n: 0 }] = await tx<
      { n: number }[]
    >`select count(*)::int as n from web_pages where source_id = ${s.id}`;
    if (n >= s.max_pages) return undefined;
    if (known) {
      // Known, but under a source that would not fetch it: taken away, turned off, or narrowed since
      // it was found. A fetch of it would be skipped (web/intake.ts, fetchTask) however often it was
      // queued, so it is taken up by the source that allows it now.
      await tx`update web_pages set source_id = ${s.id} where id = ${known.id}`;
      return { id: known.id, known: true, source: s.id };
    }
    const id = randomId('wpg');
    await tx`insert into web_pages (id, collection_id, source_id, url, depth, added_by) values (${id}, ${collectionId}, ${s.id}, ${url}, 0, ${by})`;
    return { id, known: false, source: s.id };
  });
  if (!r) return { ok: false, why: 'full' };
  await queueFetch(r.id, url, by ? { by } : {});
  return { ok: true, page_id: r.id, source_id: r.source, known: r.known };
}

/** Which web sources of which collections allow an address, for `cli web check`. */
export async function sourcesAllowing(
  input: string,
): Promise<Array<{ id: string; name: string; collection_id: string }>> {
  const p = parseWebUrl(input);
  if (!p.ok) return [];
  const all = await sql<
    Array<WebSource>
  >`select id, collection_id, name, origins, path_prefixes, start_urls, mode, max_depth, max_pages, max_bytes, per_minute, recheck_hours, enabled from web_sources`;
  return all
    .filter((s) => allowedBy(rulesOf(s), p.url))
    .map((s) => ({ id: s.id, name: s.name, collection_id: s.collection_id }));
}
