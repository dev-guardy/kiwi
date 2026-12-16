/**
 * A model server that does not answer is not asked again for a while.
 *
 * The search waits for the embedding server and the cross-encoder under a deadline, and goes on
 * without them when they are late: a slow server costs quality, not availability. But while a
 * server is down, every search waited out the whole deadline before going on (a second and a half
 * for each, measured when a tunnel to the model server was lost). After two failures in a row the
 * server is left alone; the first call after that finds out whether it is back, and one more
 * failure is then enough to leave it alone again.
 *
 * How long it is left alone grows with how long it has been failing: two seconds at first, twice
 * as long each time it is found still down, up to half a minute. A server that was only busy for a
 * moment is back in the search two seconds later. Left alone for half a minute from the start, two
 * late answers in a row (a bad moment on a shared GPU) cost every search of the next half minute its
 * ranking: in a measured run of five hundred questions, two such moments left one search in sixteen
 * in an order nobody had judged.
 *
 * A call that was asked before the server was last left alone says nothing new by failing: it was
 * already on its way when the others failed. By answering in time it says the server is there, and
 * the rest is over.
 */
export class Breaker {
  private failures = 0;
  private until = 0;
  /** How often the server has been left alone: a call knows which time it was asked in. */
  private rests = 0;
  private rest: number;
  /** A rest is over and nothing has answered since: the next failure sends the server back to rest. */
  private finding = false;

  constructor(
    private readonly after = 2,
    private readonly longestMs = 30_000,
    private readonly firstMs = 2_000,
  ) {
    this.rest = Math.min(firstMs, longestMs);
  }

  /** Whether the server is being left alone just now. */
  resting(now = Date.now()): boolean {
    return now < this.until;
  }

  /** What `call` comes to within `ms`; nothing when it fails, is late, or the server is being left alone. */
  async ask<T>(call: () => Promise<T>, ms: number): Promise<T | undefined> {
    if (this.resting()) return undefined;
    const asked = this.rests;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<undefined>((done) => (timer = setTimeout(() => done(undefined), ms)));
    try {
      const answer = await Promise.race([call().catch(() => undefined), late]);
      if (answer === undefined) this.failed(asked);
      else this.answered();
      return answer;
    } finally {
      clearTimeout(timer);
    }
  }

  private answered(): void {
    this.failures = 0;
    this.finding = false;
    this.rest = Math.min(this.firstMs, this.longestMs);
    // An answer in time, even to a call asked before the rest began, says the server is there.
    this.until = 0;
  }

  private failed(asked: number, now = Date.now()): void {
    if (asked !== this.rests) return;
    if (!this.finding && ++this.failures < this.after) return;
    this.failures = 0;
    this.finding = true;
    this.rests++;
    this.until = now + this.rest;
    this.rest = Math.min(this.rest * 2, this.longestMs);
  }
}
