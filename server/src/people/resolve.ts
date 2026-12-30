/**
 * What the sources say of who works where, put together (people/): units (units.ts), people (identity.ts), roles, and whom
 * a source means by "the security officer" or "인사팀장". Worked out anew from everything said, the same way each time, so
 * that a source that comes later sets right what an earlier one left open. Pure.
 */
import { atOnce, type Steps } from '../util/in-turns.ts';
import { numbersOf } from '../util/phone.ts';
import { type Decided, type Maybe, type Mention, peopleOf } from './identity.ts';
import { type Forms, folded, inFull, type Names, namesOf, unspread } from './names.ts';
import { asHeld, bareOf, tellsOf, type Written } from './posts.ts';
import type { Duty, RoleSaid, Seat, UnitSaid } from './said.ts';
import { joins, plain, wordsOf } from './short.ts';
import { type Unit, type UnitsFound, unitsFound } from './units.ts';
import { actors, briefly } from './whom.ts';

export type Row = { id: string; document_id: string } & (
  | { kind: 'seat'; said: Seat }
  | { kind: 'unit'; said: UnitSaid }
  | { kind: 'role'; said: RoleSaid; over?: readonly string[] }
  // The headings it stands under: of a plan with a part for each company, whose "HR" is meant.
  | { kind: 'duty'; said: Duty; over?: readonly string[] }
);
export type SeatRow = Extract<Row, { kind: 'seat' }>;
export interface Source {
  id: string;
  title: string;
  /** As of when it speaks: YYYY-MM-DD, or less of it. */
  date: string | null;
  issuer: string | null;
  /** Whether it is shown: one that is only worked from is never named (auth/acl.ts, keptAudience). */
  shown: boolean;
  /** Its words were read off a picture, where a letter is easily read wrong. */
  pictured: boolean;
  /** The day it is taken to be of where it has none itself: worked out from whom it has where (now.ts, dayOf). */
  taken?: string;
  /** The day it was brought in. */
  brought?: string;
}
/** A source as it may be told of; nothing where it is only worked from. */
export const shownSource = (k: { sources: ReadonlyMap<string, Source> }, id: string): Source | undefined => {
  const s = k.sources.get(id);
  return s?.shown ? s : undefined;
};
/** A place in a unit, as one seat has it: the unit it is of, and the post where only its title said it. */
export interface Place {
  row: SeatRow;
  unit: Unit | null;
  post: string | null;
  /** The post without its unit's name (posts.ts): "Manager" of a "Payroll Manager". */
  bare: string | null;
}
export interface Person {
  key: string;
  /** Of a desk, what it is called: its post, or its unit. */
  name: string;
  /** Every name they are written by, and how often. */
  names: Map<string, number>;
  places: Place[];
}
export interface Role {
  key: string;
  name: string;
}
export type Meant = { unit: Unit } | { person: Person } | { role: Role } | { post: string; unit: Unit };
export interface Resolved {
  units: Unit[];
  people: Person[];
  names: Names;
  roles: Role[];
  /** Places nobody is named for that can be reached all the same: a night desk, a switchboard, a unit's own number. */
  desks: Person[];
  /** How far a post is one that heads a unit: held by one person where it is held, and in how many units. */
  heads: ReadonlyMap<string, number>;
  /** Whom each role is, by its key. More than one where it is said of each of several. */
  holds: Map<string, Meant[]>;
  /** Who does each duty and for whom. */
  meant: Map<string, { subject: Meant[]; object: Meant[] }>;
  /** Mentions that may be one person's. */
  open: Maybe[];
}

type Given = [
  rows: readonly Row[],
  sources: ReadonlyMap<string, Source>,
  parts: ReadonlyMap<string, string[]>,
  known?: { decided?: Decided; forms?: Forms },
];
export const resolve = (...given: Given): Resolved => atOnce(resolving(...given));

