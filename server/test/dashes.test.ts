import { describe, expect, it } from 'vitest';
import { withoutDashes, withParticles } from '../src/util/dashes.ts';

describe('the dashes of a language model', () => {
  it('sets words apart by commas, or by brackets where they have commas of their own', () => {
    expect(withoutDashes('A judge — who may have no training — decides.')).toBe(
      'A judge, who may have no training, decides.',
    );
    expect(withoutDashes('Every field — climate, health, finance — is touched.')).toBe(
      'Every field (climate, health, finance) is touched.',
    );
  });

  it('goes on by a comma or a colon', () => {
    expect(withoutDashes('A judge decides — not the agency.')).toBe('A judge decides, not the agency.');
    expect(withoutDashes('These are not optional — they are built in.')).toBe(
      'These are not optional: they are built in.',
    );
    expect(withoutDashes('The Rule Is Gone — What That Means')).toBe('The Rule Is Gone: What That Means');
    expect(withoutDashes('Thursday at 10:00 — What the Log Says')).toBe('Thursday at 10:00: What the Log Says');
    expect(withoutDashes('One thing: it is late — nobody came.')).toBe('One thing: it is late; nobody came.');
  });

  it('keeps a Korean particle to the words before it', () => {
    expect(withoutDashes('세 곳의 창고—동쪽, 서쪽, 남쪽—은 모두 월요일에 쉰다.')).toBe(
      '세 곳의 창고(동쪽, 서쪽, 남쪽)은 모두 월요일에 쉰다.',
    );
    expect(withoutDashes('당번 — 두 사람 — 가 연다. 당번—두 사람—이 연다.')).toBe(
      '당번(두 사람)가 연다. 당번(두 사람)이 연다.',
    );
    expect(withoutDashes('창고 — 동쪽, 서쪽 — 이 둘은 쉰다.')).toBe('창고(동쪽, 서쪽) 이 둘은 쉰다.');
    expect(withParticles("**'함께 쓰는 창고'** 에서 **열쇠** 를 받는다.")).toBe(
      "**'함께 쓰는 창고'**에서 **열쇠**를 받는다.",
    );
    for (const same of [
      '**창고** 이 둘은 쉰다.',
      '**The store** is shut.',
      '- **열쇠** 가방에 있다.',
      '**창고**에 있다.',
    ])
      expect(withParticles(same)).toBe(same);
  });

  it('weighs one sentence at a time, and leaves what is quoted, a table and a range alone', () => {
    expect(withoutDashes('It moved — again. The rest stood — nobody asked.')).toBe(
      'It moved: again. The rest stood: nobody asked.',
    );
    for (const same of [
      'It "has stood — for years — unread" [@seg_a1].',
      '> The words — as printed',
      '| a — b | c |',
      '2019–2024',
      'See [[Pumps — a short history]].',
      '펌프를 바꾼다.',
    ])
      expect(withoutDashes(same)).toBe(same);
  });
});
