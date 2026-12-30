/**
 * Which of the people the sources name are one and the same (people/).
 *
 * This is record linkage as Fellegi and Sunter put it: everything two mentions have in common speaks for one person by as
 * much as it is unlikely between two people, and everything that differs against it. How unlikely is counted in the
 * sources themselves: a name half the company bears says little and a rare one much, a team of six more than a division
 * of three hundred. What is known of people who are surely the same, by an address or a number of their own, tells how
 * often somebody changes teams, ranks or telephones; so the more sources there are, the better this knows its
 * organisation. What cannot be decided is left open and said to be. Pure.
 */
import type { Steps } from '../util/in-turns.ts';
import { withinEdits } from '../util/text.ts';
import { ONE_TIME_YEARS, stays, yearsApart } from './change.ts';
import {
  type Entry,
  type Evidence,
  entryOf,
  evidenceOf,
  type Learned,
  type Mention,
  type Pair,
  within,
} from './evidence.ts';
import type { Names } from './names.ts';
import { plain } from './short.ts';

export type { Mention };

export interface Maybe {
  /** Two groups of mentions, by the first of each. */
  a: string;
  b: string;
  /** How likely they are one person. */
  p: number;
}
/** What people decided: these two mentions are one person, or are not. */
export type Decided = (a: Mention, b: Mention) => 'same' | 'other' | undefined;

/** From here on two are taken for one. */
const SURE = 0.85;
/** From here on it is worth asking. */
const LIKELY = 0.25;
/** From here on it is counted in, for what it is, when what stays and what changes is reckoned. */
const COUNTS = 0.02;

/** Joined, counted over and joined again: what is known of those found to be one tells how people change, and that finds more of them. */
const ROUNDS = 3;

export function* peopleOf(
  mentions: readonly Mention[],
  names: Names,
  decided: Decided = () => undefined,
): Steps<{ people: Mention[][]; open: Maybe[] }> {
  const facts = evidenceOf(mentions.map(entryOf), names);
  const sure = [...facts.groups.values()].flatMap((g) => pairsIn(g).filter(([a, b]) => facts.marks(a, b) > 0));
  yield;
  let found = yield* join(facts, facts.learn(sure), decided);
  for (let i = 1; i < ROUNDS; i++) {
    // Whoever may be one counts for as much as they may: else those who moved, whom nothing else tells, would never be
    // seen to move, and the fewer were seen the surer it would be that nobody does.
    const maybe = found.open.flatMap(({ a, b, p }) => a.flatMap((x) => b.map((y): Pair => [x, y, p])));
    yield;
    found = yield* join(facts, facts.learn([...found.people.flatMap(pairsIn), ...maybe]), decided);
  }
  const open = found.open.flatMap(({ a, b, p }) => (p >= LIKELY ? [{ a: a[0]!.id, b: b[0]!.id, p }] : []));
  return { people: misread(found.people), open };
}
const pairsIn = (g: readonly Entry[]): Pair[] => g.flatMap((a, i) => g.slice(i + 1).map((b): Pair => [a, b, 1]));
interface Apart {
  a: Entry[];
  b: Entry[];
  p: number;
}

