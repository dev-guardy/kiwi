import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Duty } from '../src/people/said.ts';

/** What the model answers, in turn, and what it was asked. */
const asked: string[] = [];
let answer: (user: string, n: number) => unknown;
vi.mock('../src/llm/client.ts', async (original) => ({
  ...(await original<object>()),
  chatJson: async (x: { user: string }, schema: { parse: (v: unknown) => unknown }) => {
    asked.push(x.user);
    return schema.parse(answer(x.user, asked.length));
  },
}));
const { readWhen, withTimes } = await import('../src/people/when.ts');

const source = { title: '2027년 주요 일정', date: '2026-12-15' };
const telling = (when: string) => ({ when, what: '재고 점검', over: '' });
const said = (...times: object[]) => ({ times: times.map((t, i) => ({ n: i + 1, day: '그날', ...t })) });

beforeEach(() => {
  asked.length = 0;
});

describe('when something is due, as a model reads it', () => {
  it('is believed where two readings come to the same days, though they are written otherwise', async () => {
    answer = (_, n) =>
      said(n === 1 ? { rules: [{ on: '2027-01-20' }] } : { rules: [{ from: '2027-01-20', to: '2027-01-20' }] });
    const [r] = await readWhen(source, [telling('2027. 1. 20.')]);
    expect(r!.due).toEqual([{ on: '2027-01-20' }]);
    expect(asked).toHaveLength(2);
  });

  it('is asked for once more where they do not, and is what two of the three say', async () => {
    const [right, wrong] = [
      { rules: [{ months: [1], day: 20 }], repeats: true },
      { rules: [{ months: [2], day: 20 }], repeats: true },
    ];
    answer = (_, n) => said(n === 1 ? wrong : right);
    const [r] = await readWhen(source, [telling('매년 1월 20일')]);
    expect(r!.due).toEqual([{ months: [1], day: 20 }]);
    expect(asked).toHaveLength(3);
  });

  it('is left out where no two agree, and where one of its days is none', async () => {
    answer = (_, n) => said({ rules: [{ on: `2027-01-2${n}` }] });
    expect((await readWhen(source, [telling('1월 하순')]))[0]!.due).toEqual([]);
    asked.length = 0;
    answer = () => said({ rules: [{ on: '2027-01-20' }, { on: '2027-02-31' }] });
    expect((await readWhen(source, [telling('1. 20., 2. 31.')]))[0]!.due).toEqual([]);
  });

  it('is not every month where the words name one, however many readings say so', async () => {
    const all = { rules: [{ months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], day: 'end' }], repeats: true };
    const right = { rules: [{ months: [8], day: 'end' }], repeats: true };
    answer = (_, n) => said(n < 3 ? all : right);
    expect((await readWhen(source, [telling('매년 8월 말까지')]))[0]!.due).toEqual([{ months: [8], day: 'end' }]);
    expect(asked).toHaveLength(4);
    asked.length = 0;
    answer = () => said(all);
    expect((await readWhen(source, [telling('매년 8월 말까지')]))[0]!.due).toEqual([]);
    // Nor is it only every so often where the words say in which months.
    answer = () => said({ rules: [{ every: 'half' }], repeats: true });
    expect((await readWhen(source, [telling('반기 1회(6월, 12월)')]))[0]!.due).toEqual([]);
    // Of every month, or with that one apart, it is.
    answer = () => said(all);
    expect((await readWhen(source, [telling('매월 말일')]))[0]!.due).toEqual(all.rules);
    const apart = { rules: [...all.rules, { months: [12], day: 20 }], repeats: true };
    answer = () => said(apart);
    expect((await readWhen(source, [telling('매월 말일, 12월은 20일')]))[0]!.due).toEqual(apart.rules);
  });

  it('is on no day the reading cannot find words for', async () => {
    const guess = { rules: [{ months: [3, 6, 9, 12], day: 'end' }], repeats: true, day: null };
    answer = (_, n) => said(n < 3 ? guess : { rules: [{ every: 'quarter' }], repeats: true, day: null });
    expect((await readWhen(source, [telling('분기별')]))[0]!.due).toEqual([{ every: 'quarter' }]);
    expect(asked).toHaveLength(4);
  });

  it('is how often, where that is all the words say', async () => {
    answer = () => said({ rules: [{ every: 'quarter' }], repeats: true, by: false });
    expect((await readWhen(source, [telling('분기별 1회')]))[0]!.due).toEqual([{ every: 'quarter' }]);
    // Two that differ in it do not say the same.
    asked.length = 0;
    answer = (_, n) => said({ rules: [{ every: n === 1 ? 'year' : 'half' }], repeats: true });
    expect((await readWhen(source, [telling('연 2회')]))[0]!.due).toEqual([{ every: 'half' }]);
    expect(asked).toHaveLength(3);
  });

  it('comes round from no year that nothing says', async () => {
    const from = (y: number) => [y, y + 3].map((year) => ({ year, months: [12], day: 31 }));
    answer = () => said({ rules: from(2027), repeats: true });
    const every = '매 3년째의 12월 31일까지';
    expect((await readWhen({ ...source, title: '시설 관리 지침' }, [telling(every)]))[0]!.due).toEqual([]);
    expect((await readWhen(source, [telling(`2027년부터 ${every}`)]))[0]!.due).toEqual(from(2027));
    answer = () =>
      said({ rules: [{ every: 'year', n: 3, since: '2027-01-01', months: [12], day: 31 }], repeats: true });
    const [r] = await readWhen({ ...source, title: '지침' }, [telling(`2027년 1월 1일 기준 ${every}`)]);
    expect(r!.due).toEqual([{ months: [12], day: 31, apart: { years: 3, since: '2027-01-01' } }]);
  });

  it('is the first to come after the source where it is held once and told of no year', async () => {
    answer = () => said({ rules: [{ months: [1], day: 7 }], repeats: false });
    expect((await readWhen(source, [telling('1. 7.(목)')]))[0]!.due).toEqual([{ on: '2027-01-07' }]);
    // Of a source of no date nobody knows which year.
    expect((await readWhen({ ...source, date: null }, [telling('1. 7.(목)')]))[0]!.due).toEqual([]);
    // Nor does a model that gives one, unless something says it.
    const undated = { title: '주간 예정', date: null };
    answer = () => said({ rules: [{ on: '2024-12-31' }], repeats: false });
    expect((await readWhen(undated, [telling('12월 31일')]))[0]!.due).toEqual([]);
    expect((await readWhen({ ...undated, title: "'24년 주간 예정" }, [telling('12월 31일')]))[0]!.due).toEqual([
      { on: '2024-12-31' },
    ]);
  });

  it('has the hour the words give, and no other', async () => {
    // The tellings come one way round and then the other: each is answered where it stands. The second names no hour.
    answer = (user) => {
      const three = { rules: [{ on: '2027-01-20' }], time: '15:00' };
      const nine = { rules: [{ on: '2027-01-21' }], time: '09:00' };
      return user.indexOf('1월 20일') < user.indexOf('1월 21일') ? said(three, nine) : said(nine, three);
    };
    const both = await readWhen(source, [telling('1월 20일 오후 3시'), telling('1월 21일')]);
    expect(both.map((r) => [r.due, r.time])).toEqual([
      [[{ on: '2027-01-20' }], '15:00'],
      [[{ on: '2027-01-21' }], null],
    ]);
  });
});