/** The same in steps, for a server that has others to answer meanwhile. */
export function* resolving(...[rows, sources, parts, { decided, forms } = {}]: Given): Steps<Resolved> {
  const seats = rows.filter((r): r is SeatRow => r.kind === 'seat');
  const met = new Set(seats.flatMap((r) => (r.said.listed && r.said.person ? [named(r)] : [])));
  const names = namesOf(
    seats.flatMap((r) => {
      const { person, also, listed } = r.said;
      if (!person) return [];
      const again = !listed && met.has(named(r));
      met.add(named(r));
      return [{ name: person, also, again }];
    }),
    forms,
  );
  const posts = new Set(seats.flatMap((r) => (r.said.post && pathOf(r.said) === r.said.units ? [r.said.post] : [])));
  const issued = new Map(
    [...sources.values()].map((s) => [s.id, { date: s.date ?? '', told: plain(`${s.issuer ?? ''} ${s.title}`) }]),
  );
  const said = seats.map((r) => ({
    document_id: r.document_id,
    units: pathOf(r.said),
    person: r.said.person && names.group(r.said.person),
    post: r.said.post,
    title: r.said.units.length === 0,
    listed: r.said.listed && r.said.units.length > 0,
  }));
  const told = rows.flatMap((r) =>
    r.kind === 'unit'
      ? // "Right under the director" is under no unit.
        [{ document_id: r.document_id, ...r.said, under: posts.has(r.said.under ?? '') ? null : r.said.under }]
      : [],
  );
  yield;
  const first = yield* unitsFound(said, told, posts, issued, parts);
  const brief = briefly(first, [
    ...[...sources.values()].flatMap((s) => s.issuer ?? []),
    ...rows
      .flatMap((r) => (r.kind === 'duty' ? [r.said.who, r.said.to] : r.kind === 'role' ? [r.said.is] : []))
      .flatMap((x) => x ?? []),
  ]);
  yield;
  const units = brief.length ? yield* unitsFound(said, [...told, ...brief], posts, issued, parts) : first;

  const written = { posts: new Map([...posts].map((p) => [plain(p), p])), parts, joins };
  const places = yield* placed(seats, units, written);
  const homes = new Map<string, Set<Unit>>();
  for (const p of places.values())
    if (p.unit) homes.set(p.row.document_id, (homes.get(p.row.document_id) ?? new Set()).add(p.unit));

  /** A name that is a post or a unit after all ("디지털전략본부장" where a name was looked for). */
  const titles = titleWords([
    ...posts,
    ...rows.flatMap((r) => (r.kind === 'role' ? [r.said.name] : [])),
    ...units.units.flatMap((u) => [...u.names.keys()]),
  ]);
  const isTitle = (p: Place) => {
    const name = plain(p.row.said.person!);
    return (
      name === plain(p.post ?? '') ||
      titles(p.row.said.person!) ||
      units.called(p.row.said.person!).length > 0 ||
      !!units.at([p.row.said.person!], p.row.document_id).post
    );
  };
  const seated: Place[] = [];
  for (const p of places.values()) {
    if (p.row.said.person && (p.row.said.listed || !isTitle(p))) seated.push(p);
    yield;
  }
  const mentions = seated.map(
    (p): Mention => ({
      id: p.row.id,
      document_id: p.row.document_id,
      date: sources.get(p.row.document_id)?.date ?? '',
      brought: sources.get(p.row.document_id)?.brought ?? '',
      listed: p.row.said.listed,
      pictured: !!sources.get(p.row.document_id)?.pictured,
      name: p.row.said.person!,
      past: p.row.said.state === 'past',
      unit: p.unit,
      home: homes.get(p.row.document_id) ?? new Set(),
      rank: p.row.said.rank,
      post: p.bare,
      email: p.row.said.contact.email ?? null,
      phones: p.row.said.contact.phones
        .flatMap((x) => [x.number, ...(x.full ?? [])])
        .flatMap(numbersOf)
        .filter((x) => x.length > 2),
      key: p.row.said.key,
      traits: p.row.said.traits,
      row: p.row.said.row === null ? null : `${p.row.document_id}|${p.row.said.segment_id}|${p.row.said.row}`,
    }),
  );
  const { people: groups, open } = yield* peopleOf(mentions, names, decided);
  const known = groups.filter((g) => !g.every((m) => inPassing(places.get(m.id)!)));
  const people = known.map((g): Person => {
    const names = new Map<string, number>();
    // What a picture was read as is no name where a text has it otherwise.
    const read = g.filter((m) => !m.pictured);
    for (const m of read.length ? read : g) {
      const n = unspread(m.name);
      names.set(n, (names.get(n) ?? 0) + 1);
    }
    // By their own name, however often a text goes on with the family's alone.
    const name = [...names].sort(
      (a, b) => Number(inFull(b[0])) - Number(inFull(a[0])) || b[1] - a[1] || a[0].localeCompare(b[0]),
    )[0]![0];
    const own = g.map((m) => places.get(m.id)!);
    for (const p of own) for (const a of p.row.said.also.map(unspread)) if (!names.has(a)) names.set(a, 0);
    return { key: `${plain(name)}|${own.map((p) => p.unit?.key ?? '').sort()[0]}`, name, names, places: own };
  });

  const roles = new Map<string, Role>();
  const role = (name: string): Role => {
    const had = roles.get(plain(name)) ?? { key: plain(name), name };
    roles.set(had.key, had);
    return had;
  };
  const laid = new Map<string, string[]>();
  for (const r of rows)
    if (r.kind === 'role') laid.set(r.document_id, [...(laid.get(r.document_id) ?? []), r.said.name]);
  const byName = new Map<string, Person[]>();
  for (const p of people)
    for (const n of new Set([...p.names.keys()].map(folded))) byName.set(n, [...(byName.get(n) ?? []), p]);
  // Where a source speaks from: the units it lists people of, and the one that issued it.
  const issuer = new Map(
    [...sources.values()].flatMap((s) => {
      const from = s.issuer ? (units.at([s.issuer], s.id).unit ?? units.named(s.issuer, s.id)) : null;
      return from ? [[s.id, from] as const] : [];
    }),
  );
  for (const [doc, u] of issuer) homes.set(doc, new Set([...(homes.get(doc) ?? []), u]));
  yield;
  const heads = headsOf(places.values(), posts, (id) => sources.get(id)?.date ?? '');
  const { whom, rolesAre } = actors({
    units,
    roles: laid,
    role,
    people,
    byName,
    names,
    posts: heads,
    homes,
    issuer,
    parts,
  });

  const meant: Resolved['meant'] = new Map();
  const holds: Resolved['holds'] = new Map();
  /** Who is named in each source beyond doubt: of two who go by one name, a roster means the one from among them. */
  const company = new Map<string, Set<Person>>();
  for (const r of rows) {
    yield;
    if (r.kind !== 'duty') continue;
    for (const m of [r.said.who, r.said.to].flatMap((said) => whom(said, { doc: r.document_id, over: r.over })))
      if ('person' in m) company.set(r.document_id, (company.get(r.document_id) ?? new Set<Person>()).add(m.person));
  }
  for (const r of rows)
    if (r.kind === 'role') {
      yield;
      const { key } = role(r.said.name);
      const is = whom(r.said.is, { doc: r.document_id, over: r.over }, company.get(r.document_id));
      holds.set(key, [...(holds.get(key) ?? []), ...is]);
    }
  rolesAre(holds);
  for (const r of rows)
    if (r.kind === 'duty') {
      yield;
      const spot = { doc: r.document_id, over: r.over };
      const [subject, object] = [r.said.who, r.said.to].map((said) => whom(said, spot, company.get(r.document_id)));
      meant.set(r.id, { subject: subject!, object: object! });
    }
  const empty = [...places.values()].filter((p) => !p.row.said.person || (!p.row.said.listed && isTitle(p)));
  return {
    units: units.units,
    people,
    names,
    desks: desksOf(empty),
    heads: heads.weights,
    roles: [...roles.values()],
    holds,
    meant,
    open,
  };
}

