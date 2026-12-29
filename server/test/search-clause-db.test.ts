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
  '시험지부 기록물 관리 훈령',
  '',
  '제1조(목적) 이 훈령은 시험지부 기록물의 생산과 보존에 필요한 사항을 정함을 목적으로 한다.',
  '제2조(보존기간) 기록물의 보존기간은 1년, 3년, 5년, 10년, 30년, 영구로 구분한다.',
  '제3조(기록물의 회수) 퇴직하거나 전보되는 사람이 가진 기록물은 제2조에 따라 회수한다.',
  '제3조의2(전자기록물) 전자기록물은 제3조에 준하여 관리한다.',
  '[별표 1] 서고의 환경 기준',
  '| 서고 | 온도 | 담당 |',
  '| 필름 보관실 | 4도 | 기록물관리요원 |',
  '| 종이 서고 | 20도 | 당번병 |',
].join('\n');

/** The appendix of an act that came without it, in a file of its own, named as the national law database names one. */
const OWN_FILE = '[별표 2] 열람실의 시설 기준(제4조 관련)(별빛도서관법 시행령).txt';
const DECREE = [
  '별빛도서관법 시행령',
  '',
  '제1조(목적) 이 영은 별빛도서관법에서 위임된 사항을 정함을 목적으로 한다.',
  '제3조(회원) 회원은 누구나 될 수 있으며 가입신청서를 낸다.',
  '제4조(열람실) 열람실의 시설 기준은 별표 2와 같다.',
  '[별표 1] 대출 기준(제3조 관련)',
  '[별표 2] 열람실의 시설 기준(제4조 관련)',
  '[별지 제1호서식] 회원 가입신청서',
  '성명과 생년월일을 적어 낸다.',
].join('\n');

