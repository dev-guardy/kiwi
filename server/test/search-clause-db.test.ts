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
  '[별표 1] 서고의 환경 기준',
  '| 서고 | 온도 | 담당 |',
  '| 필름 보관실 | 4도 | 기록물관리요원 |',
  '| 종이 서고 | 20도 | 당번병 |',
].join('\n');

describe.skipIf(!db)('a part of a source named by a query', () => {
  let sql: typeof import('../src/db.ts').sql;
  let askedOfSource: typeof import('../src/search/clause.ts').askedOfSource;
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
    Promise.all((await askedOfSource(q, viewer)).parts.map(async (p) => [p.document_id, await labelOf(p.segment_id)]));

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    const col = (await (await import('../src/seed.ts')).seed()).collectionId;
    ({ askedOfSource } = await import('../src/search/clause.ts'));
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

  it('finds the row of an appendix by the words that only it holds', async () => {
    expect(await named('시험부대 기록물 관리 훈령 필름 보관실')).toEqual([[doc, expect.stringContaining('별표 1')]]);
    expect(await named('시험부대 기록물 관리 훈령에서 필름보관실 온도는')).toEqual([]);
    // Two letters say what is wanted of the source, not a row of it.
    expect(await named('시험부대 기록물 관리 훈령 온도')).toEqual([]);
  });

  it('says which source is surely named, and the words besides', async () => {
    const within = async (q: string) => (await askedOfSource(q, viewer)).within;
    expect(await within('시험부대 기록물 관리 훈령에서 필름 보관실 온도는')).toEqual({
      documents: [doc],
      words: '필름 보관실 온도는',
    });
    expect(await within('필름 보관실 시험부대 기록물 관리 훈령')).toEqual({ documents: [doc], words: '필름 보관실' });
    // A word its title only shares is a subject, not the name of a source; nor is another rule under the same name.
    expect(await within('기록물 폐기 절차')).toBeUndefined();
    expect(await within('시험부대 기록물 관리 훈령 시행규칙 서식')).toBeUndefined();
    expect(await within('시험부대 기록물 관리 훈령')).toBeUndefined();
  });

  it('names nothing when the query names no source surely', async () => {
    expect(await named('제2조')).toEqual([]);
    expect(await named('보존기간 제2조')).toEqual([]);
    expect(await named('시험부대 기록물 관리 훈령 제9조')).toEqual([]);
  });
});