/**
 * Somebody a text only mentions: it says neither where they are nor how to reach them, and no more than what they once
 * were, as an article on a tower does of its architect, or nothing at all. A grade is given by an organisation, and says
 * that they are of one.
 */
function inPassing({ row: { said }, unit, post }: Place): boolean {
  if (said.listed || unit || said.units.length || said.rank) return false;
  if (said.contact.phones.length || said.contact.email) return false;
  return said.state === 'past' || !(post || said.about);
}

/** Where each seat is: its unit, and its post as that unit has it written. */
function* placed(seats: readonly SeatRow[], units: UnitsFound, written: Written): Steps<Map<string, Place>> {
  const sat: Array<{ row: SeatRow; document_id: string; unit: Unit | null; post: string | null }> = [];
  for (const row of seats) {
    const { unit, post: told } = units.at(pathOf(row.said), row.document_id, row.said.post);
    const post = row.said.units.length ? (row.said.post ?? told) : (told ?? row.said.post);
    sat.push({ row, document_id: row.document_id, unit, post });
    yield;
  }
  const places = new Map<string, Place>();
  const held = asHeld(sat);
  // A text of a court's has the "Secretary of Commerce" now under the court and now under Commerce: where the title tells
  // which of the two it is of, that is where they are.
  const ofTitle = new Map<string, Set<Unit>>();
  const strays: SeatRow[] = [];
  for (const { row, unit, ...one } of sat) {
    const post = held({ ...one, unit });
    places.set(row.id, { row, unit, post, bare: post && bareOf(post, unit, written) });
    yield;
    if (!row.said.person || row.said.listed || !post || !unit) continue;
    if (tellsOf(post, unit, written))
      ofTitle.set(calling(row, post), (ofTitle.get(calling(row, post)) ?? new Set<Unit>()).add(unit));
    else strays.push(row);
  }
  for (const row of strays) {
    const { post } = places.get(row.id)!;
    const [unit, ...more] = ofTitle.get(calling(row, post)) ?? [];
    if (unit && !more.length) places.set(row.id, { row, unit, post, bare: bareOf(post!, unit, written) });
  }
  return places;
}

