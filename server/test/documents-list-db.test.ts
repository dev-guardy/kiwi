/**
 * The list of sources (api/views.ts, listDocuments): what the filter box finds. A source is found
 * by its title, by who issued it and by its number, the way the box says. Runs against a database
 * of its own (helpers/testdb.ts) and is skipped when no PostgreSQL answers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startStubSearch } from './e2e/stubs.ts';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
const search = await startStubSearch();
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|OIDC_|WATCH_DIR$|KIWI_SERVICE_TOKEN$)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  OPENSEARCH_URL: search.url,
  LOG_LEVEL: 'error',
});

const VIEWER = {
  guest: false,
  userId: 'u1',
  isAdmin: false,
  audiences: ['aud_all'],
  clearance: 0,
  name: '읽는 사람',
  login: 'reader',
} as never;

afterAll(async () => {
  await search.close();
});

describe.skipIf(!db)('finding a source in the list', () => {
  let sql: typeof import('../src/db.ts').sql;
  let views: typeof import('../src/api/views.ts');

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    views = await import('../src/api/views.ts');
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}') on conflict do nothing`;
    await sql`insert into users (id, login, name, password_hash) values ('u1', 'reader', '읽는 사람', '-')`;
    await sql`insert into collections (id, name, audience_id) values ('col1', '자료', 'aud_all')`;
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id, issuer, rule_no)
              values ('d1', 'col1', 'Quillon Mobility: initiating coverage', 'quillonmobilityinitiatingcoverage', 'aud_all', 'Ninefold Research', null),
                     ('d2', 'col1', '가람시 주차 관리 규정', '가람시주차관리규정', 'aud_all', '가람시', '제117호')`;
  });

  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });

  const found = async (q: string) =>
    (await views.listDocuments(VIEWER, { q })).documents.map((d: { id: string }) => d.id).sort();

  it('finds a source by its title, its issuer or its number, whatever the case', async () => {
    expect(await found('initiating')).toEqual(['d1']);
    expect(await found('ninefold')).toEqual(['d1']);
    expect(await found('가람시')).toEqual(['d2']);
    expect(await found('117')).toEqual(['d2']);
    expect(await found('없는 이름')).toEqual([]);
  });
});
