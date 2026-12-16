/**
 * The arithmetic of the comparison. Pure, and the same for the same seed.
 *
 * Every arm answers the same questions, so arms are compared question by question (paired): the
 * difference between two arms is the mean of the per-question differences, and its interval comes
 * from resampling questions, not answers. An interval that excludes zero is a difference this set of
 * questions can tell from chance; one that includes it is not, however the two means look.
 */

/** A small seeded generator (mulberry32 over a hash of the seed): the same seed gives the same draws on any machine. */
export function rng(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The items in an order the generator decides (Fisher–Yates). */
export function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

export const mean = (xs: readonly number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

export interface Estimate {
  n: number;
  mean: number;
  /** The 95% interval: the 2.5th and 97.5th percentiles of the mean over resamples. */
  low: number;
  high: number;
}

const RESAMPLES = 5000;

/** A mean with its 95% bootstrap interval. With no values, or one, the interval is the mean itself. */
export function estimate(xs: readonly number[], seed = 'kiwi'): Estimate {
  const m = mean(xs);
  if (xs.length < 2) return { n: xs.length, mean: m, low: m, high: m };
  const random = rng(seed);
  const means = new Float64Array(RESAMPLES);
  for (let r = 0; r < RESAMPLES; r++) {
    let sum = 0;
    for (let i = 0; i < xs.length; i++) sum += xs[Math.floor(random() * xs.length)]!;
    means[r] = sum / xs.length;
  }
  means.sort();
  return {
    n: xs.length,
    mean: m,
    low: means[Math.floor(RESAMPLES * 0.025)]!,
    high: means[Math.min(RESAMPLES - 1, Math.floor(RESAMPLES * 0.975))]!,
  };
}

export interface Difference extends Estimate {
  /** Questions where the first did better, where the second did, and where they did the same. */
  wins: number;
  losses: number;
  ties: number;
  /** Whether the interval leaves zero out: a difference these questions can tell from chance. */
  clear: boolean;
}

/** `a` minus `b`, question by question. The two lists are the same questions in the same order. */
export function difference(a: readonly number[], b: readonly number[], seed = 'kiwi'): Difference {
  if (a.length !== b.length) throw new Error(`paired values differ in number: ${a.length} and ${b.length}`);
  const d = a.map((x, i) => x - b[i]!);
  const e = estimate(d, seed);
  return {
    ...e,
    wins: d.filter((x) => x > 0).length,
    losses: d.filter((x) => x < 0).length,
    ties: d.filter((x) => x === 0).length,
    clear: e.low > 0 || e.high < 0,
  };
}
