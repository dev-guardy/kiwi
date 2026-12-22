import { afterEach, describe, expect, it, vi } from 'vitest';
import { TtlCache } from '../src/util/ttl-cache.ts';

describe('TtlCache', () => {
  afterEach(() => vi.useRealTimers());

  it('gives back what was kept until it is too old', () => {
    vi.useFakeTimers();
    const cache = new TtlCache<number>(1000, 10);
    cache.set('a', 1);
    vi.advanceTimersByTime(999);
    expect(cache.get('a')).toBe(1);
    vi.advanceTimersByTime(2);
    expect(cache.get('a')).toBeUndefined();
  });

  it('makes room by dropping the entry kept longest', () => {
    const cache = new TtlCache<number>(60_000, 2);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('c', 3);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('b')).toBe(2);
    expect(cache.get('c')).toBe(3);
  });

  it('replaces a key it already holds without dropping another', () => {
    const cache = new TtlCache<number>(60_000, 2);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('a', 3);
    expect(cache.get('a')).toBe(3);
    expect(cache.get('b')).toBe(2);
  });

  it('lets go of what has expired although nobody asks for it again', () => {
    vi.useFakeTimers();
    const cache = new TtlCache<number>(1000, 100);
    for (let i = 0; i < 50; i++) cache.set(`old ${i}`, i);
    vi.advanceTimersByTime(1500);
    cache.set('new', 1);
    expect((cache as unknown as { map: Map<string, unknown> }).map.size).toBe(1);
  });

  it('keeps an entry set again for as long as a new one', () => {
    const cache = new TtlCache<number>(60_000, 2);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('a', 3);
    cache.set('c', 4);
    expect([cache.get('a'), cache.get('b'), cache.get('c')]).toEqual([3, undefined, 4]);
  });
});
