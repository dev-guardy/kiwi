/**
 * Which part of which source a query names (search/clause.ts), against a database of its own: a statute read the
 * way the worker reads one, its clauses asked for by number or by heading, with the source's title whole or in part.
 * Every source here is made up.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-clause-'));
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

const RULES = [
  '시험부대 기록물 관리 훈령',
  '',
  '제1조(목적) 이 훈령은 시험부대 기록물의 생산과 보존에 필요한 사항을 정함을 목적으로 한다.',
  '제2조(보존기간) 기록물의 보존기간은 1년, 3년, 5년, 10년, 30년, 영구로 구분한다.',
  '제3조(기록물의 회수) 퇴직하거나 전보되는 사람이 가진 기록물은 제2조에 따라 회수한다.',
  '제3조의2(전자기록물) 전자기록물은 제3조에 준하여 관리한다.',
].join('\n');

describe.skipIf(!db)('a part of a source named by a query', () => {
  let sql: typeof import('../src/db.ts').sql;
  let partsNamed: typeof import('../src/search/clause.ts').partsNamed;
  let doc = '';
  const viewer = {
    userId: 'usr_reader',
    login: 'reader',
    name: 'Reader',
    isAdmin: false,
    clearance: 0,
    principals: ['all'],
    audiences: ['aud_all'],
  };
  const labelOf = async (segment: string) =>
    (await sql<{ label: string }[]>`select label from version_segments where segment_id = ${segment} limit 1`)[0]
      ?.label;
  const named = async (q: string) =>
    Promise.all((await partsNamed(q, viewer)).map(async (p) => [p.document_id, await labelOf(p.segment_id)]));

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    const col = (await (await import('../src/seed.ts')).seed()).collectionId;
    ({ partsNamed } = await import('../src/search/clause.ts'));
    const { registerUpload } = await import('../src/ingest/upload.ts');
    const r = await registerUpload({ collectionId: col, filename: 'rules.txt', data: new TextEncoder().encode(RULES) });
    await (await import('../src/ingest/parse-task.ts')).parseTask({ versionId: r.versionId }, { id: '1' });
    doc = (
      (await (await import('../src/ingest/link-task.ts')).linkTask({ versionId: r.versionId })) as {
        documentId: string;
      }
    ).documentId;
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('finds a clause by its number, the title spaced any way or in part', async () => {
    expect(await named('시험부대 기록물 관리 훈령 제2조')).toEqual([[doc, '제2조(보존기간)']]);
    expect(await named('시험부대기록물관리훈령 제 3 조')).toEqual([[doc, '제3조(기록물의 회수)']]);
    expect(await named('기록물 관리 훈령 제3조의2')).toEqual([[doc, '제3조의2(전자기록물)']]);
  });

  it('finds a clause by its heading after the whole title', async () => {
    expect(await named('시험부대 기록물 관리 훈령 기록물의 회수')).toEqual([[doc, '제3조(기록물의 회수)']]);
  });

  it('names nothing when the query names no source surely', async () => {
    expect(await named('제2조')).toEqual([]);
    expect(await named('보존기간 제2조')).toEqual([]);
    expect(await named('시험부대 기록물 관리 훈령 제9조')).toEqual([]);
  });
});
