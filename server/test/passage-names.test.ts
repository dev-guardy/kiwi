/**
 * How a passage is named to a reader (web/src/item-names.ts): a numbered sub-item with the item it stands in,
 * shortened where a word ends, and every other heading by itself.
 */
import { describe, expect, it } from 'vitest';
import { withinItem } from '../../web/src/item-names.ts';

describe('a passage named for a reader', () => {
  it('says which item a numbered sub-item stands in', () => {
    expect(withinItem('3. 결론', ['제2장 인사', '14. 가람시 공무원의 연가가 휴직 기간에 포함되는지 여부'])).toBe(
      '14. 가람시 공무원의 연가가 휴직 기간에… › 3. 결론',
    );
    expect(withinItem('1. 문제의 제기', ['14. 연가 사용 범위'])).toBe('14. 연가 사용 범위 › 1. 문제의 제기');
  });

  it('names a heading under a chapter or a titled section by itself', () => {
    expect(withinItem('14. 가람시 공무원의 연가', ['제2장 인사'])).toBe('14. 가람시 공무원의 연가');
    expect(withinItem('제3조(점검)', ['제2장 점검'])).toBe('제3조(점검)');
    expect(withinItem('3. 결론', [])).toBe('3. 결론');
  });
});
