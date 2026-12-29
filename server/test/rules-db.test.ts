/**
 * The articles of a file that holds several rules (segment/rules.ts), asked for by the name of the rule and connected to
 * what refers to them (search/clause.ts, search/linked.ts, search/misfits.ts). Every rule here is made up.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-rules-'));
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

const BOOK = [
  '별빛도서관 규정집',
  '자료 대출 규정',
  '제1조(목적) 이 규정은 자료의 대출에 필요한 사항을 정함을 목적으로 한다.',
  '제2조(기간) 대출 기간은 14일로 한다.',
  '제3조(연체) 제2조의 기간을 넘긴 사람에게는 별표 1의 연체료를 받는다.',
  '부칙',
  '이 규정은 2024년 5월 1일부터 시행한다.',
  '[별표 1] 연체료',
  '하루 100원',
  '시설 이용 규정',
  '제1조(목적) 이 규정은 시설의 이용에 필요한 사항을 정함을 목적으로 한다.',
  '제2조(시간) 이용 시간은 네 시간으로 한다.',
  '제3조(연장) 제2조의 시간은 한 번 늘릴 수 있다. 자료를 함께 빌리는 경우에는 「자료 대출 규정」 제3조를 준용한다.',
  '제4조(정지) 제7조에 따라 이용을 정지한다.',
  '부칙',
  '이 규정은 2025년 1월 1일부터 시행한다.',
].join('\n');
const GUIDE = [
  '열람실 안내 지침',
  '제1조(목적) 이 지침은 열람실의 안내에 필요한 사항을 정함을 목적으로 한다.',
  '제2조(안내) 이용 시간은 「시설 이용 규정」 제2조에 따라 안내한다.',
  '제3조(기록) 안내한 일은 장부에 적는다.',
].join('\n');

describe.skipIf(!db)('a file of several rules in the wiki', () => {
  let sql: typeof import('../src/db.ts').sql;
  let clause: typeof import('../src/search/clause.ts');
  let linked: typeof import('../src/search/linked.ts');
  let found: typeof import('../src/search/place-found.ts');
  const viewer = {
    userId: 'usr_reader',
    login: 'reader',
    name: 'Reader',
    isAdmin: false,
    clearance: 0,
    principals: ['all'],
    audiences: ['aud_all'],
  };
  const ids = new Map<string, string>();
  const add = async (name: string, text: string) => {
    const [col] = await sql<{ id: string }[]>`select id from collections limit 1`;
    const { registerUpload } = await import('../src/ingest/upload.ts');
    const r = await registerUpload({
      collectionId: col!.id,
      filename: `${name}.txt`,
      data: new TextEncoder().encode(text),
    });
    await (await import('../src/ingest/parse-task.ts')).parseTask({ versionId: r.versionId }, { id: '1' });
    const { documentId } = (await (
      await import('../src/ingest/link-task.ts')
    ).linkTask({ versionId: r.versionId })) as { documentId: string };
    ids.set(name, documentId);
    await linked.connectDocument(documentId);
  };
  const places = async (q: string) =>
    (await found.placesFound(viewer, q)).map((p) => [p.source, p.place, p.missing ?? p.passages.map((x) => x.text)]);
  const links = async (name: string, key: string) => {
    const [r] = await sql<{ id: string }[]>`
      select vs.segment_id as id from version_segments vs join documents d on d.current_version_id = vs.version_id
      where d.id = ${ids.get(name)!} and vs.key = ${key}`;
    return (await linked.linksOf(viewer, [r!.id])).get(r!.id);
  };

  beforeAll(async () => {
    const dbm = await import('../src/db.ts');
    sql = dbm.sql;
    await assertThrowaway(sql);
    await dbm.migrate();
    await (await import('../src/seed.ts')).seed();
    [clause, linked, found] = await Promise.all([
      import('../src/search/clause.ts'),
      import('../src/search/linked.ts'),
      import('../src/search/place-found.ts'),
    ]);
    await add('guide', GUIDE);
    await add('book', BOOK);
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('gives an article by the name of the rule it is of', async () => {
    expect(await places('시설 이용 규정 제2조')).toEqual([
      ['시설 이용 규정', '제2조', ['제2조(시간) 이용 시간은 네 시간으로 한다.']],
    ]);
    expect(await places('자료 대출 규정 2조')).toEqual([
      ['자료 대출 규정', '제2조', ['제2조(기간) 대출 기간은 14일로 한다.']],
    ]);
    // One the rule does not have is not another rule's.
    expect(await places('시설 이용 규정 별표 1')).toEqual([['시설 이용 규정', '별표 1', 'place']]);
  });

  it('gives the article of each rule where only the file is named', async () => {
    const [[source, place, texts]] = (await places('별빛도서관 규정집 제2조')) as [[string, string, string[]]];
    expect([source, place]).toEqual(['별빛도서관 규정집', '제2조']);
    expect(texts).toHaveLength(2);
  });

  it('connects an article to those of its own rule, of another in the file, and of other sources', async () => {
    expect((await links('book', '제3조'))!.to.map((l) => l.label)).toEqual([
      '자료 대출 규정 제2조(기간)',
      '자료 대출 규정 [별표 1] 연체료',
    ]);
    expect((await links('book', '제3조 [2]'))!.to.map((l) => l.label)).toEqual([
      '시설 이용 규정 제2조(시간)',
      '자료 대출 규정 제3조(연체)',
    ]);
    expect((await links('book', '제2조 [2]'))!.from.map((l) => l.label).sort()).toEqual([
      '시설 이용 규정 제3조(연장)',
      '제2조(안내)',
    ]);
    // The same number in the other rule is another article.
    expect((await links('book', '제2조'))!.from.map((l) => l.label)).toEqual(['자료 대출 규정 제3조(연체)']);
    expect((await links('guide', '제2조'))!.to.map((l) => l.label)).toEqual(['시설 이용 규정 제2조(시간)']);
  });

  it('says of a citation that fits nothing in its own rule', async () => {
    const { misfits } = await import('../src/search/misfits.ts');
    // "제7조" of a rule of four articles is no citation of its own that can be read; none is made up of the other rule's.
    expect((await misfits(viewer)).map((m) => [m.label, m.lacks])).toEqual([]);
  });

  it('narrows a question to the rule it names', async () => {
    const asked = await clause.askedOfSource('시설 이용 규정 연장', viewer);
    const [r] = await sql<{ label: string }[]>`
      select label from version_segments where segment_id = ${asked.parts[0]!.segment_id}`;
    expect(r!.label).toBe('시설 이용 규정 제3조(연장)');
    expect(asked.parts).toHaveLength(1);
  });
});