function* join(world: Evidence, said: Learned, decided: Decided): Steps<{ people: Entry[][]; open: Apart[] }> {
  const people: Entry[][] = [];
  const open: Apart[] = [];

  /** How many times likelier two mentions are of one person than of two, beside what their names say. */
  const pair = (a: Entry, b: Entry): number => {
    const told = decided(a, b);
    if (told) return told === 'same' ? CERTAIN : 0;
    if (a.row && a.row === b.row) return CERTAIN;
    const mark = world.marks(a, b);
    if (mark !== 0) return mark > 0 ? CERTAIN : 0;
    const once = a.document_id === b.document_id;
    /** Named twice in one running text, and not twice in one list. */
    const again = once && !(a.listed && b.listed);
    let odds = 1;
    // Units.
    // A list that does not say of when it is may be of the same day.
    const years = yearsApart(a.month, b.month) ?? 0;
    const here = (1 - said.nearUnit) * stays(said.unit, years);
    if (a.unit && b.unit) {
      const moved = 1 - said.nearUnit - here;
      if (a.unit === b.unit) odds *= here / world.share(a.unit);
      // "Ivo Brandt, formerly of Trading, is appointed to Group Services": that the two differ is what the text tells.
      else if (again && a.past !== b.past) odds *= 1;
      else if (within(a, b)) {
        const wide = a.above.has(b.unit) ? b : a;
        // A source that names nobody's team, only their division, says no less than it could. Where it has the teams as
        // well, those who stand beside them are few: who heads the division, and is of its "Executive Office" elsewhere.
        const few = world.beside(wide);
        odds *= (said.nearUnit + few * here) / Math.max(1e-3, few * world.share(wide.unit!));
      } else if (a.root === b.root) {
        const { left, of, share } = a.date <= b.date ? world.farther(a, b) : world.farther(b, a);
        const gone = (1 - said.nearMove) ** (left - 1);
        odds *= (moved * said.sameRoot * gone * (left < of ? said.nearMove : 1)) / share;
      } else odds *= moved * (1 - said.sameRoot);
    } else {
      // Named without a unit, in a source that is about this one.
      const [bareOne, seated] = a.unit ? [b, a] : [a, b];
      const home = [...seated.above].find((u) => bareOne.home.has(u));
      if (home) odds *= HOME / Math.max(HOME / 30, world.share(home));
    }
    const still = years <= ONE_TIME_YEARS && a.listed && b.listed;
    const asPost = a.grade && a.grade === b.title ? a.grade : a.title && a.title === b.grade ? a.title : '';
    if (asPost) odds *= said.samePost / world.posts(asPost);
    else {
      if (a.grade && b.grade)
        odds *= a.grade === b.grade ? stays(said.rank, years) / world.ranks(a.grade) : rankChanged(a, b, years);
      if (a.title && b.title)
        odds *= a.title === b.title ? said.samePost / world.posts(a.title) : a.unit === b.unit && still ? 0.4 : 0.8;
    }
    for (const [name, value] of a.told) {
      const theirs = b.told.get(name);
      if (theirs !== undefined)
        odds *= value === theirs ? said.sameTrait / world.traits(name, value) : 1 - said.sameTrait;
    }
    // Lines of the same kind that differ, in sources of about the same day.
    if (still && world.linesDiffer(a, b)) odds *= 1 - (world.ownLines(a, b) ? OWN_LINE : SAME_LINE);
    if (world.mailDiffers(a, b)) odds *= 1 - OWN_ADDRESS;
    // A list names somebody once; twice only where they hold two places.
    if (once && a.listed && b.listed)
      odds *= a.unit === b.unit || (a.grade && b.grade && a.grade !== b.grade) ? 0 : TWICE;
    // A text that goes on about somebody names them again; of two who share a name it says which it means.
    else if (again)
      odds *= a.past !== b.past && a.unit && a.unit === b.unit && a.title === b.title ? TOLD_APART : AGAIN;
    return odds;
  };

  function rankChanged(a: Entry, b: Entry, years: number): number {
    const [older, newer] = a.date <= b.date ? [a, b] : [b, a];
    return ((1 - stays(said.rank, years)) * said.becomes(older.grade, newer.grade)) / world.ranks(newer.grade);
  }

  /**
   * One who sat in a unit before and after, and has no place in it in between: were they one, they moved away and back
   * again. Those nearest in time tell of one of the two moves; this is the other.
   */
  function backAgain(x: readonly Entry[], y: readonly Entry[]): number {
    let odds = 1;
    const fits = (a: Entry, b: Entry) => a.unit === b.unit || within(a, b);
    for (const b of y) {
      if (!b.unit || b.month === null) continue;
      let [before, after]: [Entry | null, Entry | null] = [null, null];
      for (const a of x) {
        if (!a.unit || a.month === null) continue;
        if (a.month < b.month && (!before || a.month > before.month!)) before = a;
        if (a.month > b.month && (!after || a.month < after.month!)) after = a;
      }
      if (!before || before.unit !== after?.unit || fits(before, b)) continue;
      // Of the places one row gives, one that fits is enough.
      if (b.row && y.some((o) => o.row === b.row && o.unit && fits(before!, o))) continue;
      const gap = Math.max(yearsApart(before.month, b.month)!, yearsApart(b.month, after!.month)!);
      odds = Math.min(odds, (1 - stays(said.unit, gap)) * BACK);
    }
    return odds;
  }

  for (const group of world.groups.values()) {
    const at = new Map(group.map((m, i) => [m, i]));
    const size = group.length;
    const odds = new Float64Array(size * size);
    // Those who are surely one are put together before anything is reckoned.
    const up = group.map((_, i) => i);
    const top = (i: number): number => {
      let x = i;
      while (up[x] !== x) x = up[x]!;
      return x;
    };
    for (let i = 0; i < size; i++) {
      yield;
      for (let k = i + 1; k < size; k++) {
        const n = pair(group[i]!, group[k]!);
        odds[i * size + k] = n;
        odds[k * size + i] = n;
        if (n >= CERTAIN) up[top(k)] = top(i);
      }
    }
    const parts = new Map<number, Entry[]>();
    group.forEach((m, i) => {
      const had = parts.get(top(i));
      if (had) had.push(m);
      else parts.set(top(i), [m]);
    });
    const { sets, left } = yield* gather([...parts.values()], {
      /** Two sets: what speaks most for them, unless anything rules it out. */
      between(x, y) {
        // The places of one row speak together: one of them fits, or none does.
        const told = new Map<string, { odds: number; less: boolean }>();
        for (const a of x)
          for (const b of y) {
            if (!nextTo(a, b, x, y)) continue;
            const k = `${a.row ?? a.id}\n${b.row ?? b.id}`;
            const had = told.get(k);
            const n = odds[at.get(a)! * size + at.get(b)!]!;
            const less = saysLess(a, x) || saysLess(b, y);
            told.set(k, { odds: Math.max(had?.odds ?? 0, n), less: less && (had?.less ?? true) });
          }
        let [best, worst] = [1, 1];
        for (const { odds: n, less } of told.values()) {
          if (!less) best = Math.max(best, n);
          worst = Math.min(worst, n);
        }
        const fits = best * worst * Math.min(backAgain(x, y), backAgain(y, x));
        if (fits < NOTHING) return 0;
        const { as } = world.namedIn(x, y, group);
        return as ? fits * (as === 'same' ? 1 : said[as]) : 0;
      },
      // Whom else either could be: another of the name; whom, were they two, the other's lists have left out each time.
      others: (x, y) => world.namedIn(x, y, group).others * world.leftOut(x, y) * world.leftOut(y, x),
    });
    people.push(...sets);
    open.push(...left);
  }
  return { people, open };
}

