import { beforeEach, describe, expect, it, vi } from 'vitest';
import { heardOf, knownOf, partsOfName } from './helpers/people.ts';

/** What the cross-encoder makes of a question against each text: nothing where there is none. */
let judged: ((question: string, text: string) => number) | undefined;
vi.mock('../src/search/query.ts', () => ({
  judge: async (q: string, texts: string[]) => judged && texts.map((x) => judged!(q, x)),
}));
/** The things nearest in meaning, by their names, and words that mean much the same as one of a list. */
let near: string[] = [];
vi.mock('../src/people/meaning.ts', () => ({
  alike: async (words: string[]) => words.map((w) => w === '스케쥴'),
  nearestOf: async (_k: unknown, _n: string, texts: () => Array<{ of: { view: { what: string } } }>) =>
    texts()
      .map((x) => x.of)
      .filter((x) => near.includes(x.view.what)),
}));
vi.mock('../src/people/parts.ts', async (own) => ({
  ...(await own<object>()),
  hear: async (q: string) => heardOf(q),
  partsOf: async (names: Iterable<string>) => new Map([...names].map((n) => [n, partsOfName(n)])),
}));

const { calendarOf } = await import('../src/people/calendar.ts');
const { askedWhen, calendarAsked, datesBegun, datesComing, datesNamed, toldByDate } = await import(
  '../src/people/ask-when.ts'
);

/** Today in it is Monday, 4 January 2027. */
const wiki = () =>
  knownOf({
    people: {
      title: '가온상사 직원 연락처',
      seats: [
        { units: ['가온상사', '경영지원본부', '총무팀'], person: '김하늘', post: '팀장' },
        { units: ['가온상사', '경영지원본부', '인사팀'], person: '박서준', post: '팀장' },
        { units: ['가온상사', '영업본부', '해외영업팀'], person: '이도윤', post: '팀장' },
      ],
    },
    plan: {
      title: '2027년 주요 일정',
      duties: [
        {
          what: '이사회',
          who: '총무팀',
          when: '매 분기 셋째 주 목요일',
          due: [{ months: [1, 4, 7, 10], week: 3, weekday: 4 }],
          time: '14:00',
          place: '대회의실',
        },
        {
          what: '출장비 정산',
          who: '총무팀',
          when: '매월 10일까지',
          due: [{ months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], day: 10 }],
          deadline: true,
        },
        {
          what: '신입사원 교육',
          who: '인사팀',
          when: '2. 1. ~ 2. 5.',
          due: [{ from: '2027-02-01', on: '2027-02-05' }],
        },
        {
          what: '해외 거래처 방문',
          who: '해외영업팀장',
          when: '2월 중',
          due: [{ from: '2027-02-01', on: '2027-02-28', only: 'month' }],
        },
        { what: '주간 회의', who: '총무팀', when: '매주 월요일', due: [{ weekdays: [1] }], time: '09:00' },
      ],
    },
    notice: {
      title: '신입사원 교육 안내',
      duties: [
        {
          what: '2027년 신입사원 교육',
          who: '인사팀',
          when: '2월 1일부터 5일까지',
          due: [{ from: '2027-02-01', on: '2027-02-05' }],
          place: '연수원',
        },
      ],
    },
    hidden: {
      title: '임원 간담회 계획',
      shown: false,
      duties: [{ what: '임원 간담회', who: '인사팀', when: '1월 8일', due: [{ on: '2027-01-08' }] }],
    },
    roster: {
      title: '1월 야간 근무표',
      duties: ['김하늘', '박서준', '김하늘'].map((who, i) => ({
        what: '야간 근무',
        who,
        when: `1. ${5 + i}.`,
        due: [{ on: `2027-01-0${5 + i}` }],
        turn: true as const,
      })),
    },
  });
const names = (list: ReadonlyArray<{ what: string; on: string }>) => list.map((e) => `${e.on} ${e.what}`);
const year = { from: '2027-01-04', to: '2027-12-31' };

