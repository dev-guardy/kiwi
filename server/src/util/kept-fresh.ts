/**
 * Answers that cost a real query to work out and are asked for by many at once: figures on
 * the front page, say.
 *
 * - An answer is good for `freshMs`, or for `worth` times what it took to work out where that is shorter: a small
 *   wiki's figures cost a few milliseconds, and are read as they stand; a large one's are kept.
 * - When it is older, whoever asks is given the old one at once and a new one is worked out
 *   behind them; only someone asking for the first time, or after `staleMs` (shortened alike) without
 *   anyone asking, waits.
 * - One key is never worked out twice at the same time: everyone waiting for it waits for
 *   the same run.
 * - Different keys are worked out one after another, not side by side. Each is a pass over a
 *   large table; twenty of them started together by twenty readers after a restart would
 *   take the memory and the processors that everything else needs.
 *
 * When what is kept depends on who is asking, the key must include the viewer's permission
 * scope, and `clear()` must be called when who may read what changes.
 */
export class KeptFresh<T> {
  private readonly kept = new Map<string, { at: number; took: number; value: T }>();
  private readonly running = new Map<string, Promise<T>>();
  private last: Promise<unknown> = Promise.resolve();
  /** Counted up by `clear()`, so that a run begun before it does not put its answer back. */
  private era = 0;

  constructor(
    private readonly freshMs: number,
    private readonly staleMs: number,
    private readonly max: number,
    private readonly worth?: number,
  ) {}

  async get(key: string, work: () => Promise<T>): Promise<T> {
    const hit = this.kept.get(key);
    const age = hit ? Date.now() - hit.at : Infinity;
    const share = hit ? this.shareFor(hit.took) : 0;
    if (hit && age < this.freshMs * share) return hit.value;
    const run = this.running.get(key) ?? this.start(key, work);
    if (hit && age < this.staleMs * share) {
      // The asker has an answer; a failed run is tried again by whoever asks next.
      run.catch(() => {});
      return hit.value;
    }
    return run;
  }

  /** How much of the two times an answer that took this long is kept for: all of them, or what it was worth. */
  private shareFor(took: number): number {
    return this.worth === undefined ? 1 : Math.min(1, (took * this.worth) / this.freshMs);
  }

  private start(key: string, work: () => Promise<T>): Promise<T> {
    const era = this.era;
    let began = 0;
    const begin = () => {
      began = performance.now();
      return work();
    };
    const run = this.last.then(begin).then((value) => {
      if (era === this.era) {
        if (!this.kept.has(key) && this.kept.size >= this.max)
          this.kept.delete(this.kept.keys().next().value as string);
        this.kept.set(key, { at: Date.now(), took: performance.now() - began, value });
      }
      return value;
    });
    const settled = run.then(
      () => {},
      () => {},
    );
    this.last = settled;
    this.running.set(key, run);
    void settled.then(() => {
      if (this.running.get(key) === run) this.running.delete(key);
    });
    return run;
  }

  /** Forget everything kept. Runs under way finish for those waiting on them and are not kept. */
  clear(): void {
    this.era++;
    this.kept.clear();
    this.running.clear();
  }
}
