/**
 * The database going away under a running API and worker, and coming back.
 *
 * The code under test reaches PostgreSQL through a TCP relay in this process. Cutting the relay
 * closes every open connection and refuses new ones (ECONNREFUSED), as a restarted or recreated
 * database container does; restoring it lets connections through again. The database itself is
 * a throwaway one (helpers/testdb.ts), and the tests are skipped when no PostgreSQL answers.
 *
 * What must hold: no error escapes as an unhandled rejection (that ends a Node process); the API
 * answers 503 with Retry-After while the database is away and its health check says so; the pool
 * connects again by itself; a task that finished while the database was away is run again after
 * its lease runs out, and finishes.
 */
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { type AddressInfo, connect, createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

/** A relay between the code and the database that can be cut and restored. */
class Relay {
  private server: Server | undefined;
  private readonly sockets = new Set<Socket>();
  port = 0;

  constructor(
    private readonly host: string,
    private readonly targetPort: number,
  ) {}

  async open(port = 0): Promise<void> {
    if (this.server) return;
    const server = createServer((client) => {
      const upstream = connect(this.targetPort, this.host);
      for (const s of [client, upstream]) {
        this.sockets.add(s);
        s.on('close', () => this.sockets.delete(s));
        s.on('error', () => {
          client.destroy();
          upstream.destroy();
        });
      }
      client.pipe(upstream).pipe(client);
    });
    await new Promise<void>((done, fail) => {
      server.once('error', fail);
      server.listen(port, '127.0.0.1', done);
    });
    this.server = server;
    this.port = (server.address() as AddressInfo).port;
  }

  /** Every connection dropped, and nothing listening: the database is gone. */
  async cut(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
  }

  /** Listening again on the same port: the database is back. */
  async restore(): Promise<void> {
    await this.open(this.port);
  }
}

const db = await createTestDatabase();
const relay = db ? new Relay(new URL(db.url).hostname, Number(new URL(db.url).port || 5432)) : undefined;
await relay?.open();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-outage-'));
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|OIDC_|WATCH_DIR$|SOFFICE_PATH$|KIWI_SERVICE_TOKEN$|PUBLIC_URL$)/.test(name))
    delete process.env[name];
const viaRelay =
  db && relay ? Object.assign(new URL(db.url), { host: `127.0.0.1:${relay.port}` }).toString() : NO_DATABASE_URL;
Object.assign(process.env, {
  DATABASE_URL: viaRelay,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  INDEX_PREFIX: `kiwi_test_${randomBytes(4).toString('hex')}`,
  GUEST_ACCESS: 'on',
  // A short lease, so that a task stranded by the outage comes back within the test.
  WORKER_LEASE_SECONDS: '2',
  LOG_LEVEL: 'error',
});

/** Errors nobody caught while a test ran. Each would have ended the process outside a test runner. */
const escaped: unknown[] = [];
const onEscape = (e: unknown) => void escaped.push(e);

