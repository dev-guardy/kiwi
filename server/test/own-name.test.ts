/** What a concept that came with a foreign name is called in the language of the wiki (compile/own-name.ts). */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Said } from '../src/compile/own-name.ts';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const stub = vi.hoisted(() => ({ says: [] as object[], asked: [] as string[], near: [] as object[] }));
vi.mock('../src/llm/client.ts', async (original) => ({
  ...(await original<typeof import('../src/llm/client.ts')>()),
  chatJson: async (o: { user: string }) => {
    stub.asked.push(o.user);
    return stub.says[(stub.asked.length - 1) % stub.says.length];
  },
}));
vi.mock('../src/search/os.ts', async (original) => ({
  ...(await original<typeof import('../src/search/os.ts')>()),
  os: async () => ({ hits: { hits: stub.near.map((source) => ({ _source: source })) } }),
}));
vi.mock('../src/search/vectors.ts', async (original) => ({
  ...(await original<typeof import('../src/search/vectors.ts')>()),
  vectorsFor: async (texts: string[]) => texts.map(() => [1, 0]),
}));

const db = await createTestDatabase();
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_BASE_URL: 'http://127.0.0.1:1',
  LLM_MODEL: 'stub',
});
const { agreedName, inOwnScript, nameInOwnLanguage: named } = await import('../src/compile/own-name.ts');

const name = (to: string | null, o: Partial<Said> = {}): Said => ({
  kind: 'name',
  to,
  to_kind: to && 'name',
  relation: to && 'same',
  ...o,
});
const passages = [
  { document_id: 'd_ko', text: '라크필드시는 거치대를 스무 곳에 두었다.' },
  { document_id: 'd_ko2', text: '라크필드 시의 견인 실적이다.' },
];

describe('the name the answers agree on', () => {
  it('is one every answer gives and a source prints, however it is spaced', () => {
    expect(agreedName([name('라크필드시'), name('라크필드 시'), name('라크필드시')], passages)).toEqual({
      name: '라크필드시',
      in: ['d_ko', 'd_ko2'],
    });
    expect(agreedName([name('라크필드시'), name('라크필드시'), name(null)], passages)).toBeNull();
  });

  it('is never one that no source prints: a name is not translated here', () => {
    const made = name('종달새 들판');
    expect(agreedName([made, made, made], passages)).toBeNull();
  });

  it('is not the word for things of its kind, nor what the thing is a part of', () => {
    const kind = name('거치대', { to_kind: 'term' });
    expect(agreedName([kind, kind, kind], passages)).toBeNull();
    const whole = name('거치대', { kind: 'term', to_kind: 'term', relation: 'whole' });
    expect(agreedName([whole, whole, whole], passages)).toBeNull();
  });

  it('is in the script of the wiki, which may have foreign words in it', () => {
    expect([inOwnScript('QR 코드'), inOwnScript('라크필드'), inOwnScript('Larkfield'), inOwnScript('2026')]).toEqual([
      true,
      true,
      false,
      false,
    ]);
    const latin = name('Larkfield');
    expect(agreedName([latin, latin, latin], [{ document_id: 'd', text: 'Larkfield에서' }])).toBeNull();
  });
});

describe.skipIf(!db)('a concept that came with a foreign name', () => {
  let sql: typeof import('../src/db.ts').sql;

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await dbm.migrate();
  });
  afterAll(async () => {
    await sql?.end();
    await db?.drop();
  });
  beforeEach(async () => {
    await assertThrowaway(sql);
    stub.asked = [];
    stub.near = passages;
    stub.says = [name('라크필드시')];
    await sql`truncate documents, topics, segments, audiences, collections cascade`;
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', '', '{all}'), ('kept::aud_all', 'kept', '', '{nobody}')`;
    await sql`insert into collections (id, name, audience_id) values ('col', 'c', 'aud_all')`;
    for (const [id, audience] of [
      ['d_en', 'aud_all'],
      ['d_ko', 'aud_all'],
      ['d_ko2', 'kept::aud_all'],
    ] as const)
      await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values (${id}, 'col', ${id}, ${id}, ${audience})`;
    await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values
      ('s_en', 'd_en', 's_en', 'article', '1', 'The City of Larkfield has twenty docks.', 10, 'v')`;
    await sql`insert into topics (id, kind, name, name_norm, descriptor, dirty) values ('t', 'concept', 'City of Larkfield', 'cityoflarkfield', 'a town', false)`;
    await sql`insert into topic_names (topic_id, name, norm, document_id) values ('t', 'City of Larkfield', 'cityoflarkfield', 'd_en')`;
    await sql`insert into topic_evidence (topic_id, segment_id, document_id) values ('t', 's_en', 'd_en')`;
  });
  const now = async () => ({
    name: (await sql<{ name: string }[]>`select name from topics where id = 't'`)[0]?.name,
    names: (
      await sql<{ name: string; document_id: string }[]>`select name, document_id from topic_names order by 1, 2`
    ).map((n) => `${n.name} (${n.document_id})`),
  });

  it('takes the name the sources in the language of the wiki print, and keeps the one it came with', async () => {
    expect(await named('t')).toBe('라크필드시');
    // A source that is not shown is not looked at, and is not said to give the name.
    expect(stub.asked[0]).not.toContain('견인 실적');
    expect(await now()).toEqual({ name: '라크필드시', names: ['City of Larkfield (d_en)', '라크필드시 (d_ko)'] });
    // It has a name in this language now, and is not asked about again.
    stub.asked = [];
    expect(await named('t')).toBeNull();
    expect(stub.asked).toEqual([]);
  });

  it('keeps it where the sources in this language use it as it is, and asks nobody', async () => {
    await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values
      ('s_ko', 'd_ko', 's_ko', 'article', '1', '올해 City of Larkfield에 거치대를 둔다.', 10, 'v')`;
    await sql`insert into topic_evidence (topic_id, segment_id, document_id) values ('t', 's_ko', 'd_ko')`;
    expect(await named('t')).toBeNull();
    expect(stub.asked).toEqual([]);
  });

  it('leaves a name that is the title of a source or of another concept to that one', async () => {
    await sql`insert into topics (id, kind, name, name_norm, dirty) values ('t2', 'concept', '라크필드시', '라크필드시', false)`;
    expect(await named('t')).toBeNull();
    await sql`delete from topics where id = 't2'`;
    await sql`update documents set title = '라크필드시', title_norm = '라크필드시' where id = 'd_ko'`;
    expect(await named('t')).toBeNull();
    expect((await now()).name).toBe('City of Larkfield');
  });
});