describe('the days a table gives', () => {
  const duty = (what: string, on: string): Duty => ({
    segment_id: 's1',
    who: null,
    what,
    when: on,
    due: [{ on }],
    deadline: false,
    head: '날짜',
    time: null,
    place: null,
    to: null,
    form: null,
  });
  it('are what is due by them where both readings say so', async () => {
    const duties = [duty('실적 보고서 제출', '2027-01-15'), duty('이사회', '2027-01-21')];
    // Asked twice, the second time the other way round: the report both times, the board only once.
    answer = (user) => ({ last: user.indexOf('1. 실적') >= 0 ? [1, 2] : [2] });
    const read = await withTimes(source, duties, () => '');
    expect(read.map((d) => d.deadline)).toEqual([true, false]);
    expect(read.every((d) => !('head' in d))).toBe(true);
    // The heading is put before the day: it may say what the name of the thing does not.
    expect(asked[0]).toContain('이사회 (날짜: 2027-01-21)');
  });

  it('are not asked about for a roster, nor for what a sentence gives', async () => {
    answer = () => ({ last: [1] });
    await withTimes(
      source,
      [
        { ...duty('야간 근무', '2027-01-15'), turn: true },
        { ...duty('보고', '2027-01-15'), head: undefined },
      ],
      () => '',
    );
    expect(asked).toEqual([]);
  });

  it('are due by them too where the words of a cell have to be read first', async () => {
    answer = (user) => (user.includes('기한: ') ? { last: [1] } : said({ rules: [{ on: '2027-01-08' }], by: false }));
    const [read] = await withTimes(
      source,
      [{ ...duty('교육장 예약', '1월 8일 금요일'), due: [], head: '기한' }],
      () => '',
    );
    expect(read).toMatchObject({ due: [{ on: '2027-01-08' }], deadline: true });
  });
});
