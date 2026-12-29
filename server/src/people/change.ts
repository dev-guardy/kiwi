/**
 * How somebody's unit and grade change with time (people/).
 *
 * What may change is as good as sure between two lists of one month and says little over ten years: how much two lists
 * differ at one time, one of them being behind, and how many change in a year (after Li, Dong, Maurino and Srivastava,
 * "Linking Temporal Records", 2011).
 * Both are counted in what the sources show of people known to be one. Pure.
 */
export interface Change {
  /** The same at one time. */
  same: number;
  /** Of those, how many change in a year, as the rate of a decay. */
  yearly: number;
}
/** How many pairs what is taken for granted counts for, before any are seen. */
export const GUESS_WEIGHS = 12;
export const GUESS_UNIT: Change = { same: 0.94, yearly: 0.2 };
export const GUESS_RANK: Change = { same: 0.96, yearly: 0.15 };
/** Up to here two lists are of one time. */
export const ONE_TIME_YEARS = 0.25;
/** How likely it is the same so many years on. */
export const stays = ({ same, yearly }: Change, years: number): number => same * Math.exp(-yearly * years);
/** How far apart two sources are, in years, where both say of when they are. */
export const yearsApart = (a: number | null, b: number | null): number | null =>
  a === null || b === null ? null : Math.abs(a - b) / 12;

/** Of a pair of lists' entries of one person: how far apart, whether it was still the same, and how much it counts. */
export interface Seen {
  years: number | null;
  same: boolean;
  n: number;
}
/** The share and the rate that make what was seen most likely. */
export function changeOf(guess: Change, seen: readonly Seen[]): Change {
  let [n, held] = [GUESS_WEIGHS, GUESS_WEIGHS * guess.same];
  // By the month: as many as there are pairs to be told by.
  const by = new Map<number, { years: number; same: number; not: number }>();
  const put = (years: number, same: number, not: number) => {
    const had = by.get(Math.round(years * 12)) ?? { years, same: 0, not: 0 };
    had.same += same;
    had.not += not;
    by.set(Math.round(years * 12), had);
  };
  for (const x of seen)
    if (x.years === null) continue;
    else if (x.years > ONE_TIME_YEARS) put(x.years, x.same ? x.n : 0, x.same ? 0 : x.n);
    else {
      n += x.n;
      if (x.same) held += x.n;
    }
  const same = Math.min(MOST_SURE, held / n);
  put(1, GUESS_WEIGHS * Math.exp(-guess.yearly), GUESS_WEIGHS * (1 - Math.exp(-guess.yearly)));
  // How much likelier a higher rate makes it falls as the rate grows: where it is nought, by halves.
  const slope = (yearly: number) =>
    [...by.values()].reduce((sum, x) => {
      const p = stays({ same, yearly }, x.years);
      return sum - x.same * x.years + (x.not * x.years * p) / (1 - p);
    }, 0);
  let [low, high] = [0, RATE_MOST];
  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2;
    if (slope(mid) > 0) low = mid;
    else high = mid;
  }
  return { same, yearly: (low + high) / 2 };
}
const MOST_SURE = 0.99;
const RATE_MOST = 5;