describe.skipIf(!db)('a part of a source named by a query', () => {
  let sql: typeof import('../src/db.ts').sql;
  let askedOfSource: typeof import('../src/search/clause.ts').askedOfSource;
  let doc = '';
  let upload: (filename: string, text: string) => Promise<string>;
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
    const { parseTask } = await import('../src/ingest/parse-task.ts');
    const { linkTask } = await import('../src/ingest/link-task.ts');
    upload = async (filename, text) => {
      const r = await registerUpload({ collectionId: col, filename, data: new TextEncoder().encode(text) });
      await parseTask({ versionId: r.versionId }, { id: '1' });
      return ((await linkTask({ versionId: r.versionId })) as { documentId: string }).documentId;
    };
    doc = await upload('rules.txt', RULES);
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('finds a clause by its number, the title spaced any way or in part', async () => {
    expect(await named('시험지부 기록물 관리 훈령 제2조')).toEqual([[doc, '제2조(보존기간)']]);
    expect(await named('시험지부기록물관리훈령 제 3 조')).toEqual([[doc, '제3조(기록물의 회수)']]);
    expect(await named('기록물 관리 훈령 제3조의2')).toEqual([[doc, '제3조의2(전자기록물)']]);
  });

  it('finds a clause by its heading after the whole title', async () => {
    expect(await named('시험지부 기록물 관리 훈령 기록물의 회수')).toEqual([[doc, '제3조(기록물의 회수)']]);
  });

  it('finds the row of an appendix by the words that only it holds', async () => {
    expect(await named('시험지부 기록물 관리 훈령 필름 보관실')).toEqual([[doc, expect.stringContaining('별표 1')]]);
    expect(await named('시험지부 기록물 관리 훈령에서 필름보관실 온도는')).toEqual([]);
    // Two letters say what is wanted of the source, not a row of it.
    expect(await named('시험지부 기록물 관리 훈령 온도')).toEqual([]);
  });

  it('says which source is surely named, and the words besides', async () => {
    const within = async (q: string) => (await askedOfSource(q, viewer)).within;
    expect(await within('시험지부 기록물 관리 훈령에서 필름 보관실 온도는')).toEqual({
      documents: [doc],
      words: '필름 보관실 온도는',
    });
    expect(await within('필름 보관실 시험지부 기록물 관리 훈령')).toEqual({ documents: [doc], words: '필름 보관실' });
    // A word its title only shares is a subject, not the name of a source; nor is another rule under the same name.
    expect(await within('기록물 폐기 절차')).toBeUndefined();
    expect(await within('시험지부 기록물 관리 훈령 시행규칙 서식')).toBeUndefined();
    expect(await within('시험지부 기록물 관리 훈령')).toBeUndefined();
  });

  it('finds the source by a name made of its title, and a clause by its heading said in a question', async () => {
    expect(await named('기록물관리훈령 기록물의 회수')).toEqual([[doc, '제3조(기록물의 회수)']]);
    expect(await named('기록물관리훈령에서 기록물의 회수에 대해 어떻게 정하고 있어?')).toEqual([
      [doc, '제3조(기록물의 회수)'],
    ]);
    // "전자기록물" is called so; the others only speak of it.
    expect(await named('시험지부 기록물 관리 훈령 전자기록물')).toEqual([[doc, '제3조의2(전자기록물)']]);
  });

  it('names nothing when the query names no source surely', async () => {
    expect(await named('제2조')).toEqual([]);
    expect(await named('보존기간 제2조')).toEqual([]);
    expect(await named('시험지부 기록물 관리 훈령 제9조')).toEqual([]);
  });

  it('finds an appendix by its title, and a form by its number alone', async () => {
    const decree = await upload('별빛도서관법 시행령.txt', DECREE);
    expect(await named('별빛도서관법 시행령 회원 가입신청서')).toEqual([[decree, '[별지 제1호서식] 회원 가입신청서']]);
    const { placesFound } = await import('../src/search/place-found.ts');
    const [form] = await placesFound(viewer, '별빛도서관법 시행령 1호 서식');
    expect(form?.passages[0]?.text).toContain('성명과 생년월일을 적어 낸다.');
  });

  it('reads an appendix its rule came without from the file that holds it alone', async () => {
    const { placesFound } = await import('../src/search/place-found.ts');
    const before = await placesFound(viewer, '별빛도서관법 시행령 별표 2');
    expect(before.map((p) => p.missing)).toEqual(['text']);
    const own = await upload(
      OWN_FILE,
      [
        '[별표 2] 열람실의 시설 기준(제4조 관련)',
        '1. 좌석 사이는 1미터 이상으로 한다.',
        '2. 조명은 500럭스 이상으로 한다.',
      ].join('\n'),
    );
    const [found] = await placesFound(viewer, '별빛도서관법 시행령 별표 2');
    expect(found).toMatchObject({ place: '별표 2', document_id: own });
    expect(found?.missing).toBeUndefined();
    expect(found?.passages.map((p) => p.text).join('\n')).toContain('조명은 500럭스 이상');
    // Another appendix of it, and the act itself, are not in that file.
    expect((await placesFound(viewer, '별빛도서관법 시행령 별표 1')).map((p) => p.missing)).toEqual(['text']);
    expect((await placesFound(viewer, '별빛도서관법 별표 2')).map((p) => p.document_id)).not.toContain(own);
  });

  it('finds a page, a chapter and a section by their numbers, and says a page is not there only past the last', async () => {
    const { placesFound } = await import('../src/search/place-found.ts');
    // Long enough that each section is a passage of its own.
    const long = (said: string) =>
      `${said} ${'배를 타는 사람은 이것을 날마다 살피고 기록하여 다음 사람에게 넘긴다. '.repeat(14)}`;
    const book = await upload(
      '별빛 항해 교재.txt',
      [
        '별빛 항해 교재',
        '',
        '제1장 바다',
        '1.1 조류',
        long('조류는 하루에 두 번 바뀐다.'),
        '1.2 해류',
        long('해류는 한 방향으로 흐른다.'),
        '제2장 하늘',
        '2.1 바람',
        long('바람은 기압이 높은 곳에서 낮은 곳으로 분다.'),
        '2.2 구름',
        long('구름은 물방울이 모인 것이다.'),
      ].join('\n'),
    );
    const of = async (q: string) =>
      (await placesFound(viewer, q)).map((p) => [
        p.place,
        p.missing ?? p.passages.map((x) => x.text.replace(/\s+/g, ' ')).join(' '),
      ]);
    expect(await of('별빛 항해 교재 2.1')).toEqual([['2.1', expect.stringContaining('바람은 기압이')]]);
    expect(await of('별빛 항해 교재 2장')).toEqual([['제2장', expect.stringMatching(/바람은.*구름은/)]]);
    expect(await of('별빛 항해 교재 7장')).toEqual([['제7장', 'place']]);
    // "3.9" may be a value: nothing is said of it. A text has no pages: nor of those.
    expect(await of('별빛 항해 교재 3.9')).toEqual([]);
    expect(await of('별빛 항해 교재 2쪽')).toEqual([]);
    // Printed "ii, 1, 2, 3": page 2 is the third of the file.
    const [v] = await sql<{ id: string }[]>`select current_version_id as id from documents where id = ${book}`;
    await sql`update document_versions set page_labels = ${['ii', '1', '2', '3']} where id = ${v!.id}`;
    await sql`update version_segments set page_start = ordinal + 1, page_end = ordinal + 1 where version_id = ${v!.id}`;
    const third = await sql<{ text: string }[]>`
      select s.text from version_segments vs join segments s on s.id = vs.segment_id
      where vs.version_id = ${v!.id} and vs.page_start = 3`;
    const [page] = await placesFound(viewer, '별빛 항해 교재 2쪽');
    expect(page).toMatchObject({ place: '2쪽', pages: true });
    expect(page!.passages.map((p) => p.text)).toEqual(third.map((r) => r.text));
    // Said with a word for a book, or a range.
    expect((await placesFound(viewer, '별빛 항해 책 2쪽')).map((p) => p.document_id)).toEqual([book]);
    expect((await placesFound(viewer, '별빛 항해 교재 1~2쪽'))[0]!.passages).toHaveLength(2);
    expect(await of('별빛 항해 교재 900쪽')).toEqual([['900쪽', 'place']]);
  });
});