/**
 * Sets of entries put together, the likeliest two first, as long as they are surely one; and those left that may be. How
 * likely two are is reckoned against every other either could be with, and again once some are joined.
 */
function* gather(
  sets: Entry[][],
  { between, others }: { between: (x: Entry[], y: Entry[]) => number; others: (x: Entry[], y: Entry[]) => number },
): Steps<{ sets: Entry[][]; left: Apart[] }> {
  const n = sets.length;
  const table = sets.map(() => new Float64Array(n));
  const live = sets.map(() => true);
  interface Two {
    i: number;
    k: number;
    others: number;
    p: number;
  }
  const twos = new Map<number, Two>();
  const set = (i: number, k: number) => {
    const own = between(sets[i]!, sets[k]!);
    table[i]![k] = own;
    table[k]![i] = own;
    const at = Math.min(i, k) * n + Math.max(i, k);
    twos.delete(at);
    if (own === 0) return;
    const whom = others(sets[i]!, sets[k]!);
    if (own / (own + whom) >= COUNTS) twos.set(at, { i, k, others: whom, p: -1 });
  };
  /** Another set that cannot be the second one's person is a rival for the first. */
  const rivals = (x: number, y: number) => {
    let sum = 0;
    for (let z = 0; z < n; z++) if (live[z] && z !== x && z !== y && table[y]![z]! < 1) sum += table[x]![z]!;
    return sum;
  };
  for (let i = 0; i < n; i++) {
    yield;
    for (let k = i + 1; k < n; k++) set(i, k);
  }
  for (;;) {
    for (const two of twos.values()) {
      if (two.p >= 0) continue;
      const own = table[two.i]![two.k]!;
      two.p = own / (own + two.others + Math.max(rivals(two.i, two.k), rivals(two.k, two.i)));
    }
    // As many at once as have nothing to do with each other.
    const joined = new Set<number>();
    for (const { i, k, p } of [...twos.values()].sort((a, b) => b.p - a.p)) {
      if (p < SURE) break;
      if (joined.has(i) || joined.has(k)) continue;
      joined.add(i).add(k);
      sets[i]!.push(...sets[k]!);
      live[k] = false;
    }
    if (!joined.size) break;
    for (const [at, two] of twos) if (!live[two.i] || !live[two.k]) twos.delete(at);
    for (const i of joined) {
      yield;
      if (live[i]) for (let z = 0; z < n; z++) if (live[z] && z !== i) set(i, z);
    }
    for (const two of twos.values()) two.p = -1;
  }
  return {
    sets: sets.filter((_, i) => live[i]),
    left: [...twos.values()].flatMap(({ i, k, p }) => (p >= COUNTS ? [{ a: sets[i]!, b: sets[k]!, p }] : [])),
  };
}

