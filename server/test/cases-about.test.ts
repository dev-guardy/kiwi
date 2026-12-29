/**
 * Which cases are about what is asked after (tables/about.ts): those that say it in their title or theme, those a model
 * says of one by one, and those it picks from the rest both times it is asked. What is kept of it: cases-about-db.test.ts.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KnownCase } from '../src/records/store.ts';
import { type ModelServer, modelServer } from './helpers/model-server.ts';

vi.mock('../src/db.ts', () => ({
  sql: Object.assign(() => Promise.resolve([]), { json: (value: unknown) => value }),
  withLock: vi.fn(),
}));

/** What the model picks: words, by which it takes a line; what it takes only from the list as it stands first. */
let picks: Array<[line: string, words: string]> = [];
let once: Array<[line: string, words: string]> = [];
let broken = false;
/** What it says line by line: of a word inside a longer one what that is, and of the rest whether they are the word's. */
let longer: Array<[line: string, is: string, isMatter: boolean]> = [];
let others: Array<[line: string, isAbout: boolean]> = [];
/** The lists it was asked about, by what it was told to do with them. */
const lists: Record<'looks' | 'longer' | 'asked' | 'kinds', string[]> = { looks: [], longer: [], asked: [], kinds: [] };
const server: ModelServer = await modelServer({
  reply: (body) => {
    if (broken) return { text: 'no' };
    const [system, user] = (body.messages as Array<{ content: string }>).map((m) => m.content);
    const about = prompts.catalogue.cases.about;
    const list = user!.split('[건]\n')[1]!;
    const placed = <T extends [string, ...unknown[]]>(told: T[]) =>
      told.flatMap(([line, ...rest]) => {
        const at = list.split('\n').findIndex((l) => l.includes(line));
        return at < 0 ? [] : [[at + 1, ...rest]];
      });
    if (system === about.system) {
      lists.looks.push(list);
      const taken = lists.looks.length % 2 ? [...picks, ...once] : picks;
      return { text: JSON.stringify({ about: [[1, placed(taken)]] }) };
    }
    if (system === about.longer) {
      lists.longer.push(list);
      return { text: JSON.stringify({ cases: placed(longer.map(([l, is, so]) => [l, l, is, '묻는 것', so])) }) };
    }
    lists[system === about.asked ? 'asked' : 'kinds'].push(list);
    return { text: JSON.stringify({ cases: placed(others.map(([l, so]) => [l, '묻는 것', '무엇', so])) }) };
  },
});
Object.assign(process.env, { LLM_BASE_URL: `${server.url}/v1`, LLM_MODEL: 'small', CONTENT_LANG: 'ko' });
const { prompts } = await import('../src/content/index.ts');
const { aboutCells, eitherWord, lookedForAbout, subjectsOf } = await import('../src/tables/about.ts');
afterAll(() => server.close());

let made = 0;
const one = (title: string, more: Partial<KnownCase> = {}): KnownCase => ({
  id: `rec_${made++}`,
  kind: '문의',
  also: [],
  title,
  raised_by: null,
  raised_norm: null,
  role: null,
  raised_on: null,
  asked: null,
  outcome: null,
  outcome_on: null,
  handled_by: null,
  state: null,
  theme: null,
  area: null,
  fields: [],
  materials: [],
  sources: [],
  ...more,
});
const about = async (cases: KnownCase[], subject: string) => {
  const cells = await aboutCells(cases, [`select count(*) from t5 where "온 글" like '%${subject}%'`]);
  return cases.filter((_, k) => cells[k]!.includes(subject)).map((c) => c.title);
};

beforeEach(() => {
  picks = [];
  once = [];
  broken = false;
  longer = [];
  others = [];
  for (const list of Object.values(lists)) list.length = 0;
});

