/**
 * Which of several grades stands above which, as lists of people show it (people/).
 *
 * A unit's people are written from the top down. Each pair in a list is a match the first of them won, and the strengths
 * are those that make all the matches most likely (Bradley–Terry; the iteration is Hunter's, "MM algorithms for
 * generalized Bradley-Terry models", 2004). Of two grades the one is above the other as likely as its share of both their
 * strengths, so that lists in no order say nothing rather than something wrong. Pure.
 */
type Won = ReadonlyMap<string, ReadonlyMap<string, number>>;

const ROUNDS = 300;
const STILL = 1e-4;
/** Each wins and loses this much of a match with an average one: nobody is unbeaten for want of matches. */
const DRAWN = 0.1;

export function matches(): { won: Won; over: (a: string, b: string, much: number) => void } {
  const won = new Map<string, Map<string, number>>();
  const over = (a: string, b: string, much: number) => {
    if (a === b) return;
    const by = won.get(a) ?? new Map<string, number>();
    won.set(a, by.set(b, (by.get(b) ?? 0) + much));
  };
  return { won, over };
}
/** One list from the top down. A long one says no more of a pair than a short one: each of its people is worth one match in all. */
export function inOrder(list: readonly string[], over: (a: string, b: string, much: number) => void): void {
  list.forEach((a, i) => {
    for (const b of list.slice(i + 1)) over(a, b, 1 / (list.length - 1));
  });
}

export function strengths(names: readonly string[], won: Won): Map<string, number> {
  const of = (a: string, b: string) => won.get(a)?.get(b) ?? 0;
  const rivals = new Map(names.map((a) => [a, names.filter((b) => a !== b && of(a, b) + of(b, a) > 0)]));
  let strength = new Map(names.map((g) => [g, 1]));
  for (let i = 0; i < ROUNDS; i++) {
    const next = new Map<string, number>();
    let moved = 0;
    for (const a of names) {
      const mine = strength.get(a)!;
      let [wins, met] = [DRAWN, (2 * DRAWN) / (mine + 1)];
      for (const b of rivals.get(a)!) {
        wins += of(a, b);
        met += (of(a, b) + of(b, a)) / (mine + strength.get(b)!);
      }
      next.set(a, wins / met);
      moved = Math.max(moved, Math.abs(wins / met / mine - 1));
    }
    strength = next;
    if (moved < STILL) break;
  }
  return strength;
}
/** The highest first. */
export function strongest(names: readonly string[], won: Won): string[] {
  const strength = strengths(names, won);
  return [...names].sort((a, b) => strength.get(b)! - strength.get(a)!);
}
