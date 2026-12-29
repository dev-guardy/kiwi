/**
 * Whom a source means by what it writes (people/): "인사팀장", "the DPO", "McAllister", "각 공장 안전담당", "HR" under the heading of
 * one company of several. A plan names nobody in full, and a task nobody is tied to is on nobody's page. What is meant is
 * told by where it is said: by the headings it stands under, by whoever else is in the source, by who issued it. Where
 * two could be meant it is left open, for a task on the wrong page is worse than one on none. Pure.
 */
import { folded, type Names } from './names.ts';
import { partsPlain } from './parts.ts';
import type { Meant, Person, Posts, Role } from './resolve.ts';
import { joins, plain, shortOf } from './short.ts';
import { byEnds, type Named, over, titled, type Unit, type UnitsFound, under } from './units.ts';

/** Where something is said: the source, and the headings over it or the sheet it is on, the outermost first. */
export interface Spot {
  doc: string;
  over?: readonly string[] | undefined;
}
type InPost = { unit: Unit; post: string };

/** "각 팀장", "각 회사의 정보보안팀장", "each regional manager": said of every one there is. */
const EACH = /^(?:각|모든|each|every|all)\s+/i;

/** "head of the Data Protection team", "Chair of the Privacy Forum". */
const OF = /^(?:the\s+)?(\S.*?)\s+of\s+(?:the\s+)?(\S.*)$/i;
const HEAD = /^(?:head|lead|leader|chief)$/i;
/** "품질보증팀장", "연구소의 장", "Payroll lead". */
const HEAD_OF = /^(.+?)(?:의)?\s*(?:장|head|lead)$/i;

/** "1공장, 2공장", "Payroll and Accounts Payable". */
const BETWEEN = /\s*[,;/&]\s*|\s+(?:및|또는|and|or)\s+/;

/** From here on a short form is one of this very name: only its end, or a small word, is left out. */
const SURELY_SHORT = 0.85;

/** Words a name in a longer telling has at the most: "Daan van der Berg". */
const NAME_WORDS = 4;

interface Known {
  units: UnitsFound;
  /** The roles a source lays down, as they are written there, by the source. */
  roles: ReadonlyMap<string, readonly string[]>;
  role: (name: string) => Role;
  people: readonly Person[];
  byName: ReadonlyMap<string, Person[]>;
  names: Names;
  posts: Posts;
  /** Where a source speaks from: the units it lists people of, and the one that issued it. */
  homes: ReadonlyMap<string, ReadonlySet<Unit>>;
  issuer: ReadonlyMap<string, Unit>;
  parts: ReadonlyMap<string, string[]>;
}

export interface Actors {
  whom(said: string | null, spot: Spot, among?: ReadonlySet<Person>): Meant[];
  /** Once it is known who holds each role: one that is nobody's is told by its name again, like any other. */
  rolesAre(holds: ReadonlyMap<string, readonly Meant[]>): void;
}