describe('the cases a word is looked for in', () => {
  it('reads the words from the queries', () => {
    expect(
      subjectsOf(
        [
          `select 1 from t5 where ("온 글" like '%환불%' or t5."온 글" like '%반품%')`,
          `… not like … "온 글" not like '%환불%'`,
        ],
        '온 글',
      ),
    ).toEqual(['환불', '반품']);
    expect(subjectsOf([`select 1 from t5 where "제목" like '%환불%'`], '온 글')).toEqual([]);
  });

  it('is looked for in all a case says, where a query looks through its theme or title for the word', () => {
    const columns = { about: 'All words', theme: 'Theme', area: 'Subject', title: 'Title' };
    const put = (where: string, question = 'How many are about noise?') =>
      lookedForAbout(`select count(*) from t5 where ${where}`, question, columns).split(' where ')[1];
    expect(put(`"Theme" like '%noise%' and "Date" like '2025%'`)).toBe(
      `"All words" like '%noise%' and "Date" like '2025%'`,
    );
    expect(put(`lower("Subject") not like '%noise%' or "Title" like '%it''s%'`)).toBe(
      `lower("All words") not like '%noise%' or "All words" like '%it''s%'`,
    );
    expect(put(`"Title" like '%noise%'`, 'Which have "noise" in the Title?')).toBe(`"Title" like '%noise%'`);
    // A name given in full, and a word looked for elsewhere, are left as they are.
    for (const as of [`"Subject" = 'Noise complaints'`, `"Raised by" like '%Vale%'`, `"Theme" like 'Noise%'`])
      expect(put(as)).toBe(as);
  });

  it('keeps together the words a query looks for in one column', () => {
    const put = (where: string) => eitherWord(`select count(*) from t5 where ${where}`).split(' where ')[1];
    expect(put(`"Kind" = 'complaint' and "All words" like '%lift%' or "All words" like '%elevator%'`)).toBe(
      `"Kind" = 'complaint' and ("All words" like '%lift%' or "All words" like '%elevator%')`,
    );
    // What stands together already, or speaks of two columns, means what it says.
    expect(put(`("Title" like '%a%' or "Title" like '%b%') and "Date" like '2025%'`)).toBe(
      `(("Title" like '%a%' or "Title" like '%b%')) and "Date" like '2025%'`,
    );
    for (const as of [`"Title" like '%a%' or "Theme" like '%a%'`, `"Title" not like '%a%' or "Title" like '%b%'`])
      expect(put(as)).toBe(as);
  });

  it('takes a case for its title or theme, and not for the name of its field', async () => {
    const cases = [
      one('환불이 늦어짐', { area: '배송·환불' }),
      one('물건값을 언제 받는지', { theme: '환불 기한', area: '배송·환불' }),
      one('상자가 젖어서 옴', { area: '배송·환불' }),
    ];
    expect(await about(cases, '환불')).toEqual(['환불이 늦어짐', '물건값을 언제 받는지']);
  });

  it('takes one that says it in other words where the model picks it twice, for words its line holds and that mean it', async () => {
    const cases = [
      one('낸 돈 돌려받기'),
      one('의자 수리'),
      one('배송이 늦음'),
      one('회원 기간'),
      one('남은 돈 정산'),
      one('환불 기한'),
    ];
    picks = [
      ['낸 돈', '돈 돌려받기'],
      ['배송이', '돈을 돌려줌'],
      ['회원', '회원 기간'],
      ['남은 돈', '남은 돈 정산'],
    ];
    once = [['의자', '의자 수리']];
    others = [
      ['돈 돌려받기', true],
      ['회원 기간', false],
    ];
    // Of the last nothing is said when it is asked what the words mean, and what was picked twice stands.
    expect(await about(cases, '환불')).toEqual(['낸 돈 돌려받기', '남은 돈 정산', '환불 기한']);
    expect(lists.looks).toHaveLength(2);
    // What is plain is not put to it.
    expect(lists.looks[0]).not.toContain('환불 기한');
    expect(lists.kinds).toEqual([expect.stringContaining('회원 기간')]);
    expect(lists.kinds[0]).not.toMatch(/의자 수리|배송/);
  });

  it('asks by itself about one that says the word in what was asked, and not in the list', async () => {
    const cases = [
      one('창구 옆 의자', { asked: '환불을 기다릴 의자를 놓아 주십시오.' }),
      one('회원이 끝난 사람', { asked: '회원이 끝난 사람에게도 환불 규정을 적용합니까?' }),
      one('의자 수리'),
    ];
    others = [
      ['창구 옆', false],
      ['회원이 끝난', true],
    ];
    expect(await about(cases, '환불')).toEqual(['회원이 끝난 사람']);
    expect(lists.asked).toHaveLength(1);
    expect(lists.looks[0]).toBe('1. 의자 수리');
  });

  it('shows of such a case what was asked and the place the word stands in, without the office that a number names', async () => {
    await about(
      [
        one('창구 옆 의자', { asked: '환불 창구 옆 의자가 흔들립니다. 고쳐 주십시오.' }),
        one('등이 꺼짐', { fields: [{ name: '문서번호', value: '환불지원과-1234(2024. 3. 2.)' }] }),
        one('접수', { asked: '언제 됩니까?', fields: [{ name: '갈래', value: '늦은 환불' }] }),
        one('긴 글', { asked: `${'가나다라 '.repeat(80)}환불을 바랍니다.` }),
      ],
      '환불',
    );
    expect(lists.asked[0]).toContain('창구 옆 의자 — 환불 창구 옆 의자가 흔들립니다. 고쳐 주십시오.');
    expect(lists.asked[0]).toContain('접수 — 언제 됩니까? / 갈래: 늦은 환불');
    expect(lists.asked[0]).toMatch(/긴 글 — 가나다라 .* \/ ….*환불을 바랍니다\./);
    expect(lists.asked[0]).not.toContain('등이 꺼짐');
    expect(lists.looks[0]).toBe('1. 등이 꺼짐');
  });

  it('asks about many such cases a part at a time', async () => {
    const cases = Array.from({ length: 45 }, (_, k) => one(`알림 ${k}번`, { asked: '환불은 언제 됩니까?' }));
    others = [
      ['알림 7번', false],
      ['알림 44번', false],
    ];
    expect(await about(cases, '환불')).toHaveLength(43);
    expect(lists.asked.map((list) => list.split('\n').length).sort()).toEqual([15, 30]);
  });

  it('asks by itself about a word inside a longer one, and not in the list', async () => {
    const cases = [
      one('수영강습 신청'),
      one('수영장 지붕에서 물이 샘'),
      one('수영장에서 헤엄칠 수 있는 시간'),
      one('우수영업사원 시상'),
      one('수영할 때 쓰는 모자'),
      one('야간수영 재개'),
      one('헤엄 배우기'),
    ];
    // A procedure or the like is the word's whatever the matter is, and letters that only overlap are not; of a place the
    // matter decides.
    longer = [
      ['수영강습', '일', false],
      ['수영장 지붕', '곳', false],
      ['수영장에서', '곳', true],
      ['우수영업사원', '딴말', true],
    ];
    picks = [['헤엄 배우기', '헤엄']];
    others = [['헤엄', true]];
    expect(await about(cases, '수영')).toEqual([
      '수영강습 신청',
      '수영장에서 헤엄칠 수 있는 시간',
      '수영할 때 쓰는 모자',
      '야간수영 재개',
      '헤엄 배우기',
    ]);
    expect(lists.longer).toHaveLength(1);
    expect(lists.longer[0]).not.toContain('야간수영');
    expect(lists.looks[0]).toBe('1. 헤엄 배우기');
  });

  it('counts a case for the letters where nothing is said of its longer word, and never for letters in the middle of one', async () => {
    const cases = [
      one('수영장 지붕'),
      one('2수영 레인'),
      one('Late invoices'),
      one('Ice on the steps'),
      one('A noticeboard'),
    ];
    expect(await about(cases, '수영')).toEqual(['수영장 지붕', '2수영 레인']);
    // "Invoices" ends in the letters with a plural after them, and is asked about; "noticeboard" is not.
    const cells = await aboutCells(cases, [`select 1 from t5 where "온 글" like '%ice%'`]);
    expect(lists.longer.at(-1)).toContain('Late invoices');
    expect(lists.longer.at(-1)).not.toContain('noticeboard');
    expect(cells[4]).not.toContain('ice');
  });

  it('takes every case of an area that is a kind of the word, and none for one of two in its name', async () => {
    const cases = [
      one('문이 안 열림', { area: '옥외 수영' }),
      one('사물함 열쇠', { area: '수영·체조' }),
      one('매트 교체', { area: '체조와 수영' }),
    ];
    expect(await about(cases, '수영')).toEqual(['문이 안 열림']);
  });

  it('goes by the words where no answer comes', async () => {
    broken = true;
    const cases = [one('의자 수리', { asked: '환불 창구 옆 의자' }), one('등이 꺼짐')];
    expect(await about(cases, '환불')).toEqual(['의자 수리']);
  });
});
