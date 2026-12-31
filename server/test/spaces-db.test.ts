/**
 * Spaces (spaces/, api/spaces.ts) over HTTP, against a database of its own: who may make one, who is in it and what
 * each may do there, files put in it, read, and found by nobody outside; what the agents make of them staying inside;
 * and a space taken away, brought back, and gone. Every file here is made up.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const SERVICE = 'service-token-for-the-spaces-test';
const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-spaces-'));
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|WATCH_DIR$|WEB_|KIWI_SERVICE_TOKEN$|PUBLIC_URL$)/.test(name))
    delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  LLM_BASE_URL: '',
  LLM_MODEL: '',
  VISION_MODEL: '',
  VISION_BASE_URL: '',
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: '',
  KIWI_SERVICE_TOKEN: SERVICE,
  LOG_LEVEL: 'error',
});

const NOTES = ['Kiln notes', '', 'The kiln is lit at six and cools until the evening of the next day.'].join('\n');

describe.skipIf(!db)('a space', () => {
  let sql: typeof import('../src/db.ts').sql;
  let app: typeof import('../src/api/app.ts').app;
  let store: typeof import('../src/spaces/store.ts');
  let shared = '';
  const ids: Record<string, string> = {};
  const tokens: Record<string, string> = {};

  // biome-ignore lint/suspicious/noExplicitAny: answers of many shapes come back here, checked by the expect calls
  type Answer = { status: number; body: Record<string, any> };
  const ask = async (who: string, method: string, path: string, body?: unknown): Promise<Answer> => {
    const res = await app.request(path, {
      method,
      headers: {
        'accept-language': 'en',
        ...(who.startsWith('platform:')
          ? { authorization: `Bearer ${SERVICE}`, 'x-kiwi-user': who.slice(9) }
          : { authorization: `Bearer ${tokens[who]}` }),
        ...(body === undefined || body instanceof FormData ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Answer['body'] };
  };
  const put = async (who: string, space: string, name: string, text: string) => {
    const form = new FormData();
    form.append('files', new File([text], name, { type: 'text/plain' }));
    return ask(who, 'POST', `/s/${space}/api/collections/${space}/upload`, form);
  };
  /** Read and link a file as the worker does. */
  const read = async (versionId: string) => {
    await (await import('../src/ingest/parse-task.ts')).parseTask({ versionId }, { id: '1' });
    await (await import('../src/ingest/link-task.ts')).linkTask({ versionId });
    return (await sql<{ document_id: string }[]>`select document_id from document_versions where id = ${versionId}`)[0]!
      .document_id;
  };
  const make = async (who: string, name: string) =>
    (await ask(who, 'POST', '/api/spaces', { name })).body.space.id as string;
  const forget = async () => {
    store.forgetSpaces();
    (await import('../src/auth/session.ts')).forgetViewers();
  };

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    shared = (await (await import('../src/seed.ts')).seed()).collectionId;
    ({ app } = await import('../src/api/app.ts'));
    store = await import('../src/spaces/store.ts');
    const { createUser, login } = await import('../src/auth/session.ts');
    for (const who of ['boss', 'ann', 'ben', 'cleo', 'dora']) {
      const password = `${who}-password-1`;
      ids[who] = await createUser({ login: who, name: `${who} Vale`, password, isAdmin: who === 'boss' });
      tokens[who] = (await login(who, password))!.token;
    }
    await sql`insert into groups (id, key, name) values ('grp_kiln', 'kiln', 'Kiln keepers')`;
    await sql`insert into group_members (group_id, user_id) values ('grp_kiln', ${ids.cleo!})`;
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('is an administrator’s to make until they open it to everybody', async () => {
    expect(await ask('ann', 'POST', '/api/spaces', { name: 'Pottery' })).toMatchObject({
      status: 403,
      body: { error: 'Only an administrator can make spaces here.' },
    });
    expect((await ask('ann', 'GET', '/api/me')).body).toMatchObject({ spaces: false });
    expect((await ask('ann', 'PUT', '/api/admin/spaces/rules', { by: 'members' })).status).toBe(403);
    expect(await ask('boss', 'PUT', '/api/admin/spaces/rules', { by: 'members', per_person: 3 })).toMatchObject({
      status: 200,
      body: { rules: { by: 'members', per_person: 3, files: 500 } },
    });
    expect((await ask('ann', 'GET', '/api/me')).body).toMatchObject({ spaces: true });
    const made = await ask('ann', 'POST', '/api/spaces', { name: '  Pottery   club ', description: 'Clay and glazes' });
    expect(made).toMatchObject({ status: 201, body: { space: { name: 'Pottery club', role: 'owner', members: 1 } } });
    // Two spaces may be called the same: one does not know of the other.
    expect((await ask('ben', 'POST', '/api/spaces', { name: 'Pottery club' })).status).toBe(201);
    expect((await ask('ann', 'POST', '/api/spaces', { name: ' ' })).status).toBe(400);
  });

  it('is as many as the administrator says one person may own', async () => {
    await make('dora', 'One');
    await make('dora', 'Two');
    await make('dora', 'Three');
    expect(await ask('dora', 'POST', '/api/spaces', { name: 'Four' })).toMatchObject({
      status: 409,
      body: { error: expect.stringContaining('(3)') },
    });
    await ask('boss', 'PUT', '/api/admin/spaces/rules', { per_person: 20 });
  });

  it('is not there for anybody who was not asked in, and each does in it what their role allows', async () => {
    const id = await make('ann', 'Glazes');
    for (const who of ['ben', 'cleo', 'dora']) {
      expect((await ask(who, 'GET', `/api/spaces/${id}`)).status).toBe(404);
      expect((await ask(who, 'GET', `/s/${id}/api/me`)).status).toBe(404);
    }
    expect(
      (await ask('ben', 'PUT', `/api/spaces/${id}/members`, { principal: `user:${ids.ben}`, role: 'owner' })).status,
    ).toBe(404);

    const found = (await ask('ann', 'GET', '/api/spaces/people?q=be')).body.people;
    expect(found).toEqual([{ principal: `user:${ids.ben}`, type: 'user', name: 'ben Vale', login: 'ben' }]);
    expect(
      (await ask('ann', 'PUT', `/api/spaces/${id}/members`, { principal: `user:${ids.ben}`, role: 'reader' })).status,
    ).toBe(200);
    expect((await ask('ben', 'GET', `/s/${id}/api/me`)).body).toMatchObject({
      can_upload: false,
      can_hand_in: false,
      can_edit: false,
      space: { id, name: 'Glazes', role: 'reader' },
    });
    expect((await put('ben', id, 'notes.txt', NOTES)).status).toBe(403);
    expect(
      (await ask('ben', 'PUT', `/api/spaces/${id}/members`, { principal: `user:${ids.dora}`, role: 'reader' })).status,
    ).toBe(403);
    expect((await ask('ben', 'PATCH', `/api/spaces/${id}`, { name: 'Mine' })).status).toBe(403);
    expect((await ask('ben', 'DELETE', `/api/spaces/${id}`)).status).toBe(403);

    await ask('ann', 'PUT', `/api/spaces/${id}/members`, { principal: `user:${ids.ben}`, role: 'editor' });
    expect((await ask('ben', 'GET', `/s/${id}/api/me`)).body).toMatchObject({ can_upload: true, can_edit: true });
    // An editor puts files in; who is in the space is the owner's to say.
    expect(
      (await ask('ben', 'PUT', `/api/spaces/${id}/members`, { principal: `user:${ids.dora}`, role: 'reader' })).status,
    ).toBe(403);

    // A group the owner is not in cannot be named by them; an administrator may name any, and it cannot own.
    expect(
      (await ask('ann', 'PUT', `/api/spaces/${id}/members`, { principal: 'group:grp_kiln', role: 'reader' })).status,
    ).toBe(404);
    const theirs = await make('boss', 'Kiln');
    expect(
      (await ask('boss', 'PUT', `/api/spaces/${theirs}/members`, { principal: 'group:grp_kiln', role: 'owner' }))
        .status,
    ).toBe(400);
    const members = (
      await ask('boss', 'PUT', `/api/spaces/${theirs}/members`, { principal: 'group:grp_kiln', role: 'editor' })
    ).body.members;
    expect(members).toMatchObject([
      { type: 'user', role: 'owner' },
      { type: 'group', name: 'Kiln keepers', people: 1, role: 'editor' },
    ]);
    expect((await ask('cleo', 'GET', '/api/spaces')).body.spaces).toMatchObject([
      { id: theirs, role: 'editor', members: 2 },
    ]);

    // It always has an owner.
    expect((await ask('ann', 'DELETE', `/api/spaces/${id}/members/user:${ids.ann}`)).status).toBe(409);
    expect(
      (await ask('ann', 'PUT', `/api/spaces/${id}/members`, { principal: `user:${ids.ann}`, role: 'reader' })).status,
    ).toBe(409);
    await ask('ann', 'PUT', `/api/spaces/${id}/members`, { principal: `user:${ids.ben}`, role: 'owner' });
    expect((await ask('ann', 'DELETE', `/api/spaces/${id}/members/user:${ids.ann}`)).status).toBe(200);
    expect((await ask('ann', 'GET', `/s/${id}/api/me`)).status).toBe(404);
    expect((await ask('ben', 'GET', `/api/spaces/${id}`)).body.members).toHaveLength(1);
  });

  it('keeps its files, and what is made of them, to itself', async () => {
    const id = await make('ann', 'Notes');
    const up = await put('ann', id, 'kiln.txt', NOTES);
    expect(up).toMatchObject({ status: 200, body: { results: [{ ok: true }] } });
    const version = up.body.results[0].version_id as string;
    expect((await ask('ann', 'GET', `/api/spaces/${id}`)).body).toMatchObject({
      space: { count: { files: 1, waiting: 1, ready: 0 } },
      files: [{ version_id: version, state: 'waiting', added_by: 'ann Vale' }],
    });
    const doc = await read(version);
    const [row] = await sql`select collection_id, space_id, audience_id, filed_by from documents where id = ${doc}`;
    expect(row).toEqual({ collection_id: id, space_id: id, audience_id: `spa_${id}`, filed_by: 'person' });
    // Not filed, not weighed, not gone looking from: what a person put there stays where it is.
    const queued = (
      await sql<{ kind: string }[]>`select distinct kind from tasks where scope = ${id} or key in (${doc}, ${id})`
    ).map((t) => t.kind);
    expect(queued).not.toContain('file');

    expect((await ask('ann', 'GET', `/s/${id}/api/documents/${doc}`)).status).toBe(200);
    expect((await ask('ann', 'GET', `/s/${id}/api/documents`)).body.total).toBe(1);
    // Outside the space it is not there, for its owner either; and the wiki's sources are not there inside it.
    expect((await ask('ann', 'GET', `/api/documents/${doc}`)).status).toBe(404);
    expect((await ask('ann', 'GET', '/api/documents')).body.total).toBe(0);
    expect((await ask('ann', 'GET', '/api/collections')).body.collections.map((c: { id: string }) => c.id)).toEqual([
      shared,
    ]);
    expect(
      (await ask('ann', 'GET', `/s/${id}/api/collections`)).body.collections.map((c: { id: string }) => c.id),
    ).toEqual([id]);

    // What is the wiki's alone has no address in a space, whoever asks.
    for (const path of [
      '/api/admin/overview',
      '/api/blog',
      '/api/community/threads',
      '/api/account',
      '/api/spaces',
      '/api/feed',
    ])
      expect((await ask('ann', 'GET', `/s/${id}${path}`)).status, path).toBe(404);
    expect((await ask('boss', 'PATCH', `/api/admin/collections/${id}`, { principals: ['all'] })).status).toBe(404);
    expect(
      (await ask('boss', 'GET', '/api/admin/collections')).body.collections.map((c: { id: string }) => c.id),
    ).toEqual([shared]);
  });

  it('tells whoever put files in it that they can be used, once, and unless they were looking', async () => {
    const news = await import('../src/spaces/news.ts');
    const told = async (who: string) =>
      (await ask(who, 'GET', '/api/notifications')).body.items
        .filter((n: { subject_id: string }) => n.subject_id === id)
        .map((n: { kind: string; facts: object; read: boolean }) => [n.kind, n.facts, n.read]);
    const settle = async (space: string) => {
      await sql`update tasks set status = 'done' where kind in ('index_document', 'link', 'parse') and status = 'queued'
        and key in (select id from document_versions where collection_id = ${space} union select id from documents where collection_id = ${space})`;
    };
    const id = await make('ann', 'Told');
    await ask('ann', 'PUT', `/api/spaces/${id}/members`, { principal: `user:${ids.ben}`, role: 'editor' });
    // Asked in: said once, and a change of what he may do is not another asking.
    await ask('ann', 'PUT', `/api/spaces/${id}/members`, { principal: `user:${ids.ben}`, role: 'reader' });
    await ask('ann', 'PUT', `/api/spaces/${id}/members`, { principal: `user:${ids.ben}`, role: 'editor' });
    expect(await told('ben')).toEqual([['space_asked', { path: `/s/${id}/`, by: 'ann Vale' }, false]]);

    const first = (await put('ben', id, 'first.txt', NOTES)).body.results[0].version_id as string;
    const second = (await put('ben', id, 'second.txt', `${NOTES} Again.`)).body.results[0].version_id as string;
    expect(await news.tellSettled()).toBe(0);
    await read(first);
    await read(second);
    await settle(id);
    expect(await news.tellSettled()).toBe(1);
    expect(await news.tellSettled()).toBe(0);
    expect((await told('ben'))[0]).toEqual(['space_ready', { path: `/s/${id}/`, files: 2 }, false]);
    // Ann added nothing: she is told nothing, and sees beside the space that there is something new.
    expect(await told('ann')).toEqual([]);
    const fresh = async (who: string) =>
      (await ask(who, 'GET', '/api/spaces')).body.spaces.find((s: { id: string }) => s.id === id).fresh;
    expect(await fresh('ann')).toBe(0);
    await ask('ann', 'GET', `/api/spaces/${id}`);
    const third = (await put('ben', id, 'third.txt', `${NOTES} Once more.`)).body.results[0].version_id as string;
    await read(third);
    await settle(id);
    expect(await fresh('ann')).toBe(1);
    expect(await fresh('ben')).toBe(0);
    // He looks at it himself before he is told: what he was told is read, and there is nothing to add to it.
    await ask('ben', 'GET', `/api/spaces/${id}`);
    expect(await news.tellSettled()).toBe(0);
    expect((await told('ben')).every(([, , readNow]: [string, object, boolean]) => readNow)).toBe(true);
    // Taken out, he is told nothing of it any more.
    await ask('ann', 'DELETE', `/api/spaces/${id}/members/user:${ids.ben}`);
    expect(await told('ben')).toEqual([]);
  });

  it('goes on listing a file once a later edition of it has come', async () => {
    const id = await make('ann', 'Editions');
    const was = (await put('ann', id, 'rota.txt', NOTES)).body.results[0].version_id as string;
    await read(was);
    const now = (await put('ann', id, 'rota 2.txt', `${NOTES} Again.`)).body.results[0].version_id as string;
    await read(now);
    // As the linker leaves a later edition: under the first one's source, and in force there.
    await sql`update document_versions set document_id = (select document_id from document_versions where id = ${was}), version_seq = 2 where id = ${now}`;
    await sql`update documents set current_version_id = ${now} where id = (select document_id from document_versions where id = ${was})`;
    const { files } = (await ask('ann', 'GET', `/api/spaces/${id}`)).body;
    const listed = files.filter((f: { version_id: string }) => f.version_id === now);
    expect(listed).toHaveLength(1);
    expect(listed[0].earlier).toMatchObject([{ version_id: was, filename: 'rota.txt', format: 'txt' }]);
  });

  it('is read by an administrator who reads everything, who is said to; and by no other', async () => {
    const id = await make('ann', 'Private');
    const doc = await read((await put('ann', id, 'kiln.txt', `${NOTES} Privately.`)).body.results[0].version_id);
    const settings = await import('../src/settings.ts');
    await settings.setSetting('access.admins', 'own', null);
    await forget();
    expect((await ask('boss', 'GET', `/s/${id}/api/documents/${doc}`)).status).toBe(404);
    expect((await ask('ann', 'GET', `/api/spaces/${id}`)).body.admins_read).toBe(false);

    await settings.setSetting('access.admins', 'all', null);
    await forget();
    expect((await ask('boss', 'GET', `/s/${id}/api/documents/${doc}`)).status).toBe(200);
    expect((await ask('boss', 'GET', `/api/spaces/${id}`)).body.space).toMatchObject({
      role: 'reader',
      as_admin: true,
    });
    expect((await ask('ann', 'GET', `/api/spaces/${id}`)).body.admins_read).toBe(true);
    // Reads, and changes nothing; and it is in no list of the wiki's for them either.
    expect((await put('boss', id, 'more.txt', 'More.')).status).toBe(403);
    expect((await ask('boss', 'DELETE', `/s/${id}/api/documents/${doc}`)).status).toBe(403);
    expect((await ask('boss', 'GET', `/api/documents/${doc}`)).status).toBe(404);
    expect((await ask('boss', 'GET', '/api/documents')).body.total).toBe(0);
    expect(
      (await ask('boss', 'GET', '/api/admin/spaces')).body.spaces.find((s: { id: string }) => s.id === id),
    ).toMatchObject({
      name: 'Private',
      owners: [{ name: 'ann Vale', login: 'ann' }],
      files: 1,
    });
  });

  it('holds so many files, and says so', async () => {
    const id = await make('ben', 'Small');
    await ask('boss', 'PUT', '/api/admin/spaces/rules', { files: 1 });
    expect((await put('ben', id, 'a.txt', 'The first note.')).body.results[0].ok).toBe(true);
    expect((await put('ben', id, 'b.txt', 'The second note.')).body.results[0]).toMatchObject({
      ok: false,
      error: 'This space holds as many files as it can (1).',
    });
    await ask('boss', 'PUT', '/api/admin/spaces/rules', { files: 500 });
  });

  it('is kept through a platform for the person it names, and for nobody else', async () => {
    const id = (await ask('platform:ben', 'POST', '/api/spaces', { name: 'From the chat' })).body.space.id as string;
    const up = await put('platform:ben', id, 'kiln.txt', `${NOTES} Through the chat.`);
    expect(up.body.results[0].ok).toBe(true);
    const doc = await read(up.body.results[0].version_id);
    expect((await ask('platform:ben', 'GET', `/s/${id}/api/documents/${doc}`)).status).toBe(200);
    expect((await ask('platform:ann', 'GET', `/s/${id}/api/documents/${doc}`)).status).toBe(404);
    expect((await ask('platform:boss', 'GET', '/api/admin/spaces')).status).toBe(403);
    expect((await ask('platform:ben', 'DELETE', `/s/${id}/api/documents/${doc}`)).status).toBe(200);
    expect((await ask('platform:ben', 'GET', `/s/${id}/api/documents/${doc}`)).status).toBe(404);
    // Out of the wiki a platform takes nothing, whoever it names.
    expect((await ask('platform:boss', 'DELETE', '/api/documents/doc_any')).status).toBe(403);
  });

  it('is there for somebody the platform brings with it, where the installation says so', async () => {
    const config = (await import('../src/config.ts')).config as { platformAccounts: 'refuse' | 'make' };
    const as = (login: string, name: string, method = 'GET', path = '/api/me', body?: unknown) =>
      app.request(path, {
        method,
        headers: {
          authorization: `Bearer ${SERVICE}`,
          'x-kiwi-user': login,
          'x-kiwi-name': `b64:${Buffer.from(name).toString('base64')}`,
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    expect((await as('emma', 'Émma Vale')).status).toBe(403);
    const before = config.platformAccounts;
    config.platformAccounts = 'make';
    try {
      // Two of her requests at once make one account.
      const both = await Promise.all([as('emma', 'Émma Vale'), as('emma', 'Émma Vale')]);
      expect(both.map((r) => r.status)).toEqual([200, 200]);
      const [u] = await sql`select name, is_admin, clearance, password_hash from users where login = 'emma'`;
      expect(u).toEqual({ name: 'Émma Vale', is_admin: false, clearance: 0, password_hash: '!platform' });
      expect((await as('emma', 'Émma Vale', 'POST', '/api/spaces', { name: 'Hers' })).status).toBe(201);
      const signIn = await app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ login: 'emma', password: '!platform' }),
      });
      expect(signIn.status).toBe(401);
      // Her name follows what the platform calls her. Somebody with an account of their own keeps theirs.
      const called = async (login: string, name: string) =>
        ((await (await as(login, name)).json()) as { user: { name: string } }).user.name;
      expect(await called('emma', 'Émma Stone')).toBe('Émma Stone');
      expect(await called('emma', 'Émma Stone')).toBe('Émma Stone');
      const own = await called('ann', 'Ann of the platform');
      expect(own).not.toBe('Ann of the platform');
      const names = await sql`select name from users where login in ('ann', 'emma') order by login`;
      expect(names.map((n) => n.name)).toEqual([own, 'Émma Stone']);
      expect((await as('two\tlines', 'x')).status).toBe(403);
      await sql`update users set disabled = true where login = 'emma'`;
      const { forgetViewers } = await import('../src/auth/session.ts');
      forgetViewers();
      expect((await as('emma', 'Émma Vale')).status).toBe(403);
    } finally {
      config.platformAccounts = before;
    }
  });

  it('does not let a name, a link or a page across sources reach over its edge', async () => {
    const id = await make('ann', 'Edges');
    const readers = [`spa_${id}`];
    const page = async (key: string, space: string | null, title: string, body: string) => {
      const [topic, article, revision] = [`top_${key}`, `art_${key}`, `rev_${key}`];
      const [doc, version] = [`doc_${key}`, `ver_${key}`];
      const [col, audience] = space ? [space, `spa_${space}`] : [shared, 'aud_all'];
      await sql`insert into documents (id, collection_id, title, title_norm, audience_id, current_version_id) values (${doc}, ${col}, ${title}, ${title}, ${audience}, ${version})`;
      await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq, title)
                values (${version}, ${doc}, ${col}, ${`${key}.txt`}, 'txt', 1, ${key}, ${key}, 'linked', 1, ${title})`;
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${`seg_${key}`}, ${doc}, ${key}, 'para', 'p. 1', ${body}, 9, ${version})`;
      await sql`insert into topics (id, kind, name, name_norm, space_id) values (${topic}, 'concept', ${title}, ${title.toLowerCase()}, ${space})`;
      await sql`insert into topic_evidence (topic_id, segment_id, document_id) values (${topic}, ${`seg_${key}`}, ${doc})`;
      await sql`insert into articles (id, topic_id, variant_key, required_audiences, title, title_norm, summary, status) values (${article}, ${topic}, 'x', ${[audience]}, ${title}, ${title.toLowerCase()}, '', 'published')`;
      await sql`insert into revisions (id, article_id, seq, title, summary, body, meta, evidence_segment_ids, evidence_document_ids, required_audiences, level, input_hash, change_kind, note, author)
                values (${revision}, ${article}, 1, ${title}, '', ${body}, '{}', '{}', ${[doc]}, ${[audience]}, 0, 'x', 'create', '', 'agent:a')`;
      await sql`update articles set current_revision_id = ${revision} where id = ${article}`;
      await sql`insert into article_names (article_id, name, norm, kind) values (${article}, ${title}, ${title.toLowerCase()}, 'title')`;
      return article;
    };
    // The same name in the wiki and in the space, and a page in each that links to it.
    await page('glaze', null, 'Glazing', 'What glazing is.');
    await page('glaze_in', id, 'Glazing', 'What glazing is here.');
    const [outside, inside] = [
      await page('from', null, 'Firing', 'See [[Glazing]].'),
      await page('from_in', id, 'Drying', 'See [[Glazing]].'),
    ];
    for (const from of [outside, inside])
      await sql`insert into links (from_article_id, target_norm, target_text) values (${from}, 'glazing', 'Glazing')`;
    const links = await import('../src/compile/links.ts');
    const leads = async () =>
      Object.fromEntries(
        (await sql`select from_article_id as f, to_topic_id as t from links where not named order by 1`).map((r) => [
          r.f,
          r.t,
        ]),
      );
    await links.relink({ norms: ['glazing'] });
    expect(await leads()).toEqual({ [outside]: 'top_glaze', [inside]: 'top_glaze_in' });
    await sql`update links set to_topic_id = null`;
    await links.relinkWhole();
    expect(await leads()).toEqual({ [outside]: 'top_glaze', [inside]: 'top_glaze_in' });
    // Asked for by name in each, it is each one's own.
    expect((await ask('ann', 'GET', `/s/${id}/api/articles/art_glaze`)).status).toBe(404);
    expect((await ask('ann', 'GET', `/s/${id}/api/articles/art_glaze_in`)).status).toBe(200);
    expect((await ask('ann', 'GET', '/api/articles/art_glaze_in')).status).toBe(404);

    // A concept told of in both is a page in each.
    const { readableWith } = await import('../src/compile/corrections.ts');
    const open = { audience_id: 'aud_all', level: 0, open: true };
    expect(readableWith(open, { required_audiences: ['aud_other'], level: 0 })).toBe(true);
    expect(readableWith(open, { required_audiences: readers, level: 0 })).toBe(false);
    expect(
      readableWith({ ...open, audience_id: readers[0]!, open: false }, { required_audiences: readers, level: 0 }),
    ).toBe(true);

    // Nor does a source go from one to the other by hand.
    const moved = await import('../src/drive/collections.ts');
    await expect(moved.moveToCollection(ids.boss!, ['doc_glaze'], id, null)).rejects.toThrow();
    expect((await moved.moveToCollection(ids.boss!, ['doc_glaze_in'], shared, null)).moved).toBe(0);
  });

  it('is closed to everybody when it is taken away, comes back whole, and is gone at the end', async () => {
    const id = await make('ann', 'Short-lived');
    const doc = await read((await put('ann', id, 'kiln.txt', `${NOTES} For a while.`)).body.results[0].version_id);
    await ask('ann', 'PUT', `/api/spaces/${id}/members`, { principal: `user:${ids.ben}`, role: 'reader' });
    expect((await ask('ann', 'DELETE', `/api/spaces/${id}`)).body).toMatchObject({
      ok: true,
      days: expect.any(Number),
    });
    for (const who of ['ann', 'ben', 'boss'])
      expect((await ask(who, 'GET', `/s/${id}/api/documents/${doc}`)).status).toBe(404);
    expect((await ask('ann', 'GET', '/api/spaces')).body.removed.map((s: { id: string }) => s.id)).toEqual([id]);
    expect((await ask('ben', 'GET', '/api/spaces')).body.removed).toEqual([]);
    expect((await ask('ben', 'POST', `/api/spaces/${id}/restore`)).status).toBeGreaterThanOrEqual(403);
    expect((await ask('ann', 'POST', `/api/spaces/${id}/restore`)).body.space).toMatchObject({ id, removed_at: null });
    expect((await ask('ben', 'GET', `/s/${id}/api/documents/${doc}`)).status).toBe(200);

    const { endOldSpaces, endSpace } = await import('../src/spaces/remove.ts');
    // One that stands is not ended by mistake.
    await endSpace(id);
    expect((await ask('ann', 'GET', `/s/${id}/api/documents/${doc}`)).status).toBe(200);
    await ask('ann', 'DELETE', `/api/spaces/${id}`);
    expect(await endOldSpaces()).toBe(0);
    await sql`update collections set removed_at = now() - interval '1 year' where id = ${id}`;
    expect(await endOldSpaces()).toBe(1);
    const left = await sql`
      select (select count(*)::int from collections where id = ${id}) as spaces, (select count(*)::int from documents where id = ${doc}) as documents,
             (select count(*)::int from topics where space_id = ${id}) as topics, (select count(*)::int from audiences where id = ${`spa_${id}`}) as audiences,
             (select count(*)::int from space_members where space_id = ${id}) as members`;
    expect(left[0]).toEqual({ spaces: 0, documents: 0, topics: 0, audiences: 0, members: 0 });
  });

  it('is found among many by whoever runs the wiki: by name or owner, unused, without an owner, taken away', async () => {
    const list = async (query: string) => (await ask('boss', 'GET', `/api/admin/spaces?${query}`)).body;
    const names = async (query: string) => (await list(query)).spaces.map((s: { name: string }) => s.name);
    const orchard = await make('ben', 'Orchard 100%');
    const loom = await make('cleo', 'Loom room');
    const { counts } = await list('');
    expect(counts.all).toBe((await list('')).total);
    // The drive says how many there are, to them alone.
    expect((await ask('boss', 'GET', '/api/drive')).body.spaces).toBe(counts.all);
    expect((await ask('cleo', 'GET', '/api/drive')).body.spaces).toBeUndefined();
    // A sign that means "anything" to the database is a letter like any other here.
    expect(await names('q=100%25')).toEqual(['Orchard 100%']);
    expect(await names('q=%25%25')).toEqual([]);
    expect(await names('q=cleo')).toContain('Loom room');
    expect(await names('q=orchard&sort=name')).toEqual(['Orchard 100%']);

    // Used by going in, not by an administrator's looking; a file put in counts as well.
    await sql`update collections set created_at = now() - interval '1 year', used_at = now() - interval '200 days' where id in (${orchard}, ${loom})`;
    expect(await names('list=idle&sort=name')).toEqual(['Loom room', 'Orchard 100%']);
    await forget();
    await ask('boss', 'GET', `/api/spaces/${orchard}`);
    await ask('cleo', 'GET', `/api/spaces/${loom}`);
    expect(await names('list=idle')).toEqual(['Orchard 100%']);
    await read(
      (await put('ben', orchard, 'graft.txt', 'Pears are grafted in March, onto quince.')).body.results[0].version_id,
    );
    expect(await names('list=idle')).toEqual([]);

    // Its owner has left: it is on its own until somebody is given it.
    await sql`update users set disabled = true where id = ${ids.ben!}`;
    expect(await names('list=ownerless')).toContain('Orchard 100%');
    expect((await ask('boss', 'PUT', `/api/admin/spaces/${orchard}/owner`, { user: ids.cleo })).status).toBe(200);
    expect(await names('list=ownerless')).not.toContain('Orchard 100%');
    await sql`update users set disabled = false where id = ${ids.ben!}`;
    await forget();

    // Taken away by whoever runs the wiki, those who own it are told, and may have it back.
    expect((await ask('ann', 'DELETE', `/api/admin/spaces/${orchard}`)).status).toBe(403);
    expect((await ask('boss', 'DELETE', `/api/admin/spaces/${orchard}`)).status).toBe(200);
    expect(await names('list=removed')).toContain('Orchard 100%');
    expect(await names('')).not.toContain('Orchard 100%');
    const told = await sql<
      { user_id: string }[]
    >`select user_id from notifications where kind = 'space_removed' order by 1`;
    expect(told.map((n) => n.user_id)).toEqual([ids.ben, ids.cleo].sort());
    expect((await ask('boss', 'POST', `/api/admin/spaces/${orchard}/restore`)).status).toBe(200);
    expect((await ask('cleo', 'GET', `/api/spaces/${orchard}`)).status).toBe(200);
    // Page by page.
    expect((await list('page=999')).spaces).toEqual([]);
    expect((await ask('boss', 'GET', '/api/admin/spaces?list=everything')).body.spaces.length).toBeGreaterThan(0);
  });

  it('is written down for administrators: who made it, whom they asked in, and that it was taken away', async () => {
    const actions = (
      await sql<
        { action: string }[]
      >`select distinct action from access_changes where subject_type = 'space' order by 1`
    ).map((r) => r.action);
    expect(actions).toEqual([
      'space.created',
      'space.member_removed',
      'space.member_set',
      'space.removed',
      'space.restored',
    ]);
  });
});
