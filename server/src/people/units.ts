/**
 * Which units the sources mean (people/).
 *
 * Six companies of a group each have an "인사팀", and one unit is written "제1공장", "1공장" and "한빛 제1공장". So a unit is
 * known by the units it lies in, not by its name; a name written without them is of the unit that lies where the rest of
 * its source does. That a short name stands for a long one is taken from a source that says so, or from what lies under
 * both: the same people and the same teams, more of them than chance would give. Pure.
 */

import type { Steps } from '../util/in-turns.ts';
import { HANGUL } from '../util/text.ts';
import { beginnings, cut, holds, joins, plain, shortOf, wordsOf } from './short.ts';

export interface Unit {
  key: string;
  name: string;
  parent: Unit | null;
  /** Every name it is written by, and how often. */
  names: Map<string, number>;
  /** Named without saying which of several units of that name is meant. */
  unclear?: boolean;
}
/** A path of units as one source writes it, the largest first, and who sits there. */
export interface Placed {
  document_id: string;
  units: readonly string[];
  person: string | null;
  post?: string | null;
  /** Its one name is somebody's title, and of a unit only where a unit is named in it: "가온상사 총무팀장". */
  title?: boolean;
  /** A row of a list: its units are written as units, not in the run of a sentence. */
  listed: boolean;
}
export interface Named {
  document_id: string;
  name: string;
  under: string | null;
  short: readonly string[];
  was: readonly string[];
}
export interface Issued {
  date: string;
  told: string;
}

export interface UnitsFound {
  units: Unit[];
  /**
   * The unit a path of a source is of, and the post its last word names where it does ("정보보안팀장"). A post told beside
   * it may name a unit of its own that lies in there.
   */
  at(path: readonly string[], document_id: string, post?: string | null): { unit: Unit | null; post: string | null };
  /** The unit a name alone means in a source; null where several could be meant. */
  named(name: string, document_id: string): Unit | null;
  /** All units a name could mean, whatever the source. */
  called(name: string): Unit[];
  /** Those that are called so in full. */
  exactly(name: string): Unit[];
}

export const over = function* (u: Unit | null): Generator<Unit> {
  for (let x = u, n = 0; x && n < 32; x = x.parent, n++) yield x;
};
export const rootOf = (u: Unit | null): Unit | null => [...over(u)].at(-1) ?? null;
export function under(a: Unit, b: Unit): boolean {
  for (const u of over(a)) if (u === b) return true;
  return false;
}

