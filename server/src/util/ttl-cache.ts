/**
 * A small cache for answers that may be a little old. An entry is dropped once it is older
 * than `ttlMs`, and the oldest entry makes room when `max` are held. When what is cached
 * depends on who is asking, the key must include the viewer's permission scope.
 */
export class TtlCache<T> {
  private readonly map = new Map<string, { at: number; value: T }>();
  constructor(
    private readonly ttlMs: number,
    private readonly max: number,
  ) {}

  get(key: string): T | undefined {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (Date.now() - e.at > this.ttlMs) {
      this.map.delete(key);
      return undefined;
    }
    return e.value;
  }

  set(key: string, value: T): void {
    const now = Date.now();
    // Kept in the order they were set, the oldest first: what has expired is at the front, and is let go here, whether
    // or not anyone asks for it again.
    this.map.delete(key);
    for (const [k, e] of this.map) {
      if (now - e.at <= this.ttlMs && this.map.size < this.max) break;
      this.map.delete(k);
    }
    this.map.set(key, { at: now, value });
  }

  delete(key: string): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }
}