const until = async (what: string, test: () => Promise<boolean>, ms = 20_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await test().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timed out waiting for: ${what}`);
};

describe.skipIf(!db)('a database outage', () => {
  let sql: typeof import('../src/db.ts').sql;
  let dbm: typeof import('../src/db.ts');
  let app: typeof import('../src/api/app.ts').app;

  beforeAll(async () => {
    dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    await (await import('../src/seed.ts')).seed();
    app = (await import('../src/api/app.ts')).app;
    process.on('unhandledRejection', onEscape);
  });

  afterAll(async () => {
    process.off('unhandledRejection', onEscape);
    await relay?.restore().catch(() => {});
    await sql?.end({ timeout: 2 });
    await relay?.cut();
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('is answered with 503 and Retry-After while it lasts, and the API goes on when it ends', async () => {
    const health = async () => {
      const res = await app.request('/api/health');
      return {
        status: res.status,
        retry: res.headers.get('retry-after'),
        body: (await res.json()) as { ok: boolean; db: string },
      };
    };
    expect(await health()).toMatchObject({ status: 200, retry: null, body: { ok: true, db: 'up' } });

    await relay!.cut();
    expect(await health()).toMatchObject({ status: 503, retry: '5', body: { ok: false, db: 'down' } });
    // A request that needs the database: refused as unavailable, not as a failure of the request.
    const office = await app.request('/api/agents');
    expect(office.status).toBe(503);
    expect(office.headers.get('retry-after')).toBe('5');
    expect(await office.json()).toEqual({ error: 'The service is briefly unavailable. Try again in a few seconds.' });

    await relay!.restore();
    await until(
      'the API answers from the database again',
      async () => (await app.request('/api/agents')).status === 200,
    );
    expect(await health()).toMatchObject({ status: 200, body: { ok: true, db: 'up' } });
    expect(escaped).toEqual([]);
  });

  it('classifies what a lost database looks like, and nothing else', () => {
    const coded = (code: string) => Object.assign(new Error(code), { code });
    for (const code of [
      'ECONNREFUSED',
      'ECONNRESET',
      'CONNECTION_CLOSED',
      'CONNECTION_DESTROYED',
      'CONNECT_TIMEOUT',
      '57P01',
      '57P03',
      '08006',
    ])
      expect(dbm.databaseUnavailable(coded(code))).toBe(true);
    // A refused connection tried over IPv4 and IPv6 arrives as one AggregateError.
    expect(
      dbm.databaseUnavailable(new AggregateError([coded('ECONNREFUSED'), coded('ECONNREFUSED')], 'connect failed')),
    ).toBe(true);
    expect(dbm.databaseUnavailable(new Error('wrapped', { cause: coded('ECONNRESET') }))).toBe(true);
    // A statement the database refused is the request's problem, not an outage.
    for (const code of ['23505', '42P01', '22P02', '40001']) expect(dbm.databaseUnavailable(coded(code))).toBe(false);
    expect(dbm.databaseUnavailable(new TypeError('x is undefined'))).toBe(false);
    expect(dbm.databaseUnavailable(undefined)).toBe(false);
  });

  it('strands a task that ends while it lasts, and runs it again once its lease runs out', async () => {
    const { Worker, enqueue } = await import('../src/tasks/queue.ts');
    await sql`delete from tasks`;
    await enqueue('link', 'outage', {});
    let runs = 0;
    let finish: () => void = () => {};
    const first = new Promise<void>((done) => (finish = done));
    let begun: () => void = () => {};
    const started = new Promise<void>((done) => (begun = done));
    const stranded = new Worker(1).on('link', async () => {
      runs++;
      if (runs === 1) {
        begun();
        // The database goes away while the task works; it ends before the database is back.
        await first;
      }
      return { ok: true };
    });
    const running = stranded.run();

    await started;
    await relay!.cut();
    finish();
    // The task's ending cannot be written; the worker goes on trying to claim work, and fails.
    await new Promise((r) => setTimeout(r, 1500));
    await relay!.restore();
    stranded.stop();
    await running;

    // Still 'running' in the database, under a lease nobody renews.
    await until('the pool connects again', async () => (await sql`select 1 as one`).length === 1);
    // Or back in the queue, where the database was there again for that.
    const [left] = await sql<{ status: string }[]>`select status from tasks where kind = 'link' and key = 'outage'`;
    expect(['running', 'queued']).toContain(left!.status);
    await sql`update tasks set run_after = now() where status = 'queued'`;
    await new Promise((r) => setTimeout(r, 2500));
    // Another worker, or this one after its next housekeeping, returns the lease and runs the task.
    await new Worker(1)
      .on('link', async () => {
        runs++;
        return { ok: true };
      })
      .drain(300);
    expect(await sql`select status from tasks where kind = 'link' and key = 'outage'`).toEqual([{ status: 'done' }]);
    expect(runs).toBe(2);
    expect(escaped).toEqual([]);
  });

  it('ends no task for good because it could not be put back while the database was away', async () => {
    const { Defer, Worker, enqueue } = await import('../src/tasks/queue.ts');
    await sql`delete from tasks`;
    // The database is gone for the one statement that puts a task back, and there again for the next.
    await sql`create function away() returns trigger language plpgsql as
      $$ begin raise exception 'terminating connection' using errcode = '57P01'; end $$`;
    await sql`create trigger away before update on tasks for each row
      when (old.status = 'running' and new.status = 'queued') execute function away()`;
    const worker = new Worker(1)
      .on('link', async () => {
        throw new Error('no answer');
      })
      .on('read', async () => {
        throw new Defer(1000);
      });
    const running = worker.run();
    await enqueue('link', 'failing', {});
    await enqueue('read', 'waiting', {});
    await until('both have been tried', async () => {
      const [n] = await sql<{ n: number }[]>`select count(*)::int as n from tasks where attempts > 0`;
      return n!.n === 2;
    });
    worker.stop();
    await running;
    expect(await sql`select key, status from tasks order by key`).toEqual([
      { key: 'failing', status: 'running' },
      { key: 'waiting', status: 'running' },
    ]);
    await sql`drop trigger away on tasks`;
    expect(escaped).toEqual([]);
  });
});