beforeEach(() => {
  judged = undefined;
  near = [];
});

describe('the calendar', () => {
  it('has each thing on its days, one told by two sources once with both', () => {
    const { entries, weekly } = calendarOf(wiki(), { from: '2027-02-01', to: '2027-02-28' });
    expect(names(entries)).toEqual([
      '2027-02-28 해외 거래처 방문',
      '2027-02-05 2027년 신입사원 교육',
      '2027-02-10 출장비 정산',
    ]);
    expect(entries[1]!.sources.map((s) => s.title).sort()).toEqual(['2027년 주요 일정', '신입사원 교육 안내']);
    expect(entries[1]).toMatchObject({ from: '2027-02-01', deadline: false, round: false });
    expect(entries[2]).toMatchObject({ deadline: true, round: true });
    expect(weekly).toMatchObject([{ what: '주간 회의', weekdays: [1], time: '09:00' }]);
  });

  const rounds = () =>
    knownOf({
      rules: {
        title: '시설 관리 지침',
        duties: [
          { what: '규정 검토', who: '총무팀', when: '3년마다', due: [{ every: 'year', n: 3 }] },
          { what: '소방 시설 점검', who: '총무팀', when: '분기별 1회', due: [{ every: 'quarter' }] },
          { what: '승강기 점검', who: '총무팀', when: '매월', due: [{ every: 'month' }] },
          {
            what: '노후 설비 교체',
            who: '총무팀',
            when: '4월부터 12월 말까지',
            due: [{ from: '2027-04-01', on: '2027-12-31' }],
            deadline: true,
          },
          { what: '창고 공사', who: '총무팀', when: '4월~9월', due: [{ from: '2027-04-01', on: '2027-09-30' }] },
        ],
      },
      other: {
        title: '소방 계획서',
        duties: [{ what: '소방시설 점검', who: '총무팀', when: '분기마다', due: [{ every: 'quarter' }] }],
      },
    });

  it('puts what is only known to be done so often beside the days, the most often first and each once', () => {
    const { entries, often, weekly } = calendarOf(rounds(), { from: '2027-02-01', to: '2027-02-28' });
    expect([entries, weekly]).toEqual([[], []]);
    expect(often.map((x) => [x.what, x.every])).toEqual([
      ['승강기 점검', { every: 'month' }],
      ['소방 시설 점검', { every: 'quarter' }],
      ['규정 검토', { every: 'year', n: 3 }],
    ]);
  });

  it('has a deadline months away on its day, and work that takes as long on all of its own', () => {
    expect(names(calendarOf(rounds(), { from: '2027-06-01', to: '2027-06-30' }).entries)).toEqual([
      '2027-09-30 창고 공사',
    ]);
    const { entries } = calendarOf(rounds(), { from: '2027-12-01', to: '2027-12-31' });
    expect(entries).toMatchObject([{ what: '노후 설비 교체', on: '2027-12-31' }]);
    expect(entries[0]!.from).toBeUndefined();
  });

  it('tells a question how often a thing is done where it is on no day', async () => {
    const told = await toldByDate(rounds(), '승강기 점검 언제야');
    expect(told?.text.split('\n')).toEqual([
      '날짜 없이 요일이나 주기로만 되풀이되는 일 1건:',
      '- 승강기 점검 | 매월 | 총무팀',
    ]);
    // Asked of a month, and of nothing by name, nobody can say that it is in it.
    expect(await toldByDate(rounds(), '2월 일정')).toBeNull();
  });

  it('says how much of the time asked for is over', async () => {
    const day = (what: string, when: string) => ({ what, when, due: [{ on: when }] });
    const k = knownOf({
      plan: {
        duties: [
          day('소방 훈련', '2027-01-03'),
          day('안전 회의', '2027-01-04'),
          day('재고 조사', '2027-01-20'),
          {
            what: '창고 정리',
            when: '2027-01',
            due: [{ from: '2027-01-01', on: '2027-01-31', only: 'month' as const }],
          },
        ],
      },
    });
    const head = async (q: string) => (await toldByDate(k, q))?.text.split('\n')[0];
    expect(await head('1월 일정')).toBe(
      '2027-01-01부터 2027-01-31까지 일정과 할 일 4건(오늘 2027-01-04 전에 지난 것 1건, 오늘부터 남은 것 2건, 날이 적혀 있지 않아 지났는지 알 수 없는 것 1건):',
    );
    // Of a time to come there is nothing to part.
    expect(await head('1월 20일 일정')).toBe('2027-01-20 일정과 할 일 2건:');
  });

  it('counts what is due on each day, apart from what is held, and by the month in a longer time', async () => {
    const due = (what: string, on: string) => ({ what, when: on, due: [{ on }], deadline: true });
    const k = knownOf({
      plan: {
        duties: [
          due('출장비 정산', '2027-02-10'),
          due('교육비 정산', '2027-02-10'),
          due('재고 보고', '2027-02-26'),
          { what: '이사회', when: '2월 18일', due: [{ on: '2027-02-18' }] },
          {
            what: '창고 정리',
            when: '2월 중',
            due: [{ from: '2027-02-01', on: '2027-02-28', only: 'month' as const }],
          },
          due('세금 신고', '2027-03-31'),
        ],
      },
    });
    const counted = async (q: string) => (await toldByDate(k, q))?.text.split('\n')[1];
    expect(await counted('2월 일정')).toBe(
      '세어 둔 수: 마감 3건(2027-02-10(수) 2건, 2027-02-26(금) 1건), 열리는 일 1건, 날이 적혀 있지 않은 것 1건',
    );
    expect(await counted('올해 일정')).toBe(
      '세어 둔 수: 마감 4건(2027-02 3건, 2027-03 1건), 열리는 일 1건, 날이 적혀 있지 않은 것 1건',
    );
    // Three are seen at a glance.
    expect(await counted('2월 마감')).toMatch(/^- /);
  });

  it('makes one entry of a roster for each day, with whose turn it is', () => {
    const { entries } = calendarOf(wiki(), { from: '2027-01-05', to: '2027-01-07' });
    expect(entries.map((e) => [e.on, e.turns?.map((x) => x.who)])).toEqual([
      ['2027-01-05', ['김하늘']],
      ['2027-01-06', ['박서준']],
      ['2027-01-07', ['김하늘']],
    ]);
    expect(entries[0]!.turns![0]!.to).toBe(`/people/${encodeURIComponent('김하늘')}`);
  });

  it('is that of a unit and all in it, and says which units part it', () => {
    const k = wiki();
    const all = calendarOf(k, year);
    expect(all.units.map((u) => u.name).sort()).toEqual(['경영지원본부', '영업본부']);
    const unit = k.resolved.units.find((u) => u.name === '영업본부')!;
    // Told of the head of its team.
    expect(names(calendarOf(k, { ...year, unit }).entries)).toEqual(['2027-02-28 해외 거래처 방문']);
  });

  it('names no source that is not shown', () => {
    const { entries } = calendarOf(wiki(), { from: '2027-01-08', to: '2027-01-08' });
    expect(entries).toMatchObject([{ what: '임원 간담회', sources: [] }]);
    expect(JSON.stringify(entries)).not.toContain('간담회 계획');
  });

  it('has what comes every month on its day in a month whose day is known', () => {
    const k = knownOf({
      minutes: {
        duties: [
          { what: '노사협의회 회의', who: '노사협의회', due: [{ on: '2027-01-21' }], time: '10:30' },
          { what: '노사협의회 회의', who: '노사협의회', when: '매월', due: [{ months: [1, 2] }] },
          { what: '비상등 점검', who: '총무팀', when: '매월', due: [{ months: [1] }] },
        ],
      },
    });
    const { entries } = calendarOf(k, { from: '2027-01-01', to: '2027-02-28' });
    expect(entries.map((e) => [e.what, e.on, e.only ?? null])).toEqual([
      ['비상등 점검', '2027-01-31', 'month'],
      ['노사협의회 회의', '2027-01-21', null],
      ['노사협의회 회의', '2027-02-28', 'month'],
    ]);
  });

  it('comes to the few things that are next, and nobody’s turns', () => {
    expect(names(datesComing(wiki()))).toEqual([
      '2027-01-08 임원 간담회',
      '2027-01-10 출장비 정산',
      '2027-01-21 이사회',
      '2027-02-05 2027년 신입사원 교육',
    ]);
  });
});

