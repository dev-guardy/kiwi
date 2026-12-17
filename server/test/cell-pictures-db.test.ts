/**
 * A picture standing in a table cell, asked for through the passage that holds it (api/app.ts,
 * GET /api/media/:segment/:picture), in a database of its own: only a picture the passage names
 * is given, only to a reader who may open the passage's source, and digits that name two
 * pictures name none.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-cell-pictures-'));
for (const name of Object.keys(process.env))
  if (
    /^(LLM_|EMBEDDING_|RERANK_|VISION_|OIDC_|WATCH_DIR$|KIWI_SERVICE_TOKEN$|PUBLIC_URL$|API_TRUSTED_PROXIES$)/.test(
      name,
    )
  )
    delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  LLM_BASE_URL: 'http://127.0.0.1:1',
  LOG_LEVEL: 'error',
});

const PORTRAIT = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
const OTHER = '0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0';
/** Two pictures whose hashes begin alike, as far as a token reaches. */
const TWIN_A = `cccccccccccccccc${'1'.repeat(48)}`;
const TWIN_B = `cccccccccccccccc${'2'.repeat(48)}`;
const digits = (hash: string) => hash.slice(0, 16);

describe.skipIf(!db)('pictures in table cells, through their passage', () => {
  let sql: typeof import('../src/db.ts').sql;
  let app: typeof import('../src/api/app.ts').app;
  let token = '';

  const get = (path: string) => app.request(path, { headers: { authorization: `Bearer ${token}` } });

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    const openCol = (await (await import('../src/seed.ts')).seed()).collectionId;
    ({ app } = await import('../src/api/app.ts'));
    const acl = await import('../src/auth/acl.ts');
    const { createUser, login } = await import('../src/auth/session.ts');
    const { mediaKeyFor, putFile } = await import('../src/storage.ts');
    await createUser({ login: 'reader', name: 'Reader Kim', password: 'reader-password-1', isAdmin: false });
    token = (await login('reader', 'reader-password-1'))!.token;
    await sql`insert into groups (id, key, name) values ('grp_closed', 'closed', 'Closed')`;
    const closed = await acl.ensureAudience(['group:grp_closed'], 'Closed');
    await sql`insert into collections (id, name, description, audience_id, level) values ('col_closed', 'Closed files', '', ${closed}, 0)`;

    for (const [hash, byte] of [
      [PORTRAIT, 1],
      [OTHER, 2],
      [TWIN_A, 3],
      [TWIN_B, 4],
    ] as const) {
      const key = mediaKeyFor(hash, 'image/png');
      await putFile(key, new Uint8Array([byte, byte, byte]));
      await sql`insert into media (id, mime, bytes, width, height, storage_key) values (${hash}, 'image/png', 3, 110, 140, ${key})`;
    }
    const source = async (doc: string, col: string, audience: string, seg: string, text: string) => {
      await sql`insert into documents (id, collection_id, title, title_norm, audience_id, level) values (${doc}, ${col}, ${doc}, ${doc}, ${audience}, 0)`;
      await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
                values (${`ver_${doc}`}, ${doc}, ${col}, ${`${doc}.pdf`}, 'pdf', 1, ${doc}, ${`k/${doc}`}, 'linked', 1)`;
      await sql`update documents set current_version_id = ${`ver_${doc}`} where id = ${doc}`;
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id)
                values (${seg}, ${doc}, ${seg}, 'table', ${seg}, ${text}, 100, ${`ver_${doc}`})`;
    };
    await source(
      'doc_open',
      openCol,
      acl.ALL_AUDIENCE_ID,
      'seg_open',
      `| 직책 | 사진 | 이름 |\n|---|---|---|\n| 의장 | {{그림:${digits(PORTRAIT)}}} | 갑 |\n| 총장 | {{그림:${digits(TWIN_A)}}} | 을 |`,
    );
    await source('doc_closed', 'col_closed', closed, 'seg_closed', `| 의장 | {{그림:${digits(OTHER)}}} | 병 |`);
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('gives a picture the passage names, on its source’s terms', async () => {
    const r = await get(`/api/media/seg_open/${digits(PORTRAIT)}`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/png');
    expect(r.headers.get('cache-control')).toBe('private, max-age=86400');
    expect([...new Uint8Array(await r.arrayBuffer())]).toEqual([1, 1, 1]);
  });

  it('gives nothing the passage does not name, nor what a closed source names, nor digits that name two', async () => {
    // Another picture in the store, asked for through a passage that does not hold it.
    expect((await get(`/api/media/seg_open/${digits(OTHER)}`)).status).toBe(404);
    // The passage that holds it is in a source this reader may not open.
    expect((await get(`/api/media/seg_closed/${digits(OTHER)}`)).status).toBe(404);
    // Sixteen digits two stored pictures begin with: neither is given.
    expect((await get(`/api/media/seg_open/${digits(TWIN_A)}`)).status).toBe(404);
    // Not digits at all, and a passage there is not.
    expect((await get('/api/media/seg_open/a1b2c3d4e5f6071%25')).status).toBe(404);
    expect((await get(`/api/media/seg_none/${digits(PORTRAIT)}`)).status).toBe(404);
  });
});
