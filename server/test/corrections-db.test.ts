/**
 * A document that corrects another is read with the pages written from the one it corrects
 * (compile/corrections.ts), in a database of its own: only a confirmed correction, only its
 * current passages, and only for pages all of whose readers may read it.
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
});
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

describe.skipIf(!db)('a correction read with the document it corrects', () => {
  type Sql = typeof import('../src/db.ts').sql;
  let sql: Sql;
  let corrections: typeof import('../src/compile/corrections.ts');

  const document = async (id: string, audience: string, texts: string[], level = 0) => {
    await sql`insert into documents (id, collection_id, title, title_norm, audience_id, level) values (${id}, 'col_all', ${id}, ${id}, ${audience}, ${level})`;
    await sql`insert into document_versions (id, document_id, collection_id, filename, format, bytes, sha256, storage_key, status, version_seq)
              values (${`ver_${id}`}, ${id}, 'col_all', 'x.txt', 'txt', 1, ${id}, ${id}, 'linked', 1)`;
    for (const [i, text] of texts.entries()) {
      const seg = `seg_${id}_${i}`;
      await sql`insert into segments (id, document_id, norm_hash, kind, label, text, tokens, created_version_id) values (${seg}, ${id}, ${seg}, 'paragraph', ${seg}, ${text}, 900, ${`ver_${id}`})`;
      await sql`insert into version_segments (version_id, ordinal, segment_id, key, label, change) values (${`ver_${id}`}, ${i}, ${seg}, ${seg}, ${seg}, 'added')`;
    }
    await sql`update documents set current_version_id = ${`ver_${id}`} where id = ${id}`;
  };
  const relate = (id: string, from: string, to: string, status: string) =>
    sql`insert into document_relations (id, from_document_id, to_document_id, kind, status, confidence, evidence, decided_by) values (${id}, ${from}, ${to}, 'corrects', ${status}, 0.9, '{}', 'rule')`;

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    corrections = await import('../src/compile/corrections.ts');
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}'), ('aud_staff', 'staff', 'Staff', '{group:staff}') on conflict do nothing`;
    await sql`insert into collections (id, name, audience_id) values ('col_all', 'News', 'aud_all') on conflict do nothing`;
    await document('doc_bulletin', 'aud_all', ['3월 견인 건수는 1,520건이다.']);
    await document('doc_notice', 'aud_all', [
      '소식 제1호의 3월 견인 건수 1,520건을 1,250건으로 바로잡는다.',
      '다른 내용은 그대로다.',
      '끝.',
    ]);
    await document('doc_memo', 'aud_staff', ['소식 제1호의 수치를 바로잡는다.']);
    await document('doc_draft', 'aud_all', ['소식 제1호를 바로잡는 초안이다.']);
    await relate('rel_1', 'doc_notice', 'doc_bulletin', 'confirmed');
    await relate('rel_2', 'doc_memo', 'doc_bulletin', 'confirmed');
    await relate('rel_3', 'doc_draft', 'doc_bulletin', 'uncertain');
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });

  it('finds confirmed corrections only, with their passages up to the limit', async () => {
    const found = await corrections.correctionsOf(['doc_bulletin']);
    expect(found.map((c) => [c.by, c.of, c.open])).toEqual([
      ['doc_memo', 'doc_bulletin', false],
      ['doc_notice', 'doc_bulletin', true],
    ]);
    // 900 tokens each: the second passage starts within the limit, the third does not.
    expect(found[1]!.passages.map((p) => p.id)).toEqual(['seg_doc_notice_0', 'seg_doc_notice_1']);
    // A page written from the correction itself is not given it twice.
    expect(await corrections.correctionsOf(['doc_bulletin', 'doc_notice'])).toHaveLength(1);
  });

  it('is given only to pages whose readers may all read it', async () => {
    const [memo, notice] = await corrections.correctionsOf(['doc_bulletin']);
    const open = { required_audiences: ['aud_all'], level: 0 };
    const staff = { required_audiences: ['aud_all', 'aud_staff'], level: 0 };
    expect([corrections.readableWith(notice!, open), corrections.readableWith(memo!, open)]).toEqual([true, false]);
    expect([corrections.readableWith(notice!, staff), corrections.readableWith(memo!, staff)]).toEqual([true, true]);
    expect(corrections.readableWith({ ...notice!, level: 2 }, staff)).toBe(false);
  });
});
