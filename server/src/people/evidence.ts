/**
 * What the sources say of names, units, grades and lists, to tell by whether two entries are one person's (people/).
 *
 * How common a name, a team or a grade is; which numbers and addresses are somebody's own; how far one list has the people
 * of another; and, of those known to be one, how often they are written otherwise, sit elsewhere or have risen. All of it
 * is counted in the sources at hand, for no organisation is like the next. Pure.
 */
import { type Change, changeOf, GUESS_RANK, GUESS_UNIT, GUESS_WEIGHS, type Seen, yearsApart } from './change.ts';
import { type Alike, folded, LEVELS, type Names } from './names.ts';
import { plain } from './short.ts';
import { inOrder, matches, strengths } from './strength.ts';
import { over, rootOf, type Unit } from './units.ts';

export interface Mention {
  id: string;
  document_id: string;
  /** As of when its source speaks, and the day the source was brought in. */
  date: string;
  brought: string;
  listed: boolean;
  /** Its words were read off a picture. */
  pictured: boolean;
  name: string;
  /** Whether it tells of a place somebody had, and has no longer. */
  past: boolean;
  unit: Unit | null;
  /** Units its source is about, for one named without a unit. */
  home: ReadonlySet<Unit>;
  rank: string | null;
  post: string | null;
  email: string | null;
  /** Numbers as figures alone. */
  phones: readonly string[];
  key: string | null;
  traits: ReadonlyArray<{ name: string; value: string }>;
  /** Mentions of one row of one source are one person's. */
  row: string | null;
}
/** A mention with what is asked of it over and over, worked out once. */
export interface Entry extends Mention {
  /** Its rank and post as they are compared; '' for none. */
  grade: string;
  title: string;
  told: ReadonlyMap<string, string>;
  root: Unit | null;
  /** Its unit and all it lies in. */
  above: ReadonlySet<Unit>;
  /** The month its source speaks of, and the one it is taken to speak of. */
  month: number | null;
  about: number | null;
}
const monthOf = (d: string): number | null =>
  d.length >= 4 ? Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7) || 6) : null;
export const entryOf = (m: Mention): Entry => ({
  ...m,
  grade: m.rank ? plain(m.rank) : '',
  title: m.post ? plain(m.post) : '',
  told: new Map(m.traits.map((t) => [plain(t.name), plain(t.value)])),
  root: rootOf(m.unit),
  above: new Set(over(m.unit)),
  month: monthOf(m.date),
  about: monthOf(m.date || m.brought),
});
/** Whether one of two lies in the other's unit. */
export const within = (a: Entry, b: Entry): boolean => a.above.has(b.unit!) || b.above.has(a.unit!);

/** Two entries, and how likely they are of one person. */
export type Pair = [Entry, Entry, number];

/** How often it is so of one and the same person in two sources, before anything is counted. */
const GUESS = {
  /** In a unit over or under the one of the other list; else in the same, unless moved: then mostly within the body. */
  nearUnit: 0.12,
  sameRoot: 0.78,
  /** Of those who left a unit, how many went no farther than what it lies in; of the rest, no farther than what that does. */
  nearMove: 0.4,
  samePost: 0.8,
  sameTrait: 0.93,
  /** A name as another source writes it, or without the second name, in another form of it, by its initial, or not at all. */
  middle: 0.3,
  form: 0.25,
  initial: 0.2,
  family: 0.2,
  /** Of those whose rank changed: up, and not down. */
  rises: 0.9,
};
const STEP_WEIGHS = 3;
/** What is known of those who are one. */
export type Learned = typeof GUESS & {
  unit: Change;
  rank: Change;
  /** How often somebody whose rank changed had the one and has the other. */
  becomes: (from: string, to: string) => number;
};

/** A number of so many figures is one line in the world; a shorter one, a line of its house. */
const WHOLE_NUMBER = 8;
/** A body of so many is enough to tell by whether another list has its people; before any is seen it has this share of them. */
const BODY_LEAST = 8;
const GUESS_COVER = 0.3;
const COVER_WEIGHS = 4;
const COVER_MOST = 0.9;
/** However rare a name, there may be another who has it. */
const OTHERS_LEAST = 0.02;

