import { describe, expect, it } from 'vitest';
import {
  comesRound,
  type Due,
  falls,
  isOver,
  lastDay,
  oftenOf,
  onceFrom,
  RuleReply,
  ruleOf,
  weekly,
} from '../src/people/due.ts';

const days = (due: Due[], from: string, to: string) =>
  falls(due, from, to).map((f) => [f.from, f.on, f.only].filter(Boolean).join(' '));
const rule = (r: object) => ruleOf(RuleReply.parse(r));

describe('the days something falls on', () => {
  it('counts what comes round in a month', () => {
    expect(days([{ months: [1, 4, 7, 10], day: 10 }], '2027-01-01', '2027-12-31')).toEqual([
      '2027-01-10',
      '2027-04-10',
      '2027-07-10',
      '2027-10-10',
    ]);
    // The last day of a month, and a day that a short month has not.
    expect(days([{ months: [2], day: 'end' }], '2027-01-01', '2028-12-31')).toEqual(['2027-02-28', '2028-02-29']);
    expect(days([{ months: [2], day: 30 }], '2027-01-01', '2027-12-31')).toEqual(['2027-02-28']);
  });

  it('counts weekdays of the weeks of a month', () => {
    expect(days([{ months: [1, 2], week: 3, weekday: 3 }], '2027-01-01', '2027-03-01')).toEqual([
      '2027-01-20',
      '2027-02-17',
    ]);
    expect(days([{ months: [1], week: 'last', weekday: 5 }], '2027-01-01', '2027-12-31')).toEqual(['2027-01-29']);
    // A fifth Monday, in the months that have one.
    expect(days([{ months: [2, 3], week: 5, weekday: 1 }], '2027-01-01', '2027-12-31')).toEqual(['2027-03-29']);
  });

  it('counts working days of a month, Monday to Friday', () => {
    // 31 January 2027 is a Sunday, and 1 May a Saturday.
    expect(days([{ months: [1, 3], workday: 'last' }], '2027-01-01', '2027-12-31')).toEqual([
      '2027-01-29',
      '2027-03-31',
    ]);
    expect(days([{ months: [5], workday: 5 }], '2027-01-01', '2027-12-31')).toEqual(['2027-05-07']);
    expect(rule({ months: [3], workday: 'last', day: 31 })).toEqual({ months: [3], workday: 'last' });
  });

  it('takes a week for the month that has its Thursday', () => {
    expect(days([{ months: [4], week: 1 }], '2027-01-01', '2027-12-31')).toEqual(['2027-03-29 2027-04-04 week']);
    expect(days([{ months: [3], week: 1, weekday: 5, from: { weekday: 1 } }], '2027-01-01', '2027-12-31')).toEqual([
      '2027-03-01 2027-03-05',
    ]);
  });

  it('begins a stretch over the turn of the year in the year before', () => {
    const due: Due[] = [{ months: [1], day: 10, from: { month: 12, day: 20 } }];
    expect(days(due, '2027-01-01', '2027-12-31')).toEqual(['2026-12-20 2027-01-10', '2027-12-20 2028-01-10']);
  });

  it('counts on from the day it is counted from', () => {
    // Within 45 days of the end of each quarter.
    const due: Due[] = [{ months: [3, 6, 9, 12], day: 'end', plus: 45 }];
    expect(days(due, '2027-01-01', '2027-12-31')).toEqual(['2027-02-14', '2027-05-15', '2027-08-14', '2027-11-14']);
  });

  it('keeps apart what is known by its month from what is on its last day', () => {
    expect(days([{ months: [3] }], '2027-01-01', '2027-12-31')).toEqual(['2027-03-01 2027-03-31 month']);
    expect(days([{ from: '2027-03-01', on: '2027-03-31' }], '2027-01-01', '2027-12-31')).toEqual([
      '2027-03-01 2027-03-31 month',
    ]);
    expect(days([{ on: '2027-03-31' }], '2027-01-01', '2027-12-31')).toEqual(['2027-03-31']);
  });

  it('has what goes on from before the first day, and nothing that comes round every week', () => {
    expect(days([{ from: '2026-12-28', on: '2027-01-08' }], '2027-01-04', '2027-01-31')).toEqual([
      '2026-12-28 2027-01-08',
    ]);
    expect(days([{ weekdays: [1, 3] }], '2027-01-01', '2027-12-31')).toEqual([]);
    expect(weekly([{ weekdays: [3, 1] }, { weekdays: [3] }])).toEqual([1, 3]);
  });

  it('gives a day told of no year the first year to come', () => {
    expect(onceFrom([{ months: [1], day: 7 }], '2026-12-15')).toEqual([{ on: '2027-01-07' }]);
    expect(onceFrom([{ months: [1], day: 7, year: 2030 }], '2026-12-15')).toEqual([
      { months: [1], day: 7, year: 2030 },
    ]);
  });

  it('counts the years from a day, the day itself ending the last of them', () => {
    const third = (since: string, months: number[], day: number | 'end'): Due[] => [
      { months, day, apart: { years: 3, since } },
    ];
    const over = (due: Due[]) => days(due, '2024-01-01', '2033-12-31');
    expect(over(third('2027-01-01', [12], 31))).toEqual(['2029-12-31', '2032-12-31']);
    expect(over(third('2024-07-01', [6], 'end'))).toEqual(['2027-06-30', '2030-06-30', '2033-06-30']);
    expect(over(third('2026-12-01', [12], 1))).toEqual(['2029-12-01', '2032-12-01']);
    expect(over(third('2027-01-01', [9], 'end'))).toEqual(['2029-09-30', '2032-09-30']);
  });

  it('puts what is only known to be done so often on no day', () => {
    const due: Due[] = [{ every: 'year' }];
    expect(days(due, '2027-01-01', '2027-12-31')).toEqual([]);
    expect(oftenOf(due)).toEqual({ every: 'year' });
    expect(oftenOf([{ weekdays: [1] }])).toBeNull();
    expect(oftenOf([])).toBeNull();
    expect(comesRound(due)).toBe(true);
    expect(isOver(due, '2030-01-01')).toBe(false);
  });

  it('knows what is over', () => {
    expect(isOver([{ on: '2027-01-03' }], '2027-01-04')).toBe(true);
    expect(isOver([{ on: '2027-01-04' }], '2027-01-04')).toBe(false);
    expect(isOver([{ months: [1], day: 3, year: 2027 }], '2027-01-04')).toBe(true);
    expect(isOver([{ months: [1], day: 3 }], '2027-01-04')).toBe(false);
    // Of what names no day nothing is known.
    expect(isOver([], '2027-01-04')).toBe(false);
    expect(comesRound([{ months: [1], day: 3 }])).toBe(true);
    expect(comesRound([{ months: [1], day: 3, year: 2027 }])).toBe(false);
    expect(lastDay([{ on: '2027-01-03' }, { on: '2027-02-01' }, { months: [3] }])).toBe('2027-02-01');
  });
});

