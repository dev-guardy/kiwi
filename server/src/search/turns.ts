/**
 * Taking turns: how passages from several searches, or of several sources, are given, so that no one of
 * them fills what an assistant reads before the others have been heard, and none is heard for what it holds
 * badly before the others are heard for what they hold well. Pure.
 */
import { bigrams, normName } from '../util/text.ts';

/**
 * Several lists taken in turn: the first of each, then the second of each, and so on, each item once
 * (by `key`), until `limit` are taken. What each search found best comes before what any found second.
 */
export function inTurn<T>(lists: T[][], key: (item: T) => string, limit: number): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  for (let i = 0; out.length < limit && lists.some((l) => i < l.length); i++) {
    for (const list of lists) {
      const item = list[i];
      if (item === undefined || seen.has(key(item))) continue;
      seen.add(key(item));
      out.push(item);
      if (out.length >= limit) break;
    }
  }
  return out;
}

/**
 * How far under the best an item may be judged and still take its turn among the strong ones, on the cross-encoder's
 * scale of 0 to 1: as a share of the best item of its own list (`own`), and of the best item of all the lists (`all`).
 */
export interface TurnFloor {
  own: number;
  all: number;
}

export const TURN_FLOOR: TurnFloor = { own: 0.25, all: 0.05 };

/**
 * Several lists taken in turn, as `inTurn`, the items each list holds well taking their turns before those it holds
 * badly: each list's first item, and every item judged at least `floor.own` of its own list's best and `floor.all`
 * of the best of all, are taken in turn first; the rest follow, in turn, after every one of those.
 *
 * A question that describes one thing by three facts is three searches, and one of them may find a single passage
 * worth reading. Taken strictly in turn, what it found second was given next: "individual being judged for their
 * actions in a legal case, where contrasting stories are presented in 'Fortune'" found the article on Sam
 * Bankman-Fried's trial (0.13) and then one on Donald Trump's (0.03), whose 681 tokens took the place of the passage
 * another search had found at 0.76 for the same answer. What the cross-encoder says of a list's passages is read
 * against that list's best, because it judges each search by its own words: the vague search above judged the
 * passage holding its fact 0.13, and a pointed one of the same question judged its own 0.98. An item nobody judged
 * keeps its turn, as it keeps its place in its list (search/ranking.ts, byRelevance), and lists nobody judged, or
 * judged on another scale, are taken in turn as they are. Pure.
 */
export function inTurnByStrength<T>(
  lists: T[][],
  key: (item: T) => string,
  limit: number,
  relevance: (item: T) => number | undefined,
  floor: TurnFloor = TURN_FLOOR,
): T[] {
  const bestOf = (list: T[]) => list.reduce((best, x) => Math.max(best, relevance(x) ?? -Infinity), -Infinity);
  const best = bestOf(lists.flat());
  if (!Number.isFinite(best) || best < 0 || best > 1) return inTurn(lists, key, limit);
  const parted = lists.map((list) => {
    const least = Math.max(floor.own * Math.max(0, bestOf(list)), floor.all * best);
    const strong = (x: T, i: number) => {
      const r = relevance(x);
      return i === 0 || r === undefined || r >= least;
    };
    return { strong: list.filter(strong), weak: list.filter((x, i) => !strong(x, i)) };
  });
  const head = inTurn(
    parted.map((p) => p.strong),
    key,
    limit,
  );
  const taken = new Set(head.map(key));
  const tail = inTurn(
    parted.map((p) => p.weak.filter((x) => !taken.has(key(x)))),
    key,
    limit - head.length,
  );
  return [...head, ...tail];
}

/**
 * Lists already taken in turn (`inOrder`), put in the order of one judgment of them all: the first item of each list
 * where it stood, then every other item by `score`, best first, and after those an item with no score, in the order it
 * had. What every list found best keeps its place at the head; what follows is ordered by what was asked as a whole,
 * not by the turn of the list that found it (api/agent.ts, forTheQuestion). Pure.
 */
export function firstsThenBy<T>(
  lists: T[][],
  inOrder: T[],
  key: (item: T) => string,
  score: (item: T) => number | undefined,
): T[] {
  const firsts = new Set(lists.flatMap((list) => (list[0] === undefined ? [] : [key(list[0])])));
  const head = inOrder.filter((x) => firsts.has(key(x)));
  const rest = inOrder.filter((x) => !firsts.has(key(x)));
  const judged = rest.filter((x) => score(x) !== undefined).sort((a, b) => score(b)! - score(a)!);
  return [...head, ...judged, ...rest.filter((x) => score(x) === undefined)];
}

/**
 * A list that comes best first, with its sources taken in turn: the best item of each source, then the
 * second of each. The sources come in the order of their best items, and each source's own stay in theirs.
 */
export function sourcesInTurn<T>(list: T[], source: (item: T) => string, key: (item: T) => string): T[] {
  const bySource = new Map<string, T[]>();
  for (const x of list) bySource.set(source(x), [...(bySource.get(source(x)) ?? []), x]);
  return inTurn([...bySource.values()], key, list.length);
}

/** Of places longer than this together, in characters, whoever answers is seldom given all. */
const PLACES_LONG = 6000;
/** What tells one part of a place from the others: two pairs of letters that it alone has, a word of three. */
const TELLS_LEAST = 2;

/**
 * The passages of the places a question asks for by number, as they are given: in their order where they are short.
 * Of long ones the first of each place, then the second of each, so that an annex of seven parts does not keep out the
 * other annex asked about; and of one place those first that have what the question says besides its name ("별표 1에서
 * 안개 신호를 맡은 부서"), the part that has a word few of its parts have before the rest.
 */
export function placesInTurn<T extends { text: string }>(
  places: Array<{ named: string; parts: T[] }>,
  question: string,
): T[] {
  const whole = places.flatMap((p) => p.parts);
  if (whole.reduce((n, p) => n + p.text.length, 0) <= PLACES_LONG) return whole;
  const lists = places.map(({ named, parts }) => {
    if (parts.length < 2) return parts;
    const own = parts.map((p) => bigrams(normName(p.text)));
    const name = bigrams(normName(named));
    const asked = [...bigrams(normName(question)).keys()].filter((g) => !name.has(g));
    const worth = own.map(() => 0);
    for (const g of asked) {
      const having = own.flatMap((o, i) => (o.has(g) ? [i] : []));
      if (having.length < own.length) for (const i of having) worth[i]! += 1 / having.length;
    }
    if (Math.max(...worth) < TELLS_LEAST) return parts;
    return parts
      .map((p, i) => ({ p, i }))
      .sort((a, b) => worth[b.i]! - worth[a.i]! || a.i - b.i)
      .map((x) => x.p);
  });
  const longest = Math.max(...lists.map((l) => l.length));
  return Array.from({ length: longest }, (_, k) => lists.flatMap((l) => l.slice(k, k + 1))).flat();
}
