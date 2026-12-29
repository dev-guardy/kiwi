/** The dates, telephone numbers, sums and measures of a text in one form each (search/values.ts), and loan words in one spelling. */
import { describe, expect, it } from 'vitest';
import { LOANWORDS } from '../src/search/loanwords.ts';
import { isValue, statesAsked, valueClauses, valuesIn } from '../src/search/values.ts';

describe('the values a text states', () => {
  it('are one date however it is written', () => {
    for (const t of [
      '2026. 1. 9.',
      '2026.1.9',
      '2026년 1월 9일에 문을 연다',
      '2026-01-09',
      '2026/1/9',
      '20260109',
      "'26. 1. 9.(금)",
      '26년 1월 9일',
      '26.01.09',
      'January 9, 2026',
      'on the 9th of January, 2026',
      '9 Jan 2026',
      '1/9/2026',
    ])
      expect(valuesIn(t), t).toContain('2026-01-09');
  });

  it('are a month, or a day with no year, where that is all that is said', () => {
    expect(valuesIn('2026년 1월')).toEqual(['2026-01']);
    expect(valuesIn('January 2026')).toEqual(['2026-01']);
    expect(valuesIn('매년 1월 9일')).toEqual(['--01-09']);
    // Whoever asks for the month finds the days of it.
    expect(valuesIn('2026. 1. 9.')).toContain('2026-01');
  });

  it('are no date where the numbers are of something else', () => {
    for (const t of ['제2024-015호', '제2.3.4절', '2016-2018', '2026. 13. 40.', '1234.5', '제3,000호'])
      expect(valuesIn(t), t).toEqual([]);
  });

  it('are one telephone number with its hyphens and without', () => {
    for (const t of ['02-748-5935', '(02) 748-5935', '027485935', '+82 2 748 5935'])
      expect(valuesIn(t), t).toEqual(expect.arrayContaining(['tel:027485935', 'tel:7485935']));
    expect(valuesIn('748-5935')).toEqual(['tel:7485935']);
    expect(valuesIn('1588-1234')).toEqual(['tel:15881234']);
  });

  it('are one sum in any unit', () => {
    for (const t of ['3,000,000원', '300만원', '300만 원', '3백만 원', '3 million won', '₩3,000,000'])
      expect(valuesIn(t), t).toContain('n:3000000');
    expect(valuesIn('3조 4,100억원')).toEqual(['n:3410000000000']);
    expect(valuesIn('4.2조')).toEqual(valuesIn('42,000억 원'));
  });

  it('are one measure, share and time by any of its names', () => {
    for (const t of ['10,000ft', '10,000 피트', '1만 피트']) expect(valuesIn(t), t).toContain('10000ft');
    for (const t of ['500㎡', '500m²', '500제곱미터']) expect(valuesIn(t), t).toEqual(['500m2']);
    for (const t of ['3.5%', '3.50 %', '3.5퍼센트', '3.5프로']) expect(valuesIn(t), t).toEqual(['3.5%']);
    for (const t of ['오후 6시', '18시', '18:00', '6:00 pm']) expect(valuesIn(t), t).toEqual(['18:00']);
    expect(valuesIn('8시간 근무, 프로젝트 3프로젝트')).toEqual([]);
  });
});

describe('the values a query asks for', () => {
  const asked = (q: string) => valueClauses(q).map((c) => Object.values(c.term as object)[0].value);

  it('are the date itself, not its month, where a day is said', () => {
    expect(asked('2026년 1월 9일 회의')).toEqual(['2026-01-09']);
    expect(asked('2026년 1월 회의')).toEqual(['2026-01']);
    expect(asked('회의에서 정한 것')).toEqual([]);
  });

  it('are found in a text that writes them another way', () => {
    const states = statesAsked('2026년 1월 9일');
    expect(states?.('자료: 별빛도서관, 2026. 1. 9.')).toBe(true);
    expect(states?.('2026. 1. 10.')).toBe(false);
    expect(statesAsked('도서관 여는 시간')).toBeUndefined();
  });

  it('are the whole of a query that says nothing else', () => {
    for (const q of ['2026년 1월 9일', '2026-01-09', '02-748-5935', '027485935', '7485935'])
      expect(isValue(q), q).toBe(true);
    for (const q of ['2026년 1월 9일 회의', '제12조', '2026', '도서관', '3,000,000원'])
      expect(isValue(q), q).toBe(false);
  });
});

describe('loan words', () => {
  const read = new Map(LOANWORDS);

  it('are each read one way, once', () => {
    expect(new Set(LOANWORDS.map(([as]) => as)).size).toBe(LOANWORDS.length);
    for (const [as, readAs] of LOANWORDS) if (as !== readAs) expect(read.get(readAs) ?? readAs, as).toBe(readAs);
  });

  it('leave a word as it is read, once it is read', () => {
    const longest = [...read.keys()].sort((a, b) => b.length - a.length);
    const spelled = (t: string) => t.replace(new RegExp(longest.join('|'), 'g'), (w) => read.get(w)!);
    for (const readAs of read.values()) expect(spelled(readAs)).toBe(readAs);
    expect(spelled('메타데이타 컨텐츠산업 워크샵')).toBe('메타데이터 콘텐츠산업 워크숍');
    expect(spelled('가까스로 하기 쉽게 문화일보')).toBe('가까스로 하기 쉽게 문화일보');
  });
});
