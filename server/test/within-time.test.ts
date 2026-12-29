/** What is waited for and for how long (util/within-time.ts), and that what came too late is told from what came to nothing. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { comesInTime, withinTime } from '../src/util/within-time.ts';

const later = <T>(ms: number, value: T) => new Promise<T>((ok) => setTimeout(() => ok(value), ms));
const never = new Promise<never>(() => {});
const ms = { coming: 100, there: 1000 };

describe('what is waited for', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const settled = async <T>(p: Promise<T>) => {
    await vi.runAllTimersAsync();
    return p;
  };

  it('is given, or nothing when its time is up', async () => {
    expect(await settled(withinTime(later(50, 'a'), 100))).toBe('a');
    expect(await settled(withinTime(later(150, 'a'), 100))).toBeUndefined();
  });

  it('is waited for longer once it is known to be coming', async () => {
    expect(await settled(comesInTime(later(700, 'list'), later(60, undefined), ms))).toEqual({ found: 'list' });
    expect(await settled(comesInTime(later(700, 'list'), never, ms))).toEqual({ late: true });
    expect(await settled(comesInTime(later(1500, 'list'), later(60, undefined), ms))).toEqual({ late: true });
  });

  it('is not late when there was nothing to come', async () => {
    expect(await settled(comesInTime(later(50, undefined), never, ms))).toEqual({});
    expect(await settled(comesInTime(later(500, undefined), later(60, undefined), ms))).toEqual({});
  });
});
