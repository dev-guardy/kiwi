import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeptFresh } from '../src/util/kept-fresh.ts';

/** A piece of work that finishes when told to, and counts how often it was begun. */
function work<T>() {
  const pending: Array<(value: T) => void> = [];
  const fn = vi.fn(() => new Promise<T>((resolve) => pending.push(resolve)));
  return { fn, finish: (value: T) => pending.shift()!(value), waiting: () => pending.length };
}
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('answers kept fresh', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }));
  afterEach(() => void vi.useRealTimers());

  it('works an answer out once for everyone asking at the same time', async () => {
    const kept = new KeptFresh<number>(60_000, 600_000, 10);
    const w = work<number>();
    const asked = [kept.get('a', w.fn), kept.get('a', w.fn), kept.get('a', w.fn)];
    await turn();
    expect(w.fn).toHaveBeenCalledTimes(1);
    w.finish(7);
    expect(await Promise.all(asked)).toEqual([7, 7, 7]);
    // Still fresh: nothing is worked out again.
    expect(await kept.get('a', w.fn)).toBe(7);
    expect(w.fn).toHaveBeenCalledTimes(1);
  });

  it('gives the old answer at once while a new one is worked out', async () => {
    const kept = new KeptFresh<number>(60_000, 600_000, 10);
    const w = work<number>();
    const first = kept.get('a', w.fn);
    await turn();
    w.finish(1);
    await first;
    vi.advanceTimersByTime(61_000);
    expect(await kept.get('a', w.fn)).toBe(1);
    expect(await kept.get('a', w.fn)).toBe(1);
    await turn();
    expect(w.fn).toHaveBeenCalledTimes(2);
    w.finish(2);
    await turn();
    expect(await kept.get('a', w.fn)).toBe(2);
  });

  it('waits for a new answer once the old one is too old to show', async () => {
    const kept = new KeptFresh<number>(60_000, 600_000, 10);
    const w = work<number>();
    const first = kept.get('a', w.fn);
    await turn();
    w.finish(1);
    await first;
    vi.advanceTimersByTime(601_000);
    const later = kept.get('a', w.fn);
    await turn();
    w.finish(2);
    expect(await later).toBe(2);
  });

  it('works different keys out one after another', async () => {
    const kept = new KeptFresh<string>(60_000, 600_000, 10);
    const w = work<string>();
    const a = kept.get('a', w.fn);
    const b = kept.get('b', w.fn);
    await turn();
    expect(w.fn).toHaveBeenCalledTimes(1);
    w.finish('for a');
    expect(await a).toBe('for a');
    await turn();
    expect(w.fn).toHaveBeenCalledTimes(2);
    w.finish('for b');
    expect(await b).toBe('for b');
  });

  it('carries on after a failure, and tells whoever was waiting', async () => {
    const kept = new KeptFresh<number>(60_000, 600_000, 10);
    await expect(kept.get('a', () => Promise.reject(new Error('no database')))).rejects.toThrow('no database');
    expect(await kept.get('a', () => Promise.resolve(3))).toBe(3);
    expect(await kept.get('b', () => Promise.resolve(4))).toBe(4);
  });

  it('does not keep an answer worked out before everything was forgotten', async () => {
    const kept = new KeptFresh<number>(60_000, 600_000, 10);
    const w = work<number>();
    const before = kept.get('a', w.fn);
    await turn();
    kept.clear();
    w.finish(1);
    expect(await before).toBe(1);
    const after = kept.get('a', w.fn);
    await turn();
    expect(w.fn).toHaveBeenCalledTimes(2);
    w.finish(2);
    expect(await after).toBe(2);
  });

  it('makes room by dropping the answer kept longest', async () => {
    const kept = new KeptFresh<string>(60_000, 600_000, 2);
    const made = vi.fn((key: string) => Promise.resolve(key));
    for (const key of ['a', 'b', 'c']) await kept.get(key, () => made(key));
    await kept.get('a', () => made('a'));
    expect(made).toHaveBeenCalledTimes(4);
    await kept.get('c', () => made('c'));
    expect(made).toHaveBeenCalledTimes(4);
  });

  it('keeps an answer for as long as working it out was worth', async () => {
    // A hundred times what it took: a quick answer is soon asked for again, a slow one is kept as long as it may be.
    const clock = vi.spyOn(performance, 'now');
    const kept = new KeptFresh<string>(60_000, 600_000, 10, 100);
    const taking = (ms: number, value: string) =>
      vi.fn(async () => {
        clock.mockReturnValue(base + ms);
        return value;
      });
    const base = 1000;
    clock.mockReturnValue(base);
    const quick = taking(5, 'nothing yet');
    await kept.get('small', quick);
    await turn();
    vi.advanceTimersByTime(400);
    await kept.get('small', quick);
    expect(quick).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(6_000);
    clock.mockReturnValue(base);
    expect(await kept.get('small', taking(5, 'a page'))).toBe('a page');
    clock.mockReturnValue(base);
    const slow = taking(700, 'many');
    await kept.get('large', slow);
    await turn();
    vi.advanceTimersByTime(59_000);
    await kept.get('large', slow);
    expect(slow).toHaveBeenCalledTimes(1);
    clock.mockRestore();
  });
});
