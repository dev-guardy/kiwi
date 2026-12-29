/** An article of one rule among several of a file, named under that rule's own heading (web/src/item-names.ts, withinRule). */
import { describe, expect, it } from 'vitest';
import { withinRule } from '../../web/src/item-names.ts';

describe('the name of an article within its rule', () => {
  it('is said without the rule', () => {
    expect(withinRule('시설 이용 규정 제3조(연장)')).toBe('제3조(연장)');
    expect(withinRule('시설 이용 규정 제3조의2(연장)')).toBe('제3조의2(연장)');
    expect(withinRule('시설 이용 규정 [별표 1] 연체료')).toBe('[별표 1] 연체료');
    expect(withinRule('시설 이용 규정 부칙 1')).toBe('부칙 1');
  });
  it('is itself where no rule is said', () => {
    for (const name of ['제3조(연장)', '[별표 1] 연체료', '매출액', '도서관법 제3조에 따른 대출', '3. 결론'])
      expect(withinRule(name)).toBe(name);
  });
});
