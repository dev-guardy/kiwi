/**
 * The passages an answer is written from: the first ones whole where they were found by a part, the rest as they were
 * found; and, where nothing judged them, in the order the searches agree on (api/agent.ts, givenOf).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

const db = await createTestDatabase();
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_BASE_URL: '',
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: '',
});
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

describe.skipIf(!db)('the passages an answer is written from', () => {
  let sql: typeof import('../src/db.ts').sql;
  let agent: typeof import('../src/api/agent.ts');
  const rows = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) => `| shed ${from + i} | ${from + i} crates of oranges |`).join('\n');
  const whole = `| shed | kept |\n${rows(0, 60)}`;

  beforeAll(async () => {
    ({ sql } = await import('../src/db.ts'));
    await assertThrowaway(sql);
    await (await import('../src/db.ts')).migrate();
    await (await import('../src/seed.ts')).seed();
    agent = await import('../src/api/agent.ts');
    await sql`insert into collections (id, name, audience_id) values ('col_all', 'Rules', 'aud_all') on conflict do nothing`;
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values ('doc_sheds', 'col_all', 'Sheds', 'sheds', 'aud_all')`;
    await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
              values ('ver_sheds', 'doc_sheds', 'col_all', 'sheds.txt', 'txt', 1, 'x', 'x', 'linked', 1)`;
    for (const [id, text] of [
      ['seg_a', whole],
      ['seg_b', whole],
      ['seg_c', whole],
      ['seg_d', whole],
      ['seg_long', `${whole}\n${rows(100, 400)}`],
    ] as const)
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id)
                values (${id}, 'doc_sheds', ${id}, 'annex', ${id}, ${text}, 40, 'ver_sheds')`;
  });
  afterAll(async () => {
    await sql?.end();
    await db?.drop();
  });

  type Lists = Parameters<typeof agent.givenOf>[0];
  const found = (id: string, text: string, place: number) =>
    ({
      h: { type: 'document', id: `doc_${id}`, title: id, passages: [] },
      p: { segment_id: id, heading: id, text, part: { of: `segment:${id}`, n: 1, count: 2 } },
      place,
      n: 0,
    }) as unknown as Lists[number][number];
  const given = async (list: Lists[number]) =>
    (await agent.givenOf([list], { searches: ['sheds'], whole: false, size: 6 })).map((x) => [
      x.p.segment_id,
      x.p.text.split('\n').length,
    ]);

  it('are whole for the first three, and as they were found after them', async () => {
    const half = (k: number) => `| shed | kept |\n${rows(k * 5, k * 5 + 5)}`;
    expect(
      await given([
        found('seg_a', half(0), 0),
        found('seg_b', half(1), 1),
        found('seg_c', half(2), 2),
        found('seg_d', half(3), 3),
      ]),
    ).toEqual([
      ['seg_a', 61],
      ['seg_b', 61],
      ['seg_c', 61],
      ['seg_d', 6],
    ]);
  });

  it('are to be had by the part they were found by, for a reader without room for the whole', async () => {
    const [first] = await agent.givenOf([[found('seg_a', rows(5, 10), 0)]], {
      searches: ['sheds'],
      whole: false,
      size: 6,
    });
    expect(agent.asFound(first!)?.p).toMatchObject({ segment_id: 'seg_a', text: rows(5, 10), part: { n: 1 } });
    const [long] = await agent.givenOf([[found('seg_long', rows(300, 305), 0)]], {
      searches: ['sheds'],
      whole: false,
      size: 6,
    });
    expect(agent.asFound(long!)).toBeUndefined();
  });

  it('are whole where another source has them under the heading asked for', async () => {
    const list = ['a', 'a', 'a', 'a', 'a', 'a', 'b'].map((source, i) => {
      const x = found(`seg_${source}`, rows(i, i + 5), i);
      return { ...x, p: { ...x.p, heading: i === 1 || source === 'b' ? `${i}. Fees` : `${i}. Other` } };
    }) as Lists[number];
    const up = await agent.withNamesakes(list, 'What are the fees?');
    expect(up.map((x) => x.h.id).slice(2, 5)).toEqual(['doc_seg_a', 'doc_seg_b', 'doc_seg_a']);
    expect(up.map((x) => x.p.text.split('\n').length)).toEqual([5, 5, 5, 61, 5, 5, 5]);
  });

  it('stay a part where the whole is long', async () => {
    expect(await given([found('seg_long', rows(300, 305), 0)])).toEqual([['seg_long', 5]]);
  });
});
