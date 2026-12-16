/**
 * The names of the pages of what each edition changed (compile/edition-names.ts), in a database of
 * its own: named after their edition, never two alike in one source, and renamed in place with no
 * revision when they were not.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

const db = await createTestDatabase();
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_BASE_URL: '',
  LLM_MODEL: '',
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: '',
  CONTENT_LANG: 'ko',
});
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

describe.skipIf(!db)('pages of what an edition changed', () => {
  type Sql = typeof import('../src/db.ts').sql;
  let sql: Sql;
  let names: typeof import('../src/compile/edition-names.ts');

  const edition = (id: string, seq: number, issued: string | null, ruleNo: string | null) =>
    sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq, issued_date, meta)
        values (${id}, 'doc_rules', 'col_all', 'r.txt', 'txt', 1, ${id}, ${id}, 'linked', ${seq}, ${issued}, ${sql.json((ruleNo ? { header: { rule_no: ruleNo } } : {}) as never)})`;
  const page = async (topic: string, version: string, name: string) => {
    await sql`insert into topics (id, kind, document_id, version_id, name, name_norm) values (${topic}, 'changes', 'doc_rules', ${version}, ${name}, ${name.replace(/\s/g, '')})`;
    const title = `기록물 지침/${name}`;
    await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary) values (${`art_${topic}`}, ${topic}, 'aud_all', ${['aud_all']}, 0, ${title}, ${title}, '')`;
    await sql`insert into article_names (article_id, name, norm, kind) values (${`art_${topic}`}, ${title}, ${title}, 'title')`;
  };

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    names = await import('../src/compile/edition-names.ts');
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}') on conflict do nothing`;
    await sql`insert into collections (id, name, audience_id) values ('col_all', 'Rules', 'aud_all') on conflict do nothing`;
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id) values ('doc_rules', 'col_all', '기록물 지침', '기록물지침', 'aud_all')`;
    await edition('ver_1', 1, '2025-01-02', '제9호');
    await edition('ver_2', 2, null, null);
    await edition('ver_3', 3, '2026-12-07', '제11호');
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });

  it('are named after their edition, and told apart when two would share a name', async () => {
    expect(names.editionName({ date: '2026-12-07', ruleNo: '제11호', seq: 3 }, new Set())).toBe(
      '2026-12-07 제11호 개정',
    );
    expect(names.editionName({ date: null, ruleNo: null, seq: 2 }, new Set())).toBe('2번째 판 개정');
    const { normName } = await import('../src/util/text.ts');
    expect(
      names.editionName({ date: '2026-12-07', ruleNo: null, seq: 4 }, new Set([normName('2026-12-07 개정')])),
    ).toBe('2026-12-07, 4번째 판 개정');
  });

  it('are renamed in place when they share a name or say nothing of their edition, keeping the old name', async () => {
    await page('top_2', 'ver_2', '최근 개정');
    await page('top_3', 'ver_3', '최근 개정');
    await page('top_ok', 'ver_1', '2025-01-02 제9호 개정');
    const renamed = await names.settleEditionNames(['doc_rules']);
    expect(renamed.map((r) => [r.topicId, r.to])).toEqual([
      ['top_3', '2026-12-07 제11호 개정'],
      ['top_2', '2번째 판 개정'],
    ]);
    expect((await sql`select title from articles where id = 'art_top_3'`)[0]!.title).toBe(
      '기록물 지침/2026-12-07 제11호 개정',
    );
    expect(
      (await sql`select kind from article_names where article_id = 'art_top_3' order by kind`).map((r) => r.kind),
    ).toEqual(['former', 'title']);
    // Nothing else is renamed, and a second pass finds nothing to do.
    expect(await names.settleEditionNames(['doc_rules'])).toEqual([]);
  });
});
