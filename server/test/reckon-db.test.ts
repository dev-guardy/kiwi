/**
 * What a question takes a whole table to answer (tables/reckon.ts), in a database of its own: the model writes the query,
 * and what is given is counted over every row of the source, not over those a search found.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ModelServer, modelServer, type Reply } from './helpers/model-server.ts';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

const db = await createTestDatabase();
let replies: Reply[] = [];
const server: ModelServer = await modelServer({ reply: () => replies.shift() ?? { text: '{"queries": []}' } });
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_BASE_URL: `${server.url}/v1`,
  LLM_MODEL: 'small',
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: '',
});
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const says = (...queries: Array<[sql: string, says: string]>): Reply => ({
  text: JSON.stringify({ queries: queries.map(([sql, says]) => ({ sql, says })) }),
});

describe.skipIf(!db)('a question over a whole table', () => {
  let sql: typeof import('../src/db.ts').sql;
  let reckon: typeof import('../src/tables/reckon.ts').reckon;

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    ({ reckon } = await import('../src/tables/reckon.ts'));
    const { parseCsv } = await import('../src/parse/sheet.ts');
    const { segmentFile } = await import('../src/segment/segmenter.ts');
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}') on conflict do nothing`;
    await sql`insert into collections (id, name, audience_id) values ('col_all', 'Registers', 'aud_all') on conflict do nothing`;
    const store = async (id: string, filename: string, rows: string[][]) => {
      const { segments } = segmentFile(
        parseCsv(new Uint8Array(Buffer.from(rows.map((r) => r.join(',')).join('\n'))), 'csv'),
      );
      await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values (${id}, 'col_all', ${filename}, ${filename}, 'aud_all')`;
      await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
                values (${`ver_${id}`}, ${id}, 'col_all', ${filename}, 'csv', 1, ${id}, ${id}, 'linked', 1)`;
      for (const [i, s] of segments.entries()) {
        const seg = `seg_${id}_${i}`;
        await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${seg}, ${id}, ${seg}, ${s.kind}, ${s.label}, ${s.text}, ${s.tokens}, ${`ver_${id}`})`;
        await sql`insert into version_segments (version_id, ordinal, segment_id, key, label, change) values (${`ver_${id}`}, ${i}, ${seg}, ${seg}, ${s.label}, 'added')`;
      }
      await sql`update documents set current_version_id = ${`ver_${id}`} where id = ${id}`;
    };
    await store('doc_loans', 'loans 2025.csv', [
      ['번호', '도서관', '상태'],
      ...Array.from({ length: 1500 }, (_, i) => [`L-${i}`, i % 3 ? '가람관' : '나루관', i % 50 ? '반납' : '연체']),
    ]);
    await store('doc_short', 'rooms.csv', [
      ['방', '정원'],
      ['가', '10'],
      ['나', '20'],
    ]);
  });
  beforeEach(() => {
    replies = [];
    server.asked.length = 0;
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await server.close();
  });

  it('is answered from every row, and the model is shown what the table holds, not its rows', async () => {
    replies = [
      says([
        `select "도서관", count(*) as "건수" from t1 where "상태" = '연체' group by 1 order by 2 desc`,
        '연체 건수',
      ]),
    ];
    const { reckoned } = await reckon('연체가 많은 도서관은?', ['doc_loans', 'doc_other']);
    expect(reckoned).toHaveLength(1);
    expect(reckoned[0]!.text).toContain('1,500행 전체');
    expect(reckoned[0]!.text).toContain('| 가람관 | 20 |\n| 나루관 | 10 |');
    const asked = JSON.stringify(server.asked[0]!.body);
    expect(asked).toContain('loans 2025.csv');
    expect(asked).toContain('1500행');
    expect(asked).not.toContain('L-700');
  });

  it('is asked once more where the query fails or finds nothing, with what became of it', async () => {
    replies = [
      says(
        [`select count(*) from t1 where "상태값" = '연체'`, '연체'],
        [`select * from t1 where "상태" = '분실'`, '분실'],
      ),
      says([`select count(*) as "건수" from t1 where "상태" = '연체'`, '연체 건수']),
    ];
    const { reckoned } = await reckon('연체는 모두 몇 건이야?', ['doc_loans']);
    expect(server.asked).toHaveLength(2);
    const again = JSON.stringify(server.asked[1]!.body);
    expect(again).toContain('no such column');
    expect(again).toContain('분실');
    expect(reckoned[0]!.text).toContain('| 30 |');
    expect(reckoned[0]!.text).not.toContain('분실');
  });

  it('says that there is none where a query twice finds nothing', async () => {
    const none = says([`select * from t1 where "상태" = '분실'`, '분실된 책']);
    replies = [none, none];
    const { reckoned } = await reckon('분실된 책이 있어?', ['doc_loans']);
    expect(reckoned[0]!.text).toContain('조건에 맞는 행이 없음');
  });

  it('is left to the passages where the tables do not answer it, which are then told to be a part', async () => {
    const { reckoned, parts } = await reckon('도서관은 몇 시에 여나?', ['doc_loans', 'doc_short']);
    expect(reckoned).toEqual([]);
    const [{ n }] = (await sql`
      select count(*)::int as n from version_segments vs join segments s on s.id = vs.segment_id
      where vs.version_id = 'ver_doc_loans' and s.kind <> 'tally'`) as unknown as [{ n: number }];
    // A table that stands whole in one passage is no part of anything.
    expect(parts.size).toBe(n);
    expect([...parts].every((id) => id.includes('doc_loans'))).toBe(true);
  });

  it('asks no model where the search found no spreadsheet', async () => {
    expect(await reckon('연체는 모두 몇 건이야?', ['doc_none'])).toEqual({ reckoned: [], parts: new Set() });
    expect(server.asked).toHaveLength(0);
  });
});
