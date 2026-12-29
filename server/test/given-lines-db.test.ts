/**
 * Long passages by the lines that answer, for a question whose answer is short: not the first ones of a question that
 * asks one thing (api/agent.ts, WHOLE_ANYWAY). The cross-encoder is stood in for: a line that names oranges answers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

const db = await createTestDatabase();
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_BASE_URL: '',
  OPENSEARCH_URL: 'http://127.0.0.1:1',
  EMBEDDING_BASE_URL: '',
  RERANK_BASE_URL: 'http://127.0.0.1:1',
});
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });
vi.mock('../src/search/query.ts', async (original) => ({
  ...(await original<typeof import('../src/search/query.ts')>()),
  judge: async (_q: string, texts: string[]) => texts.map((t) => (/oranges/.test(t) ? 0.9 : 0.01)),
}));

describe.skipIf(!db)('the passages of a question whose answer is short', () => {
  let sql: typeof import('../src/db.ts').sql;
  let agent: typeof import('../src/api/agent.ts');
  beforeAll(async () => {
    ({ sql } = await import('../src/db.ts'));
    await assertThrowaway(sql);
    await (await import('../src/db.ts')).migrate();
    agent = await import('../src/api/agent.ts');
  });
  afterAll(async () => {
    await sql?.end();
    await db?.drop();
  });

  const other = (n: number) =>
    Array.from({ length: 24 }, (_, i) => `Shed ${n}-${i} is swept on the first working day of each month.`);
  const text = (n: number) =>
    [
      ...other(n),
      `A shed keeps ${n}0 crates of oranges.`,
      ...other(n + 10),
      'From the first of December until the end of February in winter it keeps half of that, whatever kind of fruit there is.',
    ].join('\n');
  type Lists = Parameters<typeof agent.givenOf>[0];
  const passage = (n: number) =>
    ({
      h: { type: 'document', id: `doc_${n}`, title: `Shed rules ${n}`, passages: [] },
      p: { segment_id: `seg_${n}`, heading: `Article ${n}`, text: text(n), relevance: 0.9 },
      place: n,
      n: 0,
    }) as unknown as Lists[number][number];
  const wholeOnes = async (lists: Lists, searches: string[], brief: boolean) =>
    (await agent.givenOf(lists, { searches, whole: false, brief, size: 6 })).map((x) => {
      const shown = agent.textGiven(x).text;
      expect(shown).toContain('crates of oranges');
      return shown.includes('in winter');
    });

  it('are whole where they stand first, with the line that says when it is otherwise, and by their lines after', async () => {
    expect(await wholeOnes([[1, 2, 3, 4].map(passage)], ['crates a shed keeps'], true)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });
  it('are by their lines from the first where the question asks several things', async () => {
    const lists = [[1, 2].map(passage), [3, 4].map(passage)];
    expect(await wholeOnes(lists, ['crates a shed keeps', 'crates a barn keeps'], true)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });
  it('are whole for any other question', async () => {
    expect(await wholeOnes([[1, 2, 3].map(passage)], ['how sheds are kept'], false)).toEqual([true, true, true]);
  });
});