describe('what a question asks of the calendar', () => {
  const ahead = { from: '2027-01-04', to: '2028-01-04' };
  it('is the time it names, what it is about, and whether it is of what is due', async () => {
    const k = wiki();
    expect(await askedWhen(k, '2월에 마감', ahead)).toMatchObject({
      from: '2027-02-01',
      to: '2027-02-28',
      period: true,
      due: true,
      words: '',
      asks: true,
    });
    expect(await askedWhen(k, '이사회 언제야', ahead)).toMatchObject({
      period: false,
      due: false,
      words: '이사회',
      asks: true,
    });
    // A name alone asks nothing, and a word nobody wrote down is told by what it means.
    expect(await askedWhen(k, '이사회', ahead)).toMatchObject({ words: '이사회', asks: false });
    expect(await askedWhen(k, '스케쥴 알려줘', ahead)).toMatchObject({ words: '', asks: true });
  });

  it('is answered by the things that have its words, then by the titles of their sources', async () => {
    const k = wiki();
    const of = async (q: string) => names((await calendarAsked(k, await askedWhen(k, q, ahead))).entries);
    expect(await of('이사회 언제야')).toEqual([
      '2027-01-21 이사회',
      '2027-04-15 이사회',
      '2027-07-15 이사회',
      '2027-10-21 이사회',
    ]);
    expect(await of('야간 근무표')).toHaveLength(3);
    expect(await of('2월에 총무팀 일정')).toEqual(['2027-02-10 출장비 정산']);
  });

  it('is answered by what comes nearest in meaning, where the cross-encoder finds it to be about that', async () => {
    const k = wiki();
    near = ['신입사원 교육', '이사회'];
    judged = (_, text) => (text.startsWith('신입사원') ? 0.9 : 0.1);
    const { entries } = await calendarAsked(k, await askedWhen(k, '오리엔테이션 언제야', ahead));
    expect(names(entries)).toEqual(['2027-02-05 신입사원 교육']);
    judged = () => 0.1;
    expect((await calendarAsked(k, await askedWhen(k, '오리엔테이션 언제야', ahead))).entries).toEqual([]);
  });
});

