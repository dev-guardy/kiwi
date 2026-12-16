/**
 * A block longer than one page carries, divided before it is written (compile/plan.ts): the parts a model
 * gives are made sound, and a block no model divides is divided by length.
 */
import { describe, expect, it } from 'vitest';
import { byLength, clipped, soundParts } from '../src/compile/plan.ts';

const ordinals = [10, 11, 12, 13, 14, 15];
const part = (title: string, segments: number[], summary = '') => ({ title, summary, segments });
const shape = (parts: ReturnType<typeof soundParts>) => parts?.map((p) => [p.title, [...p.segs].sort((a, b) => a - b)]);

describe('the parts a model divides a block into', () => {
  it('takes them as given when every passage is in one part', () => {
    expect(
      shape(soundParts([part('신청 요건', [1, 2, 3]), part('심사와 통지', [4, 5, 6])], ordinals, '특별휴가')),
    ).toEqual([
      ['신청 요건', [10, 11, 12]],
      ['심사와 통지', [13, 14, 15]],
    ]);
  });

  it('gives a passage named twice to the first part that names it, and one named by none to the part of the passage before it', () => {
    expect(shape(soundParts([part('A', [1, 2, 3]), part('B', [3, 5, 6])], ordinals, 'X'))).toEqual([
      ['A', [10, 11, 12, 13]],
      ['B', [14, 15]],
    ]);
    // The first passages named by none go with the passage after them.
    expect(shape(soundParts([part('A', [3, 4]), part('B', [5, 6])], ordinals, 'X'))).toEqual([
      ['A', [10, 11, 12, 13]],
      ['B', [14, 15]],
    ]);
  });

  it('ignores numbers that are no passage of the block, and drops parts left empty', () => {
    expect(
      shape(soundParts([part('A', [1, 2, 3, 99]), part('empty', [0, 7]), part('B', [4, 5, 6])], ordinals, 'X')),
    ).toEqual([
      ['A', [10, 11, 12]],
      ['B', [13, 14, 15]],
    ]);
  });

  it("joins parts under one title, and a part under the block's own title to the first", () => {
    expect(shape(soundParts([part('A', [1, 2]), part('B', [3, 4]), part(' a ', [5, 6])], ordinals, 'X'))).toEqual([
      ['A', [10, 11, 14, 15]],
      ['B', [12, 13]],
    ]);
    expect(shape(soundParts([part('A', [1, 2, 3]), part('B', [4]), part('X', [5, 6])], ordinals, 'X'))).toEqual([
      ['A', [10, 11, 12, 14, 15]],
      ['B', [13]],
    ]);
  });

  it('is nothing when fewer than two parts are left, so that the block is divided by length', () => {
    expect(soundParts([part('A', [1, 2, 3, 4, 5, 6])], ordinals, 'X')).toBeUndefined();
    expect(soundParts([part('A', [40, 41])], ordinals, 'X')).toBeUndefined();
    expect(soundParts([], ordinals, 'X')).toBeUndefined();
  });
});

describe('a block divided by length', () => {
  it('cuts runs of about the budget, numbered', () => {
    const tokens = (o: number) => (o === 12 ? 3000 : 1000);
    expect(byLength('해외증시 전망', '', ordinals, tokens, 4000).map((p) => [p.title, [...p.segs]])).toEqual([
      ['해외증시 전망 (1)', [10, 11]],
      ['해외증시 전망 (2)', [12, 13]],
      ['해외증시 전망 (3)', [14, 15]],
    ]);
  });

  it('keeps the title of a block that fits', () => {
    expect(byLength('짧은 덩어리', 's', [1, 2], () => 100, 4000).map((p) => p.title)).toEqual(['짧은 덩어리']);
  });
});

describe("a block's title the planner made too long", () => {
  it('is cut at the last word within its last fifth, without a trailing comma or colon', () => {
    const headline =
      '“We Sell More F-150s to NASCAR Fans” – Ford Insider Reveals Insane Statistics About the Brand’s Most Loyal Customers, Dealers and the Racing Teams Behind Them';
    const cut = clipped(headline, 120);
    expect(cut.length).toBeLessThanOrEqual(120);
    expect(headline.startsWith(cut)).toBe(true);
    expect(cut).toMatch(/\S$/);
    expect(/[,;:]$/.test(cut)).toBe(false);
    // Cut at a word: what follows in the headline starts a new word.
    expect(headline[cut.length]).toMatch(/[\s,]/);
  });

  it('keeps a title that fits as it is, spaces evened out', () => {
    expect(clipped('  특별휴가의   종류와 기간 ', 120)).toBe('특별휴가의 종류와 기간');
  });

  it('cuts a title with no word boundary near the end where it must', () => {
    expect(clipped('가'.repeat(200), 120)).toBe('가'.repeat(120));
  });
});
