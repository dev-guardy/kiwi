/**
 * Work divided by what it waits on: the lanes and their limits, the order a free agent looks
 * at them in, what moves up after waiting too long, and when a page across documents is
 * written again.
 *
 * The rules are pure functions and always run. How the queue applies them is checked against
 * a database of its own (helpers/testdb.ts) and skipped when no server answers. No model is
 * called anywhere here.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
// Small limits, so that a handful of tasks fills a lane.
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_CONCURRENCY: '2',
  VISION_CONCURRENCY: '1',
  // Written work waits while there is no model to do it; here handlers of the test's own do it.
  LLM_BASE_URL: 'http://127.0.0.1:1',
  LLM_MODEL: 'none-asked',
});

const { ANY_CLASS, HOUSEKEEPING_MS, LANES, agedPerRound, laneCaps, laneOf, laneOrder } = await import(
  '../src/tasks/lanes.ts'
);
const { BAND, CONCEPT_MAX_DOCUMENTS, classOf, conceptCall, hoursToClear, laneLines } = await import(
  '../src/tasks/schedule.ts'
);
const { chooseConceptDocuments } = await import('../src/compile/write/evidence.ts');
const { REWRITE_SLACK, STARVED_AFTER_HOURS, rewritesAtMost, starved } = await import('../src/eval/audit-queue.ts');

describe('lanes', () => {
  const state = (lane: string, running: number, cap: number, head: number | null) => ({
    lane: lane as never,
    running,
    cap,
    head,
  });
  const order = (...states: Array<ReturnType<typeof state>>) =>
    laneOrder(states, BAND.order, BAND.correct).map((t) => `${t.lane}${t.upTo === ANY_CLASS ? '' : `<=${t.upTo}`}`);

  it('puts each kind of work in the lane of what it waits on', () => {
    expect(laneOf('parse')).toBe('intake');
    expect(laneOf('plan')).toBe('model');
    expect(laneOf('write')).toBe('model');
    // A round of discovery asks the writing model about its candidates (compile/editorial.ts).
    expect(laneOf('discover')).toBe('model');
    expect(laneOf('patrol')).toBe('control');
    // A fetch waits on other people's servers (web/intake.ts); a web source's run only queues fetches.
    expect(laneOf('fetch')).toBe('web');
    expect(laneOf('web_run')).toBe('light');
    expect(laneOf('link')).toBe('light');
    expect(laneOf('index_document')).toBe('light');
    // A kind added later is light work until someone says otherwise.
    expect(laneOf('something_new')).toBe('light');
  });

  it('takes each lane’s limit from the setting of what the lane waits on', () => {
    expect(laneCaps()).toMatchObject({ control: 1, intake: 1, model: 2 });
    expect(laneCaps().light).toBeGreaterThanOrEqual(1);
  });

  it('looks at the patrol and light work before the lanes that take minutes', () => {
    expect(
      order(
        state('model', 0, 8, BAND.page),
        state('intake', 0, 4, BAND.parse),
        state('light', 0, 4, BAND.link),
        state('control', 0, 1, BAND.patrol),
      ),
    ).toEqual(['control', 'light', 'intake', 'model']);
  });

  it('gives a free agent to the long lane using least of its limit, so neither model idles', () => {
    expect(order(state('intake', 3, 4, BAND.parse), state('model', 2, 8, BAND.page))).toEqual(['model', 'intake']);
    expect(order(state('intake', 1, 4, BAND.parse), state('model', 6, 8, BAND.page))).toEqual(['intake', 'model']);
  });

  it('leaves a full lane alone and a lane with nothing waiting out', () => {
    expect(
      order(state('intake', 4, 4, BAND.parse), state('model', 2, 8, null), state('light', 0, 4, BAND.index)),
    ).toEqual(['light']);
  });

  it('starts an order even in a full lane, and nothing else there', () => {
    expect(order(state('model', 8, 8, BAND.order), state('intake', 0, 4, BAND.parse))).toEqual([
      `model<=${BAND.order}`,
      'intake',
    ]);
    // A correction is first among everything, but waits for room like the rest.
    expect(order(state('model', 8, 8, BAND.correct), state('intake', 0, 4, BAND.parse))).toEqual(['intake']);
    expect(
      order(state('model', 0, 8, BAND.correct), state('light', 0, 4, BAND.index), state('control', 0, 1, BAND.patrol)),
    ).toEqual(['model', 'control', 'light']);
  });

  it('keeps one agent for each other lane while corrections are in hand, so a new source is read and found', () => {
    // Fifty pages to correct, and the source they are corrected by still to be indexed.
    expect(
      order(state('model', 3, 8, BAND.correct), state('light', 0, 4, BAND.index), state('intake', 0, 4, BAND.parse)),
    ).toEqual(['light', 'intake', 'model']);
    // One is enough: the next agent goes to the corrections.
    expect(
      order(state('model', 3, 8, BAND.correct), state('light', 1, 4, BAND.index), state('intake', 1, 4, BAND.parse)),
    ).toEqual(['model', 'light', 'intake']);
    // An order is still before everything.
    expect(order(state('model', 3, 8, BAND.order), state('light', 0, 4, BAND.index))).toEqual(['model', 'light']);
  });

  it('promotes a tenth of a lane’s throughput per round, and never nothing', () => {
    // Eight pages at once, 25 seconds each: about ten finish in a 30-second round, one of them aged.
    expect(agedPerRound(8, HOUSEKEEPING_MS, 25)).toBe(1);
    expect(agedPerRound(64, HOUSEKEEPING_MS, 25)).toBe(8);
    expect(agedPerRound(1, HOUSEKEEPING_MS, 600)).toBe(1);
  });

  it('counts work moved up for waiting as the work it was', () => {
    expect(classOf(BAND.pageAged)).toBe('page');
    expect(classOf(BAND.upkeepAged)).toBe('upkeep');
    // Moved up, it is ahead of what it waited behind, and behind what is wrong or ordered.
    expect(BAND.pageAged).toBeLessThan(BAND.plan);
    expect(BAND.upkeepAged).toBeLessThan(BAND.page);
    expect(BAND.pageAged).toBeGreaterThan(BAND.correct);
  });

  it('says what runs and waits in each lane, and what the waiting is for', () => {
    const waiting = [
      {
        priority: BAND.page,
        ordered: false,
        kind: 'write',
        topic_kind: 'section',
        later: false,
        retried: false,
        n: 100,
      },
      { priority: BAND.page, ordered: false, kind: 'write', topic_kind: 'concept', later: true, retried: false, n: 7 },
      { priority: BAND.page, ordered: false, kind: 'write', topic_kind: 'section', later: true, retried: true, n: 2 },
      { priority: BAND.parse, ordered: false, kind: 'parse', topic_kind: null, later: false, retried: false, n: 5 },
      {
        priority: BAND.index,
        ordered: false,
        kind: 'index_document',
        topic_kind: null,
        later: false,
        retried: false,
        n: 3,
      },
    ];
    const caps = { control: 1, light: 4, intake: 4, web: 4, model: 8 };
    const lanes = new Map(laneLines(waiting, { model: 8, intake: 2 }, caps, 'all', 12).map((l) => [l.lane, l]));
    expect(lanes.get('model')).toMatchObject({
      running: 8,
      cap: 8,
      ready: 100,
      settling: 7,
      backoff: 2,
      budget: 0,
      waitsOn: 'lane',
    });
    expect(lanes.get('intake')).toMatchObject({ running: 2, ready: 5, waitsOn: null });
    // Ten agents, ten tasks running: the files wait for an agent, not for the vision model.
    expect(laneLines(waiting, { model: 8, intake: 2 }, caps, 'all', 10).find((l) => l.lane === 'intake')!.waitsOn).toBe(
      'agents',
    );
    // The budget closes the writing and nothing else.
    const closed = new Map(laneLines(waiting, {}, caps, 'corrections', 12).map((l) => [l.lane, l]));
    expect(closed.get('model')).toMatchObject({ budget: 100, waitsOn: 'budget' });
    expect(closed.get('intake')).toMatchObject({ budget: 0, waitsOn: null });
  });

  it('estimates the time by the lane’s limit, not by the number of agents alone', () => {
    const waiting = [{ priority: BAND.page, ordered: false, kind: 'write', topic_kind: 'section', n: 2880 }];
    const cost = new Map([['write:section', { tokens: 1000, seconds: 10 }]]);
    const caps = { control: 1, light: 4, intake: 4, web: 4, model: 8 };
    // 28,800 seconds of writing: an hour at eight at once, however many agents there are.
    expect(hoursToClear(waiting, cost, caps, 20)).toBeCloseTo(1);
    expect(hoursToClear(waiting, cost, caps, 4)).toBeCloseTo(2);
  });
});

describe('a page across documents', () => {
  const call = (documents: number, writtenDocuments: number, quiet: boolean, looked = true) =>
    conceptCall({ looked, documents, writtenDocuments, quiet });

  it('is looked at once when the concept is new, whatever it has', () => {
    expect(call(1, 0, false, false)).toBe('write');
    expect(call(5, 0, false, false)).toBe('write');
  });

  it('is not written for a concept one document speaks of', () => {
    expect(call(1, 1, true)).toBe('rest');
  });

  it('is written when the documents have doubled, even in the middle of an import', () => {
    expect(call(2, 1, false)).toBe('write');
    expect(call(4, 2, false)).toBe('write');
    expect(call(24, 12, false)).toBe('write');
    expect(call(6000, 3000, false)).toBe('write');
  });

  it('waits for the import to go quiet while the page can still hold every document', () => {
    expect(call(3, 2, false)).toBe('hold');
    expect(call(3, 2, true)).toBe('write');
    expect(call(CONCEPT_MAX_DOCUMENTS, CONCEPT_MAX_DOCUMENTS - 1, true)).toBe('write');
  });

  it('rests between doublings once more documents speak of it than a page is written from', () => {
    expect(call(CONCEPT_MAX_DOCUMENTS + 1, CONCEPT_MAX_DOCUMENTS, true)).toBe('rest');
    expect(call(5999, 3000, false)).toBe('rest');
  });

  it('is rewritten a number of times that grows with the logarithm of its documents', () => {
    // Documents arriving one at a time with the import quiet after each: the worst case.
    const rewrites = (documents: number) => {
      let written = 0;
      let n = 0;
      for (let d = 1; d <= documents; d++) {
        if (call(d, written, true, written > 0) === 'write') {
          written = d;
          if (d >= 2) n++;
        }
      }
      return n;
    };
    expect(rewrites(12)).toBe(11);
    expect(rewrites(100)).toBe(14);
    expect(rewrites(10_000)).toBe(20);
    // The audit's bound is this count, for any number of documents.
    for (const n of [1, 2, 3, 12, 13, 23, 24, 25, 100, 999, 10_000])
      expect(rewritesAtMost(n), String(n)).toBe(rewrites(n));
    // In one import that pauses only at its end: the doublings and the last word.
    const bulk = (documents: number) => {
      let written = 0;
      let n = 0;
      for (let d = 1; d <= documents; d++) {
        if (call(d, written, d === documents, written > 0) === 'write') {
          written = d;
          if (d >= 2) n++;
        }
      }
      return n;
    };
    expect(bulk(12)).toBeLessThanOrEqual(5);
    expect(bulk(10_000)).toBeLessThanOrEqual(14);
  });

  it('is written from the documents that define the concept before those that mention it', () => {
    const documents = [
      { document_id: 'd1', planned: 0, passages: 9 },
      { document_id: 'd2', planned: 2, passages: 2 },
      { document_id: 'd3', planned: 0, passages: 3 },
      { document_id: 'd4', planned: 1, passages: 6 },
      { document_id: 'd5', planned: 0, passages: 3 },
    ];
    expect(chooseConceptDocuments(documents, 3)).toEqual(['d1', 'd2', 'd4']);
    // The same choice whatever order they are read in, so an unchanged page is not written again.
    expect(chooseConceptDocuments([...documents].reverse(), 4)).toEqual(['d1', 'd2', 'd3', 'd4']);
    expect(chooseConceptDocuments(documents)).toHaveLength(5);
  });
});

describe('the audit of the queue', () => {
  const ready = (cls: string, oldestHours: number, n = 5) => ({
    lane: 'model' as const,
    class: cls as never,
    ready: n,
    oldestHours,
  });

  it('finds a class that has had work ready all day and started none of it', () => {
    const last = new Map([
      ['model:page', 0.1],
      ['model:upkeep', 30],
    ]);
    const found = starved([ready('page', 40), ready('upkeep', 40), ready('plan', 2)], last);
    // Pages are being written, however long the last of them has waited; the plans only just arrived.
    expect(found.map((s) => s.class)).toEqual(['upkeep']);
    expect(found[0]).toMatchObject({ ready: 5, lastStartedHours: 30 });
    // Nothing of the class has started at all in the time looked at.
    expect(starved([ready('upkeep', STARVED_AFTER_HOURS + 1)], new Map())[0]!.lastStartedHours).toBeNull();
    expect(starved([ready('upkeep', STARVED_AFTER_HOURS - 1)], new Map())).toEqual([]);
  });

  it('allows a concept its rule and a few corrections, no more', () => {
    expect(rewritesAtMost(1)).toBe(0);
    expect(rewritesAtMost(2)).toBe(1);
    expect(REWRITE_SLACK).toBeGreaterThan(0);
  });
});

describe.skipIf(!db)('the queue in lanes', () => {
  type Sql = typeof import('../src/db.ts').sql;
  let sql: Sql;
  let queue: typeof import('../src/tasks/queue.ts');
  let schedule: typeof import('../src/tasks/schedule.ts');

  const reset = async () => {
    await sql`delete from tasks`;
    await sql`delete from job_state`;
    await sql`delete from spend_hourly`;
    await sql`delete from documents`;
    await sql`delete from topics`;
    await schedule.setBudget({ tokensPerDay: 0 }, null);
  };
  const runningByLane = async () =>
    Object.fromEntries(
      (
        await sql<
          { lane: string; n: number }[]
        >`select lane, count(*)::int as n from tasks where status = 'running' group by lane`
      ).map((r) => [r.lane, r.n]),
    );
  const until = async (test: () => Promise<boolean>, ms = 10_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await test()) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('condition not reached in time');
  };
  /** A worker whose tasks run until `release()`; `order` is what was started, in order. */
  const held = (hands: number, kinds = ['parse', 'plan', 'write', 'link', 'index_document', 'patrol']) => {
    const order: string[] = [];
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const w = new queue.Worker(hands);
    for (const kind of kinds)
      w.on(kind, async (_p, task) => {
        order.push(`${task.kind}:${task.key}`);
        await gate;
      });
    return { w, order, release: open };
  };

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    queue = await import('../src/tasks/queue.ts');
    schedule = await import('../src/tasks/schedule.ts');
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}') on conflict do nothing`;
    await sql`insert into collections (id, name, audience_id) values ('col_1', 'Rules', 'aud_all') on conflict do nothing`;
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });

  it('keeps the lane in the database the same as the lane in the code', async () => {
    await reset();
    const kinds = [
      'parse',
      'plan',
      'write',
      'profile',
      'relate',
      'records',
      'themes',
      'discover',
      'review',
      'organise',
      'file',
      'patrol',
      'fetch',
      'web_run',
      'link',
      'index_document',
      'something_new',
    ];
    for (const kind of kinds) await queue.enqueue(kind, 'k', {}, { priority: BAND.page });
    const rows = await sql<{ kind: string; lane: string }[]>`select kind, lane from tasks`;
    expect(rows).toHaveLength(kinds.length);
    for (const r of rows) expect(r.lane, r.kind).toBe(laneOf(r.kind));
    expect(new Set(rows.map((r) => r.lane))).toEqual(new Set(LANES));
  });

  it('runs no more of a lane at once than its limit, with agents to spare, and every lane at once', async () => {
    await reset();
    for (const n of [1, 2, 3, 4, 5]) await queue.enqueue('write', `page-${n}`, {}, { priority: BAND.page });
    for (const n of [1, 2, 3]) await queue.enqueue('parse', `file-${n}`, {}, { priority: BAND.parse });
    for (const n of [1, 2]) await queue.enqueue('index_document', `doc-${n}`, {}, { priority: BAND.index });
    const a = held(6);
    const b = held(6);
    const loops = [a.w.run(), b.w.run()];
    // Twelve free hands over two processes: two pages (the writing model's limit), one file, both documents.
    await until(
      async () =>
        (await runningByLane()).model === 2 &&
        (await runningByLane()).light === 2 &&
        (await runningByLane()).intake === 1,
    );
    await new Promise((r) => setTimeout(r, 600));
    expect(await runningByLane()).toEqual({ model: 2, intake: 1, light: 2 });

    // What a person ordered starts all the same; nothing else does.
    await sql`insert into users (id, login, name, password_hash, is_admin) values ('usr_test', 'tester', 'Tester', '-', true) on conflict do nothing`;
    await queue.enqueue('write', 'ordered', {}, { priority: BAND.order, orderedBy: 'usr_test' });
    await until(async () => (await runningByLane()).model === 3);
    await new Promise((r) => setTimeout(r, 400));
    expect(await runningByLane()).toEqual({ model: 3, intake: 1, light: 2 });
    expect([...a.order, ...b.order]).toContain('write:ordered');

    a.release();
    b.release();
    await until(
      async () => (await sql<{ n: number }[]>`select count(*)::int as n from tasks where status <> 'done'`)[0]!.n === 0,
    );
    a.w.stop();
    b.w.stop();
    await Promise.all(loops);
    expect([...a.order, ...b.order]).toHaveLength(11);
  });

  it('runs the patrol on time however much is waiting, and light work before the pages', async () => {
    await reset();
    for (let n = 1; n <= 30; n++) await queue.enqueue('write', `page-${n}`, {}, { priority: BAND.page });
    await queue.enqueue('index_document', 'doc', {}, { priority: BAND.index });
    await queue.enqueue('patrol', 'round', {}, { priority: BAND.patrol, maxAttempts: 1 });
    const order: string[] = [];
    const w = new queue.Worker(1);
    for (const kind of ['write', 'index_document', 'patrol'])
      w.on(kind, async (_p, task) => void order.push(`${task.kind}:${task.key}`));
    await w.drain(300);
    expect(order.slice(0, 3)).toEqual(['patrol:round', 'index_document:doc', 'write:page-1']);
    expect(order).toHaveLength(32);
  });

  it('moves up what has waited past its patience, a few at a time, and not twice in one round', async () => {
    await reset();
    for (const n of [1, 2, 3]) await queue.enqueue('write', `page-${n}`, {}, { priority: BAND.page });
    for (const n of [1, 2]) await queue.enqueue('plan', `plan-${n}`, {}, { priority: BAND.plan });
    await queue.enqueue('write', 'again', {}, { priority: BAND.upkeep });
    // Nothing has waited long yet.
    expect(await schedule.promoteAged()).toBe(0);
    await sql`delete from job_state`;
    // The pages could have been written two hours ago; the second attempt has waited seven.
    await sql`update tasks set run_after = now() - interval '2 hours' where priority = ${BAND.page}`;
    await sql`update tasks set run_after = now() - interval '7 hours' where priority = ${BAND.upkeep}`;
    // One page and the one piece of upkeep: a tenth of what two at once finish in a round is less than one, and one is the least.
    expect(await schedule.promoteAged()).toBe(2);
    expect(await schedule.promoteAged()).toBe(0);
    const rows = await sql<{ key: string; priority: number; fresh: boolean }[]>`
      select key, priority, run_after > now() - interval '1 minute' as fresh from tasks where priority in (${BAND.pageAged}, ${BAND.upkeepAged}) order by key`;
    // From the head of the line, and waiting anew from now: the next step up is another wait away.
    expect(rows).toEqual([
      { key: 'again', priority: BAND.upkeepAged, fresh: true },
      { key: 'page-1', priority: BAND.pageAged, fresh: true },
    ]);
    const order: string[] = [];
    const w = new queue.Worker(1);
    for (const kind of ['plan', 'write']) w.on(kind, async (_p, task) => void order.push(`${task.kind}:${task.key}`));
    await w.drain(300);
    expect(order).toEqual([
      'write:page-1',
      'plan:plan-1',
      'plan:plan-2',
      'write:again',
      'write:page-2',
      'write:page-3',
    ]);
  });

  it('never moves an order or a correction, and nothing past them', async () => {
    await reset();
    await queue.enqueue('write', 'amend', {}, { priority: BAND.correct });
    await queue.enqueue('write', 'page', {}, { priority: BAND.page });
    await sql`update tasks set run_after = now() - interval '3 days'`;
    expect(await schedule.promoteAged()).toBe(1);
    const rows = await sql<{ key: string; priority: number }[]>`select key, priority from tasks order by key`;
    expect(rows).toEqual([
      { key: 'amend', priority: BAND.correct },
      { key: 'page', priority: BAND.pageAged },
    ]);
  });

  describe('concepts', () => {
    /** A concept that `documents` documents speak of, one passage each. */
    const concept = async (id: string, documents: number, o: { written?: number; reasons?: unknown[] } = {}) => {
      await sql`insert into topics (id, kind, name, name_norm, dirty, dirty_reasons, written_documents)
                values (${id}, 'concept', ${id}, ${id}, true, ${sql.json((o.reasons ?? [{ type: 'mention' }]) as never)}, ${o.written ?? 0})`;
      await speak(id, 1, documents);
    };
    const speak = async (id: string, from: number, to: number) => {
      for (let n = from; n <= to; n++) {
        const doc = `doc_${id}_${n}`;
        await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values (${doc}, 'col_1', ${doc}, ${doc}, 'aud_all')`;
        await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${`seg_${id}_${n}`}, ${doc}, ${`h${n}`}, 'article', ${`§${n}`}, 'text', 10, 'ver')`;
        await sql`insert into topic_evidence (topic_id, segment_id, document_id) values (${id}, ${`seg_${id}_${n}`}, ${doc})`;
      }
    };
    const stateOf = async (id: string) => {
      const [t] = await sql<
        { dirty: boolean; held: boolean; reasons: unknown[] }[]
      >`select dirty, held_at is not null as held, dirty_reasons as reasons from topics where id = ${id}`;
      const [k] = await sql<
        { n: number }[]
      >`select count(*)::int as n from tasks where kind = 'write' and key = ${id} and status = 'queued'`;
      return { dirty: t!.dirty, held: t!.held, queued: k!.n };
    };

    it('queues the page at a doubling, holds it during an import, and lets it rest past what a page holds', async () => {
      await reset();
      // A file is still being read in.
      await queue.enqueue('parse', 'file', {}, { priority: BAND.parse });
      await concept('new', 1);
      await concept('doubled', 4, { written: 2 });
      await concept('grown', 3, { written: 2 });
      await concept('hot', 30, { written: 16 });
      await concept('wrong', 3, { written: 2, reasons: [{ type: 'mention' }, { type: 'figure_read' }] });
      for (const id of ['new', 'doubled', 'grown', 'hot', 'wrong']) await schedule.enqueueWrite(id);
      expect(await stateOf('new')).toEqual({ dirty: true, held: false, queued: 1 });
      expect(await stateOf('doubled')).toEqual({ dirty: true, held: false, queued: 1 });
      expect(await stateOf('grown')).toEqual({ dirty: true, held: true, queued: 0 });
      // Nothing is owed: the newcomers are listed under the page.
      expect(await stateOf('hot')).toEqual({ dirty: false, held: false, queued: 0 });
      // More than another mention: a picture was read, and the page says something else now.
      expect(await stateOf('wrong')).toEqual({ dirty: true, held: false, queued: 1 });

      // Still reading: nothing is released.
      expect(await schedule.releaseHeld()).toBe(0);
      // A forced rewrite and an order are not held.
      await schedule.enqueueWrite('grown', { force: true }, { band: BAND.upkeep });
      expect((await stateOf('grown')).queued).toBe(1);
    });

    it('writes what was held once the import has gone quiet, or after a day', async () => {
      await reset();
      await queue.enqueue('parse', 'file', {}, { priority: BAND.parse });
      await concept('grown', 3, { written: 2 });
      await concept('other', 5, { written: 4 });
      for (const id of ['grown', 'other']) await schedule.enqueueWrite(id);
      expect(await stateOf('grown')).toMatchObject({ held: true, queued: 0 });

      // An import that never pauses: after a day the page is written all the same.
      await sql`update topics set held_at = now() - interval '25 hours' where id = 'other'`;
      expect(await schedule.releaseHeld()).toBe(1);
      expect(await stateOf('other')).toMatchObject({ held: false, queued: 1 });
      expect(await stateOf('grown')).toMatchObject({ held: true, queued: 0 });

      // The last file has been read.
      await sql`delete from tasks where kind = 'parse'`;
      expect(await schedule.releaseHeld()).toBe(1);
      expect(await stateOf('grown')).toMatchObject({ held: false, queued: 1 });
      expect((await sql<{ n: number }[]>`select count(*)::int as n from topics where held_at is not null`)[0]!.n).toBe(
        0,
      );
    });

    it('reports the queue: what is ready, what starves, how often concepts were rewritten', async () => {
      await reset();
      const { runQueueAudit, formatQueueAudit } = await import('../src/eval/audit-queue.ts');
      await queue.enqueue('write', 'again', {}, { priority: BAND.upkeep });
      await queue.enqueue('write', 'page', {}, { priority: BAND.page });
      await sql`update tasks set run_after = now() - interval '30 hours' where key = 'again'`;
      // A page was started a minute ago; upkeep has not been for longer than anyone looks back.
      await sql`insert into tasks (kind, key, status, priority, started_at, finished_at) values ('write', 'done', 'done', ${BAND.page}, now() - interval '1 minute', now())`;
      await concept('often', 3, { written: 3 });
      await sql`insert into articles (id, topic_id, variant_key, required_audiences, title, title_norm, current_revision_id) values ('art_often', 'often', 'all', '{aud_all}', 'Often', 'often', 'rev_often_9')`;
      for (let seq = 1; seq <= 9; seq++) {
        await sql`insert into revisions (id, article_id, seq, title, body, required_audiences, input_hash, change_kind, author, author_type) values (${`rev_often_${seq}`}, 'art_often', ${seq}, 'Often', 'text', '{aud_all}', 'h', 'update', 'agent', 'agent')`;
      }
      const audit = await runQueueAudit();
      expect(audit.starved.map((s) => `${s.lane}:${s.class}`)).toEqual(['model:upkeep']);
      // Three documents allow two rewrites and a few corrections; this page has had eight.
      expect(audit.concepts).toMatchObject({ pages: 1, rewrites: 8, most: 8 });
      expect(audit.concepts.over).toEqual([
        { id: 'art_often', title: 'Often', documents: 3, rewrites: 8, atMost: 2 + REWRITE_SLACK },
      ]);
      expect(formatQueueAudit(audit)).toContain('starved      upkeep in model');
    });

    it('lists the documents a page was not written from, to those who may read them', async () => {
      await reset();
      const { otherMentions } = await import('../src/compile/mentions.ts');
      await concept('listed', 4);
      await sql`update documents set level = 2 where id = 'doc_listed_4'`;
      const everyone = { audiences: ['aud_all'], clearance: 0 };
      const others = await otherMentions('listed', ['doc_listed_1', 'doc_listed_2'], everyone);
      expect(others.documents.map((d) => d.id)).toEqual(['doc_listed_3']);
      expect(others.total).toBe(1);
      expect(
        (await otherMentions('listed', ['doc_listed_1', 'doc_listed_2'], { audiences: ['aud_all'], clearance: 2 }))
          .total,
      ).toBe(2);
      expect((await otherMentions('listed', ['doc_listed_1'], { audiences: [], clearance: 9 })).documents).toEqual([]);
    });
  });
});