describe('something asked for by its name', () => {
  const far = () =>
    knownOf({
      rules: {
        title: '시설 관리 지침',
        duties: [
          {
            what: '창고 안전 진단',
            who: '총무팀',
            when: '2026년 1월 1일 기준 매 3년째의 12월 31일까지',
            due: [{ months: [12], day: 31, apart: { years: 3, since: '2026-01-01' } }],
          },
          { what: '창고 재고 조사', who: '총무팀', when: '매년 6월 30일', due: [{ months: [6], day: 30 }] },
        ],
      },
    });
  const soon = { from: '2027-01-04', to: '2027-03-06' };
  const of = async (q: string, over: object) => {
    const k = far();
    const { entries, to } = await calendarAsked(k, await askedWhen(k, q, { ...soon, ...over }));
    return [names(entries), to];
  };

  it('is looked for farther on where it is on none of the days, as long as nobody said until when', async () => {
    expect(await of('재고 조사', { open: true })).toEqual([['2027-06-30 창고 재고 조사'], '2028-01-05']);
    expect(await of('안전 진단', { open: true })).toEqual([
      ['2028-12-31 창고 안전 진단', '2031-12-31 창고 안전 진단'],
      '2033-01-08',
    ]);
    expect(await of('안전 진단', {})).toEqual([[], soon.to]);
    expect(await of('3월 안전 진단', { open: true })).toEqual([[], '2027-03-31']);
  });

  it('is told by the next of its days, however far off', async () => {
    expect((await datesNamed(far(), '안전 진단 언제야'))?.entries.map((e) => e.on)).toEqual(['2028-12-31']);
    expect((await toldByDate(far(), '안전 진단 언제야'))?.text).toContain('2028-12-31');
  });
});

