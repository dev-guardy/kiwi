/**
 * Agents against a database of their own (helpers/testdb.ts): the lane of every kind of task as
 * the table computes it and as the queue reads it, the default agent, the checks on saving a
 * profile, and how a free runner takes work as one agent or another. Skipped when no database
 * server answers. No model is called.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_CONCURRENCY: '4',
  // Written work waits while there is no model to do it; here handlers of the test's own do it.
  LLM_BASE_URL: 'http://127.0.0.1:1',
  LLM_MODEL: 'none-asked',
});

describe.skipIf(!db)('agents in the database', () => {
  type Sql = typeof import('../src/db.ts').sql;
  let sql: Sql;
  let queue: typeof import('../src/tasks/queue.ts');
  let store: typeof import('../src/agents/store.ts');
  let profiles: typeof import('../src/agents/profiles.ts');
  let lanes: typeof import('../src/tasks/lanes.ts');
  let BAND: typeof import('../src/tasks/schedule.ts').BAND;
  const by = { id: null, name: 'test' };
  const KINDS = [
    'write',
    'review',
    'discover',
    'organise',
    'file',
    'parse',
    'plan',
    'link',
    'index_document',
    'patrol',
    'trial',
    'claims',
    'reconsider',
    'challenge',
    'revisit',
  ];

  /** A worker with runners, and its claim, so that the order of taking can be read one task at a time. */
  const runner = () => {
    const w = new queue.Worker(4, { seats: true });
    for (const k of KINDS) w.on(k, async () => {});
    return (
      w as unknown as { claim: (seats: string[]) => Promise<import('../src/tasks/queue.ts').TaskRow | undefined> }
    ).claim.bind(w);
  };
  const reset = async () => {
    await sql`delete from tasks`;
    await sql`delete from editor_profile_history`;
    await sql`delete from editor_profiles`;
    store.forgetAgents();
  };

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    queue = await import('../src/tasks/queue.ts');
    store = await import('../src/agents/store.ts');
    profiles = await import('../src/agents/profiles.ts');
    lanes = await import('../src/tasks/lanes.ts');
    BAND = (await import('../src/tasks/schedule.ts')).BAND;
    await (await import('../src/agents/roster.ts')).ensureSeats();
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });

  it('puts every kind of task in the same lane in the table as in the code', async () => {
    await reset();
    const kinds = [...KINDS, 'profile', 'relate', 'records', 'themes', 'file', 'research', 'something_new'];
    for (const k of kinds) await queue.enqueue(k, `lane-${k}`, {});
    const rows = await sql<{ kind: string; lane: string }[]>`select kind, lane from tasks where key like 'lane-%'`;
    expect(Object.fromEntries(rows.map((r) => [r.kind, r.lane]))).toEqual(
      Object.fromEntries(kinds.map((k) => [k, lanes.laneOf(k)])),
    );
  });

  it('makes the default agent once, from the general example, with its first version in the history', async () => {
    await reset();
    const [a, b] = await Promise.all([store.defaultAgent(), store.defaultAgent()]);
    expect(a.id).toBe(b.id);
    expect(a).toMatchObject({
      is_default: true,
      status: 'active',
      preset: 'general',
      version: 1,
      dispositions: profiles.NEUTRAL,
    });
    expect((await store.agentHistory(a.id)).map((h) => [h.version, h.action])).toEqual([[1, 'created']]);
  });

  it('gives an agent still under the general example’s former name the new one, and leaves a chosen name alone', async () => {
    await reset();
    const general = await store.defaultAgent();
    // An install made before the rename, in Korean; and an agent an administrator named themselves.
    await sql`update editor_profiles set name = '편집자' where id = ${general.id}`;
    const chosen = await store.createAgent(
      { ...profiles.presetFields(profiles.presetOf('general')!, 'Night desk', ''), roles: ['review'] },
      { preset: 'general', by },
    );
    store.forgetAgents();
    expect(await store.renameFormerGeneral()).toBe(1);
    expect((await store.agentById(general.id))!).toMatchObject({
      name: store.presetWords('general', 'ko').name,
      version: 2,
    });
    expect((await store.agentHistory(general.id))[0]).toMatchObject({
      action: 'renamed',
      changed: ['name'],
      by_name: null,
    });
    expect((await store.agentById(chosen.id))!.name).toBe('Night desk');
    // Run again at the next start: nothing left to rename.
    expect(await store.renameFormerGeneral()).toBe(0);
    // The new name is not one a guest reads in place of a person.
    for (const locale of ['ko', 'en'] as const)
      expect(['편집자', 'Editor']).not.toContain(store.presetWords('general', locale).name);
  });

  it('gives an agent the example’s introduction as it is worded now, in its language, until a person changes it', async () => {
    await reset();
    const general = await store.defaultAgent();
    // An install made before the examples were reworded, in Korean (the demo's own agent).
    const former = '주제를 찾고 글을 쓰고 검토합니다. 에이전트에 프로필이 생기기 전과 같게 일합니다.';
    await sql`update editor_profiles set intro = ${former} where id = ${general.id}`;
    const words = (key: string, locale: 'ko' | 'en') => store.presetWords(key, locale).intro;
    const preset = (key: string, name: string, intro: string) =>
      store.createAgent(profiles.presetFields(profiles.presetOf(key)!, name, intro), { preset: key, by });
    // Made in English from an example, its introduction worded as the example once was.
    const verifier = await preset('verifier', 'Verifier', 'Checks recent changes before they are published.');
    // One whose introduction an administrator wrote, and one made as a copy of another.
    const edited = await preset('explorer', 'Scout', words('explorer', 'en'));
    await store.updateAgent(edited.id, { intro: 'Our own words.' }, 1, by);
    const copy = await store.createAgent(
      { ...profiles.presetFields(profiles.presetOf('counter')!, 'Copy', 'Copied words.') },
      { preset: 'counter', by, action: 'cloned' },
    );
    store.forgetAgents();

    expect(await store.refreshPresetIntros()).toBe(2);
    expect(await store.agentById(general.id)).toMatchObject({ intro: words('general', 'ko'), version: 2 });
    expect((await store.agentHistory(general.id))[0]).toMatchObject({
      version: 2,
      action: 'reworded',
      changed: ['intro'],
      by_name: null,
    });
    expect((await store.agentById(verifier.id))!.intro).toBe(words('verifier', 'en'));
    expect((await store.agentById(edited.id))!.intro).toBe('Our own words.');
    expect((await store.agentById(copy.id))!.intro).toBe('Copied words.');
    // At the next start there is nothing left to reword.
    expect(await store.refreshPresetIntros()).toBe(0);
    // The examples worded again in a later version: the install's own rewording is not a person's change.
    await sql`update editor_profiles set intro = '예전 소개.' where id = ${general.id}`;
    await sql`update editor_profiles set intro = 'Older words.' where id = ${verifier.id}`;
    expect(await store.refreshPresetIntros()).toBe(2);
    expect(await store.agentById(general.id)).toMatchObject({ intro: words('general', 'ko'), version: 3 });
    expect(await store.agentById(verifier.id)).toMatchObject({ intro: words('verifier', 'en'), version: 3 });
    // Once a person words it, it is theirs, whatever the example says later.
    await store.updateAgent(verifier.id, { intro: 'Ours now.' }, 3, by);
    await sql`update editor_profiles set intro = 'Older words.' where id = ${verifier.id}`;
    expect(await store.refreshPresetIntros()).toBe(0);
    expect((await store.agentById(verifier.id))!.intro).toBe('Older words.');
  });

  it('calls a runner a runner in the deployment’s language, renaming one under a former default and leaving a chosen name alone', async () => {
    const roster = await import('../src/agents/roster.ts');
    const { defaultLocale } = await import('../src/i18n/index.ts');
    const other = defaultLocale() === 'ko' ? 'en' : 'ko';
    expect([roster.defaultName(1, 'en'), roster.defaultName(1, 'ko')]).toEqual(['Runner 1', '실행기 1']);
    await sql`update agents set name = 'Agent 1' where seat = 1`;
    await sql`update agents set name = 'Desk' where seat = 2`;
    await sql`update agents set name = ${roster.defaultName(3, other)} where seat = 3`;
    await roster.ensureSeats();
    const names = await sql<{ name: string }[]>`select name from agents where seat <= 3 order by seat`;
    expect(names.map((r) => r.name)).toEqual([roster.defaultName(1), 'Desk', roster.defaultName(3)]);
    expect(await sql`select 1 from agents where name ~ '^Agent [0-9]+$'`).toHaveLength(0);
    await sql`update agents set name = ${roster.defaultName(2)} where seat = 2`;
  });

  it('refuses a stale save, a name taken, and leaving nobody to write', async () => {
    await reset();
    const general = await store.defaultAgent();
    const edited = await store.updateAgent(general.id, { dispositions: { counter: 'high' } }, 1, by);
    expect(edited.version).toBe(2);
    expect((await store.agentHistory(general.id))[0]).toMatchObject({ version: 2, changed: ['dispositions'] });
    await expect(store.updateAgent(general.id, { intro: 'x' }, 1, by)).rejects.toMatchObject({ why: 'stale' });
    const counter = await store.createAgent(profiles.presetFields(profiles.presetOf('counter')!, 'Counter', ''), {
      preset: 'counter',
      by,
    });
    await expect(store.updateAgent(counter.id, { name: general.name.toUpperCase() }, 1, by)).rejects.toMatchObject({
      why: 'taken',
    });
    // Every agent writes; one may stop while another still does, and the last that writes may not.
    expect((await store.updateAgent(counter.id, { roles: ['review'] }, 1, by)).roles).toEqual(['review']);
    await expect(store.updateAgent(general.id, { roles: ['review'] }, 2, by)).rejects.toMatchObject({
      why: 'lastWriter',
    });
    await expect(store.setAgentStatus(general.id, 'archived', 'after_task', by)).rejects.toMatchObject({
      why: 'default',
    });
  });

  it('keeps every other setting when one is changed, and reads a setting it does not know as that setting’s default alone', async () => {
    await reset();
    await store.defaultAgent();
    const counter = await store.createAgent(
      profiles.presetFields(profiles.presetOf('counter')!, 'Counter-evidence reviewer', 'Looks for exceptions.'),
      { preset: 'counter', by },
    );
    const edited = await store.updateAgent(counter.id, { intro: 'Searches other sources.' }, 1, by);
    expect(edited).toMatchObject({
      intro: 'Searches other sources.',
      roles: [...profiles.ROLES],
      icon: 'scale',
      dispositions: { counter: 'high', assertive: 'cautious' },
    });
    // A newer version stored a choice this one does not know, and a name longer than today's limit.
    await sql`update editor_profiles set dispositions = dispositions || '{"counter":"relentless"}', name = ${'N'.repeat(profiles.MAX.name + 5)} where id = ${counter.id}`;
    store.forgetAgents();
    const read = (await store.agentById(counter.id))!;
    expect(read).toMatchObject({
      name: 'N'.repeat(profiles.MAX.name + 5),
      intro: 'Searches other sources.',
      roles: [...profiles.ROLES],
      icon: 'scale',
      dispositions: profiles.NEUTRAL,
    });
  });

  it('with one agent of middle choices, takes exactly what the queue gives and records it as that agent', async () => {
    await reset();
    const general = await store.defaultAgent();
    await queue.enqueue('write', 'page', {}, { priority: BAND.page });
    await queue.enqueue('write', 'amend', {}, { priority: BAND.correct });
    await queue.enqueue('link', 'doc', {}, {});
    const claim = runner();
    const first = await claim(['agt_01']);
    expect(first?.key).toBe('amend');
    // Taken by the queue's own claim; who did it is recorded when it starts.
    expect(first?.as).toMatchObject({ id: general.id, version: 1, chosen: { by: 'queue' }, stored: false });
    const second = await claim(['agt_01']);
    expect(second?.kind).toBe('link');
    // The install's own work belongs to no agent.
    expect(second?.as ?? null).toBeNull();
  });

  it('lets an agent that looks hard for counter-evidence take reviews first, never before corrections', async () => {
    await reset();
    const general = await store.defaultAgent();
    const counter = await store.createAgent(
      { ...profiles.presetFields(profiles.presetOf('counter')!, 'Counter', ''), roles: ['review', 'write'] },
      { preset: 'counter', by },
    );
    // Made the default so that, neither having been served yet, it takes the first turn.
    await store.makeDefault(counter.id, by);
    store.forgetAgents();
    for (const key of ['page-a', 'page-b']) await queue.enqueue('write', key, {}, { priority: BAND.page });
    await queue.enqueue('review', 'prp_1', {}, { priority: BAND.page });
    await queue.enqueue('write', 'amend', {}, { priority: BAND.correct });
    const claim = runner();
    const taken = [];
    for (const seat of ['agt_01', 'agt_02', 'agt_03']) {
      const t = await claim([seat]);
      taken.push({ key: t?.key, as: t?.as?.id, chosen: t?.as?.chosen });
    }
    expect(taken).toEqual([
      // A page that is wrong until rewritten comes first, whatever the agent prefers.
      { key: 'amend', as: counter.id, chosen: { by: 'queue' } },
      // The other agent, in the queue's order.
      { key: 'page-a', as: general.id, chosen: { by: 'queue' } },
      // The review, ahead of page-b which the queue would give first: the agent's preference, recorded as such.
      { key: 'prp_1', as: counter.id, chosen: { by: 'preference', window: 'review' } },
    ]);
    const stored = await sql<
      { key: string; profile_id: string; profile_version: number }[]
    >`select key, profile_id, profile_version from tasks where status = 'running' order by key`;
    expect(stored.map((r) => [r.key, r.profile_id])).toEqual([
      ['amend', counter.id],
      ['page-a', general.id],
      ['prp_1', counter.id],
    ]);
  });

  it('leaves a task meant for another agent to it, and holds an agent to its tasks at once', async () => {
    await reset();
    const general = await store.defaultAgent();
    const verifier = await store.createAgent(
      { ...profiles.presetFields(profiles.presetOf('verifier')!, 'Verifier', ''), roles: ['review', 'write'] },
      { preset: 'verifier', by },
    );
    await queue.enqueue('review', 'prp_for_verifier', {}, { priority: BAND.page });
    await sql`update tasks set for_profile = ${verifier.id} where key = 'prp_for_verifier'`;
    await store.updateAgent(general.id, { limits: { concurrent: 1 } }, 1, by);
    store.forgetAgents();
    await queue.enqueue('write', 'w1', {}, { priority: BAND.page });
    await queue.enqueue('write', 'w2', {}, { priority: BAND.page });
    const claim = runner();
    const got: Array<{ key: string; profile_id: string | null }> = [];
    for (let i = 0; i < 4; i++) {
      const t = await claim([`agt_0${i + 1}`]);
      if (!t) continue;
      got.push({ key: t.key, profile_id: t.as?.id ?? null });
    }
    // The review went to the verifier only; the general agent took one write and no more at once.
    expect(got.find((g) => g.key === 'prp_for_verifier')?.profile_id).toBe(verifier.id);
    expect(got.filter((g) => g.profile_id === general.id)).toHaveLength(1);
  });

  it('without runners does a review as the agent it is meant for, and everything else as the default agent', async () => {
    await reset();
    const general = await store.defaultAgent();
    const counter = await store.createAgent(profiles.presetFields(profiles.presetOf('counter')!, 'Counter', ''), {
      preset: 'counter',
      by,
    });
    store.forgetAgents();
    await queue.enqueue('review', 'prp_meant', {}, { priority: BAND.page });
    await sql`update tasks set for_profile = ${counter.id} where key = 'prp_meant'`;
    await queue.enqueue('review', 'prp_anyone', {}, { priority: BAND.page });
    await queue.enqueue('write', 'w_plain', {}, { priority: BAND.page });
    const { workingAs } = await import('../src/agents/current.ts');
    const as = new Map<string, string>();
    // The command line's worker: no runners, the queue's own claim.
    const w = new queue.Worker(1);
    for (const k of ['review', 'write']) w.on(k, async (_p, t) => void as.set(t.key, (await workingAs()).id));
    await w.drain(300);
    expect(Object.fromEntries(as)).toEqual({ prp_meant: counter.id, prp_anyone: general.id, w_plain: general.id });
    // Recorded as the agent it was done as, like a runner's work; the others as nobody's, as before.
    const rows = await sql<
      { key: string; profile_id: string | null }[]
    >`select key, profile_id from tasks order by key`;
    expect(Object.fromEntries(rows.map((r) => [r.key, r.profile_id]))).toEqual({
      prp_anyone: null,
      prp_meant: counter.id,
      w_plain: null,
    });
  });

  it('counts what is done in a space for the seat, and leaves it out of the log everyone reads', async () => {
    const { atSeat, logDone } = await import('../src/agents/activity.ts');
    await sql`insert into agents (id, seat, name, look, enabled) values ('agt_kiln', 90, 'Seat', ${sql.json({})}, true)`;
    const about = (title: string, required: string[]) => ({
      subject: { type: 'document' as const, id: null, title, required, level: 0 },
    });
    await atSeat('agt_kiln', 'tsk_kiln', async () => {
      logDone('read', about('Glaze recipes', ['spa_col_1']));
      logDone('read', about('Harbour rules', ['aud_all']));
    });
    const done = async () =>
      (await sql<{ done_count: number }[]>`select done_count from agents where id = 'agt_kiln'`)[0]!.done_count;
    await vi.waitFor(async () => expect(await done()).toBe(2));
    const logged = await sql<{ subject_title: string }[]>`
      select subject_title from agent_events where agent_id = 'agt_kiln'`;
    expect(logged.map((e) => e.subject_title)).toEqual(['Harbour rules']);
  });
});
