import { describe, expect, it } from 'vitest';
import { dayNamed, monthsNamed, periodIn } from '../src/people/period.ts';

/** A Monday. */
const TODAY = '2027-01-04';
const stems = (w: string) => [w.replace(/(?:부터|까지|에|의)$/, '')];
const asked = (q: string, today = TODAY) => {
  const p = periodIn(q, today, stems);
  return p && `${p.from} ${p.to}`;
};

describe('the months a text names', () => {
  it('are those it has by their names, and none that is in another word', () => {
    const named = (s: string) => [...monthsNamed(s)].sort((a, b) => a - b);
    expect(named('매년 8월 말까지')).toEqual([8]);
    expect(named('매년 11월 첫째 주')).toEqual([11]);
    expect(named('3월과 9월의 둘째 주')).toEqual([3, 9]);
    expect(named('매월 10일까지')).toEqual([]);
    expect(named('6개월 이내')).toEqual([]);
    expect(named('by the end of August each year')).toEqual([8]);
    expect(named('30 Sep, 31 Dec')).toEqual([9, 12]);
    expect(named('Marketing may ask for it monthly')).toEqual([]);
  });
});

describe('the time a question asks of', () => {
  it('is what people call the days around today', () => {
    expect(asked('오늘 회의')).toBe('2027-01-04 2027-01-04');
    expect(asked('내일 뭐 있어')).toBe('2027-01-05 2027-01-05');
    expect(asked('모레 일정')).toBe('2027-01-06 2027-01-06');
    expect(asked('다음 주 회의')).toBe('2027-01-11 2027-01-17');
    expect(asked('다음 주 화요일')).toBe('2027-01-12 2027-01-12');
    expect(asked('이번 달 마감')).toBe('2027-01-01 2027-01-31');
    expect(asked('what is due next week')).toBe('2027-01-11 2027-01-17');
    expect(asked('deadlines tomorrow')).toBe('2027-01-05 2027-01-05');
  });

  it('takes a month without a year for the one to come', () => {
    expect(asked('3월에 뭐 있어')).toBe('2027-03-01 2027-03-31');
    expect(asked('3월 마감', '2027-05-10')).toBe('2028-03-01 2028-03-31');
    expect(asked('board meeting in March')).toBe('2027-03-01 2027-03-31');
    expect(asked('2026년 12월 회의')).toBe('2026-12-01 2026-12-31');
  });

  it('reads a day in the ways it is written', () => {
    expect(asked('1월 20일 회의')).toBe('2027-01-20 2027-01-20');
    expect(asked('who is in on 20 January')).toBe('2027-01-20 2027-01-20');
    expect(asked('who is in on January 20')).toBe('2027-01-20 2027-01-20');
  });

  it('puts several words for a time together', () => {
    expect(asked('내년 상반기 행사')).toBe('2028-01-01 2028-06-30');
    expect(asked('내년 3월 회의')).toBe('2028-03-01 2028-03-31');
    expect(asked('1월 5일부터 1월 10일까지 일정')).toBe('2027-01-05 2027-01-10');
    expect(asked('2월 초 회의')).toBe('2027-02-01 2027-02-10');
    expect(asked('2월 말 마감')).toBe('2027-02-21 2027-02-28');
    expect(asked('2분기 마감')).toBe('2027-04-01 2027-06-30');
  });

  it('says which words said it, and nothing where none does', () => {
    expect(periodIn('다음 주 품질 회의', TODAY, stems)?.words).toEqual(['다음', '주']);
    expect(asked('이사회 언제야')).toBeNull();
    expect(asked('품질 회의')).toBeNull();
  });

  it('names a day with its weekday', () => {
    expect(dayNamed('2027-03-02')).toBe('2027-03-02(화)');
  });
});