export function actors({ units, roles, role, people, byName, names, posts: p, homes, issuer, parts }: Known): Actors {
  const { posts, held, heads } = p;
  const laidDown = new Set([...roles.values()].flat().map(plain));
  /** The words a name is made of, without those that only hold them together. */
  const wordsIn = once((name): string[] => (parts.get(name) ?? partsPlain(name)).filter((w) => !joins(w)));
  const inside = new Map<Unit, Unit[]>();
  for (const u of units.units) if (u.parent) inside.set(u.parent, [...(inside.get(u.parent) ?? []), u]);
  const written = new Map([...posts].reverse().map((p) => [plain(p), p]));
  const ending = byEnds(written.values());
  const order = new Map([...written.keys()].map((p, i) => [p, i]));
  const isHeld = ({ unit, post }: InPost) => !!held.get(unit)?.has(plain(post));
  /** What whoever is in a post is called with their unit: 정보보안팀장. */
  const titles = new Map<string, InPost[]>();
  for (const [unit, own] of held)
    if (!unit.unclear)
      for (const name of unit.names.keys())
        for (const post of own) {
          const t = titled(name, post);
          if (t !== post) titles.set(t, [...(titles.get(t) ?? []), { unit, post: written.get(post) ?? post }]);
        }
  // What a name comes to wherever it is said is worked out once: plans say the same few hundred over and over.
  const everyOne = once(endingSo);
  const whom = once(allCalled);
  const unitWithin = once(withinBody);
  const shortFor = once((said) =>
    (begunSo.get(plain(said)[0] ?? '') ?? []).flatMap((name) => {
      const n = shortOf(said, wordsIn(name));
      return n >= SURELY_SHORT ? [{ name, n }] : [];
    }),
  );
  /** The units each post is held in. */
  const having = new Map<string, Unit[]>();
  for (const [unit, own] of held)
    if (!unit.unclear) for (const post of own) having.set(post, [...(having.get(post) ?? []), unit]);
  /** Roles and posts by the letter they begin with, with which every short form of them begins as well. */
  const begunSo = new Map<string, string[]>();
  for (const name of new Set([...[...roles.values()].flat(), ...written.values()]))
    for (const c of new Set(
      wordsIn(name)
        .slice(0, 2)
        .map((w) => plain(w)[0] ?? ''),
    ))
      begunSo.set(c, [...(begunSo.get(c) ?? []), name]);
  /** Who has a place in each source, and the posts somebody has: "담당" with a number beside it is of a desk. */
  const company = new Map<string, Set<Person>>();
  const manned = new Set<string>();
  const grades = new Set<string>();
  for (const person of people)
    for (const { row, post, bare } of person.places) {
      if (row.said.rank) grades.add(plain(row.said.rank));
      company.set(row.document_id, (company.get(row.document_id) ?? new Set()).add(person));
      for (const x of [post, bare]) if (x) manned.add(plain(x));
    }

  const { exactly } = units;

  /** The body a part of a source is of: the unit its nearest heading names in full ("한울에어로 2027년 일정"). */
  const parted = new Map<string, Unit | null>();
  function partOf({ over: headings }: Spot): Unit | null {
    if (!headings?.length) return null;
    const key = headings.join('\n');
    const had = parted.get(key);
    if (had !== undefined) return had;
    const named = (heading: string): Unit | null => {
      const words = heading.split(/\s+/).filter(Boolean).slice(0, HEADING_WORDS);
      for (let n = words.length; n > 0; n--)
        for (let i = 0; i + n <= words.length; i++) {
          const all = exactly(words.slice(i, i + n).join(' '));
          if (all.length === 1) return all[0]!;
        }
      return null;
    };
    let found: Unit | null = null;
    for (let i = headings.length - 1; i >= 0 && !found; i--) found = named(headings[i]!);
    parted.set(key, found);
    return found;
  }

  /** Of several, those that lie where the words stand: in the body the heading names, or where the source is from. */
  const near = <T extends { unit: Unit }>(all: T[], spot: Spot): T[] => {
    if (all.length < 2) return all;
    const part = partOf(spot);
    const own = part ? all.filter((x) => under(x.unit, part)) : [];
    if (own.length) return own;
    const home = homes.get(spot.doc) ?? new Set<Unit>();
    const at = all.filter((x) => home.has(x.unit));
    return at.length ? at : all.filter((x) => [...home].some((h) => under(x.unit, h) || under(h, x.unit)));
  };

  /** "공장장" by itself in a source of one body: that body's, or its head office's, or else of what it lies in. */
  const atHome = (said: string, spot: Spot): InPost | null => {
    const from = partOf(spot) ?? issuer.get(spot.doc);
    const post = written.get(plain(said));
    if (!from || !post) return null;
    for (const u of [...over(from)].flatMap((o) => [o, ...(o === from ? (inside.get(o) ?? []) : [])]))
      if (isHeld({ unit: u, post })) return { unit: u, post };
    return null;
  };

  /** "인사팀장": what it can be of. Of the units of that name, those that have somebody in the post; or else all of them. */
  const titledSo = (said: string): InPost[] => {
    const word = plain(said);
    const now = titles.get(word);
    if (now) return now;
    // 본부장 of 영업본부: what the one ends with and the other begins with is said once.
    const all: Array<InPost & { at: number }> = [];
    for (let n = 1; n < word.length; n++) {
      const of = exactly(word.slice(0, n));
      if (of.length)
        for (const post of ending(word.slice(n)))
          if (titled(word.slice(0, n), post) === word)
            all.push(...of.map((unit) => ({ unit, post, at: order.get(plain(post))! })));
    }
    return [...new Map(all.sort((a, b) => a.at - b.at).map(({ unit, post }) => [unit, { unit, post }])).values()];
  };

  let holds: ReadonlyMap<string, readonly Meant[]> | null = null;
  /** Whether somebody is known to have a role: "the Minister is the Ministry", as a sentence was read, says of nobody who it is. */
  const isSomebody = (key: string, deep = 0): boolean =>
    !holds ||
    !!holds
      .get(key)
      ?.some(
        (m) => 'person' in m || 'post' in m || ('role' in m && deep < ROLES_DEEP && isSomebody(m.role.key, deep + 1)),
      );

  const cache = new Map<string, Meant[] | null>();
  const meant = (said: string, spot: Spot, among?: ReadonlySet<Person>): Meant[] | null => {
    const key = `${spot.doc}\n${said}\n${among ? 1 : 0}\n${spot.over?.join('\n') ?? ''}`;
    const had = cache.get(key);
    if (had !== undefined) return had;
    const laid = laidDown.has(plain(said));
    const found =
      laid && isSomebody(plain(said))
        ? [{ role: role(said) }]
        : ((EACH.test(said) ? each(said, spot) : one(said, spot, among)) ?? (laid ? [{ role: role(said) }] : null));
    cache.set(key, found);
    return found;
  };

  return {
    whom: (said, spot, among) =>
      said ? (meant(said, spot, among) ?? together(said, spot, among) ?? [{ role: role(said) }]) : [],
    rolesAre(all) {
      holds = all;
      cache.clear();
    },
  };

  /** Several in one breath, where each of them is somebody. */
  function together(said: string, spot: Spot, among?: ReadonlySet<Person>): Meant[] | null {
    const each = said.split(BETWEEN).filter(Boolean);
    if (each.length < 2) return null;
    const all = each.map((x) => meant(x, spot, among));
    return all.every((x) => x) ? all.flatMap((x) => x!) : null;
  }

  /**
   * Every one there is of what is said: "각 생산팀 안전담당" the post in each unit whose name ends so, "각 사 재무팀" the unit in
   * each body. A word before it that ends no unit's name ("사", "회사의") only says that all of them are meant; and where
   * there is but one, it is not known whose the others are.
   */
  function each(said: string, spot: Spot): Meant[] | null {
    // What stands in brackets behind it is of some of them: "각 지점장(본사는 총무팀장)".
    const words = said
      .replace(EACH, '')
      .replace(/\s*[(（].*$/, '')
      .split(/\s+/);
    if (words.length > NAME_WORDS) return null;
    if (laidDown.has(plain(words.join('')))) return [{ role: role(words.join(' ')) }];
    for (let i = 0; i < words.length; i++) {
      const all = everyOne(words.slice(i).join(' ')).filter((x) => !('post' in x) || manned.has(plain(x.post)));
      if (!all.length) continue;
      const kind = plain(words[i - 1] ?? '');
      const of = kind ? all.filter((x) => [...over(x.unit)].some((u) => endsSo(u, kind))) : all;
      const found = of.length ? around(of, spot) : all;
      return found.length > (kind ? 1 : 0) ? found : null;
    }
    return null;
  }
  /** Whether a unit is of a kind: 창원공장 of 공장. One syllable has to be a word of its name: 가온상사 is no 사. */
  function endsSo(u: Unit, kind: string): boolean {
    return kind.length > 1 ? plain(u.name).endsWith(kind) : plain(wordsIn(u.name).at(-1) ?? '') === kind;
  }
  /** Those where the source is from; or else in the smallest body around it that has several of them. */
  function around<T extends { unit: Unit }>(all: T[], spot: Spot): T[] {
    const own = near(all, spot);
    if (own.length) return own;
    const bodies = [...(homes.get(spot.doc) ?? [])].flatMap((h) => [...over(h)]);
    const having = bodies.map((b) => all.filter((x) => under(x.unit, b))).filter((some) => some.length > 1);
    return having.sort((a, b) => a.length - b.length)[0] ?? [];
  }
  function endingSo(name: string): Array<InPost | { unit: Unit }> {
    const word = plain(name);
    // One syllable ends every other title there is.
    if (word.length < 2) return [];
    const titled = [...titles].flatMap(([t, all]) => (t.endsWith(word) ? all : []));
    if (titled.length) return titled;
    const post = written.get(word);
    if (post && having.has(word)) return having.get(word)!.map((unit) => ({ unit, post }));
    // The longest post it ends with, in the units whose names end with what is before it.
    const ends = [...posts].filter((p) => word.endsWith(plain(p)) && plain(p) !== word);
    for (const post of ends.sort((a, b) => b.length - a.length)) {
      const kind = word.slice(0, -plain(post).length);
      const at = units.units.filter((u) => !u.unclear && plain(u.name).endsWith(kind)).map((unit) => ({ unit, post }));
      const now = at.filter(isHeld);
      if (at.length) return now.length ? now : at;
    }
    return exactly(name).map((unit) => ({ unit }));
  }

  function one(said: string, spot: Spot, among?: ReadonlySet<Person>): Meant[] | null {
    const { unit, post } = units.at([said], spot.doc);
    if (unit && post) return [{ unit, post }];
    const home = atHome(said, spot);
    if (home) return [home];
    // "사업본부장" where whoever heads a 본부 is called by another post: the head of that very unit.
    const head = headed(said, spot);
    if (head) return [head];
    const part = partOf(spot);
    const own = part ? exactly(said).filter((u) => under(u, part)) : [];
    if (own.length === 1) return [{ unit: own[0]! }];
    const named = units.named(said, spot.doc);
    // "법무담당관" is an office, and whoever has it is called so too.
    if (named) return [isHeld({ unit: named, post: said }) ? { unit: named, post: said } : { unit: named }];
    const within = unitWithin(said);
    if (within) return [{ unit: within }];
    const all = near(titledSo(said), spot);
    if (all.length === 1) return all;
    const only = onlyPlace(said, spot);
    if (only) return [only];
    const person = called(said, spot.doc, among);
    return person ? [{ person }] : (inShort(said, spot) ?? headless(said, spot));
  }

  /** The head of a unit of which nothing says who heads it: the unit is known all the same. */
  function headless(said: string, spot: Spot): Meant[] | null {
    const name = HEAD_OF.exec(said.trim())?.[1];
    if (!name) return null;
    const own = exactly(name);
    const unit = own.length === 1 ? own[0]! : plain(name).length > 2 ? units.named(name, spot.doc) : null;
    return unit && !unit.unclear ? [{ unit }] : null;
  }

  /** "지주 전략실", where the 전략기획실 of that body is the only one that can be meant. */
  function withinBody(said: string): Unit | null {
    const words = said.split(/\s+/).filter(Boolean);
    for (let i = words.length - 1; i > 0; i--) {
      const bodies = exactly(words.slice(0, i).join(' '));
      if (bodies.length !== 1) continue;
      const tail = words.slice(i).join(' ');
      const like = units.units
        .filter((u) => !u.unclear && u !== bodies[0] && under(u, bodies[0]!))
        .map((u) => ({ u, n: plain(u.name) === plain(tail) ? 1 : shortOf(tail, wordsIn(u.name)) }))
        .filter((x) => x.n >= SURELY_SHORT)
        .sort((a, b) => b.n - a.n);
      return like[0] && like[0].n > (like[1]?.n ?? 0) ? like[0].u : null;
    }
    return null;
  }

  function headed(said: string, spot: Spot): InPost | null {
    const of = OF.exec(said.trim());
    const name = of?.[2] ?? HEAD_OF.exec(said.trim())?.[1];
    const unit = name ? (units.at([name], spot.doc).unit ?? units.named(name, spot.doc)) : null;
    if (!unit || unit.unclear) return null;
    if (of) {
      const post = of[1]!;
      if (isHeld({ unit, post })) return { unit, post };
      // "Operations Director of Larkfield Logistics", who is the Director of its Operations.
      const within = titledSo(post).filter((x) => isHeld(x) && under(x.unit, unit));
      if (within.length === 1) return within[0]!;
    }
    const post = !of || HEAD.test(of[1]!) ? heads.get(unit) : undefined;
    // Vacant it is a head's all the same, but not where nobody anywhere is called so.
    return post && manned.has(plain(post)) ? { unit, post } : null;
  }

  /** "Information Security Manager": a post that one unit has and no other. */
  function onlyPlace(said: string, spot: Spot): InPost | null {
    const there = near(
      (having.get(plain(said)) ?? []).map((unit) => ({ unit })),
      spot,
    );
    return there.length === 1 ? { unit: there[0]!.unit, post: said } : null;
  }

  /**
   * "The DPO", where the source lays down who the Data Protection Officer is; "Information Owners" of "Information Owner for
   * the records of that department". Its own roles are tried first, then those of other sources, then posts somebody holds.
   * A grade is short for nothing: "이사" is what many are, and not the one 이사장.
   */
  function inShort(said: string, spot: Spot): Meant[] | null {
    if (grades.has(plain(said))) return null;
    const own = new Set(roles.get(spot.doc));
    const isRole = (name: string) => laidDown.has(plain(name));
    const all = shortFor(said);
    if (!all.length) return null;
    for (const [of, find] of [
      [(name: string) => own.has(name), (name: string): Meant | null => ({ role: role(name) })],
      [isRole, (name: string): Meant | null => ({ role: role(name) })],
      [(name: string) => !isRole(name), (name: string): Meant | null => one(name, spot)?.[0] ?? null],
    ] as const) {
      const like = all.filter((x) => of(x.name));
      const top = Math.max(...like.map((x) => x.n));
      const best = new Set(like.filter((x) => x.n === top).map((x) => plain(x.name)));
      if (best.size > 1) return null;
      const found = best.size ? find(like.find((x) => x.n === top)!.name) : null;
      if (found) return [found];
    }
    return null;
  }

  /** Everybody of the name in what is said: as it is written elsewhere, or as they may be called ("Bob Smith" of Robert Smith). */
  function allCalled(said: string): Person[] {
    const words = wordsSaid(said);
    // A family's name alone is anybody's of the family, but for those who are present (byFamily).
    const like = () => names.like(said).filter((n) => n.as !== 'family');
    const whole = byName.get(folded(said)) ?? like().flatMap((n) => byName.get(folded(n.name)) ?? []);
    if (whole.length) return [...new Set(whole)];
    for (let n = NAME_WORDS; n > 0; n--) {
      const runs = words.map((_, i) => words.slice(i, i + n)).filter((r) => r.length === n);
      const hit = runs.flatMap((r) => byName.get(folded(r.join(' '))) ?? []);
      if (hit.length) return [...new Set(hit)];
    }
    return [];
  }

  /** "김하늘 과장(데이터팀)": the one of that name whose unit, rank or post is said with it, or who is in this very source. */
  function called(said: string, doc: string, among?: ReadonlySet<Person>): Person | null {
    const words = wordsSaid(said);
    const all = whom(said);
    if (!all.length) return byFamily(words, new Set([...(company.get(doc) ?? []), ...(among ?? [])]));
    const rest = words.map(plain);
    const home = homes.get(doc) ?? new Set<Unit>();
    const scored = all
      .map((p) => ({
        p,
        n: Math.max(
          ...p.places.map((s) => {
            const above = [...over(s.unit)];
            const unit = above.some((u) => [...u.names.keys()].some((n) => rest.includes(plain(n)))) ? 3 : 0;
            const as = [s.row.said.rank, s.post].some((x) => x && rest.includes(plain(x))) ? 2 : 0;
            return unit + as + (s.row.document_id === doc ? 1.5 : 0) + (above.some((u) => home.has(u)) ? 1 : 0);
          }),
        ),
      }))
      .sort((a, b) => b.n - a.n);
    const best = scored.filter((x) => x.n === scored[0]!.n).map((x) => x.p);
    return best.length === 1 ? best[0]! : among ? oneOf(best, among) : null;
  }

  /** "McAllister" in the minutes that have a Matthew McAllister among those present, "박 과장" where one 박서준 과장 is. */
  function byFamily(words: readonly string[], present: ReadonlySet<Person>): Person | null {
    const [family, ...as] = words;
    if (!family) return null;
    const all = [...present].filter((p) => {
      const parts = p.name.trim().split(/\s+/);
      if (parts.length > 1) return !as.length && family.length > 2 && parts.some((x) => folded(x) === folded(family));
      const told = p.places.flatMap((s) => [s.row.said.rank, s.post, s.bare]).flatMap((x) => (x ? [plain(x)] : []));
      return as.length === 1 && family.length === 1 && p.name.startsWith(family) && told.includes(plain(as[0]!));
    });
    return all.length === 1 ? all[0]! : null;
  }
}
const wordsSaid = (said: string): string[] => said.split(/[\s()（）,·/]+/).filter(Boolean);

/** What is worked out for a name, and kept. */
function once<T>(work: (name: string) => T): (name: string) => T {
  const kept = new Map<string, T>();
  return (name) => {
    if (!kept.has(name)) kept.set(name, work(name));
    return kept.get(name)!;
  };
}
/** A role is another's role, and so on: "간사는 정보보호담당관으로 한다". */
const ROLES_DEEP = 4;
/** More than these are a sentence. */
const HEADING_WORDS = 12;

/** Of several, the one who is closest to the others named: in the smallest unit that most of those are in. */
function oneOf(several: readonly Person[], among: ReadonlySet<Person>): Person | null {
  const unitsOf = (p: Person) => new Set(p.places.flatMap((s) => [...over(s.unit)]));
  const n = new Map<Unit, number>();
  for (const p of among) for (const u of unitsOf(p)) n.set(u, (n.get(u) ?? 0) + 1);
  const depth = (p: Person) =>
    Math.max(0, ...[...unitsOf(p)].filter((u) => 2 * (n.get(u) ?? 0) > among.size).map((u) => [...over(u)].length));
  const by = several.map((p) => ({ p, depth: depth(p) })).sort((a, b) => b.depth - a.depth);
  return by[0] && by[0].depth > (by[1]?.depth ?? 0) ? by[0].p : null;
}

/** So many different units have to be said behind a word, and so much of them lie in one body, for the word to be a name of it. */
const UNITS_LEAST = 3;
const SHARE = 0.75;
/**
 * What a body is called where no list says so: "지주 전략실", "지주 법무팀" and "지주 인사팀" are of the one company that has all
 * three, so "지주" is that company. A word is taken for a name of the smallest body that has most of the units said behind
 * it, where there is one such body and the word is no name yet. Only units that several bodies have say anything: a word
 * before the one 위원회 there is ("해당 위원회") tells it from no other.
 */
export function briefly(units: UnitsFound, said: Iterable<string>): Named[] {
  const behind = new Map<string, Map<string, Unit[]>>();
  for (const text of new Set(said)) {
    const words = text.split(/\s+/).filter(Boolean);
    if (words.length < 2 || words.length > NAME_WORDS || EACH.test(text)) continue;
    const [word, ...rest] = words;
    const named = units.exactly(rest.join(' '));
    if (named.length > 1) behind.set(word!, (behind.get(word!) ?? new Map()).set(plain(rest.join('')), named));
  }
  return [...behind].flatMap(([word, said]): Named[] => {
    if (said.size < UNITS_LEAST || units.called(word).length) return [];
    const having = new Map<Unit, number>();
    for (const named of said.values())
      for (const u of new Set(named.flatMap((x) => (x.parent ? [...over(x.parent)] : []))))
        having.set(u, (having.get(u) ?? 0) + 1);
    const top = Math.max(0, ...having.values());
    if (top < UNITS_LEAST || top < SHARE * said.size) return [];
    const best = [...having].filter(([, n]) => n === top).map(([u]) => u);
    const least = best.filter((u) => !best.some((x) => x !== u && under(x, u)));
    if (least.length !== 1) return [];
    const { name, parent } = least[0]!;
    return [{ document_id: '', name, under: parent?.name ?? null, short: [word!], was: [] }];
  });
}
