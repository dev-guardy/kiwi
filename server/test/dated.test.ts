/** Values of one thing at different times that a line gives side by side (compile/write/dated.ts). */
import { describe, expect, it } from 'vitest';
import { valuesOfDates } from '../src/compile/write/dated.ts';

const spring = { text: '회원 비율(%) 53.47 최저 이용료 164,800원', issued: '2026-02-23' };
const summer = { text: '회원 비율(%) 53.0 최저 이용료 173,800원', issued: '2026-07-29' };

describe('values of different dates given side by side', () => {
  it('are found as alternatives and as the ends of a range, each with the date of its source', () => {
    expect(valuesOfDates('회원 비율은 53.0% 또는 53.47%이다.', [spring, summer])).toEqual([
      { value: '53.0', issued: '2026-07-29' },
      { value: '53.47', issued: '2026-02-23' },
    ]);
    expect(valuesOfDates('회원 비율은 53.0~53.47%이다.', [spring, summer])).toHaveLength(2);
    expect(valuesOfDates('최저 이용료는 164,800원(또는 173,800원)이다.', [spring, summer])).toHaveLength(2);
    expect(valuesOfDates('Members were 53.0% or 53.47%.', [spring, summer])).toHaveLength(2);
  });

  it('are not those one source gives together, nor those of sources of one date', () => {
    const both = { text: '세로 2.5cm 또는 1.5cm', issued: '2026-02-23' };
    expect(valuesOfDates('세로는 2.5cm 또는 1.5cm이다.', [both, summer])).toEqual([]);
    expect(valuesOfDates('53.0% 또는 53.47%이다.', [spring, { ...summer, issued: spring.issued }])).toEqual([]);
    expect(valuesOfDates('2026년 7월 53.0%, 2월 53.47%였다.', [spring, summer])).toEqual([]);
  });
});
