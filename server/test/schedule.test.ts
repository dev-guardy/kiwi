/**
 * What is worked on first: the classes of work, turns inside a class, the day's budget,
 * settling, and the pull of documents in use.
 *
 * The rules are pure functions and always run. How the queue applies them is checked
 * against a database of its own (helpers/testdb.ts) and skipped when no server answers.
 * No model is called anywhere here.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  // Written work waits while there is no model to do it (pause.ts, runnableKinds); here handlers of the test's own do it.
  LLM_BASE_URL: 'http://127.0.0.1:1',
  LLM_MODEL: 'none-asked',
});

const { lift } = await import('../src/popularity.ts');
const { BAND, backlogLines, budgetOpen, classOf, cleanBudget, openUpTo, writeBand } = await import(
  '../src/tasks/schedule.ts'
);

describe('the order of work', () => {
  it('puts a page in the class its reason calls for', () => {
    const page = (kind: string, hasPage: boolean, ...types: string[]) =>
      writeBand({ kind, active: true, hasPage, reasons: types.map((type) => ({ type })) });
    // A page whose source was revised is wrong until it is amended.
    expect(page('section', true, 'modified')).toBe(BAND.correct);
    expect(page('concept', true, 'source_removed')).toBe(BAND.correct);
    expect(page('doc', true, 'replanned')).toBe(BAND.correct);
    // A new document: its overview before the plan of the next, its other pages with the bulk.
    expect(page('doc', false, 'replanned')).toBe(BAND.overview);
    expect(page('section', false, 'added')).toBe(BAND.page);
    // Another document mentioning a concept improves its page; nothing on it is wrong.
    expect(page('concept', true, 'mention')).toBe(BAND.page);
    // Withdrawing the pages of a topic that is gone costs nothing and must not wait.
    expect(writeBand({ kind: 'section', active: false, hasPage: true, reasons: [] })).toBe(BAND.correct);
  });

  it('reads a file in downstream first, and writes an overview before planning the next document', () => {
    expect(BAND.index).toBeLessThan(BAND.link);
    expect(BAND.link).toBeLessThan(BAND.parse);
    expect(BAND.parse).toBeLessThan(BAND.pulled);
    expect(BAND.overview).toBeLessThan(BAND.plan);
    expect(BAND.plan).toBeLessThan(BAND.page);
  });

  it('names the class of a queued task', () => {
    expect(classOf(BAND.parse)).toBe('intake');
    expect(classOf(BAND.index)).toBe('intake');
    expect(classOf(BAND.pulled)).toBe('pulled');
    expect(classOf(BAND.page)).toBe('page');
    expect(classOf(BAND.upkeep)).toBe('upkeep');
    expect(classOf(BAND.page, true)).toBe('order');
  });
});

describe('the day’s budget', () => {
  const budget = { tokensPerDay: 1_000_000, reservePercent: 20 };

  it('closes the lower classes first and keeps a share for orders and corrections', () => {
    expect(budgetOpen(budget, 0)).toBe('all');
    expect(budgetOpen(budget, 799_999)).toBe('all');
    expect(budgetOpen(budget, 800_000)).toBe('corrections');
    expect(budgetOpen(budget, 1_000_000)).toBe('orders');
    expect(budgetOpen({ tokensPerDay: 0, reservePercent: 20 }, 10 ** 12)).toBe('all');
  });

  it('lets corrections start out of the reserve and nothing but orders past the limit', () => {
    expect(BAND.correct).toBeLessThanOrEqual(openUpTo('corrections'));
    expect(BAND.pulled).toBeGreaterThan(openUpTo('corrections'));
    expect(BAND.correct).toBeGreaterThan(openUpTo('orders'));
    expect(BAND.order).toBeLessThanOrEqual(openUpTo('orders'));
  });

  it('accepts only a budget that means something', () => {
    expect(cleanBudget({ tokensPerDay: -5, reservePercent: 500 })).toEqual({ tokensPerDay: 0, reservePercent: 90 });
    expect(cleanBudget({ tokensPerDay: '2500000', reservePercent: 12.4 })).toEqual({
      tokensPerDay: 2_500_000,
      reservePercent: 12,
    });
    expect(cleanBudget(null)).toEqual({ tokensPerDay: 0, reservePercent: 20 });
  });

  it('says how much is waiting, what it will cost, and what the budget holds back', () => {
    const waiting = [
      { priority: BAND.parse, ordered: false, kind: 'parse', topic_kind: null, n: 10 },
      { priority: BAND.page, ordered: false, kind: 'write', topic_kind: 'section', n: 100 },
      { priority: BAND.correct, ordered: false, kind: 'write', topic_kind: 'section', n: 3 },
      { priority: BAND.page, ordered: true, kind: 'write', topic_kind: 'concept', n: 1 },
    ];
    const cost = new Map([['write:section', { tokens: 1000, seconds: 10 }]]);
    const lines = new Map(backlogLines(waiting, cost, 'corrections').map((l) => [l.class, l]));
    expect(lines.get('page')).toMatchObject({ waiting: 100, held: 100, tokens: 100_000, seconds: 1000 });
    expect(lines.get('correct')).toMatchObject({ waiting: 3, held: 0, tokens: 3000 });
    // Reading files in is never held, and an order is an order whatever class it would have been in.
    expect(lines.get('intake')).toMatchObject({ waiting: 10, held: 0 });
    expect(lines.get('order')).toMatchObject({ waiting: 1, held: 0 });
    expect(backlogLines(waiting, cost, 'orders').find((l) => l.class === 'correct')!.held).toBe(3);
  });
});

describe.skipIf(!db)('the queue', () => {
  type Sql = typeof import('../src/db.ts').sql;
  let sql: Sql;
  let queue: typeof import('../src/tasks/queue.ts');
  let schedule: typeof import('../src/tasks/schedule.ts');

  /** Run everything runnable with one pair of hands and say in which order it was done. */
  const drained = async (): Promise<string[]> => {
    const order: string[] = [];
    const w = new queue.Worker(1);
    for (const kind of ['parse', 'plan', 'write'])
      w.on(kind, async (_p, task) => void order.push(`${task.kind}:${task.key}`));
    await w.drain(300);
    return order;
  };
  const reset = async () => {
    await sql`delete from tasks`;
    await sql`delete from llm_calls`;
    await sql`delete from spend_hourly`;
    await sql`delete from popularity`;
    await schedule.setBudget({ tokensPerDay: 0 }, null);
  };

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    queue = await import('../src/tasks/queue.ts');
    schedule = await import('../src/tasks/schedule.ts');
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });

  it('serves every document once before any document twice', async () => {
    await reset();
    // A long document queued first, a short one after it.
    for (const n of [1, 2, 3, 4])
      await queue.enqueue('write', `long-${n}`, {}, { priority: BAND.page, scope: 'doc_long' });
    for (const n of [1, 2]) await queue.enqueue('write', `short-${n}`, {}, { priority: BAND.page, scope: 'doc_short' });
    expect(await drained()).toEqual([
      'write:long-1',
      'write:short-1',
      'write:long-2',
      'write:short-2',
      'write:long-3',
      'write:long-4',
    ]);
  });

  it('lets a late arrival join the round in progress, not start from the first', async () => {
    await reset();
    for (const n of [1, 2, 3, 4, 5, 6])
      await queue.enqueue('write', `long-${n}`, {}, { priority: BAND.page, scope: 'doc_long' });
    // Three of the long document's pages are done by the time the next document arrives.
    await sql`delete from tasks where key in ('long-1', 'long-2', 'long-3')`;
    for (const n of [1, 2, 3, 4])
      await queue.enqueue('write', `late-${n}`, {}, { priority: BAND.page, scope: 'doc_late' });
    const order = await drained();
    // The long document is not pushed behind all four pages of the newcomer.
    expect(order.slice(0, 4)).toEqual(['write:long-4', 'write:late-1', 'write:long-5', 'write:late-2']);
    expect(order.indexOf('write:long-6')).toBeLessThan(order.indexOf('write:late-4'));
  });

  it('works through the classes in order whatever order they were queued in', async () => {
    await reset();
    await queue.enqueue('write', 'page', {}, { priority: BAND.page });
    await queue.enqueue('plan', 'plan', {}, { priority: BAND.plan });
    await queue.enqueue('write', 'overview', {}, { priority: BAND.overview });
    await queue.enqueue('parse', 'file', {}, { priority: BAND.parse });
    await queue.enqueue('write', 'amend', {}, { priority: BAND.correct });
    await queue.enqueue('write', 'ordered', {}, { priority: BAND.order, orderedBy: null });
    expect(await drained()).toEqual([
      'write:ordered',
      'write:amend',
      'parse:file',
      'write:overview',
      'plan:plan',
      'write:page',
    ]);
  });

  it('takes its place in a sooner class when the same work is asked for again with more reason', async () => {
    await reset();
    await queue.enqueue('write', 'a', {}, { priority: BAND.page });
    await queue.enqueue('write', 'b', {}, { priority: BAND.page });
    await queue.enqueue('write', 'b', {}, { priority: BAND.correct });
    const rows = await sql<
      { key: string; priority: number }[]
    >`select key, priority from tasks where status = 'queued' order by key`;
    expect(rows).toEqual([
      { key: 'a', priority: BAND.page },
      { key: 'b', priority: BAND.correct },
    ]);
    expect(await drained()).toEqual(['write:b', 'write:a']);
  });

  it('waits for more of the same, starts the wait again when more arrives, and never past the longest wait', async () => {
    await reset();
    const settle = { priority: BAND.page, settleMs: 60_000, settleMaxMs: 150_000 };
    const wait = async () =>
      (
        await sql<
          { s: number }[]
        >`select extract(epoch from run_after - created_at)::float8 as s from tasks where key = 'concept'`
      )[0]!.s;
    await queue.enqueue('write', 'concept', {}, settle);
    expect(await wait()).toBeGreaterThan(55);
    expect(await wait()).toBeLessThan(65);
    // As if it had been waiting two minutes already: the next arrival may only push it to the limit.
    await sql`update tasks set created_at = now() - interval '120 seconds', run_after = now() - interval '60 seconds' where key = 'concept'`;
    await queue.enqueue('write', 'concept', {}, settle);
    expect(await wait()).toBeGreaterThan(140);
    expect(await wait()).toBeLessThanOrEqual(150.5);
    // Asked for plainly (an order, a correction), it does not wait.
    await queue.enqueue('write', 'concept', {}, { priority: BAND.order });
    expect(
      (
        await sql<
          { due: boolean }[]
        >`select run_after <= now() + interval '1 second' as due from tasks where key = 'concept'`
      )[0]!.due,
    ).toBe(true);
  });

  it('holds back the bulk when the day’s budget is used, then corrections, never orders or reading in', async () => {
    await reset();
    await schedule.setBudget({ tokensPerDay: 1000, reservePercent: 20 }, null);
    const queueAll = async () => {
      await queue.enqueue('write', 'page', {}, { priority: BAND.page });
      await queue.enqueue('plan', 'plan', {}, { priority: BAND.plan });
      await queue.enqueue('write', 'amend', {}, { priority: BAND.correct });
      await queue.enqueue('parse', 'file', {}, { priority: BAND.parse });
    };
    // Through the recorder itself: a call is counted towards the day in the statement that records it.
    const { record } = await import('../src/llm/client.ts');
    const spend = (tokens: number) =>
      record({ purpose: 'test' }, 'none', { promptTokens: tokens, completionTokens: 0 }, 0);
    const left = async () =>
      (await sql<{ key: string }[]>`select key from tasks where status = 'queued' order by key`).map((r) => r.key);

    await spend(850); // into the reserve
    await schedule.budgetState(true);
    await queueAll();
    expect(await drained()).toEqual(['write:amend', 'parse:file']);
    expect(await left()).toEqual(['page', 'plan']);

    await spend(200); // past the limit
    await schedule.budgetState(true);
    await queueAll();
    await sql`insert into users (id, login, name, password_hash, is_admin) values ('usr_test', 'tester', 'Tester', '-', true) on conflict do nothing`;
    await queue.enqueue('write', 'ordered', {}, { priority: BAND.order, orderedBy: 'usr_test' });
    expect(await drained()).toEqual(['write:ordered', 'parse:file']);
    expect(await left()).toEqual(['amend', 'page', 'plan']);

    // The next day everything goes.
    await sql`update spend_hourly set hour = hour - interval '2 days'`;
    await schedule.budgetState(true);
    expect(await drained()).toEqual(['write:amend', 'plan:plan', 'write:page']);
  });

  it('moves the work of a document in use ahead of the bulk, a few pages at a time', async () => {
    await reset();
    for (const n of [1, 2, 3])
      await queue.enqueue('write', `other-${n}`, {}, { priority: BAND.page, scope: 'doc_other' });
    await queue.enqueue('plan', 'doc_used', {}, { priority: BAND.plan, scope: 'col_1' });
    for (let n = 1; n <= schedule.PULL_PAGES + 3; n++)
      await queue.enqueue('write', `used-${n}`, {}, { priority: BAND.page, scope: 'doc_used' });
    expect(await schedule.pullDemanded()).toBe(0);

    // One reader today, as api/popular.ts keeps it.
    await sql`insert into popularity (subject_type, subject_id, weight) values ('document', 'doc_used', ${lift()})`;
    expect(await schedule.pullDemanded()).toBe(schedule.PULL_PAGES);
    // Asking again moves nothing more while those are still waiting.
    expect(await schedule.pullDemanded()).toBe(0);
    const pulled = (
      await sql<{ key: string }[]>`select key from tasks where priority = ${BAND.pulled} order by turn, id`
    ).map((r) => r.key);
    expect(pulled[0]).toBe('doc_used');
    expect(pulled).toHaveLength(schedule.PULL_PAGES);
    const order = await drained();
    expect(order.slice(0, schedule.PULL_PAGES)).toEqual([
      'plan:doc_used',
      'write:used-1',
      'write:used-2',
      'write:used-3',
      'write:used-4',
    ]);
    expect(order).toHaveLength(schedule.PULL_PAGES + 3 + 1 + 3);
  });

  it('starts with the runners the writing model takes, until someone sets their number', async () => {
    const { ensureSeats, runnersForModel, setAgentCount } = await import('../src/agents/roster.ts');
    const { live } = await import('../src/config.ts');
    const { forgetSetting } = await import('../src/settings.ts');
    const own = live.llm.baseUrl;
    const enabled = async () => (await sql<{ n: number }[]>`select count(*)::int as n from agents where enabled`)[0]!.n;
    await sql`delete from settings where key = 'agents.count'`;
    forgetSetting('agents.count');
    expect(await ensureSeats()).toBe(6);
    live.llm.baseUrl = 'https://openrouter.ai/api/v1';
    try {
      await runnersForModel();
      expect(await enabled()).toBe(12);
      await setAgentCount(6, 'usr_admin');
      await runnersForModel();
      expect(await enabled()).toBe(6);
    } finally {
      live.llm.baseUrl = own;
    }
  });

  it('shares the seats out among the worker processes that are alive', async () => {
    const { ensureSeats, fairShare, setAgentCount } = await import('../src/agents/roster.ts');
    await ensureSeats();
    await setAgentCount(8, null);
    await sql`delete from worker_beats`;
    expect(await fairShare('one')).toBe(8);
    expect(await fairShare('two')).toBe(4);
    expect(await fairShare('three')).toBe(3);
    // One that has gone quiet is no longer counted.
    await sql`update worker_beats set beat = now() - interval '10 minutes' where worker = 'three'`;
    expect(await fairShare('one')).toBe(4);
  });
});
