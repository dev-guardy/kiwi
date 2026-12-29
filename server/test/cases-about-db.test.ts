/**
 * What is kept of which cases are about a word (tables/about.ts, migration 064), in a database of its own: the same
 * question has the same count whatever a model would say the next time, and only what is new to it is put to one.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KnownCase } from '../src/records/store.ts';
import { type ModelServer, modelServer } from './helpers/model-server.ts';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

const db = await createTestDatabase();
/** Whether the model answers, whether it takes the cases it is shown to be about the word, and the lists it was shown. */
let answers = true;
let takes = true;
let shown: string[] = [];
const server: ModelServer = await modelServer({
  reply: (body) => {
    const [system, user] = (body.messages as Array<{ content: string }>).map((m) => m.content);
    const lines = user!.split('[건]\n')[1]!.split('\n');
    shown.push(...lines.map((line) => line.replace(/^\d+\. /, '')));
    if (!answers) return { text: 'no' };
    return system === prompts.catalogue.cases.about.system
      ? { text: '{"about": [[1, []]]}' }
      : { text: JSON.stringify({ cases: lines.map((_, k) => [k + 1, '묻는 것', '무엇', takes]) }) };
  },
});
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_BASE_URL: `${server.url}/v1`,
  LLM_MODEL: 'small',
  CONTENT_LANG: 'ko',
});
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });
const { prompts } = await import('../src/content/index.ts');

const one = (id: string, title: string, asked: string | null = null): KnownCase => ({
  id,
  kind: '문의',
  also: [],
  title,
  raised_by: null,
  raised_norm: null,
  role: null,
  raised_on: null,
  asked,
  outcome: null,
  outcome_on: null,
  handled_by: null,
  state: null,
  theme: null,
  area: null,
  fields: [],
  materials: [],
  sources: [],
});

describe.skipIf(!db)('which cases are about a word, asked again', () => {
  let sql: typeof import('../src/db.ts').sql;
  let aboutCells: typeof import('../src/tables/about.ts').aboutCells;
  const about = async (cases: KnownCase[], word = '환불') => {
    shown = [];
    const cells = await aboutCells(cases, [`select count(*) from t5 where "온 글" like '%${word}%'`]);
    return cases.filter((_, k) => cells[k]!.includes(word)).map((c) => c.id);
  };

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    ({ aboutCells } = await import('../src/tables/about.ts'));
  });
  beforeEach(async () => {
    await sql`delete from case_subjects`;
    [answers, takes] = [true, true];
  });
  afterAll(async () => {
    await sql?.end({ timeout: 5 });
    await server.close();
    await db?.drop();
  });

  const chair = one('rec_a', '창구 옆 의자', '환불을 기다릴 의자');
  const rule = one('rec_b', '회원이 끝난 사람', '환불 규정을 적용합니까?');
  const lamp = one('rec_c', '등이 꺼짐');

  it('says the same, and asks no model for what it has judged', async () => {
    expect(await about([chair, rule, lamp])).toEqual(['rec_a', 'rec_b']);
    expect(shown.sort()).toEqual([
      '등이 꺼짐',
      '등이 꺼짐',
      '창구 옆 의자 — 환불을 기다릴 의자',
      '회원이 끝난 사람 — 환불 규정을 적용합니까?',
    ]);
    takes = false;
    expect(await about([chair, rule, lamp])).toEqual(['rec_a', 'rec_b']);
    expect(shown).toEqual([]);
  });

  it('looks at the cases that came since, or that say something else now, and at no others', async () => {
    await about([chair, lamp]);
    takes = false;
    const written = { ...chair, asked: '환불 창구 옆 의자가 부러짐' };
    // The one judged is another reader's too: it goes by what a case says, whatever its id.
    expect(await about([{ ...chair, id: 'rec_z' }, written, rule, lamp])).toEqual(['rec_z']);
    expect(shown.sort()).toEqual([
      '창구 옆 의자 — 환불 창구 옆 의자가 부러짐',
      '회원이 끝난 사람 — 환불 규정을 적용합니까?',
    ]);
  });

  it('keeps nothing of a time no answer came, and looks again', async () => {
    answers = false;
    takes = false;
    expect(await about([chair, lamp])).toEqual(['rec_a']);
    expect(await sql`select 1 from case_subjects`).toHaveLength(0);
    answers = true;
    expect(await about([chair, lamp])).toEqual([]);
    expect(shown).toContain('창구 옆 의자 — 환불을 기다릴 의자');
  });

  it('lets two who ask at once hear the same, and forgets what was judged long ago', async () => {
    const both = await Promise.all([about([chair, rule]), about([chair, rule])]);
    expect(both[0]).toEqual(both[1]);
    await sql`update case_subjects set judged_at = now() - interval '100 days'`;
    await about([rule], '규정');
    expect((await sql<{ subject: string }[]>`select subject from case_subjects`).map((r) => r.subject)).toEqual([
      expect.stringMatching(/:규정$/),
    ]);
  });
});