describe('a search about something with a day', () => {
  it('shows the next day of it, or all of the time it names', async () => {
    const k = wiki();
    expect(await datesNamed(k, '이사회 언제야')).toMatchObject({ total: 1, entries: [{ on: '2027-01-21' }] });
    expect(await datesNamed(k, '주간 회의 언제야')).toMatchObject({
      total: 1,
      entries: [{ on: '2027-01-04', time: '09:00', when: '매주 월요일', round: true }],
    });
    const february = await datesNamed(k, '2월 일정');
    // The weekly meeting with them, once.
    expect(february?.total).toBe(4);
  });

  it('shows what a name alone names, and nothing for a subject the calendar only touches on', async () => {
    const k = wiki();
    judged = (q, text) => (text.includes(q) ? 0.8 : 0.05);
    expect((await datesNamed(k, '이사회'))?.entries.map((e) => e.what)).toEqual(['이사회']);
    judged = () => 0.05;
    expect(await datesNamed(k, '출장비')).toBeNull();
    expect(await datesNamed(k, '취업 규칙')).toBeNull();
  });

  it('goes by the words where there is no cross-encoder', async () => {
    const k = wiki();
    expect((await datesNamed(k, '이사회'))?.entries.map((e) => e.what)).toEqual(['이사회']);
    expect(await datesNamed(k, '총무팀')).toBeNull();
  });

  it('completes the names of things as they are typed, those that begin so first', () => {
    const k = wiki();
    expect(datesBegun(k, '신입').map((d) => d.what)).toEqual(['2027년 신입사원 교육']);
    expect(datesBegun(k, '해외')).toEqual([expect.objectContaining({ what: '해외 거래처 방문', only: 'month' })]);
    // One letter is in too many, and nobody's turn is completed.
    // What comes round every week is told by its next day.
    expect(datesBegun(k, '주간')).toEqual([expect.objectContaining({ what: '주간 회의', on: '2027-01-04' })]);
    expect(datesBegun(k, '이')).toEqual([]);
    expect(datesBegun(k, '야간')).toEqual([]);
  });
});

describe('a question answered from the calendar without a model', () => {
  it('has each thing in the time asked for on a line, with the sources that say so', async () => {
    const told = await toldByDate(wiki(), '1월 마감 뭐 있어');
    expect(told?.text).toContain('2027-01-10(일)');
    expect(told?.text).toContain('출장비 정산');
    expect(told?.text).not.toContain('이사회');
    expect(told?.sources.map((s) => s.id)).toEqual(['plan']);
  });

  it('tells of what is in a source that is not shown, and names no source for it', async () => {
    const told = await toldByDate(wiki(), '임원 간담회 언제야');
    expect(told?.text).toContain('2027-01-08(금)');
    expect(told?.sources).toEqual([]);
  });

  it('is left to others where it asks nothing of days', async () => {
    expect(await toldByDate(wiki(), '출장비 정산')).toBeNull();
    expect(await toldByDate(wiki(), '취업 규칙 언제 바뀌었어')).toBeNull();
  });
});