/** Odds of less than this are none. */
const NOTHING = 1e-4;
const CERTAIN = 1e9;
/** How often two lists of one time have one number for somebody's own line, which is whole and nobody else's. */
const OWN_LINE = 0.95;
/** The same of a number that is not theirs alone: another of the desk's, or the team's. */
const SAME_LINE = 0.7;
/** How seldom somebody has two addresses in one house. */
const OWN_ADDRESS = 0.97;
/** How often somebody named in a source without a unit is of the unit it is about. */
const HOME = 0.6;
/** Of those who left a unit, how many are next found back in it. */
const BACK = 0.2;
/** How often a list has one person twice, beside two people of one name. */
const TWICE = 0.02;
/**
 * How often a name that a text has twice is one person's, beside two people's: nineteen times of twenty at the least, as
 * a word is of one sense throughout a text (Gale, Church and Yarowsky, "One Sense Per Discourse", 1992).
 */
const AGAIN = 20;
/** The same where somebody holds a place now that somebody of the name used to hold. */
const TOLD_APART = 0.1;

/**
 * Whether two entries say anything of each other beyond what those nearer in time do: where somebody was two years ago
 * says nothing of where they are now, once it is known where they were last month.
 */
function nextTo(a: Entry, b: Entry, x: readonly Entry[], y: readonly Entry[]): boolean {
  const gap = (m: Entry, n: Entry) => yearsApart(m.about, n.about) ?? 0;
  const own = gap(a, b) - ONE_TIME_YEARS;
  // Of where somebody was, whoever is named without a place says nothing.
  const tells = (m: Entry, instead: Entry) => !!m.unit || !instead.unit;
  return own <= 0 || (!y.some((m) => tells(m, b) && gap(a, m) < own) && !x.some((m) => tells(m, a) && gap(m, b) < own));
}

/**
 * Whether somebody is named without a unit whom another source of the time knows the unit of: "Director Kim", of the
 * minutes, is as like any other Director Kim as only somebody of no known place can be, and this one's place is known.
 */
const saysLess = (a: Entry, all: readonly Entry[]): boolean =>
  !a.unit && all.some((o) => o.unit && (yearsApart(o.about, a.about) ?? 0) <= 1);

/**
 * A letter read wrong off a picture: nobody of that name is known from anywhere else, and one whose name differs by that
 * letter sits in the very place. The name is then the other's.
 */
function misread(people: Mention[][]): Mention[][] {
  const wrong = new Map<Mention[], Mention[]>();
  for (const p of people) {
    const m = p[0]!;
    const name = plain(m.name);
    if (!p.every((x) => x.pictured) || !m.unit || name.length < 3) continue;
    const like = people.filter(
      (o) =>
        o !== p &&
        !o.some((x) => x.document_id === m.document_id) &&
        o.some(
          (x) =>
            !x.pictured &&
            x.unit === m.unit &&
            plain(x.name).length === name.length &&
            withinEdits(plain(x.name), name, 1) &&
            (!m.post || !x.post || plain(m.post) === plain(x.post)) &&
            (!m.rank || !x.rank || plain(m.rank) === plain(x.rank)),
        ),
    );
    if (like.length === 1) wrong.set(p, like[0]!);
  }
  for (const [p, o] of wrong) o.push(...p);
  return people.filter((p) => !wrong.has(p));
}
