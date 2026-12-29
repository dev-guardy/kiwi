/**
 * Two editions of one rule that nobody has said are one (search/editions.ts), read the way the worker reads them, against
 * a database of its own: a place asked for by number is told from the newer first. Every source here is made up.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-editions-'));
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|WATCH_DIR$|WEB_)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  LLM_BASE_URL: '',
  LLM_MODEL: '',
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: '',
  LOG_LEVEL: 'error',
});

const rule = (number: string, date: string, articles: string[]) =>
  ['별빛도서관 서고 관리 지침', `[시행 ${date}] [별빛도서관예규 ${number}, ${date}, 전부개정]`, '', ...articles].join(
    '\n',
  );
const OLD = rule('제2024-15호', '2024. 4. 12.', [
  '제1조(목적) 이 지침은 서고를 지키는 일에 필요한 사항을 정한다.',
  '제2조(점검) 서고는 매달 점검하고 사서가 대장에 적는다.',
]);
const NEW = rule('제2026-29호', '2026. 10. 7.', [
  '제1조(목적) 서고의 자료가 상하지 않게 하려는 것이다.',
  '제2조(점검) ① 담당자는 주마다 온도와 습도를 잰다. ② 벗어난 날은 관장에게 바로 알린다.',
]);

describe.skipIf(!db)('two editions kept as two sources', () => {
  let sql: typeof import('../src/db.ts').sql;
  let placesFound: typeof import('../src/search/place-found.ts').placesFound;
  const docs: string[] = [];
  const viewer = {
    userId: 'usr_reader',
    login: 'reader',
    name: 'Reader',
    isAdmin: false,
    clearance: 0,
    principals: ['all'],
    audiences: ['aud_all'],
  };

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    const col = (await (await import('../src/seed.ts')).seed()).collectionId;
    ({ placesFound } = await import('../src/search/place-found.ts'));
    const { registerUpload } = await import('../src/ingest/upload.ts');
    for (const [filename, text] of [
      ['old.txt', OLD],
      ['new.txt', NEW],
    ] as const) {
      const r = await registerUpload({ collectionId: col, filename, data: new TextEncoder().encode(text) });
      await (await import('../src/ingest/parse-task.ts')).parseTask({ versionId: r.versionId }, { id: '1' });
      const { documentId } = (await (
        await import('../src/ingest/link-task.ts')
      ).linkTask({
        versionId: r.versionId,
      })) as { documentId: string };
      docs.push(documentId);
    }
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('are told from the newer, or from the one the query names', async () => {
    const [older, newer] = docs;
    expect(older).not.toBe(newer);
    const order = async (q: string) => (await placesFound(viewer, q)).map((p) => p.document_id);
    expect(await order('별빛도서관 서고 관리 지침 제2조')).toEqual([newer, older]);
    expect(await order('2024년 별빛도서관 서고 관리 지침 제2조')).toEqual([older, newer]);
    expect(await order('별빛도서관 서고 관리 지침 제2024-15호 제2조')).toEqual([older, newer]);
  });

  it('are two sources again where a person said that they are', async () => {
    const [older, newer] = docs;
    const { editionsAmong } = await import('../src/search/editions.ts');
    expect([...(await editionsAmong([older!, newer!], '')).keys()].sort()).toEqual([older, newer].sort());
    await sql`delete from document_relations`;
    await sql`insert into document_relations (id, from_document_id, to_document_id, kind, status, decided_by)
              values ('rel_test', ${newer!}, ${older!}, 'revision_of', 'rejected', 'person')`;
    expect((await editionsAmong([older!, newer!], '')).size).toBe(0);
  });
});
