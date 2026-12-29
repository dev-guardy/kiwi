import { describe, expect, it } from 'vitest';
import { changeOf, GUESS_RANK, GUESS_UNIT, stays, yearsApart } from '../src/people/change.ts';
import { inOrder, matches, strengths } from '../src/people/strength.ts';

const pairs = (years: number | null, same: number, not: number) => [
  { years, same: true, n: same },
  { years, same: false, n: not },
];

describe('how what is told of somebody changes with time', () => {
  it('is learned from pairs of one time and of times apart', () => {
    // Two lists of one month differ for one in fifty; of a hundred, ten a year have moved.
    const seen = [...pairs(0.1, 490, 10), ...pairs(1, 900, 100), ...pairs(3, 730, 270)];
    const made = changeOf(GUESS_UNIT, seen);
    expect(made.same).toBeGreaterThan(0.96);
    expect(made.yearly).toBeGreaterThan(0.06);
    expect(made.yearly).toBeLessThan(0.12);
    expect(stays(made, 5)).toBeLessThan(stays(made, 1));
  });

  it('keeps to what is usual while little is seen, and says nothing of lists without a date', () => {
    expect(changeOf(GUESS_RANK, []).yearly).toBeCloseTo(GUESS_RANK.yearly, 1);
    expect(changeOf(GUESS_RANK, pairs(null, 0, 500))).toEqual(changeOf(GUESS_RANK, []));
    expect(yearsApart(null, 24_312)).toBe(null);
  });
});

describe('which grade is above which', () => {
  const above = (lists: string[][]) => {
    const { won, over } = matches();
    for (const l of lists) inOrder(l, over);
    const s = strengths(['Manager', 'Senior', 'Junior'], won);
    return s.get('Manager')! / (s.get('Manager')! + s.get('Junior')!);
  };
  it('is told by lists written from the top down, and by those in no order not at all', () => {
    expect(above(Array.from({ length: 5 }, () => ['Manager', 'Senior', 'Junior', 'Junior']))).toBeGreaterThan(0.9);
    expect(
      above([
        ['Manager', 'Junior'],
        ['Junior', 'Manager'],
        ['Senior', 'Manager'],
        ['Manager', 'Senior'],
      ]),
    ).toBeCloseTo(0.5, 1);
  });
});
