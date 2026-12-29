import { TtlCache } from './ttl-cache.ts';

/**
 * Work done once for all who ask for it while it is under way or shortly after: what a model is asked, which costs a
 * second or two and money. A connected platform asks a search once as text for its model and once as data for its list of
 * sources, and three searches of one question at a time: each had the same query written anew, and they did not always
 * come out alike. What fails is not kept, and is asked again by whoever comes next.
 *
 * Different keys run side by side (KeptFresh, for passes over large tables, runs them one after another). When what is
 * kept depends on who is asking, the key must include the viewer's scope.
 */
export class Together<T> {
  private readonly kept: TtlCache<Promise<T>>;
  constructor(ms: number, max: number) {
    this.kept = new TtlCache(ms, max);
  }

  get(key: string, work: () => Promise<T>): Promise<T> {
    const under = this.kept.get(key);
    if (under) return under;
    const run = work();
    this.kept.set(key, run);
    run.catch(() => this.drop(key, run));
    return run;
  }

  /** Forgets this run, unless another has taken its place. */
  drop(key: string, run: Promise<T>): void {
    if (this.kept.get(key) === run) this.kept.delete(key);
  }

  clear(): void {
    this.kept.clear();
  }
}
