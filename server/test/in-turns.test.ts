/** Long reckoning lets others in between its steps (util/in-turns.ts), and comes to what it would in one go. */
import { describe, expect, it } from 'vitest';
import { atOnce, inTurns, type Steps } from '../src/util/in-turns.ts';

const STEP_MS = 2;
function* added(n: number): Steps<number> {
  let sum = 0;
  for (let i = 1; i <= n; i++) {
    const until = performance.now() + STEP_MS;
    while (performance.now() < until);
    sum += i;
    yield;
  }
  return sum;
}

describe('long reckoning', () => {
  it('comes to the same in turns as in one go', async () => {
    expect(atOnce(added(5))).toBe(15);
    expect(await inTurns(added(5))).toBe(15);
  });

  it('lets others in between its steps', async () => {
    let others = 0;
    let done = false;
    const other = () => {
      others++;
      if (!done) setImmediate(other);
    };
    setImmediate(other);
    await inTurns(added(20), STEP_MS * 2);
    done = true;
    expect(others).toBeGreaterThan(3);
  });

  it('fails as it would in one go', async () => {
    function* broken(): Steps<number> {
      yield;
      throw new Error('no such unit');
    }
    await expect(inTurns(broken())).rejects.toThrow('no such unit');
  });
});
