/** Articles of several sources under one heading (search/namesakes.ts). Every rule here is made up. No model and no database. */
import { describe, expect, it } from 'vitest';
import { namedBy, namesakesUp } from '../src/search/namesakes.ts';

describe('what a passage is headed by', () => {
  it('is its heading without the number', () => {
    expect(namedBy('제12조(대출 정지)')).toBe(namedBy('제7조의2(대출정지)'));
    expect(namedBy('Section 12. Leave of absence')).toBe(namedBy('4.1 Leave of Absence'));
    expect(namedBy('§ 9 Late fees')).toBe(namedBy('Late fees'));
  });
  it('is nothing where it is a number alone', () => {
    expect(namedBy('3.2')).toBeUndefined();
  });
});

describe('namesakes of the first passages', () => {
  type X = [source: string, label: string | undefined];
  const up = (list: X[], question: string) =>
    namesakesUp(list, question, { label: ([, l]) => l, source: ([s]) => s }).map(([s, l]) => `${s} ${l ?? '-'}`);
  const first: X[] = [
    ['port', 'Section 9. Crew records'],
    ['port', 'Section 12. Leave of absence'],
    ['page', undefined],
    ['port', 'Section 13. Return'],
    ['port', 'Section 14. Pay'],
    ['port', 'Section 15. Notice'],
  ];

  it('of other sources stand after the first, where the question names them', () => {
    const list: X[] = [...first, ['yard', 'Section 3. Tools'], ['office', '71. Leave of Absence']];
    expect(up(list, 'When may a harbour pilot take leave of absence?').slice(0, 5)).toEqual([
      'port Section 9. Crew records',
      'port Section 12. Leave of absence',
      'page -',
      'office 71. Leave of Absence',
      'port Section 13. Return',
    ]);
    // Nothing is lost.
    expect(up(list, 'When may a harbour pilot take leave of absence?')).toHaveLength(list.length);
  });

  it('are left where the question names something else, where their source has had its say, and past two', () => {
    const list: X[] = [...first, ['office', '71. Leave of Absence']];
    expect(up(list, 'Who keeps the crew records?')).toEqual(up(list, ''));
    const heard: X[] = [...first.slice(0, 5), ['office', '70. Dismissal'], ['office', '71. Leave of Absence']];
    expect(up(heard, 'leave of absence')).toEqual(up(heard, ''));
    const many: X[] = [...first, ...['a', 'b', 'c'].map((s): X => [s, '1. Leave of absence'])];
    expect(up(many, 'leave of absence').slice(3, 6)).toEqual([
      'a 1. Leave of absence',
      'b 1. Leave of absence',
      'port Section 13. Return',
    ]);
  });
});
