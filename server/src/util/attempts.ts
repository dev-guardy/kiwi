/**
 * How many times each key (an address; an address and a login) tried something in its current
 * window, to refuse it past a limit.
 *
 * A key is forgotten once its window has passed. Keys are held in the order their windows began
 * (a new window is inserted anew), so the ones that have passed are always at the front and are
 * dropped as new ones arrive, without a pass over the rest. Past `max` keys the oldest go first:
 * nobody can make the table grow without end by varying what they send.
 */
export class Attempts {
  private readonly tries = new Map<string, { n: number; at: number }>();

  constructor(
    private readonly windowMs: number,
    private readonly max: number,
  ) {}

  /** Attempts counted for this key in its current window. */
  count(key: string, now = Date.now()): number {
    const a = this.tries.get(key);
    return a && now - a.at < this.windowMs ? a.n : 0;
  }

  /** Count one more attempt; returns the count with it. */
  add(key: string, now = Date.now()): number {
    const a = this.tries.get(key);
    if (a && now - a.at < this.windowMs) return ++a.n;
    this.tries.delete(key);
    this.prune(now);
    this.tries.set(key, { n: 1, at: now });
    return 1;
  }

  forget(key: string): void {
    this.tries.delete(key);
  }

  get size(): number {
    return this.tries.size;
  }

  private prune(now: number): void {
    for (const [key, a] of this.tries) {
      if (now - a.at < this.windowMs && this.tries.size < this.max) break;
      this.tries.delete(key);
    }
  }
}
