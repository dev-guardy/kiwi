/**
 * Long reckoning in small steps, so that a server of one thread answers everybody else between them.
 *
 * To put together the directory of a few thousand people is a second of nothing but reckoning, and for that second no page
 * opens and no search ends. Work of that kind is written as a generator that yields wherever it could stop. A server runs
 * it in turns with whatever else there is to do; where nobody waits, it is run in one go.
 */
export type Steps<T> = Generator<undefined, T, undefined>;

/** Others are let in after this long. */
const TURN_MS = 10;

export async function inTurns<T>(steps: Steps<T>, turnMs = TURN_MS): Promise<T> {
  for (;;) {
    const until = performance.now() + turnMs;
    do {
      const step = steps.next();
      if (step.done) return step.value;
    } while (performance.now() < until);
    await new Promise(setImmediate);
  }
}

export function atOnce<T>(steps: Steps<T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}
