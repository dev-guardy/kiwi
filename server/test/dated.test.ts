/** When what a page says was so (compile/write/dated.ts): values of different times side by side, and what was said years ago. */
import { describe, expect, it } from 'vitest';
import {
  leadUndated,
  opensWithYear,
  valuesOfDates,
  withoutYearBefore,
  yearsUnsaid,
} from '../src/compile/write/dated.ts';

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

describe('a line that rests on what was said years ago', () => {
  const saidIn = (line: string) => (line.includes('[@reply]') ? '2018' : undefined);
  const at = (...lines: string[]) => [...yearsUnsaid(lines, saidIn)];

  it('is found where its section has not said when, once for a section', () => {
    expect(
      at('## Leave', 'Ten days may be given.[@reply]', 'The head decides.[@reply]', '## Pay', 'It is paid.[@reply]'),
    ).toEqual([
      [1, { year: '2018', words: 'Ten days may be' }],
      [4, { year: '2018', words: 'It is paid.' }],
    ]);
  });

  it('is not one whose section has said it, one that rests on something later as well, or a row or an item', () => {
    expect(at('## Leave', 'A reply of 2018 allowed ten days.[@reply]', 'The head decides.[@reply]')).toEqual([]);
    expect(at('Ten days may be given.[@rule]')).toEqual([]);
    expect(at('| Leave | ten days [@reply] |')).toEqual([]);
    expect(at('Leave is given for:', '- ten days of service [@reply]', '1. a good deed [@reply]')).toEqual([]);
  });

  it('is looked for in a lead after the sentence that says what the thing is', () => {
    expect(leadUndated('Leave is time off.[@reply] Ten days may be given.[@reply]', saidIn)).toEqual({
      year: '2018',
      words: 'Ten days may be',
    });
    expect(leadUndated('Leave is time off.[@reply]', saidIn)).toBeUndefined();
    expect(leadUndated('Leave is time off.[@rule] In 2018 it was ten days.[@reply]', saidIn)).toBeUndefined();
  });

  it('is not what a lead opens with', () => {
    expect(opensWithYear('According to a reply of 2018, leave is time off.[@reply]', 'Leave', saidIn)).toBe(
      'According to a reply of 2018',
    );
    expect(opensWithYear('2018년 답변에 따르면 휴가는 쉬는 날이다.[@reply] 열흘이다.[@rule]', 'Leave', saidIn)).toMatch(
      /^2018년 답변에 따르면/,
    );
    expect(
      opensWithYear('Leave is time off.[@reply] In 2018 it was ten days.[@reply]', 'Leave', saidIn),
    ).toBeUndefined();
    // A check that put one before what the lead says the thing is has that taken off again, and its other changes kept.
    expect(
      withoutYearBefore(
        '2018년 답변에 따르면, 휴가는 쉬는 날이다.[@reply] 2018년 답변은 열흘로 보았다.[@reply]',
        '휴가는 쉬는 날이다.[@reply] 열흘이다.[@reply]',
        saidIn,
      ),
    ).toBe('휴가는 쉬는 날이다.[@reply] 2018년 답변은 열흘로 보았다.[@reply]');
    expect(
      withoutYearBefore(
        'According to a reply of 2018, leave is paid time off.[@reply]',
        'Leave is time off.[@reply]',
        saidIn,
      ),
    ).toBe('Leave is paid time off.[@reply]');
    expect(opensWithYear('In a reply of 2018 leave is time off. It is paid.[@reply]', 'Leave', saidIn)).toBe(
      'In a reply of 2018 leave is time off',
    );
    expect(opensWithYear('Leave was first given in 2018.[@reply]', 'Leave', saidIn)).toBeUndefined();
    // Of a rule in force the year is part of what it is.
    expect(opensWithYear('In 2018 the rule was made.[@rule]', 'Leave', saidIn)).toBeUndefined();
  });
});
