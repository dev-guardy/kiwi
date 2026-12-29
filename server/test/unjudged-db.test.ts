/**
 * What is given for a question while no cross-encoder answers (search/unjudged.ts, api/agent.ts, withTheirSources): the
 * passages the pages found were written from, before the pages that say it after them. The search is stood in for: it
 * finds two pages on the rules of a reading room, and no passage of the rules themselves.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { passedOn, wordsShared } from '../src/search/unjudged.ts';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });
const db = await createTestDatabase();
const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-unjudged-'));
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  DATA_DIR: dataDir,
  LLM_BASE_URL: '',
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: 'http://127.0.0.1:1',
  LOG_LEVEL: 'error',
});
let hits: unknown[] = [];
vi.mock('../src/search/query.ts', async (original) => ({
  ...(await original<typeof import('../src/search/query.ts')>()),
  judge: async () => undefined,
  search: async (q: string) => ({ q, vertical: 'all', total: hits.length, hits, stages: { degraded: ['order'] } }),
}));

const RULES = [
  '가람시 열람실 운영 규칙',
  '제1조(목적) 이 규칙은 열람실의 자리를 고르게 쓰는 데 필요한 사항을 정한다.',
  '제2조(자리) 자리는 온 차례대로 배정하며 한 사람이 네 시간까지 쓴다.',
  '제3조(예약) 단체는 사흘 전까지 예약하여야 하고, 예약한 자리에 삼십 분 안에 오지 않으면 예약이 취소된다.',
  '제4조(소지품) 자리를 비운 사이 소지품을 잃어버린 책임은 이용자에게 있다.',
].join('\n');

describe('the words of a question that texts share', () => {
  it('are counted by how few of the texts have them, against the text that has the most', () => {
    const [none, some, most] = wordsShared('단체 예약은 며칠 전까지 하나요', [
      '소지품은 스스로 챙긴다',
      '자리는 온 차례대로 하며 예약은 받지 않는다',
      '단체는 사흘 전까지 예약하여야 한다',
    ]);
    expect(most).toBe(1);
    expect(some).toBeGreaterThan(none!);
    expect(some).toBeLessThan(1);
    expect(wordsShared('zebra', ['one', 'two'])).toEqual([0, 0]);
  });

  it('put a passage two sections cite above either of them', () => {
    const earned = passedOn(
      [
        { stands: 0.02, cites: ['a', 'b', 'a'] },
        { stands: 0.01, cites: ['a', 'gone'] },
      ],
      new Map([
        ['a', 1],
        ['b', 0.1],
      ]),
    );
    expect(earned.get('a')).toBeCloseTo(0.09);
    expect(earned.get('b')).toBeCloseTo(0.006);
    expect(earned.has('gone')).toBe(false);
  });
});

describe.skipIf(!db)('a question while no cross-encoder answers', () => {
  let sql: typeof import('../src/db.ts').sql;
  let agent: typeof import('../src/api/agent.ts');
  const at = new Map<string, string>();
  const reader = {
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
    await (await import('../src/seed.ts')).seed();
    agent = await import('../src/api/agent.ts');
    const [col] = await sql<{ id: string }[]>`select id from collections limit 1`;
    const { registerUpload } = await import('../src/ingest/upload.ts');
    const r = await registerUpload({
      collectionId: col!.id,
      filename: '열람실.txt',
      data: new TextEncoder().encode(RULES),
    });
    await (await import('../src/ingest/parse-task.ts')).parseTask({ versionId: r.versionId }, { id: '1' });
    await (await import('../src/ingest/link-task.ts')).linkTask({ versionId: r.versionId });
    for (const s of await sql<{ key: string; id: string }[]>`
      select key, segment_id as id from version_segments where version_id = ${r.versionId}`)
      at.set(s.key, s.id);
    const page = (id: string, title: string, section: string, text: string, cites: string[], stands: number) => ({
      type: 'article',
      id,
      kind: 'concept',
      title,
      short_title: title,
      breadcrumb: [],
      snippet: '',
      updated_at: null,
      score: stands,
      passages: [{ anchor: 's1', heading: section, text, snippet: text, cites: cites.map((k) => at.get(k)!), stands }],
    });
    hits = [
      page(
        'art_seats',
        '열람실 자리',
        '이용',
        '자리와 예약, 소지품에 관한 것을 정한다.',
        ['제2조', '제3조', '제4조'],
        0.02,
      ),
      page('art_groups', '단체 이용', '예약', '단체는 미리 예약한다.', ['제3조'], 0.015),
    ];
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });
  const given = async (who = reader) =>
    (
      await agent.passagesFor(who, '단체 예약은 며칠 전까지 해야 하나요', { size: 3, plan: false, record: false })
    ).passages.map((x) => x.p.segment_id ?? `${x.h.id}#${x.p.anchor}`);

  it('is given the passage its pages cite first, by the words it shares with the question', async () => {
    const list = await given();
    expect(list[0]).toBe(at.get('제3조'));
    expect(list).toContain(at.get('제2조'));
    // The page that says what that one passage says takes no room beside it.
    expect(list).not.toContain('art_groups#s1');
  });

  it('is given no passage its reader may not read', async () => {
    const list = await given({ ...reader, principals: [], audiences: [] });
    for (const id of at.values()) expect(list).not.toContain(id);
  });
});