/**
 * Whether what was read as a name is made of the words posts and units are made of, and ends as one of them does: "Chief
 * People Officer", "Operations Director". A name of one word tells nothing either way.
 */
function titleWords(called: readonly string[]): (name: string) => boolean {
  const [any, last] = [new Set<string>(), new Set<string>()];
  const wordsIn = (s: string) => wordsOf(s).filter((w) => !joins(w));
  for (const c of called) {
    const words = wordsIn(c).map(plain);
    for (const w of words) any.add(w);
    if (words.length) last.add(words.at(-1)!);
  }
  return (name) => {
    const words = wordsIn(name).map(plain);
    return words.length > 1 && last.has(words.at(-1)!) && words.every((w) => any.has(w));
  };
}

/** The places nobody is named for but that have a number or an address, each once however many sources list it. */
function desksOf(empty: readonly Place[]): Person[] {
  const out = new Map<string, Person>();
  for (const p of empty) {
    const { contact, units } = p.row.said;
    const name = p.post ?? p.unit?.name ?? units.at(-1);
    if (!name || (!contact.phones.length && !contact.email)) continue;
    const key = `${plain(name)}|${p.unit?.key ?? ''}|`;
    const had = out.get(key) ?? { key, name, names: new Map([[name, 0]]), places: [] };
    had.places.push(p);
    had.names.set(name, had.names.get(name)! + 1);
    if (!p.post) for (const n of p.unit?.names.keys() ?? []) if (!had.names.has(n)) had.names.set(n, 0);
    out.set(key, had);
  }
  return [...out.values()];
}

export interface Posts {
  posts: ReadonlySet<string>;
  /** The posts held in each unit itself. */
  held: ReadonlyMap<Unit, ReadonlySet<string>>;
  /** What whoever heads a unit is called there. */
  heads: ReadonlyMap<Unit, string>;
  weights: ReadonlyMap<string, number>;
}
/** How much less a post heads a unit that has several people in it. */
const SEVERAL = 20;
/**
 * Which post heads a unit. No list says which posts do: one that heads is held by one person where it is held at all, in
 * many units; and lists begin a unit with it. Of the posts a unit has, the head's is the one that is so held in the most
 * of them and stands first there.
 */
