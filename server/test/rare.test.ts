import { describe, expect, it } from 'vitest';
import { holds, inOtherLetters, rarestOf, wordsOf } from '../src/search/rare.ts';

describe('the name a query leaves in other letters', () => {
  it('is a word in Latin letters in a Korean question, and the other way round', () => {
    expect(inOtherLetters(wordsOf('GRX 2025 2028 순이익 값'))).toEqual(['GRX']);
    expect(inOtherLetters(wordsOf('What does 가온로보틱스 make'))).toEqual(['가온로보틱스']);
    expect(inOtherLetters(wordsOf('가온로보틱스 순이익'))).toEqual([]);
    expect(inOtherLetters(wordsOf('annual leave policy'))).toEqual([]);
  });

  it('is no number, with its unit or without', () => {
    expect(wordsOf('28조 2028년 12% 3 순이익, (GRX)')).toEqual(['순이익', 'GRX']);
  });

  it('is the one the fewest passages write, where any does', () => {
    expect(rarestOf(['EPS', 'GRX', 'ZZZ'], [122, 35, 0])).toBe('GRX');
    expect(rarestOf(['ZZZ'], [0])).toBeUndefined();
    expect(rarestOf([], [])).toBeUndefined();
  });

  it('is written in a text however it is spaced or cased', () => {
    expect(holds('GRX Tech', ['Coverage of Grx\nTech begins'])).toBe(true);
    expect(holds('GRX', [undefined, 'another firm'])).toBe(false);
  });
});