const add = <K>(m: Map<K, number>, k: K, n = 1) => m.set(k, (m.get(k) ?? 0) + n);
const put = <K, V>(m: Map<K, Set<V>>, k: K, v: V) => {
  const s = m.get(k) ?? new Set<V>();
  s.add(v);
  m.set(k, s);
};
const most = (m: ReadonlyMap<string, number>): string =>
  [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? '';
/** "신사업팀(파견)": what stands in brackets after a unit is no part of its name. */
const bare = (name: string) => name.replace(/\s*[(（][^()（）]*[)）]\s*$/, '').trim() || name.trim();

/**
 * Two chains as one, where they can be of one unit: what both name stands in one order, and what only one names lies where
 * the other names nothing. 본사 > 인사팀 and 본사 > 지원본부 > 인사팀 can; 지원본부 > 인사팀 and 영업본부 > 인사팀 cannot.
 */
function merged(a: readonly string[], b: readonly string[]): string[] | null {
  const out: string[] = [];
  let [i, k] = [0, 0];
  while (i < a.length || k < b.length) {
    // The next name both have.
    let [n, m] = [i, -1];
    for (; n < a.length; n++) {
      m = b.indexOf(a[n]!, k);
      if (m >= 0) break;
    }
    if (n === a.length || m < 0) [n, m] = [a.length, b.length];
    if (n > i && m > k) return null;
    out.push(...a.slice(i, n), ...b.slice(k, m));
    if (n < a.length) out.push(a[n]!);
    [i, k] = [n + 1, m + 1];
  }
  return out;
}
const agree = (a: readonly string[], b: readonly string[]) => merged(a, b) !== null;

/**
 * What a post in a unit is called with the unit: 정보보안팀 and 팀장 are 정보보안팀장, 영업본부 and 본부장 영업본부장. What the end
 * of the one and the beginning of the other share is said once.
 */
export function titled(unit: string, post: string): string {
  const [u, p] = [plain(unit), plain(post)];
  return u + p.slice(shared(u, p));
}
/**
 * How much of a post is the end of its unit's name: 지점 of 지점장 in 종로지점, IT of "IT Manager" in IT. Such a post is the
 * unit's own. In letters that are written word by word it is whole words: a "Supervisor" is nothing of "Sales".
 */
export function shared(unit: string, post: string): number {
  const [u, p] = [plain(unit), plain(post)];
  for (let n = Math.min(u.length, p.length - 1); n > 0; n--) {
    const both = p.slice(0, n);
    if (u.endsWith(both) && (!LATIN.test(both) || endsIn(unit, both))) return n;
  }
  return 0;
}
/** Whether the last words of a name are these letters. */
function endsIn(name: string, letters: string): boolean {
  const words = wordsOf(name).map(plain);
  return words.some((_, i) => words.slice(i).join('') === letters);
}
/**
 * Posts by what they end with, each in the order given: whatever title ends in "부장" may be that of a 부장 or of a 본부장
 * (`titled`), and of nobody whose post ends otherwise.
 */
export function byEnds(posts: Iterable<string>): (end: string) => readonly string[] {
  const by = new Map<string, string[]>();
  for (const post of posts) {
    const p = plain(post);
    for (let i = 0; i < p.length; i++) by.set(p.slice(i), [...(by.get(p.slice(i)) ?? []), post]);
  }
  return (end) => by.get(end) ?? [];
}
const LATIN = /^[a-z]+$/;

interface Path {
  chain: string[];
  written: string[];
  document_id: string;
  uses: number;
  listed: boolean;
  person: string | null;
  /** Whether they head the unit by their post: the 팀장 of a 재무팀. */
  heads?: boolean;
  sure?: boolean;
}
/** Who sits in a unit by the rows of one source, and who heads it. */
interface Rows {
  folk: Set<string>;
  heads: Set<string>;
}
interface Cluster {
  /** Plain names from the outermost to its own. */
  chain: string[];
  /** The date of the source its chain is from: a unit that was moved lies where the newest source has it. */
  date: string;
  docs: Set<string>;
  folk: Set<string>;
  /** By source, for what is told of it in rows. */
  rows: Map<string, Rows>;
  written: Map<string, number>;
  /** What lies right under it, in the sources it is from. */
  kids: Set<string>;
  /** Whether a list has it where it lies, or a source says so in as many words. */
  sure?: boolean;
  unclear?: boolean;
}

/**
 * "the Data Protection team", "Group Finance office": English writes a name with capitals, and a small word behind one says
 * what kind of thing it is. It is left off where the name goes without it elsewhere.
 */
function properOf(names: readonly string[]): (name: string) => string {
  const all = new Set(names.map((n) => plain(bare(n))));
  return (name) => {
    const words = bare(name).split(/\s+/);
    let n = words.length;
    while (n > 1 && /^\p{Ll}+$/u.test(words[n - 1]!)) n--;
    const rest = words.slice(0, n).join(' ');
    // "Payroll and the auditors" is not the Payroll team.
    if (words.slice(n).some(joins)) return name;
    return n < words.length && /^\p{Lu}/u.test(rest) && all.has(plain(rest)) ? rest : name;
  };
}

export function* unitsFound(
  seats: readonly Placed[],
  told: readonly Named[],
  posts: ReadonlySet<string>,
  sources: ReadonlyMap<string, Issued>,
  parts: ReadonlyMap<string, string[]>,
): Steps<UnitsFound> {
  const proper = properOf([
    ...seats.flatMap((p) => p.units),
    ...told.flatMap((n) => [n.name, n.under ?? '', ...n.short, ...n.was]),
  ]);
  const placed = seats.map((p) => ({ ...p, units: p.units.map(proper) }));
  const named = told.map((n) => ({ ...n, name: proper(n.name), under: n.under && proper(n.under) }));
  yield;
  const words = vocabulary(placed, named, posts);
  yield;
  const raw: Path[] = [];
  const take = (
    units: readonly string[],
    document_id: string,
    listed: boolean,
    person: string | null,
    sure = listed,
    { post: held, title }: { post?: string | null; title?: boolean } = {},
  ) => {
    const read = words.read(units);
    const { path } = read;
    // "Premier ministre" is no unit for being two words.
    if (title && !read.post && path.length === 1 && !words.known.has(plain(path[0]!))) return;
    const post = read.post ?? held;
    const heads = !!post && !!path.length && shared(path.at(-1)!, post) > 0;
    if (path.length)
      raw.push({ chain: path.map(plain), written: path, document_id, uses: 1, listed, person, heads, sure });
  };
  for (const p of placed) {
    take(p.units, p.document_id, p.listed, p.person, p.listed, p);
    yield;
  }
  for (const n of named)
    for (const name of [n.name, ...n.short, ...n.was])
      take(
        [n.under, name].filter((x): x is string => !!x),
        n.document_id,
        false,
        null,
        true,
      );

  yield;
  const long = yield* longNames(raw, named, words, parts);
  const dateOf = (doc: string) => sources.get(doc)?.date ?? '';
  const written = new Map<string, string>();
  for (const p of raw) for (const [i, n] of p.chain.entries()) if (!written.has(n)) written.set(n, p.written[i]!);
  /** "제2공장" inside "제2생산공장": the unit over it once more, by a shorter name with its number. */
  const again = (x: string, up: string | undefined) =>
    !!up && (x === up || (/\d/.test(x) && shortOf(x, parts.get(written.get(up) ?? up) ?? []) >= SAME_NUMBER));
  // Where each name stands under others. "2공장" may be short for 창원2공장, but not where it lies in 구미사업장, which has a 2공장 of its own.
  const above = new Map<string, Map<string, string[]>>();
  for (const p of raw) {
    const chain = p.chain.map((x) => long(x, p.document_id));
    p.chain.forEach((x, i) => {
      if (i) above.set(x, (above.get(x) ?? new Map()).set(chain.slice(0, i).join('>'), chain.slice(0, i)));
    });
  }
  // A list that has two units side by side in a third knows better than a source that seems to put one in the other. One
  // that names each by itself says so only where no list has the one in the other.
  const lists = new Map<string, Set<string>>();
  const lies = new Set<string>();
  const holding = new Set<string>();
  for (const p of raw)
    if (p.listed)
      for (const [i, x] of p.chain.entries()) {
        const own = long(x, p.document_id);
        if (i + 1 < p.chain.length) holding.add(x);
        put(lists, `${p.document_id}|${p.chain.slice(0, i).join('>')}`, own);
        for (const up of p.chain.slice(0, i)) lies.add(`${long(up, p.document_id)}>${own}`);
      }
  // So does a chart, that has one in the other for everybody in it, and not once by the way.
  const often = new Map<string, number>();
  for (const p of raw)
    if (!p.listed)
      for (const [i, x] of p.chain.entries())
        for (const [k, up] of p.chain.slice(0, i).entries()) {
          const own = long(x, p.document_id);
          const pair = `${long(up, p.document_id)}>${own}`;
          add(often, `${p.document_id}|${pair}`);
          if (often.get(`${p.document_id}|${pair}`)! < SAID_OFTEN) continue;
          lies.add(pair);
          if (k === i - 1) put(lists, `${p.document_id}|${p.chain.slice(0, i).join('>')}`, own);
        }
  const listedIn = new Map<string, string[]>();
  for (const [at, all] of lists) for (const x of all) listedIn.set(x, [...(listedIn.get(x) ?? []), at]);
  const beside = (x: string, y: string, doc: string) =>
    !!listedIn
      .get(x)
      ?.some(
        (at) => lists.get(at)!.has(y) && !at.startsWith(`${doc}|`) && !(at.endsWith('|') && lies.has(`${x}>${y}`)),
      );
  const meant = (chain: readonly string[], doc: string) =>
    chain
      .reduce((out: string[], x) => {
        const l = long(x, doc);
        const there = [...(above.get(l)?.values() ?? [])];
        const here = out.concat(l);
        const fits =
          l === x ||
          !out.length ||
          l === out.at(-1) ||
          // Listed with units of its own and under nothing, it is a body by itself: what lies in another is not it.
          (there.length ? there.some((q) => agree(here, q.concat(l))) : !holding.has(l));
        out.push(fits ? l : x);
        return out;
      }, [])
      .filter((x, i, all) => x && !again(x, all[i - 1]))
      // Only of what is left: of a name said twice, one stands.
      .filter((x, i, all) => !all[i + 1] || !beside(x, all[i + 1]!, doc));
  const paths = new Map<string, Path & { as: Map<string, number> }>();
  yield;
  for (const p of raw) {
    yield;
    for (let n = 1; n <= p.chain.length; n++) {
      const chain = meant(p.chain.slice(0, n), p.document_id);
      const k = `${p.document_id}|${chain.join('>')}`;
      const had = paths.get(k);
      const path = had ?? { ...p, chain, written: p.written.slice(0, n), uses: 0, as: new Map<string, number>() };
      path.uses++;
      path.sure ||= p.sure;
      add(path.as, p.written[n - 1]!);
      paths.set(k, path);
    }
  }

  // Who sits in each unit of each source, or in what lies under it.
  const folk = new Map<string, Set<string>>();
  const rows = new Map<string, Rows>();
  for (const p of raw)
    if (p.person) {
      yield;
      for (let n = 1; n <= p.chain.length; n++) {
        const at = `${p.document_id}|${meant(p.chain.slice(0, n), p.document_id).join('>')}`;
        put(folk, at, p.person);
        if (!p.listed) continue;
        const of = rows.get(at) ?? { folk: new Set(), heads: new Set() };
        of.folk.add(p.person);
        if (p.heads && n === p.chain.length) of.heads.add(p.person);
        rows.set(at, of);
      }
    }
  // What lies right under each, by source and path; and under what stands first in its paths, over all sources.
  const kids = new Map<string, Set<string>>();
  const below = new Map<string, Set<string>>();
  for (const { chain, document_id } of paths.values()) {
    if (chain.length > 1) put(kids, `${document_id}|${chain.slice(0, -1).join('>')}`, chain.at(-1)!);
    if (chain.length === 2) put(below, chain[0]!, chain[1]!);
  }
  /**
   * Two bodies of one name: the finance ministry of a paper on another country, and the one all other sources speak from.
   * What has several units and none of those that the other has is another body, though nothing says what lies above it.
   */
  const another = (chain: readonly string[], c: Cluster): boolean => {
    const own = below.get(chain[0]!);
    return (
      chain.length === 1 &&
      c.chain.length > 1 &&
      (own?.size ?? 0) >= APART &&
      ![...c.kids].some((x) => own!.has(x)) &&
      (c.kids.size >= APART || (!c.sure && own!.size >= APART_BY_FAR))
    );
  };
  /**
   * "Group > Finance" may be short for "Group > Services > Finance". It is not where a list has both, each with somebody else
   * at its head or with several of its own; nor where each of two lists has several and nobody is in both. A holding company
   * has a finance team, and so has the one company it holds.
   */
  const two = (a: ReadonlyMap<string, Rows>, b: ReadonlyMap<string, Rows>): boolean => {
    const all = (m: ReadonlyMap<string, Rows>, who: keyof Rows) => new Set([...m.values()].flatMap((r) => [...r[who]]));
    const [ours, theirs] = [all(a, 'folk'), all(b, 'folk')];
    if (!ours.size || !theirs.size || [...ours].some((x) => theirs.has(x))) return false;
    const headed = !!all(a, 'heads').size && !!all(b, 'heads').size;
    if (Math.min(ours.size, theirs.size) >= (headed ? APART : APART_FOLK)) return true;
    return [...a].some(([doc, x]) => {
      const y = b.get(doc);
      return !!y && ((!!x.heads.size && !!y.heads.size) || Math.min(x.folk.size, y.folk.size) >= APART);
    });
  };
  const rowsOf = (p: Path): ReadonlyMap<string, Rows> => {
    const own = rows.get(`${p.document_id}|${p.chain.join('>')}`);
    return new Map(own ? [[p.document_id, own]] : []);
  };
  const byName = new Map<string, Cluster[]>();
  const of = new Map<string, Cluster>();
  type Written = Path & { as: Map<string, number> };
  const sit = (c: Cluster, doc: string, { folk, heads }: Rows) => {
    const had = c.rows.get(doc);
    c.rows.set(doc, {
      folk: new Set([...(had?.folk ?? []), ...folk]),
      heads: new Set([...(had?.heads ?? []), ...heads]),
    });
  };
  const joins = (c: Cluster, p: Written) => {
    c.docs.add(p.document_id);
    c.sure ||= p.sure;
    for (const x of folk.get(`${p.document_id}|${p.chain.join('>')}`) ?? []) c.folk.add(x);
    for (const x of kids.get(`${p.document_id}|${p.chain.join('>')}`) ?? []) c.kids.add(x);
    for (const [doc, r] of rowsOf(p)) sit(c, doc, r);
    for (const [name, n] of p.as) add(c.written, name, n);
    const both = merged(c.chain, p.chain);
    if (both) c.chain = both;
    else if (dateOf(p.document_id) > c.date) c.chain = p.chain;
    if (dateOf(p.document_id) > c.date) c.date = dateOf(p.document_id);
    of.set(`${p.document_id}|${p.chain.join('>')}`, c);
  };
  const found = (p: Path, unclear?: boolean): Cluster => {
    const c: Cluster = {
      chain: p.chain,
      date: dateOf(p.document_id),
      docs: new Set(),
      folk: new Set(),
      rows: new Map(),
      written: new Map(),
      kids: new Set(),
      ...(unclear ? { unclear } : {}),
    };
    byName.set(p.chain.at(-1)!, [...(byName.get(p.chain.at(-1)!) ?? []), c]);
    return c;
  };
  // The fullest paths first: what says less is then held against them.
  const order = [...paths.values()].sort(
    (a, b) =>
      b.chain.length - a.chain.length ||
      Number(b.listed) - Number(a.listed) ||
      dateOf(b.document_id).localeCompare(dateOf(a.document_id)) ||
      a.document_id.localeCompare(b.document_id),
  );
  const sameName = new Map<string, Written[]>();
  for (const p of order) sameName.set(p.chain.at(-1)!, [...(sameName.get(p.chain.at(-1)!) ?? []), p]);
  /**
   * The same unit under others: moved. Every company of a group has its "Finance", so it is only believed where the
   * outermost is one and the same, no source has it in both places, and some of its people came along if any are told.
   */
  const isMoved = (p: Written, c: Cluster): boolean => {
    if (c.chain[0] !== p.chain[0] || c.date === dateOf(p.document_id)) return false;
    const here = sameName.get(p.chain.at(-1)!)!;
    const both = here.some(
      (x) => agree(x.chain, c.chain) && here.some((y) => y.document_id === x.document_id && agree(y.chain, p.chain)),
    );
    const own = folk.get(`${p.document_id}|${p.chain.join('>')}`);
    return !both && (!own || !c.folk.size || [...own].some((x) => c.folk.has(x)));
  };
  const canBe = (p: Path, c: Cluster) =>
    agree(p.chain, c.chain) &&
    !another(p.chain, c) &&
    (p.chain.length === 1 || p.chain.join('>') === c.chain.join('>') || !two(rowsOf(p), c.rows));
  const open: Written[] = [];
  for (const p of order) {
    yield;
    const same = byName.get(p.chain.at(-1)!) ?? [];
    const fits = same.filter((c) => canBe(p, c));
    const [exact, ...more] = fits.filter((c) => c.chain.join('>') === p.chain.join('>'));
    if (exact && !more.length) joins(exact, p);
    else if (fits.length === 1) joins(fits[0]!, p);
    else if (fits.length > 1) open.push(p);
    else {
      const moved = same.filter((c) => p.chain.length > 1 && !c.docs.has(p.document_id) && isMoved(p, c));
      joins(moved.length === 1 ? moved[0]! : found(p), p);
    }
  }
  // "Information Technology > Information Security" of one source, and "Group Services > Information Security" of another:
  // where the first lies is known from a third, and with that the two are one. What lies over it may itself be told only
  // when two others have been found to be one: gone through until no more are.
  const full = (chain: readonly string[], n = 0): readonly string[] => {
    const above = chain.length > 1 ? chain.slice(0, -1) : chain;
    const over = (byName.get(above.at(-1)!) ?? []).filter((c) => !c.unclear && agree(above, c.chain));
    if (n > DEEPEST || over.length !== 1) return chain;
    const its = over[0]!.chain;
    if (chain.length === 1) return its.length > 1 ? full(its, n + 1) : chain;
    const top = full(its, n + 1);
    return top.includes(chain.at(-1)!) ? chain : [...top, chain.at(-1)!];
  };
  const asOne = (name: string, c: Cluster): boolean => {
    const chain = c.chain.length > 1 ? full(c.chain) : c.chain;
    if (chain.length <= c.chain.length) return false;
    const same = byName.get(name)!.filter((d) => d !== c && agree(chain, d.chain) && !two(c.rows, d.rows));
    if (same.length !== 1) return false;
    const into = same[0]!;
    into.chain = merged(chain, into.chain)!;
    if (c.date > into.date) into.date = c.date;
    for (const d of c.docs) into.docs.add(d);
    for (const x of c.folk) into.folk.add(x);
    for (const x of c.kids) into.kids.add(x);
    for (const [doc, r] of c.rows) sit(into, doc, r);
    for (const [n, uses] of c.written) add(into.written, n, uses);
    for (const [k, x] of of) if (x === c) of.set(k, into);
    byName.set(
      name,
      byName.get(name)!.filter((d) => d !== c),
    );
    return true;
  };
  for (let more = true; more; ) {
    more = false;
    for (const [name, all] of byName) {
      if (all.length < 2) continue;
      for (const c of all) more = (byName.get(name)!.includes(c) && asOne(name, c)) || more;
      yield;
    }
  }
  yield;
  const nearest = homes(of, sources);
  for (const p of open) {
    const name = p.chain.at(-1)!;
    const fits = byName.get(name)!.filter((c) => !c.unclear && canBe(p, c));
    const one = nearest(fits, p.document_id);
    joins(one ?? byName.get(name)!.find((c) => c.unclear) ?? found(p, true), p);
  }

  yield;
  const { units, made } = asUnits(byName);
  yield;
  const names = new Map<string, Unit[]>();
  for (const u of units)
    for (const n of u.names.keys()) names.set(plain(n), [...new Set([...(names.get(plain(n)) ?? []), u])]);
  const own = new Map<Unit, Cluster>([...made].map(([c, u]) => [u, c]));

  /** Units by the letters the parts of their names begin with. */
  const begun = new Map<string, Unit[]>();
  for (const u of units)
    if (!u.unclear)
      for (const c of new Set(beginnings(parts.get(u.name) ?? []))) begun.set(c, [...(begun.get(c) ?? []), u]);
  const shortFor = new Map<string, Unit[]>();
  const called = (name: string): Unit[] => {
    const p = plain(bare(proper(name)));
    if (p.length < 2) return [];
    const exact = names.get(p) ?? names.get(long(p, ''));
    if (exact?.length) return exact.filter((u) => !u.unclear || exact.length === 1);
    const had = shortFor.get(p);
    if (had) return had;
    const like = (begun.get(p[0]!) ?? []).map((u) => ({ u, n: shortOf(p, parts.get(u.name) ?? []) }));
    const top = Math.max(...like.map((x) => x.n), 0);
    const found = top >= SURELY_SHORT ? like.filter((x) => x.n === top).map((x) => x.u) : [];
    shortFor.set(p, found);
    return found;
  };
  const namedIn = (name: string, doc: string): Unit | null => {
    const { path } = words.read([proper(name)]);
    if (path.length > 1) {
      const chain = meant(path.map(plain), doc);
      const fits = (names.get(chain.at(-1)!) ?? called(chain.at(-1)!)).filter((u) => agree(chain, own.get(u)!.chain));
      if (fits.length) return fits.length === 1 ? fits[0]! : unitNear(fits, doc);
    }
    const all = called(name);
    return all.length === 1 ? all[0]! : unitNear(all, doc);
  };
  const unitNear = (all: Unit[], doc: string): Unit | null => {
    const c = nearest(
      all.map((u) => own.get(u)!),
      doc,
    );
    return c ? made.get(c)! : null;
  };
  return {
    units,
    called,
    exactly: (name) => (names.get(plain(bare(name))) ?? []).filter((u) => !u.unclear),
    named: namedIn,
    at(path, doc, held) {
      const { path: read, post } = words.read(path.map(proper));
      const chain = meant(read.map(plain), doc);
      const c = of.get(`${doc}|${chain.join('>')}`);
      // "총무부장" of 가온상사, that has a 총무부: the post is of the unit it names.
      const title = held && !post ? words.titleOf(held) : null;
      const its =
        title &&
        (names.get(plain(title.unit)) ?? []).filter((u) => !u.unclear && goesThrough(own.get(u)!.chain, chain));
      if (its?.length === 1) return { unit: its[0]!, post: title!.post };
      return { unit: c && read.length ? made.get(c)! : null, post };
    },
  };
}
/** Whether a chain goes through all of another, in its order, and on to a unit of its own. */
const goesThrough = (chain: readonly string[], over: readonly string[]): boolean => {
  let k = 0;
  for (const x of chain.slice(0, -1)) if (x === over[k]) k++;
  return k === over.length;
};
/** So many units under a name, and none in common, make two bodies of it; or so many under the one, and nothing known of the other. */
const APART = 2;
const APART_BY_FAR = 5;
/** So many people in each of two lists of a unit, and nobody in both. */
const APART_FOLK = 3;
/** No organisation is so deep: a circle of names is left. */
const DEEPEST = 16;
/** From here on a source that is no list means it when it has one unit in another. */
const SAID_OFTEN = 3;
const SURELY_SHORT = 0.85;
const SAME_NUMBER = 0.75;

// ───────────────────────── words ─────────────────────────

/**
 * A path read against the names the sources write by themselves: "정보처 운영과" is two units where both are known, "운영과장"
 * a unit and the post that heads it, "부사장" a post of the unit before it.
 */
function vocabulary(placed: readonly Placed[], named: readonly Named[], posts: ReadonlySet<string>) {
  const known = new Set<string>();
  const several = new Set<string>();
  const learn = (name: string) =>
    /\s/.test(bare(name).trim()) ? several.add(bare(name)) : known.add(plain(bare(name)));
  for (const p of placed) if (p.listed) p.units.forEach(learn);
  for (const n of named) for (const x of [n.name, n.under, ...n.short, ...n.was]) if (x && !/\s/.test(x)) learn(x);
  // "가온상사 총무팀" is two units, each written by itself elsewhere. Names in English have several words as a rule: "Platform
  // Engineering" is one, whatever else is called Engineering, unless some source has the one within the other.
  const inside = new Set<string>();
  const lie = (path: readonly string[]) =>
    path.forEach((x, i) => {
      for (const up of path.slice(0, i)) inside.add(`${plain(bare(up))}>${plain(bare(x))}`);
    });
  for (const p of placed) lie(p.units);
  for (const n of named) if (n.under) lie([n.under, n.name]);
  const parted = (words: readonly string[]) =>
    words.some((_, i) => i && inside.has(`${plain(words.slice(0, i).join(''))}>${plain(words.slice(i).join(''))}`));
  // What begins with a unit is one that lies in it, though nothing else names it by itself ("가온상사 본사"). The end of a
  // unit's name may be a shorter name of it, and is a unit's all the same.
  const alone = [...known];
  const isUnit = (words: readonly string[]) => {
    const w = plain(words.join(''));
    return known.has(w) || (w.length > 2 && alone.some((n) => n.endsWith(w)));
  };
  const [leads, tails] = [new Set<string>(), new Set<string>()];
  const begun = (words: readonly string[]): boolean => {
    let to = words.length - 1;
    while (to > 0 && !isUnit(words.slice(0, to))) to--;
    if (!to) return false;
    let from = to + 1;
    while (from < words.length && !known.has(plain(words.slice(from).join('')))) from++;
    tails.add(plain(words.slice(to, from).join('')));
    leads.add(plain(words.slice(0, to).join('')));
    return true;
  };
  for (const name of several) {
    const words = name.split(/\s+/);
    if (HANGUL.test(name) ? words.every((w) => known.has(plain(w))) || begun(words) : parted(words)) continue;
    known.add(plain(name));
  }
  // Posts as they end a title: what is left of "본부장" after 본부.
  const ending = byEnds(posts);
  const titles = new Map<string, { unit: string; post: string } | null>();
  const titleOf = (word: string) => {
    const w = plain(word);
    if (!titles.has(w)) {
      let hit: { unit: string; post: string } | null = null;
      for (let n = w.length - 1; n >= 2 && !hit; n--) {
        const unit = w.slice(0, n);
        if (!known.has(unit)) continue;
        for (const post of ending(w.slice(n)))
          if (titled(unit, post) === w) hit = { unit: word.slice(0, word.length - (w.length - n)).trim(), post };
      }
      titles.set(w, hit);
    }
    return titles.get(w)!;
  };
  // A unit a sentence names in one word, once it is sure that it is no title.
  for (const p of placed)
    if (!p.listed)
      for (const u of p.units) if (!/\s/.test(u) && !posts.has(u) && !titleOf(bare(u))) known.add(plain(bare(u)));
  titles.clear();
  /** What each unit lies in, by its name. */
  const holders = new Map<string, string[]>();
  for (const pair of inside) {
    const [up, unit] = pair.split('>') as [string, string];
    holders.set(unit, [...(holders.get(unit) ?? []), up]);
  }
  const isBrief = (word: string, rest: readonly string[]) => {
    const next = plain(rest.join(''));
    if (word.length < 2) return false;
    for (let n = 0; n <= next.length; n++)
      if (holders.get(next.slice(0, n))?.some((up) => up !== word && up.includes(word))) return true;
    return false;
  };
  const split = (name: string): string[] => {
    const all = name.split(/\s+/).filter(Boolean);
    if (all.length < 2 || known.has(plain(name))) return [name];
    // The fewest pieces that are all known, the last of them a title at most.
    type Way = { pieces: string[]; cost: number };
    const best: Array<Way | undefined> = [{ pieces: [], cost: 0 }];
    for (let to = 1; to <= all.length; to++)
      for (let from = to - 1; from >= 0; from--) {
        const piece = all.slice(from, to).join(' ');
        // "가온상사 총무팀장" is a unit and a title; "Head of Sales" is one title.
        const title = !(HANGUL.test(piece) && to - from > 1) && !!titleOf(piece);
        const fine =
          known.has(plain(piece)) ||
          (from ? tails : leads).has(plain(piece)) ||
          (to === all.length && (title || posts.has(piece)));
        // A shorter name of what holds the next piece elsewhere: "에어로 엔진사업부", where 한울에어로 has one.
        const brief = !from && to === 1 && isBrief(plain(piece), all.slice(1));
        if (!best[from] || !(fine || brief)) continue;
        const cost = best[from]!.cost + (fine ? 1 : 3);
        if (!best[to] || best[to]!.cost > cost) best[to] = { pieces: [...best[from]!.pieces, piece], cost };
      }
    return best[all.length]?.pieces ?? [name];
  };
  const cache = new Map<string, string[]>();
  const pieces = (name: string) => {
    const had = cache.get(name) ?? split(bare(name));
    cache.set(name, had);
    return had;
  };
  return {
    known,
    titleOf,
    read(units: readonly string[]): { path: string[]; post: string | null } {
      const path = units.flatMap(pieces);
      const last = path.at(-1);
      if (last && !known.has(plain(last))) {
        const t = titleOf(last);
        if (t) return { path: [...path.slice(0, -1), t.unit], post: t.post };
        if (path.length > 1 && posts.has(last)) return { path: path.slice(0, -1), post: last };
      }
      return { path, post: null };
    },
  };
}

// ───────────────────────── short names ─────────────────────────

/** Bits of evidence that make one name another's, and by how many it has to be ahead of the next name it could be for. */
const ENOUGH = 5;
const AHEAD = 2;
/**
 * What the form of a name says by itself. "품관팀" is made by cutting words short and is a name of nothing else; "3공장"
 * gives the number, which is what tells it from the others. "정보팀" is made of whole words, and may as well be a team of
 * its own beside 정보보안팀. One piece of a name, or its end ("에어로", "작업본부"), says nothing until people bear it out.
 */
const CUT = 5;
const WHOLE = 2.5;
/** And that no other name could be meant. */
const LONE = 2;
function formOf(s: string, n: string, p: readonly string[]): number | null {
  if (shortOf(s, p) > 0) return cut(s, p) ? CUT : WHOLE;
  return holds(s, p) || n.endsWith(s) ? 0 : null;
}
/** How many of a unit's people a list of another time still has. */
const STAYS = 0.6;
const LOG_STAYS = 2;
/** How often a source that names a unit leaves a part of it out. */
const LEFT_OUT = 0.2;
/** Two names with nothing alike are one unit renamed only where most of the people are the same. */
const RENAMED_SHARE = 0.6;
const RENAMED_LEAST = 4;

function* longNames(
  raw: readonly Path[],
  named: readonly Named[],
  words: ReturnType<typeof vocabulary>,
  parts: ReadonlyMap<string, string[]>,
): Steps<(name: string, doc: string) => string> {
  const given = new Map<string, Set<string>>();
  for (const n of named) {
    const { path } = words.read([n.name]);
    const own = path.at(-1);
    if (own) for (const s of [...n.short, ...n.was]) put(given, plain(s), plain(own));
  }
  const docs = new Map<string, Set<string>>();
  /** Where each name stands: in which source, right under what. */
  const spots = new Map<string, Set<string>>();
  const written = new Map<string, string>();
  const kids = new Map<string, Set<string>>();
  /** What lies right under a unit, as one name has it: "가온상사|지원본부". */
  const next = new Map<string, Set<string>>();
  const folk = new Map<string, Set<string>>();
  /** For each name, who sits in it by the unit right under it that they are in; by nothing, who sits in it itself. */
  const seated = new Map<string, Map<string, Set<string>>>();
  const everybody = new Map<string, number>();
  for (const p of raw) {
    yield;
    p.chain.forEach((n, k) => {
      put(docs, n, p.document_id);
      if (p.listed) put(spots, n, `${p.document_id}|${p.chain[k - 1] ?? ''}`);
      if (!written.has(n)) written.set(n, p.written[k]!);
      p.chain.slice(k + 1).forEach((x, j) => {
        put(kids, n, x);
        put(next, `${n}|${p.chain[k + j]}`, x);
      });
    });
    if (p.person) {
      add(everybody, plain(p.person));
      p.chain.forEach((n, k) => {
        put(folk, n, plain(p.person!));
        const by = seated.get(n) ?? new Map<string, Set<string>>();
        put(by, p.chain[k + 1] ?? '', plain(p.person!));
        seated.set(n, by);
      });
    }
  }
  /** One lies in the other somewhere. With a number it may be the same said again, longer: "제2생산공장 제2공장". */
  const nested = (s: string, n: string) => !/\d/.test(s) && !!(kids.get(n)?.has(s) || kids.get(s)?.has(n));
  const names = [...docs.keys()];
  const people = [...everybody.values()].reduce((a, b) => a + b, 0);
  /** How likely two people taken at random are called the same. */
  const chance = [...everybody.values()].reduce((a, n) => a + (n / people) ** 2, 0) || 0;
  const holding = new Map<string, number>();
  for (const set of kids.values()) for (const k of set) add(holding, k);

  /** Who sits in the parts of a unit that another name has too, by what they are called or by somebody in them; and how many in each of the others. */
  const partsOf = (name: string, other: string) => {
    const there = folk.get(other);
    const all = [...(seated.get(name) ?? [])];
    const has = ([u, who]: readonly [string, Set<string>]) =>
      (u ? kids.get(other)?.has(u) : seated.get(other)?.has('')) || [...who].some((x) => there?.has(x));
    return {
      name,
      all: all.length,
      both: new Set(all.filter(has).flatMap(([, who]) => [...who])),
      gone: all.filter((x) => !has(x)).map(([, who]) => who.size),
    };
  };
  /** How much more the people and teams under two names speak for one unit than for two, in bits; below nothing, against it. */
  const bits = (s: string, n: string): number => {
    const [a, b] = [partsOf(s, n), partsOf(n, s)];
    const [few, many] = a.both.size <= b.both.size ? [a, b] : [b, a];
    // Of one unit most of the shorter list are on the longer; of two, those who happen to be called the same.
    const byChance = Math.min(0.5, Math.max(1e-3, (folk.get(many.name)?.size ?? 0) * chance));
    let said = 0;
    if (many.both.size)
      for (const x of few.both)
        said += many.both.has(x) ? Math.log2(STAYS / byChance) : Math.log2((1 - STAYS) / (1 - byChance));
    // A chart of a whole group names the heads of its companies, and a list of its head office none of them: a part that is
    // not in the other at all was left out of it, or everybody in it has gone.
    for (const n of (a.all <= b.all ? a : b).gone) said += Math.log2(LEFT_OUT + (1 - LEFT_OUT) * (1 - STAYS) ** n);
    return said + build(s, n, s, n, new Set());
  };
  /**
   * How far what lies under two names is built alike, from the top: a unit both have speaks for them by how few others have
   * one, and is looked into; one that only one of them has speaks against them once, whatever lies under it.
   */
  const build = (s: string, n: string, inS: string, inN: string, seen: Set<string>): number => {
    const [c, d] = [next.get(`${s}|${inS}`) ?? [], next.get(`${n}|${inN}`) ?? []].map((x) => new Set(x));
    const [less, more] = c!.size <= d!.size ? [c!, kids.get(n)] : [d!, kids.get(s)];
    let said = 0;
    for (const k of less) {
      if (seen.has(k)) continue;
      seen.add(k);
      if (more?.has(k)) said += Math.log2(Math.max(2, kids.size / holding.get(k)!)) + build(s, n, k, k, seen);
      else said += 1 - LOG_STAYS;
    }
    return said;
  };
  // What is short for a name, or a piece of it, begins as one of its parts does or ends as it does.
  const [begun, ended] = [new Map<string, number[]>(), new Map<string, number[]>()];
  const partsIn = names.map((n) => parts.get(written.get(n)!) ?? []);
  names.forEach((n, i) => {
    for (const c of new Set(beginnings(partsIn[i]!))) begun.set(c, [...(begun.get(c) ?? []), i]);
    ended.set(n.at(-1)!, [...(ended.get(n.at(-1)!) ?? []), i]);
  });
  const likely = (s: string) =>
    [...new Set([...(begun.get(s[0]!) ?? []), ...(ended.get(s.at(-1)!) ?? [])])].sort((a, b) => a - b);
  const long = new Map<string, string>();
  const told = new Set([...given.values()].flatMap((g) => [...g]));
  // The longest first, so that two names a short one could be for are known to be one by then.
  for (const s of [...names].sort((a, b) => b.length - a.length)) {
    if (given.has(s)) continue;
    yield;
    // Side by side in one source they are two units.
    const together = (n: string) => [...(spots.get(n) ?? [])].some((d) => spots.get(s)?.has(d));
    const alike = likely(s)
      .flatMap((i) => {
        const n = names[i]!;
        const form = n.length > s.length ? formOf(s, n, partsIn[i]!) : null;
        if (form === null || together(n) || nested(s, n)) return [];
        return [{ n: long.get(n) ?? n, form, b: form + bits(s, n) }];
      })
      .sort((x, y) => y.b - x.b);
    const best = alike[0];
    if (!best || best.n === s) continue;
    const others = alike.filter((x) => x.n !== best.n);
    const alone = best.form > 0 && !others.some((x) => x.form > 0 || best.form < CUT) ? LONE : 0;
    if (best.b + alone >= ENOUGH && best.b - (others[0]?.b ?? 0) >= AHEAD) long.set(s, best.n);
  }
  // Renamed: another name, nearly the same people, and no source that has both. The name fewer sources have is taken for the
  // other: where the unit lies is known by the one it has in most.
  const peopled = names.filter((n) => (folk.get(n)?.size ?? 0) >= RENAMED_LEAST);
  for (const s of [...peopled].sort((a, b) => docs.get(a)!.size - docs.get(b)!.size)) {
    if (given.has(s) || told.has(s) || long.has(s)) continue;
    yield;
    const a = folk.get(s)!;
    const like = peopled.filter((n) => {
      const b = folk.get(n)!;
      if (n === s || long.has(n) || given.has(n) || [...docs.get(n)!].some((d) => docs.get(s)!.has(d))) return false;
      return [...a].filter((x) => b.has(x)).length / Math.max(a.size, b.size) >= RENAMED_SHARE;
    });
    if (like.length === 1 && long.get(like[0]!) !== s) long.set(s, like[0]!);
  }
  return (name, doc) => {
    const told = given.get(name);
    const one = told?.size === 1 ? [...told][0]! : undefined;
    // "위원회" for one committee in one source is no name of it elsewhere: only where nothing else goes by it.
    const next = one && !(docs.get(name)?.has(doc) && docs.get(one)?.has(doc) && !told) ? one : long.get(name);
    return next && next !== name ? (long.get(next) ?? next) : name;
  };
}

// ───────────────────────── where a source is at home ─────────────────────────

/** Of several units of one name, the one that lies where the rest of the source does, or in the body that issued it. */
function homes(of: ReadonlyMap<string, Cluster>, sources: ReadonlyMap<string, Issued>) {
  const home = new Map<string, Map<string, number>>();
  for (const [k, c] of of) {
    const doc = k.slice(0, k.indexOf('|'));
    const h = home.get(doc) ?? new Map<string, number>();
    for (let n = 1; n < c.chain.length; n++) add(h, c.chain.slice(0, n).join('>'));
    home.set(doc, h);
  }
  return (fits: Cluster[], doc: string): Cluster | null => {
    if (fits.length < 2) return fits[0] ?? null;
    const h = home.get(doc);
    const told = sources.get(doc)?.told ?? '';
    const scored = fits
      .map((c) => {
        const over = c.chain.slice(0, -1);
        const near = over.reduce((n, _, i) => n + (h?.get(c.chain.slice(0, i + 1).join('>')) ?? 0) * (i + 1), 0);
        return {
          c,
          n:
            near +
            (told?.includes(over.at(-1) ?? '\n') ? ISSUER : 0) +
            over.filter((x) => told.includes(x)).length * ISSUER,
        };
      })
      .sort((a, b) => b.n - a.n);
    return scored[0]!.n > 0 && scored[0]!.n >= scored[1]!.n * 1.5 ? scored[0]!.c : null;
  };
}
/** The name of a body in the title of a source, or as who issued it, against units it merely mentions. */
const ISSUER = 100;

function asUnits(byName: ReadonlyMap<string, Cluster[]>) {
  const made = new Map<Cluster, Unit>();
  const unitOf = (c: Cluster): Unit => {
    const had = made.get(c);
    if (had) return had;
    const u: Unit = {
      key: `${c.unclear ? '?' : ''}${c.chain.join('>')}`,
      name: most(c.written),
      parent: null,
      names: c.written,
      ...(c.unclear ? { unclear: true } : {}),
    };
    made.set(c, u);
    for (let n = c.chain.length - 1; n > 0 && !c.unclear; n--) {
      const above = c.chain.slice(0, n);
      const up = (byName.get(above.at(-1)!) ?? []).filter((x) => x !== c && !x.unclear && agree(above, x.chain));
      const exact = up.filter((x) => x.chain.length === above.length);
      const one = exact.length === 1 ? exact[0] : up.length === 1 ? up[0] : undefined;
      if (one && !one.chain.includes(c.chain.at(-1)!)) {
        u.parent = unitOf(one);
        break;
      }
    }
    return u;
  };
  return { units: [...byName.values()].flat().map(unitOf), made };
}
