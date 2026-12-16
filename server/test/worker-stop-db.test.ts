/**
 * A worker told to stop (tasks/queue.ts, Worker.stop), in a database of its own: with a grace, a
 * task still running when the grace runs out goes back to the queue at once, the try not counted,
 * for another worker to take, instead of waiting out its lease; without one, the worker waits for
 * the tasks in hand. Skipped when no PostgreSQL answers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|OIDC_|WATCH_DIR$|KIWI_SERVICE_TOKEN$)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  LLM_BASE_URL: 'http://127.0.0.1:1',
  LOG_LEVEL: 'error',
});

describe.skipIf(!db)('a worker that stops', () => {
  let sql: typeof import('../src/db.ts').sql;
  let queue: typeof import('../src/tasks/queue.ts');

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    queue = await import('../src/tasks/queue.ts');
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });

  const row = async () =>
    (
      await sql<
        { status: string; attempts: number; locked_by: string | null }[]
      >`select status, attempts, locked_by from tasks where kind = 'link' and key = 'held'`
    )[0];

  it('hands back, after its grace, a task that has not finished, with the try not counted', async () => {
    await sql`delete from tasks`;
    await queue.enqueue('link', 'held', {});
    let begun: () => void = () => {};
    const started = new Promise<void>((done) => (begun = done));
    // A handler that never ends, as a model call that hangs would.
    const worker = new queue.Worker(1).on('link', () => {
      begun();
      return new Promise<never>(() => {});
    });
    const running = worker.run();
    await started;
    expect(await row()).toMatchObject({ status: 'running', attempts: 1 });

    const asked = Date.now();
    worker.stop(200);
    await running;
    expect(Date.now() - asked).toBeLessThan(5000);
    expect(worker.handedBack).toBe(1);
    expect(await row()).toEqual({ status: 'queued', attempts: 0, locked_by: null });

    // Another worker takes it at once, without waiting for a lease to run out.
    let ran = 0;
    await new queue.Worker(1).on('link', async () => void ran++).drain(300);
    expect(ran).toBe(1);
    expect(await row()).toMatchObject({ status: 'done', attempts: 1 });
  });

  it('takes back the tasks of a worker that went away, also when their work was queued again since', async () => {
    await sql`delete from tasks`;
    // Two tasks left running by a worker that was killed long ago. The work of one was queued again meanwhile.
    await queue.enqueue('link', 'twice', {});
    await queue.enqueue('link', 'once', {});
    await sql`update tasks set status = 'running', locked_by = 'gone:1', locked_at = now() - interval '1 day', attempts = 1 where kind = 'link'`;
    await queue.enqueue('link', 'twice', {});
    let ran = 0;
    await new queue.Worker(1).on('link', async () => void ran++).drain(300);
    const rows = await sql<
      { key: string; status: string; last_error: string | null }[]
    >`select key, status, last_error from tasks where kind = 'link' order by key, id`;
    expect(rows.map((r) => `${r.key}:${r.status}`)).toEqual(['once:done', 'twice:cancelled', 'twice:done']);
    expect(rows[1]!.last_error).toMatch(/waits as another task/);
    // Each piece of work was done once, and nothing is left holding a place in the lane.
    expect(ran).toBe(2);
    expect((await sql`select 1 from tasks where status = 'running'`).length).toBe(0);
  });

  it('without a grace, waits for the tasks in hand and hands nothing back', async () => {
    await sql`delete from tasks`;
    await queue.enqueue('link', 'held', {});
    let begun: () => void = () => {};
    const started = new Promise<void>((done) => (begun = done));
    let finish: () => void = () => {};
    const gate = new Promise<void>((done) => (finish = done));
    const worker = new queue.Worker(1).on('link', async () => {
      begun();
      await gate;
    });
    const running = worker.run();
    await started;
    worker.stop();
    // Still waiting: the task has not ended.
    const early = await Promise.race([
      running.then(() => 'ended'),
      new Promise((r) => setTimeout(() => r('waiting'), 500)),
    ]);
    expect(early).toBe('waiting');
    finish();
    await running;
    expect(worker.handedBack).toBe(0);
    expect(await row()).toMatchObject({ status: 'done', attempts: 1 });
  });
});
