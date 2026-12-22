import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import postgres from 'postgres';
import { config } from './config.ts';
import { errorMessage, log } from './util/log.ts';

export const sql = postgres(config.databaseUrl, {
  max: 20,
  idle_timeout: 30,
  // While the database cannot be reached, queries fail at once and a new connection is tried
  // after this many seconds. The library's own wait grows to 20 s, which keeps a restarted
  // database unused for that long after it is back; 2 s at most costs one refused connection
  // attempt every 2 s while it is away.
  backoff: (retries: number) => Math.min(0.1 * 2 ** retries, 2),
  onnotice: () => {},
  types: {
    // Keep DATE as a plain 'YYYY-MM-DD' string; a JS Date would shift it across time zones.
    date: { to: 1082, from: [1082], serialize: (x: string) => x, parse: (x: string) => x },
  },
});

/**
 * End any statement of this process that runs longer than this: one bad plan must not hold the connections everyone
 * else is waiting for. For a process that answers people (main-api.ts), before its first query; migrations are exempt.
 */
export function limitStatements(ms: number): void {
  if (ms > 0) sql.options.connection.statement_timeout = ms;
}

export type Sql = typeof sql;
export type Tx = postgres.TransactionSql;

/**
 * Apply pending migrations. The API and every worker call this on start, so several
 * processes can arrive at an empty or outdated database together. A session-level
 * advisory lock on one reserved connection makes them take turns: whoever comes
 * second waits, then finds nothing left to apply. The lock goes with the connection
 * if the process dies.
 */
export async function migrate(): Promise<void> {
  const lock = await reserveWhenUp();
  try {
    await lock`set statement_timeout = 0`;
    await lock`select pg_advisory_lock(hashtextextended('kiwi:migrate', 0))`;
    await applyMigrations();
  } finally {
    await lock`select pg_advisory_unlock(hashtextextended('kiwi:migrate', 0))`.catch(() => {});
    await lock`reset statement_timeout`.catch(() => {});
    lock.release();
  }
}

/** Not there yet, as opposed to refusing us: the server is still starting, or its host is. */
const NOT_UP = new Set([
  'CONNECT_TIMEOUT',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'CONNECTION_CLOSED',
  '57P03',
]);

/**
 * Codes that say the database cannot be reached or is going away, as opposed to a statement it
 * refused: the server is stopping (57P01, 57P02) or starting (57P03), the connection broke or
 * timed out, or the server is full (53300). The pool connects again by itself on the next query,
 * so none of these is a reason for a process to end.
 */
const UNAVAILABLE = new Set([
  ...NOT_UP,
  'CONNECTION_DESTROYED',
  'CONNECTION_ENDED',
  'EPIPE',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EHOSTDOWN',
  '57P01',
  '57P02',
  '53300',
]);

/** Whether an error means the database is out of reach for now. Looks through causes and the errors of an AggregateError (a refused connection tried over IPv4 and IPv6). */
export function databaseUnavailable(e: unknown, depth = 0): boolean {
  if (!e || typeof e !== 'object' || depth > 4) return false;
  const code = String((e as { code?: unknown }).code ?? '');
  // SQLSTATE class 08: connection exception.
  if (UNAVAILABLE.has(code) || /^08[0-9A-Z]{3}$/.test(code)) return true;
  const inner = [(e as { cause?: unknown }).cause, ...(e instanceof AggregateError ? e.errors : [])];
  return inner.some((x) => databaseUnavailable(x, depth + 1));
}

/** Seconds a client is asked to wait (Retry-After) while the database is out of reach. */
export const DATABASE_RETRY_AFTER_S = 5;

/**
 * Run a process's start (migrations, seeding) until the database lets it. A process started
 * while its database restarts waits for it, however long that takes, instead of ending and
 * having to be started again by hand. Any other error still ends the start.
 */
export async function untilDatabase<T>(what: string, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (!databaseUnavailable(e)) throw e;
      const wait = Math.min(15_000, 1000 * 2 ** attempt);
      log.warn('database not reachable; waiting', { what, error: errorMessage(e), retry_in_ms: wait });
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

/**
 * What becomes of an error nobody caught. A database that went away is no reason to end: it is
 * logged and the process goes on, and the pool connects again on the next query. Anything else
 * is a fault in the code; it is logged with its stack, so the cause is known afterwards, and the
 * process ends as Node would have ended it, for its supervisor to start again.
 */
export function guardProcess(name: string): void {
  const handle = (kind: string) => (e: unknown) => {
    if (databaseUnavailable(e)) {
      log.warn('database unavailable; going on', { process: name, kind, error: errorMessage(e) });
      return;
    }
    log.error('process ending on an error nobody caught', {
      process: name,
      kind,
      error: errorMessage(e),
      stack: e instanceof Error ? e.stack : undefined,
    });
    process.exit(1);
  };
  process.on('unhandledRejection', handle('unhandledRejection'));
  process.on('uncaughtException', handle('uncaughtException'));
}
const UP_WAITS_MS = [1000, 2000, 4000, 8000, 15000];

/**
 * A connection, waiting about half a minute for a database that is not up yet. Processes are
 * started together with their database, and one that gives up at the first refusal has to be
 * started again by hand.
 */
async function reserveWhenUp(): Promise<Awaited<ReturnType<typeof sql.reserve>>> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await sql.reserve();
    } catch (e) {
      const code = (e as { code?: string }).code ?? '';
      const wait = UP_WAITS_MS[attempt];
      if (!NOT_UP.has(code) || wait === undefined) throw e;
      log.warn('database not reachable yet', { code, retry_in_ms: wait });
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

async function applyMigrations(): Promise<void> {
  const dir = resolve(import.meta.dirname, '../migrations');
  await sql`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`;
  const applied = new Set((await sql<{ name: string }[]>`select name from schema_migrations`).map((r) => r.name));
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const body = await readFile(resolve(dir, file), 'utf8');
    await sql.begin(async (tx) => {
      await tx`set local statement_timeout = 0`;
      await tx.unsafe(body);
      await tx`insert into schema_migrations (name) values (${file})`;
    });
    log.info('migration applied', { file });
  }
}

/** Run `fn` while holding a transaction-scoped advisory lock keyed by a string. */
export async function withLock<T>(key: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
    return fn(tx);
  }) as Promise<T>;
}
