/**
 * Words readers keep searching for (compile/demand.ts): a page only when the sources mean one thing by them, asked
 * twice, and only from the passages that say something of it. The documents are made up, the model is a stand-in, the
 * database is real (helpers/testdb.ts).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const model = vi.hoisted(() => ({ kinds: [] as string[], users: [] as string[] }));

vi.mock('../src/llm/client.ts', async (original) => {
  const real = await original<typeof import('../src/llm/client.ts')>();
  return {
    ...real,
    chatJson: vi.fn(async (o: { user: string }, schema: { parse: (x: unknown) => unknown }) => {
      model.users.push(o.user);
      if (o.user.startsWith('찾는 말:')) return schema.parse({ what: '책을 빌리는 일', is: model.kinds.shift() });
      return schema.parse({ says: '', is: o.user.includes('차례') ? 'name' : 'is' });
    }),
  };
});

const db = await createTestDatabase();
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_MODEL: 'stub',
  LLM_BASE_URL: 'http://127.0.0.1:1',
});

describe('the places shown', () => {
  it('are one from each source before a second from any', async () => {
    const { inTurn } = await import('../src/compile/demand.ts');
    const uses = ['a1', 'a2', 'a3', 'b1', 'c1', 'c2'].map((s) => ({ segmentId: s, documentId: s[0]! }));
    expect(inTurn(uses).map((u) => u.segmentId)).toEqual(['a1', 'b1', 'c1', 'a2', 'c2', 'a3']);
  });
});

describe.skipIf(!db)('words searched for', () => {
  let sql: typeof import('../src/db.ts').sql;
  let demand: typeof import('../src/compile/demand.ts');
  const uses = [
    { segmentId: 'seg_1', documentId: 'doc_1' },
    { segmentId: 'seg_2', documentId: 'doc_2' },
  ];

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    await assertThrowaway(dbm.sql);
    await dbm.migrate();
    sql = dbm.sql;
    demand = await import('../src/compile/demand.ts');
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}') on conflict do nothing`;
    await sql`insert into collections (id, name, audience_id) values ('col_1', 'Rules', 'aud_all') on conflict do nothing`;
    for (const [n, text] of [
      ['1', '단체 대출은 서른 권까지 한다.'],
      ['2', '차례 … 3. 단체 대출 … 12쪽'],
    ] as const) {
      await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values (${`doc_${n}`}, 'col_1', ${`안내 ${n}`}, ${`안내${n}`}, 'aud_all')`;
      await sql`insert into document_versions (id, collection_id, document_id, filename, format, bytes, sha256, storage_key) values (${`ver_${n}`}, 'col_1', ${`doc_${n}`}, 'a.txt', 'txt', 1, ${n}, ${n})`;
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${`seg_${n}`}, ${`doc_${n}`}, ${n}, 'text', '제3조', ${text}, 10, ${`ver_${n}`})`;
    }
  });
  beforeEach(() => {
    model.users = [];
  });
  afterAll(async () => {
    await sql?.end();
    await db?.drop();
  });

  it('make a subject when both answers say so, with the passages that say something of it', async () => {
    model.kinds = ['subject', 'subject'];
    expect(await demand.subjectAsked('단체 대출', uses)).toEqual({ what: '책을 빌리는 일', uses: [uses[0]] });
    expect(model.users[0]).toContain('[1] 안내 1 › 제3조\n단체 대출은 서른 권까지 한다.');
    // The passages are weighed against what the words were said to stand for.
    expect(model.users.at(-1)).toContain('개념: 단체 대출 — 책을 빌리는 일');
  });

  it('make none when one of the two answers is another', async () => {
    model.kinds = ['subject', 'number'];
    expect(await demand.subjectAsked('제3조', uses)).toBeNull();
    expect(model.users).toHaveLength(2);
  });
});