function headsOf(places: Iterable<Place>, posts: ReadonlySet<string>, dateOf: (document_id: string) => string): Posts {
  const by = new Map<Unit, Map<string, Set<string>>>();
  const written = new Map<string, string>();
  // Of the lists that have a unit's people, in how many each post is there and in how many it begins them.
  const lists = new Map<string, Place[]>();
  for (const p of places) {
    if (!p.unit || !p.post) continue;
    const post = plain(p.bare ?? p.post);
    const list = `${p.row.document_id}|${p.unit.key}`;
    if (p.row.said.listed && p.row.said.person) lists.set(list, [...(lists.get(list) ?? []), p]);
    written.set(post, p.bare ?? p.post);
    const here = by.get(p.unit) ?? new Map<string, Set<string>>();
    here.set(post, (here.get(post) ?? new Set()).add(plain(p.row.said.person ?? '')));
    by.set(p.unit, here);
  }
  const called = (p: Place) => plain(p.bare ?? p.post!);
  const units = new Map<string, number>();
  const alone = new Map<string, number>();
  for (const here of by.values())
    for (const [post, who] of here) {
      units.set(post, (units.get(post) ?? 0) + 1);
      if (who.size === 1) alone.set(post, (alone.get(post) ?? 0) + 1);
    }
  const first = new Map<string, { of: number; n: number }>();
  for (const list of lists.values())
    if (list.length > 1)
      new Set(list.map(called)).forEach((post) => {
        const had = first.get(post) ?? { of: 0, n: 0 };
        first.set(post, { of: had.of + 1, n: had.n + Number(called(list[0]!) === post) });
      });
  /** How often it begins a list that has it, as far as there are any to tell by. */
  const begins = (post: string) => {
    const { of, n } = first.get(post) ?? { of: 0, n: 0 };
    return (n + 1) / (of + 2);
  };
  const weights = new Map([...units].map(([post, n]) => [post, (2 * begins(post) * (alone.get(post) ?? 0) ** 2) / n]));
  const weight = (post: string) => weights.get(post)!;
  // In one list a unit has one head, and begins with them.
  const several = new Set<string>();
  const own = new Map<string, { of: number; n: number }>();
  /** What the newest list of a unit's people has: a post of an older one may be there no longer. */
  const newest = new Map<Unit, { date: string; posts: Set<string> }>();
  for (const list of lists.values()) {
    const [unit, date] = [list[0]!.unit!, dateOf(list[0]!.row.document_id)];
    if (list.length > 1 && date > (newest.get(unit)?.date ?? ''))
      newest.set(unit, { date, posts: new Set(list.map(called)) });
    for (const post of new Set(list.map(called))) {
      const at = `${list[0]!.unit!.key}|${post}`;
      const who = new Set(list.filter((p) => called(p) === post).map((p) => plain(p.row.said.person!)));
      if (who.size > 1) several.add(at);
      const had = own.get(at) ?? { of: 0, n: 0 };
      own.set(at, { of: had.of + 1, n: had.n + Number(called(list[0]!) === post) });
    }
  }
  const heads = new Map<Unit, string>();
  for (const [unit, here] of by) {
    const fits = (post: string) => {
      const { of, n } = own.get(`${unit.key}|${post}`) ?? { of: 0, n: 0 };
      return (weight(post) * (n + 1)) / (of + 2) / (several.has(`${unit.key}|${post}`) ? SEVERAL : 1);
    };
    const now = newest.get(unit)?.posts ?? new Set(here.keys());
    const best = [...now].sort((a, b) => fits(b) - fits(a))[0]!;
    heads.set(unit, written.get(best)!);
  }
  return {
    posts: new Set([...posts, ...written.values()]),
    held: new Map([...by].map(([u, h]) => [u, new Set(h.keys())])),
    heads,
    weights,
  };
}

/** Somebody of a name in a source; and with their post. */
const named = (r: SeatRow): string => `${r.document_id}|${folded(r.said.person ?? '')}`;
const calling = (r: SeatRow, post: string | null): string => `${named(r)}|${plain(post ?? '')}`;
/** The units of a seat, the largest first; where a source has only a title, "가온상사 총무팀장", what the title says. */
const pathOf = (s: Seat): string[] => (s.units.length || !s.post || !/\s/.test(s.post) ? s.units : [s.post]);
