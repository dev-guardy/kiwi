/**
 * A new installation, from nothing to a wiki, over HTTP against a database of its own: the first administrator makes
 * themselves, chooses models that are tried before they are used, and looks at a sample wiki that goes in whole and
 * comes out whole.
 */
import { cp, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type ModelServer, modelServer } from './helpers/model-server.ts';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-first-start-'));
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|WATCH_DIR$|WEB_|KIWI_)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  // As in the image: no administrator with a known password is made.
  NODE_ENV: 'production',
  GUEST_ACCESS: 'on',
  LOG_LEVEL: 'error',
});

const SAMPLES = resolve(import.meta.dirname, '../../examples/sample');
const LANGS = (await readdir(SAMPLES, { withFileTypes: true }).catch(() => []))
  .filter((d) => d.isDirectory())
  .map((d) => d.name);
const PASSWORD = 'a long first password';

describe.skipIf(!db)('a new installation', () => {
  let sql: typeof import('../src/db.ts').sql;
  let app: typeof import('../src/api/app.ts').app;
  let config: typeof import('../src/config.ts').config;
  let models: ModelServer;
  let cookie = '';

  // biome-ignore lint/suspicious/noExplicitAny: answers of many shapes come back here, checked by the expect calls
  type Answer = { status: number; body: Record<string, any>; cookie: string };
  const ask = async (method: string, path: string, body?: unknown, as = cookie): Promise<Answer> => {
    const res = await app.request(path, {
      method,
      headers: { 'accept-language': 'en', 'content-type': 'application/json', ...(as ? { cookie: as } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return {
      status: res.status,
      body: (await res.json()) as Answer['body'],
      cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '',
    };
  };
  const waiting = async () =>
    (await sql<{ kind: string }[]>`select kind from tasks where status = 'queued' order by kind`).map((t) => t.kind);

  beforeAll(async () => {
    ({ sql } = await import('../src/db.ts'));
    await assertThrowaway(sql);
    const { migrate } = await import('../src/db.ts');
    const { seed } = await import('../src/seed.ts');
    await migrate();
    await seed();
    ({ app } = await import('../src/api/app.ts'));
    ({ config } = await import('../src/config.ts'));
    models = await modelServer({ key: 'sk-test' });
  });
  afterAll(async () => {
    await models?.close();
    await sql?.end();
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('puts every table of the schema in one place: carried, made by use, or of the installation', async () => {
    const { CARRIED, OF_THE_INSTALLATION, OF_USE } = await import('../src/sample/tables.ts');
    const tables = await sql<{ name: string }[]>`select tablename as name from pg_tables where schemaname = 'public'`;
    expect([...CARRIED, ...OF_USE, ...OF_THE_INSTALLATION].sort()).toEqual(tables.map((t) => t.name).sort());
  });

  it('asks whoever opens it to make the administrator, once', async () => {
    expect((await ask('GET', '/api/me')).body).toMatchObject({ user: null, setup: { password_min: 12 } });
    const short = await ask('POST', '/api/auth/setup', { login: 'first', password: 'short' });
    expect(short.status).toBe(400);
    // Two people at once: one is the administrator, and the other is told there is one.
    const both = await Promise.all(
      ['first', 'second'].map((login) => ask('POST', '/api/auth/setup', { login, password: PASSWORD })),
    );
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const won = both.find((r) => r.status === 200)!;
    expect(won.body.user).toMatchObject({ is_admin: true });
    cookie = won.cookie;
    expect((await ask('GET', '/api/me')).body).toMatchObject({ user: { is_admin: true } });
    expect((await ask('GET', '/api/me', undefined, '')).body).not.toHaveProperty('setup');
    expect((await ask('POST', '/api/auth/setup', { login: 'third', password: PASSWORD }, '')).status).toBe(409);
    expect(await sql`select login from users`).toHaveLength(1);
  });

  it('keeps the models and the sample to administrators', async () => {
    for (const path of ['/api/admin/models', '/api/admin/sample'])
      expect((await ask('GET', path, undefined, '')).status).toBeGreaterThanOrEqual(401);
  });

  it('tries a model before it is used, and never gives its key back', async () => {
    expect((await ask('GET', '/api/admin/models')).body.kinds).toEqual({
      chat: null,
      embedding: null,
      vision: null,
      rerank: null,
    });
    const found = await ask('POST', '/api/admin/models/find', { base_url: models.url, api_key: 'sk-test' });
    expect(found.body).toMatchObject({ base_url: `${models.url}/v1`, models: [{ id: 'large' }, { id: 'small' }] });
    const refused = await ask('POST', '/api/admin/models/find', { base_url: models.url, api_key: 'other' });
    expect(refused).toMatchObject({ status: 422, body: { why: 'key' } });

    const base_url = `${models.url}/v1`;
    const put = await ask('PUT', '/api/admin/models', {
      chat: { base_url, model: 'small', api_key: 'sk-test' },
      vision: { base_url, model: 'gone', api_key: 'sk-test' },
    });
    // What works is used; what does not is said, and is not.
    expect(put.body.results).toMatchObject({ chat: { ok: true }, vision: { why: 'model' } });
    expect(put.body.kinds).toMatchObject({ chat: { from: 'console', model: 'small', has_key: true }, vision: null });
    expect(config.llm).toMatchObject({ baseUrl: base_url, model: 'small', apiKey: 'sk-test' });
    expect(JSON.stringify([put.body, (await ask('GET', '/api/admin/models')).body])).not.toContain('sk-test');
    const history = await sql`select key, before, after, redacted from settings_changes where key like 'models.%'`;
    expect(JSON.stringify(history)).not.toContain('sk-test');
    expect(history).toContainEqual({ key: 'models.chat.api_key', before: null, after: null, redacted: true });
  });

  it('uses the key it has at the same address, and at no other', async () => {
    const other = await modelServer();
    const [here, there] = [{ base_url: `${models.url}/v1` }, { base_url: `${other.url}/v1` }];
    const put = await ask('PUT', '/api/admin/models', { chat: { ...here, model: 'large' } });
    expect(put.body.results).toEqual({ chat: { ok: true } });
    await ask('PUT', '/api/admin/models', { embedding: { ...there, model: 'm' } });
    expect(other.asked.map((a) => a.key)).toEqual([undefined]);
    expect(await waiting()).toContain('reindex');
    await other.close();
    const gone = await ask('PUT', '/api/admin/models', { chat: null, embedding: null });
    expect(gone.body.kinds).toMatchObject({ chat: null, embedding: null });
    expect(config.llm).toMatchObject({ baseUrl: '', model: '' });
    expect(config.embedding.baseUrl).toBeUndefined();
    expect(await sql`select key from settings where key like 'models.%'`).toEqual([]);
  });

  it.each(LANGS)('puts the %s sample in, and takes it out again', async (lang) => {
    const before = (await ask('GET', '/api/admin/sample')).body;
    expect(before).toMatchObject({ loaded: null, can_load: true, can_clear: false });
    const offered = before.samples.find((s: { lang: string }) => s.lang === lang);
    const loaded = await ask('POST', '/api/admin/sample', { lang });
    expect(loaded.body).toMatchObject({ loaded: { lang }, can_load: false, can_clear: true });
    expect(await waiting()).toContain('reindex');
    const [n] = await sql`
      select (select count(*)::int from documents) as documents,
             (select count(*)::int from articles where status <> 'retired') as pages`;
    expect(n).toEqual({ documents: offered.documents, pages: offered.pages });
    // Nothing is left standing for something of the installation, and every row is somebody's here.
    const [left] = await sql`
      select count(*)::int as n from revisions r where r::text like '%{{sample:%'`;
    expect(left).toEqual({ n: 0 });
    // It reads like any wiki, to a guest too.
    const [page] = await sql<{ id: string; title: string }[]>`
      select id, title from articles where status <> 'retired' order by inlinks desc, id limit 1`;
    expect((await ask('GET', `/api/articles/${page!.id}`, undefined, '')).body).toMatchObject({ title: page!.title });
    const [doc] = await sql<{ id: string }[]>`select current_version_id as id from documents limit 1`;
    expect((await app.request(`/api/versions/${doc!.id}/file`)).status).toBe(200);
    // Who works where and what is due are in it, with no model to read them out.
    const people = await ask('GET', '/api/people', undefined, '');
    expect(people.body.total).toBeGreaterThan(100);
    const january = await ask('GET', '/api/calendar?from=2027-01-01&to=2027-01-31', undefined, '');
    expect(january.body.entries.length).toBeGreaterThan(5);
    // Nothing in it waits for a model: whoever connects one pays for their own files, not for reading this again.
    expect(await (await import('../src/records/task.ts')).queueDueRecords()).toBe(0);
    expect(await (await import('../src/knowledge/upkeep.ts')).knowledgeRound()).toMatchObject({ claims: 0 });
    // A second one does not go on top, and an upload keeps the first from being swept away.
    expect((await ask('POST', '/api/admin/sample', { lang })).status).toBe(409);
    await sql`update document_versions set created_at = now() + interval '1 minute' where id = ${doc!.id}`;
    expect((await ask('DELETE', '/api/admin/sample')).status).toBe(409);
    await sql`update document_versions set created_at = now() - interval '1 day' where id = ${doc!.id}`;

    const cleared = await ask('DELETE', '/api/admin/sample');
    expect(cleared.body).toMatchObject({ loaded: null, can_load: true });
    const { CARRIED } = await import('../src/sample/tables.ts');
    for (const table of CARRIED) expect(await sql`select 1 from ${sql(table)} limit 1`, table).toEqual([]);
    const files = (await readdir(dataDir, { recursive: true, withFileTypes: true })).filter((f) => f.isFile());
    expect(files.map((f) => f.name)).toEqual([]);
    expect(await sql`select login from users`).toHaveLength(1);
  });

  it('refuses a sample whose files are not the ones it was made with', async () => {
    const copy = join(await mkdtemp(join(tmpdir(), 'kiwi-altered-')), 'sample');
    await cp(join(SAMPLES, LANGS[0]!), copy, { recursive: true });
    const { loadSample } = await import('../src/sample/place.ts');
    const [file] = (await readdir(join(copy, 'files'), { recursive: true, withFileTypes: true })).filter((f) =>
      f.isFile(),
    );
    await writeFile(join(file!.parentPath, file!.name), 'something else');
    const [u] = await sql<{ id: string }[]>`select id from users`;
    await expect(loadSample({ dir: copy }, u!.id)).rejects.toMatchObject({ why: 'broken' });
    expect(await sql`select 1 from documents`).toHaveLength(0);
    await rm(resolve(copy, '..'), { recursive: true });
  });

  it('fills the index with the model chosen a moment ago, also in a worker that has not read the choice yet', async () => {
    vi.resetModules();
    const worker = {
      ...(await import('../src/config.ts')),
      ...(await import('../src/search/rebuild.ts')),
      ...(await import('../src/db.ts')),
    };
    const base_url = `${models.url}/v1`;
    await ask('PUT', '/api/admin/models', { embedding: { base_url, model: 'm', api_key: 'sk-test' } });
    expect(worker.config.embedding.baseUrl).toBeUndefined();
    await worker.reindexTask({}).catch(() => {});
    expect(worker.config.embedding).toMatchObject({ baseUrl: base_url, model: 'm', apiKey: 'sk-test' });
    await worker.sql.end();
  });
});
