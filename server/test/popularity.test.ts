import { describe, expect, it } from 'vitest';
import { clickWeight, decayed, HALF_LIFE_DAYS, lift } from '../src/popularity.ts';
import { habitLift } from '../src/search/ranking.ts';

const DAY = 86_400_000;

describe('decayed counts', () => {
  const now = Date.UTC(2027, 2, 1);

  it('counts a reader now as one and a reader one half-life ago as a half', () => {
    expect(decayed(lift(now), now)).toBeCloseTo(1, 10);
    expect(decayed(lift(now - HALF_LIFE_DAYS * DAY), now)).toBeCloseTo(0.5, 10);
    expect(decayed(lift(now - 2 * HALF_LIFE_DAYS * DAY), now)).toBeCloseTo(0.25, 10);
  });

  it('adds up without rewriting what was stored before', () => {
    // Ten readers a month ago, three today: the stored sum only ever grows.
    const stored = 10 * lift(now - 30 * DAY) + 3 * lift(now);
    expect(decayed(stored, now)).toBeCloseTo(10 * 0.5 ** (30 / HALF_LIFE_DAYS) + 3, 8);
  });

  it('orders stored weights as it orders recent use', () => {
    const lastMonth = 10 * lift(now - 60 * DAY);
    const thisWeek = 2 * lift(now - 2 * DAY);
    expect(thisWeek).toBeGreaterThan(lastMonth);
    expect(decayed(thisWeek, now)).toBeGreaterThan(decayed(lastMonth, now));
  });

  it('stays a finite number for decades', () => {
    expect(Number.isFinite(1e6 * lift(Date.UTC(2056, 0, 1)))).toBe(true);
  });
});

describe('a click by position', () => {
  it('counts more the further down the result was shown', () => {
    expect(clickWeight(1)).toBe(1);
    expect(clickWeight(3)).toBe(2);
    expect(clickWeight(5)).toBeGreaterThan(clickWeight(2));
  });

  it('is bounded, and takes nonsense as the first position', () => {
    expect(clickWeight(500)).toBe(clickWeight(10));
    expect(clickWeight(0)).toBe(1);
    expect(clickWeight(Number.NaN)).toBe(1);
  });
});

describe('what habits may add to a result', () => {
  it('adds nothing where nothing is known', () => {
    expect(habitLift(0, 0)).toBe(1);
  });

  it('is bounded however much a page is read or clicked', () => {
    expect(habitLift(1e9, 0)).toBeLessThanOrEqual(1.1);
    expect(habitLift(0, 1e9)).toBeLessThanOrEqual(1.3);
    expect(habitLift(1e9, 1e9)).toBeLessThanOrEqual(1.1 * 1.3);
  });

  it('weighs clicks for this query above reading in general', () => {
    expect(habitLift(0, 5)).toBeGreaterThan(habitLift(50, 0));
  });

  it('cannot carry a result past one that fused twice as well', () => {
    expect(1 * habitLift(1e9, 1e9)).toBeLessThan(2);
  });
});