function grouped<T, K>(all: Iterable<T>, keyOf: (x: T) => K | null): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const x of all) {
    const k = keyOf(x);
    if (k === null) continue;
    const had = out.get(k);
    if (had) had.push(x);
    else out.set(k, [x]);
  }
  return out;
}
/** How common each value is. */
function shares(values: Iterable<string>): (v: string) => number {
  const n = new Map<string, number>();
  let all = 0;
  for (const v of values) {
    if (!v) continue;
    n.set(v, (n.get(v) ?? 0) + 1);
    all++;
  }
  return (v) => ((n.get(v) ?? 0) + 0.5) / (all + 1);
}

export type Evidence = ReturnType<typeof evidenceOf>;
export function evidenceOf(entries: readonly Entry[], names: Names) {
  const groups = grouped(entries, (m) => names.group(m.name));
  const lists = grouped(entries, (m) => m.document_id);
  const ranks = shares(entries.map((m) => m.grade));
  const posts = shares(entries.map((m) => m.title));
  const traits = new Map(
    [
      ...grouped(
        entries.flatMap((m) => [...m.told]),
        ([name]) => name,
      ),
    ].map(([name, all]) => [name, shares(all.map(([, value]) => value))]),
  );

  // How likely one rank is above another, by the order the lists have their people in.
  const { won, over: beats } = matches();
  for (const list of grouped(entries, (m) =>
    m.listed && m.grade && m.unit ? `${m.document_id}|${m.unit.key}` : null,
  ).values())
    inOrder(
      list.map((m) => m.grade),
      beats,
    );
  const strength = strengths([...new Set(entries.flatMap((m) => m.grade || []))], won);
  const above = (a: string, b: string) => strength.get(a)! / (strength.get(a)! + strength.get(b)!);

  // ── Units: how many people each source has in them, and in them alone.
  const inUnit = new Map<Unit, Map<string, number>>();
  const direct = new Map<Unit, Map<string, number>>();
  // Each line of a list is somebody; a text may name one person on every page.
  const met = new Set<string>();
  const one = (to: typeof inUnit, u: Unit, m: Entry) => {
    const who = `${m.document_id}|${to === direct ? '' : 'in '}${u.key}|${folded(m.name)}`;
    if (!m.listed && met.has(who)) return;
    met.add(who);
    const by = to.get(u) ?? new Map<string, number>();
    by.set(m.document_id, (by.get(m.document_id) ?? 0) + 1);
    to.set(u, by);
  };
  for (const m of [...entries.filter((x) => x.listed), ...entries.filter((x) => !x.listed)]) {
    if (m.unit) one(direct, m.unit, m);
    for (const u of m.above) one(inUnit, u, m);
  }
  const has = (u: Unit, doc: string) => inUnit.get(u)?.get(doc) ?? 0;
  // As many as any one source has in it, or as its own units come to: no list may have the whole of a large body.
  const sizes = new Map<Unit, number>();
  const parts = new Map<Unit, number>();
  const deep = new Map([...inUnit.keys()].map((u) => [u, [...over(u)].length]));
  for (const [u, by] of [...inUnit].sort(([a], [b]) => deep.get(b)! - deep.get(a)!)) {
    const own = Math.max(0, ...(direct.get(u)?.values() ?? []));
    const n = Math.max(...by.values(), own + (parts.get(u) ?? 0));
    sizes.set(u, n);
    if (u.parent) parts.set(u.parent, (parts.get(u.parent) ?? 0) + n);
  }
  const size = (u: Unit) => sizes.get(u) ?? 1;
  const everybody = Math.max(
    1,
    [...sizes].reduce((n, [u, k]) => (u.parent ? n : n + k), 0),
  );

  // ── Signs of one's own: an address or a number, while nobody else is reached by it. All who are can be one by their names.
  const address = (m: Entry) => {
    const [own = '', house = ''] = (m.email ?? '').toLowerCase().split('@');
    return { own, house, at: `${own}|${m.root?.key ?? ''}` };
  };
  // Within a house an address is written without the house ("h.kim"): the one in full that has it, where only one does.
  const houses = new Map<string, Set<string>>();
  for (const m of entries) {
    const { house, at } = address(m);
    if (house) houses.set(at, (houses.get(at) ?? new Set()).add(house));
  }
  const mailOf = (m: Entry): { sign: string; house: string } | null => {
    const { own, house, at } = address(m);
    if (!own) return null;
    const all = houses.get(at);
    const full = house || (all?.size === 1 ? [...all][0]! : '');
    return full ? { sign: `@${own}@${full}`, house: full } : all ? null : { sign: `@${at}`, house: '' };
  };
  const lineOf = (m: Entry, number: string) =>
    number.length >= WHOLE_NUMBER ? `t${number}` : `x${number}|${m.root?.key ?? ''}`;
  const signs = entries.map((m) => {
    const mail = mailOf(m);
    return {
      m,
      mail,
      all: [mail?.sign, m.key && `#${m.key}`, ...m.phones.map((n) => lineOf(m, n))].filter((s) => !!s),
    };
  });
  const users = new Map<string, Map<string, string>>();
  for (const { m, all } of signs)
    for (const s of all as string[])
      users.set(s, (users.get(s) ?? new Map<string, string>()).set(folded(m.name), m.name));
  const oneOnly = new Set(
    [...users].flatMap(([sign, by]) => {
      const all = [...by.values()];
      return all.every((a, i) => all.slice(i + 1).every((b) => names.alike(a, b))) ? [sign] : [];
    }),
  );
  interface Own {
    signs: Set<string>;
    mail: { sign: string; house: string } | null;
    /** Whether a whole number is theirs alone. */
    line: boolean;
  }
  const own = new Map<Entry, Own>(
    signs.map(({ m, mail, all }) => [
      m,
      {
        signs: new Set((all as string[]).filter((s) => oneOnly.has(s))),
        mail: mail?.house && oneOnly.has(mail.sign) ? mail : null,
        line: m.phones.some((n) => n.length >= WHOLE_NUMBER && oneOnly.has(`t${n}`)),
      },
    ]),
  );
  /** 1: the same address or number; -1: numbers of their own that differ; 0: neither. */
  const marks = (a: Entry, b: Entry): number => {
    const theirs = own.get(b)!.signs;
    for (const s of own.get(a)!.signs) if (theirs.has(s)) return 1;
    return a.key && b.key && a.key !== b.key && a.root === b.root ? -1 : 0;
  };

  // ── How far one list has the people of a body of another, by their names, less those it has by chance.
  const groupsIn = new Map([...lists].map(([d, all]) => [d, new Set(all.map((m) => names.group(m.name)))]));
  const bodyOf = (m: Entry): Unit | null => {
    let body = m.unit;
    while (body?.parent && has(body, m.document_id) < BODY_LEAST) body = body.parent;
    return body;
  };
  const covers = new Map<Unit | string, Map<string, number>>();
  const covered = (m: Entry, doc: string): number => {
    const body = bodyOf(m);
    // Of a body, by the list that tells of it; of no body, by the list alone.
    const key = `${m.document_id}|${body?.key ?? ''}`;
    const by = covers.get(key) ?? new Map<string, number>();
    covers.set(key, by);
    const had = by.get(doc);
    if (had !== undefined) return had;
    const there = groupsIn.get(doc)!;
    const n = lists.get(doc)!.length;
    let [met, all] = [COVER_WEIGHS * GUESS_COVER, COVER_WEIGHS];
    for (const x of lists.get(m.document_id)!) {
      if (body && !x.above.has(body)) continue;
      const g = names.group(x.name);
      const chance = 1 - Math.exp((-n * groups.get(g)!.length) / entries.length);
      met += Number(there.has(g)) - chance;
      all += 1 - chance;
    }
    const made = Math.min(COVER_MOST, Math.max(0, met / all));
    by.set(doc, made);
    return made;
  };
  /**
   * How likely it is that whoever is in the one set is not in the lists the other is known from. Whoever was left out of
   * one was mostly left out of others for the same reason, so it is the one list that would sooner have them than any.
   */
  const leftOut = (x: readonly Entry[], y: readonly Entry[]): number => {
    let least = 1;
    for (const b of y) {
      if (x.some((a) => a.document_id === b.document_id)) continue;
      for (const a of x) least = Math.min(least, 1 - covered(a, b.document_id));
    }
    return least;
  };

  // ── Names.
  const pairs = new Map<string, { as: Alike | null; others: number }>();
  /** How two names are alike, and how many others there may be who go by both: by what the sources list, and by how common the names are. */
  const named = (a: string, b: string, group: readonly Entry[]): { as: Alike | null; others: number } => {
    const key = a < b ? `${a}\n${b}` : `${b}\n${a}`;
    const had = pairs.get(key);
    if (had) return had;
    const as = names.alike(a, b);
    let others = 1;
    if (as) {
      const both = group.filter((m) => m.listed && names.alike(m.name, a) && names.alike(m.name, b));
      const inOne = Math.max(1, ...[...grouped(both, (m) => m.document_id).values()].map((l) => l.length));
      const expected = everybody * names.family(a) * Math.max(names.given(a, as), names.given(b, as));
      others = Math.max(OTHERS_LEAST, expected, inOne - 1);
    }
    const made = { as, others };
    pairs.set(key, made);
    return made;
  };
  /** The same of two sets of entries: by what is most alike in them, and none where any two names are two people's. */
  const namedIn = (
    x: readonly Entry[],
    y: readonly Entry[],
    group: readonly Entry[],
  ): { as: Alike | null; others: number } => {
    const [p, q] = [x, y].map((g) => new Set(g.map((m) => m.name)));
    let [as, others]: [Alike | null, number] = [null, Number.POSITIVE_INFINITY];
    for (const a of p!)
      for (const b of q!) {
        const { as: level, others: n } = named(a, b, group);
        if (!level) return { as: null, others: 1 };
        if (!as || LEVELS.indexOf(level) < LEVELS.indexOf(as)) as = level;
        others = Math.min(others, n);
      }
    return { as, others };
  };

  /**
   * From one unit to another of the same body: how many units over the first have to be left to come to the second, of
   * how many there are, and the share of everybody who sits just so far from it. Units that add nobody are no step.
   */
  const farther = (from: Entry, to: Entry): { left: number; of: number; share: number } => {
    let [left, of, inside, common] = [0, 0, size(from.unit!), 0];
    for (let u = from.unit!.parent; u; u = u.parent) {
      if (size(u) <= inside && u.parent) continue;
      of++;
      if (!common && to.above.has(u)) {
        left = of;
        common = Math.max(1, size(u) - inside);
      }
      inside = Math.max(inside, size(u));
    }
    return { left, of, share: Math.min(1, (common + 0.5) / everybody) };
  };

  /** Of those a source has in a unit, the share it puts in the unit itself: everybody, where it goes no deeper. */
  const beside = (m: Entry) => direct.get(m.unit!)!.get(m.document_id)! / has(m.unit!, m.document_id);

  /** What stays and what changes, of those who are one. */
  const learn = (told: Iterable<Pair>): Learned => {
    const seen = {
      pairs: 0,
      near: 0,
      moved: 0,
      root: 0,
      left: 0,
      stayed: 0,
      steps: 0,
      up: 0,
      posts: 0,
      post: 0,
      traits: 0,
      trait: 0,
      names: 0,
      same: 0,
      middle: 0,
      form: 0,
      initial: 0,
      family: 0,
    };
    const steps = new Map<string, Map<string, number>>();
    const units: Seen[] = [];
    const grades: Seen[] = [];
    for (const [x, y, p] of told) {
      const [a, b] = x.date <= y.date ? [x, y] : [y, x];
      if (a.document_id === b.document_id || marks(a, b) < 0) continue;
      const as = names.alike(a.name, b.name);
      if (as) {
        seen.names += p;
        seen[as] += p;
      }
      const years = yearsApart(a.month, b.month);
      if (a.unit && b.unit) {
        seen.pairs += p;
        const near = a.unit !== b.unit && within(a, b);
        // A list that goes no deeper than the division has everybody where the other does.
        const same = near ? beside(a.above.has(b.unit) ? b : a) : Number(a.unit === b.unit);
        if (near) seen.near += p * (1 - same);
        if (same) units.push({ years, same: true, n: p * same });
        else if (!near) {
          units.push({ years, same: false, n: p });
          seen.moved += p;
          if (a.root === b.root) {
            seen.root += p;
            const { left, of } = farther(a, b);
            // At the top there is no farther to go, which tells nothing.
            seen.left += p * Math.min(left, of - 1);
            if (left < of) seen.stayed += p;
          }
        }
      }
      if (a.grade && b.grade) {
        const same = a.grade === b.grade;
        grades.push({ years, same, n: p });
        // From one rank to another there are few to count: a guess counted in would soon bear itself out.
        if (!same && p === 1) {
          seen.steps++;
          seen.up += above(b.grade, a.grade);
          const next = steps.get(a.grade) ?? new Map<string, number>();
          next.set(b.grade, (next.get(b.grade) ?? 0) + 1);
          steps.set(a.grade, next);
        }
      }
      if (a.title && b.title) {
        seen.posts += p;
        if (a.title === b.title) seen.post += p;
      }
      for (const [name, value] of a.told) {
        const theirs = b.told.get(name);
        if (theirs === undefined) continue;
        seen.traits += p;
        if (value === theirs) seen.trait += p;
      }
    }
    const share = (guess: number, hits: number, all: number) => (guess * GUESS_WEIGHS + hits) / (GUESS_WEIGHS + all);
    const rises = share(GUESS.rises, seen.up, seen.steps);
    return {
      unit: changeOf(GUESS_UNIT, units),
      rank: changeOf(GUESS_RANK, grades),
      nearUnit: share(GUESS.nearUnit, seen.near, seen.pairs),
      sameRoot: share(GUESS.sameRoot, seen.root, seen.moved),
      nearMove: share(GUESS.nearMove, seen.stayed, seen.left),
      samePost: share(GUESS.samePost, seen.post, seen.posts),
      middle: share(GUESS.middle, seen.middle, seen.names),
      form: share(GUESS.form, seen.form, seen.names),
      initial: share(GUESS.initial, seen.initial, seen.names),
      family: share(GUESS.family, seen.family, seen.names),
      sameTrait: Math.min(0.99, share(GUESS.sameTrait, seen.trait, seen.traits)),
      rises,
      // From a rank to another as those did who are known; one never seen, as common as that rank is, and more so where
      // it is above the first.
      becomes: (from, to) => {
        const next = steps.get(from);
        const all = [...(next?.values() ?? [])].reduce((x, y) => x + y, 0);
        const up = above(to, from);
        const guess = ranks(to) * 2 * (up * rises + (1 - up) * (1 - rises));
        return ((next?.get(to) ?? 0) + STEP_WEIGHS * guess) / (all + STEP_WEIGHS);
      },
    };
  };

  return {
    groups,
    learn,
    leftOut,
    beside,
    farther,
    marks,
    namedIn,
    ranks,
    posts,
    traits: (name: string, value: string) => traits.get(name)!(value),
    share: (u: Unit) => Math.min(1, (size(u) + 0.5) / everybody),
    /** Two numbers of one kind that differ, and none the same. */
    linesDiffer: (a: Entry, b: Entry) =>
      a.phones.some((p) => b.phones.some((q) => p.length === q.length && p !== q && p.slice(0, 3) === q.slice(0, 3))) &&
      !a.phones.some((p) => b.phones.includes(p)),
    ownLines: (a: Entry, b: Entry) => own.get(a)!.line && own.get(b)!.line,
    /** Two addresses of one house, each somebody's own. */
    mailDiffers: (a: Entry, b: Entry) => {
      const [x, y] = [own.get(a)!.mail, own.get(b)!.mail];
      return !!x && !!y && x.house === y.house && x.sign !== y.sign;
    },
  };
}
