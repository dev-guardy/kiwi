/**
 * The agents' administration API (api/editors.ts) over HTTP, against a database of its own: who
 * may use it, the refusals an editor form has to show, what the office view and the indicators
 * leave out for an administrator who may not read a page, that a cost nobody reported is never
 * shown as nothing, and that a file exported from one agent makes another.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
process.env.DATABASE_URL = db?.url ?? NO_DATABASE_URL;

describe.skipIf(!db)('the agents API', () => {
  let sql: typeof import('../src/db.ts').sql;
  let app: typeof import('../src/api/app.ts').app;
  let admin = '';
  let member = '';
  let general = '';

  const call = async (token: string, method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api/admin/editors${path === '/' ? '' : path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'accept-language': 'en' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    // biome-ignore lint/suspicious/noExplicitAny: answers of many shapes come back here, checked by the expect calls
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  const as = (method: string, path: string, body?: unknown) => call(admin, method, path, body);

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    // An administrator held to the read rule as anyone else is (settings.ts, adminsRead).
    await (await import('../src/settings.ts')).setSetting('access.admins', 'own', null);
    await (await import('../src/seed.ts')).seed();
    ({ app } = await import('../src/api/app.ts'));
    const { createUser, login } = await import('../src/auth/session.ts');
    const acl = await import('../src/auth/acl.ts');
    await createUser({ login: 'boss', name: 'Administrator', password: 'boss-password-1', isAdmin: true });
    await createUser({ login: 'reader', name: 'Reader', password: 'reader-password-1' });
    admin = (await login('boss', 'boss-password-1'))!.token;
    member = (await login('reader', 'reader-password-1'))!.token;
    general = (await (await import('../src/agents/store.ts')).defaultAgent()).id;
    // A group the administrator is not in: what is about its pages is not for them.
    await sql`insert into groups (id, key, name) values ('grp_closed', 'closed', 'Closed')`;
    const closed = await acl.ensureAudience(['group:grp_closed'], 'Closed');
    await sql`insert into topics (id, kind, name, name_norm) values ('top_open', 'concept', 'Open', 'open'), ('top_closed', 'concept', 'Closed', 'closed')`;
    for (const [id, topic, title, aud] of [
      ['prp_open', 'top_open', 'Open page', acl.ALL_AUDIENCE_ID],
      ['prp_closed', 'top_closed', 'Closed page', closed],
    ] as const) {
      await sql`
        insert into proposals (id, topic_id, variant_key, title, summary, body, required_audiences, level, change_kind, evidence_segment_ids, evidence_document_ids, input_hash, fingerprint, author_profile_id, author_profile_version)
        values (${id}, ${topic}, 'v', ${title}, '', 'x', ${[aud]}, 0, 'created', '{}', '{}', ${id}, ${id}, ${general}, 1)`;
    }
    await (await import('../src/agents/roster.ts')).ensureSeats();
    const seat = (await sql<{ id: string }[]>`select id from agents order by id limit 1`)[0]!.id;
    await sql`
      insert into agent_events (agent_id, profile_id, verb, subject_type, subject_title, facts, required_audiences, level)
      values (${seat}, ${general}, 'wrote', 'article', 'Open page', '[["revision", 2]]', ${[acl.ALL_AUDIENCE_ID]}, 0),
             (${seat}, ${general}, 'wrote', 'article', 'Closed page', '[["revision", 5]]', ${[closed]}, 0)`;
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });

  it('is for administrators only', async () => {
    expect((await call(member, 'GET', '/')).status).toBe(403);
    expect((await call('', 'GET', '/')).status).toBeGreaterThanOrEqual(401);
  });

  it('lists the agents with what their profile changes, the examples and the policy no profile changes', async () => {
    const r = await as('GET', '/');
    expect(r.status).toBe(200);
    const def = r.body.agents.find((a: { id: string }) => a.id === general);
    expect(def).toMatchObject({ is_default: true, status: 'active', state: { running: 0, resting: null } });
    // The middle choices change nothing: no preference, no discovery parameter, no style.
    expect(def.effects).toMatchObject({ prefers: [], discovery: { params: {} }, style: null });
    expect(r.body.presets.map((p: { key: string }) => p.key)).toContain('counter');
    expect(r.body.policy).toHaveProperty('approval');
  });

  it('says what a profile being edited would change, from the same parameters the code uses, before it is saved', async () => {
    const r = await as('POST', '/effects', {
      id: general,
      fields: { dispositions: { counter: 'high', reader: 'newcomer' } },
    });
    expect(r.body.prefers).toEqual(['review']);
    expect(r.body.review).toMatchObject({ searchesPerClaim: 2, searchedClaims: 12 });
    expect(r.body.style).toMatchObject({ reader: 'newcomer', length: 'standard' });
    // Nothing was saved.
    expect((await as('GET', `/${general}`)).body.agent.effects.prefers).toEqual([]);
    expect((await as('POST', '/effects', { fields: { dispositions: { counter: 'extreme' } } })).body).toMatchObject({
      field: 'dispositions.counter',
    });
  });

  it('refuses a change saved over another, and names the field it cannot take', async () => {
    const made = await as('POST', '/', { preset: 'counter' });
    expect(made.status).toBe(201);
    const id = made.body.id as string;
    const ok = await as('PATCH', `/${id}`, { version: made.body.version, fields: { intro: 'Looks for exceptions.' } });
    expect(ok.status).toBe(200);
    const stale = await as('PATCH', `/${id}`, { version: made.body.version, fields: { intro: 'Again.' } });
    expect(stale).toMatchObject({ status: 409, body: { why: 'stale' } });
    const bad = await as('PATCH', `/${id}`, { version: ok.body.version, fields: { limits: { reviewRounds: 9 } } });
    expect(bad).toMatchObject({ status: 400, body: { field: 'limits.reviewRounds' } });
    expect(bad.body.error).toMatch(/allowed range/);
  });

  it('adds an agent paused when asked, so it takes nothing before its profile is looked at', async () => {
    const made = await as('POST', '/', { preset: 'verifier', paused: true, fields: { name: 'Careful reader' } });
    expect(made).toMatchObject({ status: 201, body: { status: 'paused', name: 'Careful reader', version: 1 } });
    // Two agents may not share a name.
    expect((await as('POST', '/', { preset: 'verifier', fields: { name: 'Careful reader' } })).body).toMatchObject({
      why: 'taken',
    });
  });

  it('pauses an agent and says why it rests', async () => {
    const made = await as('POST', '/', { preset: 'explorer' });
    const paused = await as('POST', `/${made.body.id}/status`, { status: 'paused', pause_mode: 'after_task' });
    expect(paused.body).toMatchObject({ status: 'paused', pause_mode: 'after_task' });
    const listed = (await as('GET', '/')).body.agents.find((a: { id: string }) => a.id === made.body.id);
    expect(listed.state.resting).toBe('paused');
    // The default agent cannot be archived: work with no agent named is done as it.
    expect((await as('POST', `/${general}/status`, { status: 'archived' })).body).toMatchObject({ why: 'default' });
  });

  it('shows a cost no provider reported as unknown, never as nothing', async () => {
    await sql`insert into llm_calls (purpose, model, prompt_tokens, completion_tokens, cost_usd, latency_ms, ok, profile_id, usage_reported)
              values ('compile.write', 'm', 100, 50, null, 1, true, ${general}, false)`;
    const one = await as('GET', `/${general}`);
    expect(one.body.indicators.spend).toMatchObject({ calls: 1, tokens: 150, usd: null, unpriced: 1, estimated: 1 });
    await sql`insert into llm_calls (purpose, model, prompt_tokens, completion_tokens, cost_usd, latency_ms, ok, profile_id) values ('compile.write', 'm', 10, 10, 0.002, 1, true, ${general})`;
    const two = await as('GET', `/${general}`);
    expect(two.body.indicators.spend).toMatchObject({ calls: 2, usd: 0.002, unpriced: 1 });
  });

  it('tells the office what an agent did, naming only pages the administrator may read', async () => {
    const r = await as('GET', `/${general}/work`);
    expect(r.status).toBe(200);
    expect(r.body.steps.map((s: { title: string | null }) => s.title)).toEqual([null, 'Open page']);
    // The facts of an event go with its subject: a revision number of a closed page is not shown either.
    expect(r.body.steps[0].facts).toEqual([]);
    expect(r.body.steps[1].facts).toEqual([['revision', 2]]);
  });

  it('offers as trial samples only proposals the administrator may read', async () => {
    const r = await as('GET', '/trials/samples');
    expect(r.body.proposals.map((p: { id: string }) => p.id)).toEqual(['prp_open']);
    expect(
      (await as('POST', '/trials', { sample: { kind: 'proposal', proposal_id: 'prp_closed' }, profiles: [general] }))
        .status,
    ).toBe(404);
  });

  it('runs one trial at a time', async () => {
    const first = await as('POST', '/trials', { sample: { kind: 'discovery' }, profiles: [general] });
    expect(first.status).toBe(202);
    expect(first.body.estimate).toMatchObject({ tokens: 0 });
    expect(await as('POST', '/trials', { sample: { kind: 'discovery' }, profiles: [general] })).toMatchObject({
      status: 409,
      body: { why: 'trialRunning' },
    });
    const shown = await as('GET', `/trials/${first.body.id}`);
    expect(shown.body).toMatchObject({ status: 'queued', results: [], used: { tokens: 0, calls: 0 } });
    expect((await as('GET', '/trials')).body.trials.map((t: { id: string }) => t.id)).toEqual([first.body.id]);
    expect((await as('GET', '/twins')).body).toEqual({ twins: [], hidden: 0 });
  });

  it('lets a person keep a suggested pair of concepts apart, once', async () => {
    for (const [id, name, aud] of [
      ['top_c1', 'Duty', 'aud_all'],
      ['top_c2', 'Duty officer', 'aud_all'],
    ] as const) {
      await sql`insert into topics (id, kind, name, name_norm) values (${id}, 'concept', ${name}, ${name.toLowerCase()})`;
      await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary) values (${`art_${id}`}, ${id}, ${aud}, ${[aud]}, 0, ${name}, ${name.toLowerCase()}, '')`;
    }
    await sql`insert into concept_twins (a_id, b_id, shared, name_similarity, status, profile_id) values ('top_c1', 'top_c2', 3, 0.6, 'suggested', ${general})`;
    expect((await as('GET', '/twins')).body.twins).toMatchObject([
      { a: { name: 'Duty' }, b: { name: 'Duty officer' }, shared: 3 },
    ]);
    expect((await as('POST', '/twins/decide', { a: 'top_c2', b: 'top_c1', merge: false })).body).toEqual({ ok: true });
    expect((await as('POST', '/twins/decide', { a: 'top_c1', b: 'top_c2', merge: false })).status).toBe(409);
    expect((await as('GET', '/twins')).body.twins).toEqual([]);
    // A pair with a side the administrator may not read is not theirs to decide.
    expect((await as('POST', '/twins/decide', { a: 'top_c1', b: 'top_closed', merge: true })).status).toBe(404);
  });

  it('makes a new agent from an exported file, and forgets an agent’s memory on request', async () => {
    const file = await as('GET', `/${general}/export`);
    expect(file.body.format).toBe('kiwi.agent/1');
    const copy = await as('POST', '/import', { file: file.body, name: 'Imported editor' });
    expect(copy).toMatchObject({
      status: 201,
      body: { name: 'Imported editor', is_default: false, roles: file.body.profile.roles },
    });
    expect((await as('POST', '/import', { file: { format: 'other' } })).body).toMatchObject({ field: 'file' });
    await sql`insert into agent_memory (profile_id, kind, claim_key, note, source, required_audiences) values (${copy.body.id}, 'checked', 'k', 'n', 'review', '{aud_all}')`;
    expect((await as('GET', `/${copy.body.id}/memory`)).body).toMatchObject({
      entries: [{ kind: 'checked', note: 'n', source: 'review' }],
      hidden: 0,
    });
    expect((await as('DELETE', `/${copy.body.id}/memory`)).body).toEqual({ deleted: 1 });
    expect((await as('GET', `/${copy.body.id}/memory`)).body.entries).toEqual([]);
  });

  it('lets an administrator name in a scope only collections they may read, and keeps those they may not as they are', async () => {
    const acl = await import('../src/auth/acl.ts');
    const closed = await acl.ensureAudience(['group:grp_closed'], 'Closed');
    await sql`insert into collections (id, name, audience_id) values ('col_closed', 'Closed papers', ${closed})`;
    const open = (
      await sql<{ id: string }[]>`select id from collections where id <> 'col_closed' order by created_at limit 1`
    )[0]!.id;
    // Not offered, by name or otherwise.
    expect((await as('GET', '/')).body.collections.map((c: { id: string }) => c.id)).toEqual([open]);
    // Not named in a new agent; a collection that does not exist is refused in the same words.
    const unreadable = await as('POST', '/', {
      preset: 'counter',
      fields: { name: 'Scoped', scope: { collections: [open, 'col_closed'] } },
    });
    expect(unreadable).toMatchObject({ status: 400, body: { field: 'scope.collections' } });
    expect(unreadable.body.error).toMatch(/cannot read/);
    expect(
      (
        await as('POST', '/', {
          preset: 'counter',
          fields: { name: 'Scoped', scope: { collections: ['col_nowhere'] } },
        })
      ).body.error,
    ).toBe(unreadable.body.error);
    // Set by someone who may read it (here the install itself): it stays through this administrator's edits.
    const store = await import('../src/agents/store.ts');
    const P = await import('../src/agents/profiles.ts');
    const scoped = await store.createAgent(
      {
        ...P.presetFields(P.presetOf('counter')!, 'Scoped by another', ''),
        scope: { collections: ['col_closed', open], languages: null },
      },
      { preset: 'counter', by: { id: null, name: 'test' } },
    );
    const narrowed = await as('PATCH', `/${scoped.id}`, {
      version: 1,
      fields: { intro: 'Kept apart.', scope: { collections: [open] } },
    });
    expect(narrowed).toMatchObject({ status: 200, body: { intro: 'Kept apart.' } });
    expect([...narrowed.body.scope.collections].sort()).toEqual(['col_closed', open].sort());
    expect(
      (await as('PATCH', `/${scoped.id}`, { version: narrowed.body.version, fields: { intro: 'Other words.' } })).body
        .scope.collections,
    ).toContain('col_closed');
    // Neither copied nor imported by them.
    expect((await as('POST', '/', { clone: scoped.id, name: 'Copy' })).body).toMatchObject({
      field: 'scope.collections',
    });
    const file = (await as('GET', `/${scoped.id}/export`)).body;
    expect((await as('POST', '/import', { file, name: 'Imported scope' })).body).toMatchObject({
      field: 'scope.collections',
    });
    // "Every collection" names none.
    const current = (await as('GET', `/${scoped.id}`)).body.agent;
    expect(
      (await as('PATCH', `/${scoped.id}`, { version: current.version, fields: { scope: { collections: null } } })).body
        .scope.collections,
    ).toBeNull();
  });

  it('gives an agent’s wording note to the writer only for pages the administrator who wrote it may read', async () => {
    const acl = await import('../src/auth/acl.ts');
    const { withNoteFor } = await import('../src/agents/note.ts');
    const store = await import('../src/agents/store.ts');
    const closed = { required_audiences: [await acl.ensureAudience(['group:grp_closed'], 'Closed')], level: 0 };
    const open = { required_audiences: [acl.ALL_AUDIENCE_ID], level: 0 };
    const made = await as('POST', '/', {
      preset: 'explainer',
      fields: { name: 'Plain words', style_note: 'Prefer short sentences.' },
    });
    const p = (await store.agentById(made.body.id))!;
    expect((await withNoteFor(p, open)).style_note).toBe('Prefer short sentences.');
    expect((await withNoteFor(p, closed)).style_note).toBe('');
    // Changing another setting does not make the note the other person's: who wrote the note decides.
    const system = await store.createAgent(
      { ...p, name: 'Set by the install', style_note: 'Use the full title first.' },
      { preset: 'explainer', by: { id: null, name: 'test' } },
    );
    expect((await withNoteFor(system, closed)).style_note).toBe('Use the full title first.');
    const edited = await as('PATCH', `/${system.id}`, {
      version: system.version,
      fields: { intro: 'Edited by an administrator.' },
    });
    expect((await withNoteFor((await store.agentById(edited.body.id))!, closed)).style_note).toBe(
      'Use the full title first.',
    );
  });
});