describe('a rule as a model writes it', () => {
  it('is taken where a day can be counted from it', () => {
    expect(rule({ on: '2027-03-02', weekday: 2 })).toEqual({ on: '2027-03-02' });
    expect(rule({ on: '2027-02' })).toEqual({ from: '2027-02-01', on: '2027-02-28', only: 'month' });
    expect(rule({ from: '2027-01-04', to: '2027-01-15' })).toEqual({ from: '2027-01-04', on: '2027-01-15' });
    expect(rule({ months: [12, 3, 3], day: '10' })).toEqual({ months: [3, 12], day: 10 });
    expect(rule({ months: [1], week: 'last', weekday: 4 })).toEqual({ months: [1], week: 'last', weekday: 4 });
    expect(rule({ weekdays: [5, 1] })).toEqual({ weekdays: [1, 5] });
    expect(rule({ from: { month: 12, day: 20 }, to: { month: 1, day: 10 } })).toEqual({
      months: [1],
      day: 10,
      from: { month: 12, day: 20 },
    });
    expect(rule({ months: [3, 6, 9, 12], day: 'end', days_after: 45 })).toEqual({
      months: [3, 6, 9, 12],
      day: 'end',
      plus: 45,
    });
  });

  it('is how often and no day, where nobody says when', () => {
    expect(rule({ every: 'quarter' })).toEqual({ every: 'quarter' });
    expect(rule({ every: 'year', n: 3 })).toEqual({ every: 'year', n: 3 });
    expect(rule({ every: 'year', n: 3, since: '2027-01-01', months: [12], day: 31 })).toEqual({
      months: [12],
      day: 31,
      apart: { years: 3, since: '2027-01-01' },
    });
    // Counted from no day there is, it is only every so many years.
    expect(rule({ every: 'year', n: 3, since: '2027', months: [12], day: 31 })).toEqual({ every: 'year', n: 3 });
    // Every three months is every quarter.
    expect(rule({ every: 'month', n: 3 })).toEqual({ every: 'quarter' });
    // Some day of every month is a day of none.
    expect(rule({ months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] })).toEqual({ every: 'month' });
    expect(rule({ months: [3, 9] })).toEqual({ months: [3, 9] });
  });

  it('is nothing where its own parts disagree, or there is no such day', () => {
    // The second of March 2027 is a Tuesday.
    expect(rule({ on: '2027-03-02', weekday: 5 })).toBeNull();
    expect(rule({ on: '2027-02-30' })).toBeNull();
    expect(rule({ on: '2027-13' })).toBeNull();
    expect(rule({ from: '2027-01-15', to: '2027-01-04' })).toBeNull();
    expect(rule({ day: 10 })).toBeNull();
    expect(rule({ months: [1], from: { day: 3 } })).toBeNull();
    expect(rule({})).toBeNull();
  });
});
