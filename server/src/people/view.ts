/**
 * The directory as a reader sees it (people/): its units as a tree, the people of a unit in the order their lists have
 * them, one person with everything the sources say, and what of it answers a question. Pure, over what store.ts puts
 * together for one reader.
 */
import { chosungKey, isChosungOnly, jamoKey, qwertyToJamo, syllableKey } from '../util/hangul.ts';
import { endsAs, numbersOf } from '../util/phone.ts';
import { normForHash } from '../util/text.ts';
import { type Due, type Falls, falls, isOver, plusDays } from './due.ts';
import { type Card, type Directory, type Found, find, type MetBy } from './find.ts';
import { LISTED_LEAST } from './listed.ts';
import { inFull } from './names.ts';
import { dayOf, isOld, near, type When } from './now.ts';
import { asksHead } from './parts.ts';
import { type Meant, type Person, type Place, type Row, shownSource } from './resolve.ts';
import type { Duty, Phone, SeatState } from './said.ts';
import { joins, plain, wordsOf } from './short.ts';
import type { Known } from './store.ts';
import { over, rootOf, shared, type Unit, under } from './units.ts';

/** A line somebody is reached by, with the number to dial where the source writes several as one entry. */
export interface Reach extends Phone {
  dial?: string;
}
export interface UnitRow {
  id: string;
  name: string;
  /** The unit it lies in. */
  up: string | null;
  /** People in it and in all it holds. */
  n: number;
  /** What else it is called. */
  names: string[];
}
export interface UnitAt {
  id: string | null;
  name: string;
}
export interface SourceAt {
  document_id: string;
  title: string;
  segment_id: string | null;
  date: string | null;
}
export interface PersonRow {
  id: string;
  name: string;
  /** Where their page is. */
  to: string;
  /** A desk or a unit's own number, and nobody's name. */
  desk: boolean;
  post: string | null;
  rank: string | null;
  /** The units they are in, the outermost first. */
  path: UnitAt[];
  about: string | null;
  phones: Reach[];
  email: string | null;
  when: When;
  /** The day of the newest source that has them there now, where that is long ago: nobody can say that it is still so. */
  as_of: string | null;
  /** What the words that found them are met by, where the rest of the line does not show it. */
  by?: MetBy[];
}
export interface PlaceView {
  path: UnitAt[];
  post: string | null;
  rank: string | null;
  when: When;
  state: SeatState;
  from: string | null;
  until: string | null;
  about: string | null;
  sources: SourceAt[];
}
export interface DutyView {
  id: string;
  what: string;
  who: string | null;
  /** The people and units meant by it, where it is known who that is. */
  by: Array<{ name: string; to: string }>;
  when: string | null;
  next: Falls | null;
  /** It has to be done by then; otherwise it is held then. */
  deadline: boolean;
  time: string | null;
  place: string | null;
  to: string | null;
  form: string | null;
  source: SourceAt | null;
}
export interface PersonView extends PersonRow {
  names: string[];
  room: string | null;
  traits: Array<{ name: string; value: string }>;
  /** Numbers only older sources have. */
  former: Reach[];
  reports_to: { name: string; to: string | null } | null;
  places: PlaceView[];
  roles: Array<{ name: string; source: SourceAt | null }>;
  duties: DutyView[];
  sources: SourceAt[];
}
export interface UnitView extends UnitRow {
  path: UnitAt[];
  under: UnitHeaded[];
  head: PersonRow | null;
  duties: DutyView[];
}
export type UnitHeaded = UnitRow & { head: PersonRow | null };
/** Where a person stands among the units: those they are in, the outermost first, and those under the one they head. */
export interface Around {
  over: UnitHeaded[];
  under: UnitHeaded[];
}

const DAY = 86_400_000;
/** How far ahead the next time of something is looked for. */
const AHEAD_DAYS = 400;
const TIMES_APART = 45 * DAY;

/** What is worked out once for a directory, for all that is asked of it. */
interface Book {
  /** The units with somebody or something in them, each right after the one it lies in. */
  units: Unit[];
  /** Those where there is somebody or a number today, there or in what lies under them. */
  living: Set<Unit>;
  place: Map<Unit, number>;
  /** Which source says in what order a unit's people stand. */
  leads: Map<Unit | null, string>;
  /** How many go by a name. */
  called: Map<string, Card[]>;
  heads: Map<Unit, Card | null>;
  /** Every name somebody or a unit goes by, as it is typed (`typedAs`). */
  typed?: Array<{ of: Card | Unit; whole: string[]; starts: string[] }>;
  /** How many people each list has where they are now. */
  lists: Map<string, number>;
  /** The kinds of lines there are, by where among somebody's numbers they stand. */
  lines: Map<string, number>;
}
const books = new WeakMap<Known, Book>();

function bookOf(k: Known): Book {
  const had = books.get(k);
  if (had) return had;
  const { cards, members } = k.directory;
  const filled = new Set<Unit>();
  const byUnit = new Leads<Unit, Unit>(k);
  const byPerson = new Leads<Unit | null, Card>(k);
  for (const c of cards)
    for (const p of c.person.places) {
      for (const u of over(p.unit)) {
        filled.add(u);
        byUnit.saw(u.parent, u, p);
      }
      if (!c.desk) byPerson.saw(p.unit, c, p);
    }
  // A committee nobody is listed in has its meetings all the same. What is only named in passing has nothing to tell.
  for (const { subject, object } of k.resolved.meant.values())
    for (const m of [...subject, ...object]) if ('unit' in m) for (const u of over(m.unit)) filled.add(u);
  const kids = new Map<Unit | null, Unit[]>();
  for (const u of k.directory.units)
    if (u.parent || filled.has(u)) kids.set(u.parent, [...(kids.get(u.parent) ?? []), u]);
  const units: Unit[] = [];
  const walk = (at: Unit | null) => {
    const line = byUnit.linesOf(at);
    const by = (a: Unit, b: Unit) =>
      (at ? 0 : (members.get(b)?.length ?? 0) - (members.get(a)?.length ?? 0)) ||
      line(a) - line(b) ||
      a.name.localeCompare(b.name);
    for (const u of (kids.get(at) ?? []).sort(by)) {
      units.push(u);
      walk(u);
    }
  };
  walk(null);
  const called = new Map<string, Card[]>();
  for (const c of cards) {
    const n = plain(c.person.name);
    called.set(n, [...(called.get(n) ?? []), c]);
  }
  const now = cards.flatMap((c) => c.stands.filter((s) => s.when !== 'past').map((s) => s.place.unit));
  const listed = new Map<string, number>();
  for (const c of cards)
    for (const { place, when } of c.stands)
      if (when === 'now' && !c.desk && place.row.said.listed)
        listed.set(place.row.document_id, (listed.get(place.row.document_id) ?? 0) + 1);
  const book: Book = {
    units,
    living: new Set(now.flatMap((u) => [...over(u)])),
    place: new Map(units.map((u, i) => [u, i])),
    leads: byPerson.leads(),
    called,
    heads: new Map(),
    lists: listed,
    lines: linesOf(k),
  };
  books.set(k, book);
  return book;
}

/**
 * In what order things stand in what they lie in: as in the source that has most of them there, for that one lists them
 * and the others mention some; what it does not have comes after.
 */
class Leads<In, Of> {
  private seen = new Map<In | null, Map<string, Map<Of, number>>>();
  constructor(private k: Known) {}
  saw(at: In | null, of: Of, { row }: Place) {
    const line = this.k.order.get(row.id) ?? 0;
    const docs = this.seen.get(at) ?? new Map<string, Map<Of, number>>();
    const lines = docs.get(row.document_id) ?? new Map<Of, number>();
    lines.set(of, Math.min(lines.get(of) ?? line, line));
    docs.set(row.document_id, lines);
    this.seen.set(at, docs);
  }
  private lead(at: In | null) {
    const first = (lines: Map<Of, number>) => Math.min(...lines.values());
    const day = (id: string) => dayOf(this.k.sources.get(id)) ?? '';
    return [...(this.seen.get(at) ?? [])].sort(
      ([x, a], [y, b]) => b.size - a.size || day(y).localeCompare(day(x)) || first(a) - first(b),
    )[0];
  }
  leads(): Map<In | null, string> {
    return new Map([...this.seen.keys()].map((at) => [at, this.lead(at)![0]]));
  }
  linesOf(at: In | null): (of: Of) => number {
    const lead = this.lead(at)?.[1];
    const rest = [...(this.seen.get(at)?.values() ?? [])];
    return (of) =>
      lead?.get(of) ??
      this.k.order.size + Math.min(...rest.map((l) => l.get(of) ?? this.k.order.size), this.k.order.size);
  }
}
const lineIn = (k: Known, unit: Unit | null, row: Row) =>
  (k.order.get(row.id) ?? 0) + (bookOf(k).leads.get(unit) === row.document_id ? 0 : k.order.size);

/** A kind of line, by its figures: as long, and beginning alike. */
const kindOf = (p: Phone) => {
  const [n = ''] = numbersOf(p.number);
  return `${n.length} ${n.slice(0, 3)}`;
};
/** Where each kind of line mostly stands among somebody's numbers, over all who have several: the office's, then their own. */
function linesOf(k: Known): Map<string, number> {
  const at = new Map<string, { sum: number; n: number }>();
  for (const r of k.rows) {
    if (!('contact' in r.said) || r.said.contact.phones.length < 2) continue;
    r.said.contact.phones.forEach((p, i) => {
      const had = at.get(kindOf(p)) ?? { sum: 0, n: 0 };
      at.set(kindOf(p), { sum: had.sum + i, n: had.n + 1 });
    });
  }
  return new Map([...at].map(([kind, { sum, n }]) => [kind, sum / n]));
}
/** For a kind nobody has beside another. */
const NO_TELLING = 0.5;

// ───────────────────────── units ─────────────────────────

const unitRow = (d: Directory, u: Unit): UnitRow => ({
  id: u.key,
  name: u.name,
  up: u.parent?.key ?? null,
  n: d.members.get(u)?.length ?? 0,
  names: [...u.names.keys()].filter((n) => plain(n) !== plain(u.name)),
});
/** Without the bodies nobody is in any more, which are found by whoever was: a former employer is no part of a chart. */
export function treeOf(k: Known): UnitRow[] {
  const { units, living } = bookOf(k);
  return units.filter((u) => living.has(rootOf(u)!)).map((u) => unitRow(k.directory, u));
}
export const pathOf = (u: Unit | null): UnitAt[] =>
  [...over(u)].reverse().map((x) => ({ id: x.unclear ? null : x.key, name: x.name }));

/** A unit by its id; or by its name, where only one goes by it, for an address from before it was moved. */
export function unitAt(k: Known, id: string): Unit | null {
  const { units } = bookOf(k);
  const exact = units.find((u) => u.key === id);
  if (exact) return exact;
  const name = plain(id.split('>').at(-1)!);
  const like = units.filter((u) => [...u.names.keys()].some((n) => plain(n) === name));
  return like.length === 1 ? like[0]! : null;
}

/**
 * Whoever heads a unit, where the lists show it: whom its people are said to report to; else, of the posts one person
 * alone holds in it, and nobody else in what it holds (a team's head does not head the division), the one named for the
 * unit; else the one that most often is held alone. Whoever is listed under the unit's own office heads it all the same,
 * if the post is named for it, or a list of the whole body begins with them.
 */
export function headOf(k: Known, u: Unit): Card | null {
  const { heads } = bookOf(k);
  if (!heads.has(u)) heads.set(u, headIn(k, u));
  return heads.get(u)!;
}
function headIn(k: Known, u: Unit): Card | null {
  return bossOf(k, u) ?? aloneIn(k, u) ?? firstIn(k, u);
}
/** Who alone holds the post that heads it, in it. */
function aloneIn(k: Known, u: Unit): Card | null {
  const mine = (c: Card, inside: boolean) =>
    c.stands.filter((s) => s.when === 'now' && s.place.post && s.place.unit && (s.place.unit === u) !== inside);
  const held = new Map<string, { own: boolean; by: Set<Card>; named: Set<Card> }>();
  const holds = (c: Card, s: Card['stands'][number], own: boolean) => {
    const post = plain(s.place.bare!);
    const had = held.get(post) ?? { own: false, by: new Set(), named: new Set() };
    held.set(post, { ...had, own: had.own || own, by: had.by.add(c) });
    if (own && shared(u.name, s.place.post!) > 0) had.named.add(c);
  };
  for (const c of k.directory.members.get(u) ?? []) {
    for (const s of mine(c, false)) holds(c, s, true);
    for (const s of mine(c, true)) if (under(s.place.unit!, u)) holds(c, s, false);
  }
  // Whoever this unit's own list begins with is the likelier one here.
  let line = Number.POSITIVE_INFINITY;
  let begins: string | null = null;
  for (const c of k.directory.members.get(u) ?? [])
    for (const s of mine(c, false)) {
      const at = lineIn(k, u, s.place.row);
      if (at < line) [line, begins] = [at, plain(s.place.bare!)];
    }
  const weight = (post: string) => (k.resolved.heads.get(post) ?? 0) * (post === begins ? BEGINS : 1);
  // An "IT Manager" in IT is its manager, though "Infrastructure" under it has a manager as well.
  for (const h of held.values()) if (h.named.size === 1) h.by = h.named;
  const [best] = [...held]
    .filter(([post, h]) => h.by.size === 1 && (h.own || shared(u.name, post) > 0) && weight(post) >= HEADS_FROM)
    .sort(([a], [b]) => shared(u.name, b) - shared(u.name, a) || weight(b) - weight(a));
  return best ? [...best[1].by][0]! : null;
}
/** Under this a post may be anything: held alone in one unit only and not the first there. */
const HEADS_FROM = 2;
const BEGINS = 3;
/**
 * Whom a list of the whole body begins with: the "Managing Director" stands first in the phone book of a company, under its
 * "Executive Office". Of a list that begins with the head of some department the first says nothing: there are others who
 * are called so in the body, or the post is that department's by its name.
 */
function firstIn(k: Known, u: Unit): Card | null {
  const { lists } = bookOf(k);
  const by = new Map<string, Array<{ card: Card; place: Place }>>();
  const posts = new Map<string, Set<Card>>();
  for (const card of k.directory.members.get(u) ?? [])
    for (const { place, when } of card.stands) {
      if (when !== 'now' || card.desk) continue;
      if (place.bare) posts.set(plain(place.bare), (posts.get(plain(place.bare)) ?? new Set()).add(card));
      const { document_id, said } = place.row;
      if (said.listed) by.set(document_id, [...(by.get(document_id) ?? []), { card, place }]);
    }
  const [widest] = [...by]
    .filter(([id, all]) => all.length >= (lists.get(id) ?? 0) * WHOLE_FROM)
    .map(([, all]) => all)
    .filter((all) => new Set(all.map((x) => below(x.place.unit, u))).size > 2)
    .sort((a, b) => b.length - a.length);
  if (!widest) return null;
  const line = (x: { place: Place }) => k.order.get(x.place.row.id) ?? Number.POSITIVE_INFINITY;
  const { card, place } = widest.reduce((a, b) => (line(b) < line(a) ? b : a));
  const post = plain(place.bare ?? '');
  const theirs = place.bare !== place.post || shared(place.unit!.name, place.post ?? '') > 0;
  return post && !theirs && posts.get(post)?.size === 1 && (k.resolved.heads.get(post) ?? 0) >= HEADS_FROM
    ? card
    : null;
}
/** Of a list's people, how many have to be of a body for it to be the body's list. */
const WHOLE_FROM = 0.9;
/** Of the units right under one, that which another is or lies in; the unit itself for one that is no deeper. */
function below(unit: Unit | null, u: Unit): Unit | null {
  let at = unit;
  while (at && at !== u && at.parent !== u) at = at.parent;
  return at;
}
/** Whom most of a unit's people report to, of its own people. */
function bossOf(k: Known, u: Unit): Card | null {
  const own = (k.directory.members.get(u) ?? []).filter((c) =>
    c.stands.some((s) => s.when === 'now' && s.place.unit === u),
  );
  const n = new Map<Card, number>();
  for (const c of own)
    for (const name of new Set(
      c.stands.flatMap((s) => (s.when === 'now' ? (s.place.row.said.reports_to ?? []) : [])),
    )) {
      const of = own.filter((o) => o !== c && [...o.person.names.keys()].some((x) => plain(x) === plain(name)));
      if (of.length === 1) n.set(of[0]!, (n.get(of[0]!) ?? 0) + 1);
    }
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}
const headed = (k: Known, u: Unit): UnitHeaded => {
  const head = headOf(k, u);
  return { ...unitRow(k.directory, u), head: head && rowOf(k, head, u) };
};

export function unitView(k: Known, u: Unit): UnitView {
  const { units } = bookOf(k);
  return {
    ...headed(k, u),
    path: pathOf(u.parent),
    under: units.filter((x) => x.parent === u).map((x) => headed(k, x)),
    duties: dutiesOf(k, (m) => ('unit' in m && !('post' in m) ? m.unit === u : false)),
  };
}

export function aroundOf(k: Known, c: Card): Around | null {
  const s = standing(c);
  if (!s.place.unit || s.when === 'past' || s.place.unit.unclear) return null;
  const { unit } = s.place;
  const under = headOf(k, unit) === c ? bookOf(k).units.filter((x) => x.parent === unit) : [];
  return { over: [...over(unit)].reverse().map((u) => headed(k, u)), under: under.map((u) => headed(k, u)) };
}

// ───────────────────────── people ─────────────────────────

/** What a person is known by in an address, by any of the rows they are told in. */
const idsOf = (c: Card): string[] => c.person.places.map((p) => p.row.id.slice(p.row.id.indexOf(':') + 1));
/**
 * Where somebody is said to be when they are asked for: as the newest source has it, unless another of the same time says
 * it closer: the unit where that one has none, the team where it has only the division.
 */
export function standing(c: Card): Card['stands'][number] {
  const same = c.stands.filter((s) => s.when === c.stands[0]!.when);
  let best = same.find((s) => s.place.unit) ?? same[0]!;
  for (const s of same) if (closer(s.place, best.place)) best = s;
  return best;
}
/** Whether a place says what another does, and more closely: a unit in the other's, and no other post. */
const closer = (a: Place, b: Place) =>
  !!a.unit && !!b.unit && a.unit !== b.unit && under(a.unit, b.unit) && (!a.post || !b.post || samePost(a, b));
/** One post by two names: "team lead" and "Sales team lead" of Sales. */
const samePost = (a: Place, b: Place): boolean =>
  plain(a.post ?? '') === plain(b.post ?? '') ||
  plain(a.bare ?? '') === plain(b.bare ?? '') ||
  addsTo(a, b) ||
  addsTo(b, a);
/** "Justice, dissenting" of whom the same source has as a "Justice": what is behind the comma is no part of the post. */
const addsTo = (a: Place, b: Place): boolean =>
  !!b.post && a.row.document_id === b.row.document_id && !!a.post?.toLowerCase().startsWith(`${b.post.toLowerCase()},`);
const idOf = (c: Card): string => {
  const { id } = c.stands[0]!.place.row;
  return id.slice(id.indexOf(':') + 1);
};
const addressOf = (k: Known, c: Card): string => {
  const name = `/people/${encodeURIComponent(c.person.name)}`;
  return bookOf(k).called.get(plain(c.person.name))!.length > 1 ? `${name}?id=${idOf(c)}` : name;
};

const dateOf = (k: Known, p: Place): number => Date.parse(dayOf(k.sources.get(p.row.document_id)) ?? '') || 0;

/** Two numbers of one line: called the same, or as long and beginning alike. */
function oneLine(a: Phone, b: Phone): boolean {
  const [x = '', y = ''] = [numbersOf(a.number)[0], numbersOf(b.number)[0]];
  if (a.name && b.name && plain(a.name) === plain(b.name)) return true;
  return x.length === y.length && (x.length < 9 || x.slice(0, 3) === y.slice(0, 3));
}
/** With the one to dial, where a source writes several as one entry ("02-555-0134, 0135"). */
const reach = (p: Phone): Reach => {
  const [dial, more] = numbersOf(p.full?.[0] ?? p.number);
  return dial && more ? { ...p, dial } : p;
};
/** The numbers somebody is reached by: the newest source's, and of another only the lines that one does not have. */
export function phonesOf(k: Known, c: Card): { now: Reach[]; former: Reach[] } {
  const now: Array<{ phone: Phone; at: number }> = [];
  const former: Phone[] = [];
  const known = (list: Phone[], p: Phone) => {
    const all = list.flatMap((x) => [x.number, ...(x.full ?? [])].flatMap(numbersOf));
    return numbersOf(p.number).every((n) => all.some((y) => y === n || (n.length >= 3 && endsAs(y, n))));
  };
  const live = c.stands.filter((s) => s.when !== 'past');
  for (const s of live.length ? live : c.stands)
    for (const phone of s.place.row.said.contact.phones) {
      const at = dateOf(k, s.place);
      if (
        known(
          now.map((x) => x.phone),
          phone,
        )
      )
        continue;
      const newer = now.some((x) => x.at - at > TIMES_APART && oneLine(x.phone, phone));
      if (!newer) {
        // The whole of a number already there by its last figures says more.
        const [n = ''] = numbersOf(phone.number);
        const part = now.findIndex((x) => {
          const [had = ''] = numbersOf(x.phone.number);
          return had.length >= 3 && n.endsWith(had);
        });
        if (part >= 0) {
          const { phone: had } = now[part]!;
          now[part]!.phone = { ...had, full: [...new Set([...(had.full ?? []), phone.number])] };
        } else now.push({ phone, at });
      } else if (!known(former, phone)) former.push(phone);
    }
  if (live.length)
    for (const s of c.stands)
      if (s.when === 'past')
        for (const p of s.place.row.said.contact.phones)
          if (
            !known(
              now.map((x) => x.phone),
              p,
            ) &&
            !known(former, p)
          )
            former.push(p);
  const { lines } = bookOf(k);
  const at = (p: Phone) => lines.get(kindOf(p)) ?? NO_TELLING;
  return { now: now.map((x) => reach(x.phone)).sort((a, b) => at(a) - at(b)), former: former.map(reach) };
}
export const emailOf = (c: Card) => c.stands.map((s) => s.place.row.said.contact.email).find(Boolean) ?? null;

/**
 * What somebody is told by in one unit: their place in it. Where that says no more than that they are there, as next year's
 * chart of names does, it is the post they hold now in what the unit holds.
 */
function standingIn(c: Card, at: Unit): Card['stands'][number] | undefined {
  const here = c.stands.filter((s) => s.place.unit === at);
  const told = here.find((s) => s.place.post && (s.when === here[0]!.when || s.when === 'now'));
  const within = (s: Card['stands'][number]) =>
    s.when === 'now' && !!s.place.post && !!s.place.unit && under(s.place.unit, at);
  return told ?? c.stands.find(within) ?? here[0];
}

/** A person as a line of a list; `at`, in the unit the list is of, for one who has a place in several. */
export function rowOf(k: Known, c: Card, at?: Unit | null): PersonRow {
  const main = (at && standingIn(c, at)) || standing(c);
  const same = c.stands.filter((s) => s.place.unit === main.place.unit && s.when === main.when);
  const first = <T>(of: (p: Place) => T | null): T | null =>
    same.map((s) => of(s.place)).find((v) => v !== null) ?? null;
  const { unit } = main.place;
  const said = main.place.row.said.units.at(-1);
  const told = same.find((s) => s.place.post)?.place;
  const post = (told && same.find((s) => addsTo(told, s.place))?.place.post) ?? told?.post ?? null;
  return {
    id: idOf(c),
    name: c.person.name,
    to: addressOf(k, c),
    desk: c.desk,
    // A desk is called by what it is.
    post: c.desk && post && plain(post) === plain(c.person.name) ? null : post,
    rank: first((p) => p.row.said.rank) ?? c.stands.map((s) => s.place.row.said.rank).find(Boolean) ?? null,
    path: unit ? pathOf(unit) : said ? [{ id: null, name: said }] : [],
    about: first((p) => p.row.said.about),
    phones: phonesOf(k, c).now,
    email: emailOf(c),
    when: main.when,
    as_of: main.when === 'now' ? asOf(k, c, unit) : null,
  };
}
/** The day of the newest source that has somebody in a unit now, or in what holds it or lies in it; nothing where that is recent. */
export function asOf(k: Known, c: Card, unit: Unit | null): string | null {
  const days = c.stands.flatMap((s) =>
    s.when === 'now' && near(s.place.unit, unit) ? (dayOf(k.sources.get(s.place.row.document_id)) ?? []) : [],
  );
  const newest = days.sort().at(-1);
  return newest && isOld(newest, k.today) ? newest : null;
}

export interface Entry {
  card: Card;
  unit: Unit | null;
}
/**
 * Everybody in a unit and all it holds (in all, without one), each in every unit they have a place in: whoever heads it,
 * then as the lists have them, its desks last.
 */
export function entriesOf(k: Known, within: Unit | null): Entry[] {
  const { place } = bookOf(k);
  const cards = within
    ? [...(k.directory.members.get(within) ?? []), ...k.directory.cards.filter((c) => c.desk && sits(c, within))]
    : k.directory.cards;
  const out: Array<Entry & { at: number; line: number }> = [];
  for (const card of cards) {
    const live = card.stands.filter(
      (s) => s.when === 'now' && (!within || (s.place.unit && under(s.place.unit, within))),
    );
    const units = new Map<Unit | null, { line: number; post: string | null }>();
    for (const s of live) {
      const had = units.get(s.place.unit);
      const line = lineIn(k, s.place.unit, s.place.row);
      units.set(s.place.unit, { line: Math.min(had?.line ?? line, line), post: had?.post ?? s.place.post });
    }
    for (const [unit, { line, post }] of units) {
      // One list has them in the team, another only in the division: the team says more, unless they hold a post in both.
      const deeper = [...units].some(
        ([u, o]) => u && u !== unit && (!unit || under(u, unit)) && (!post || !o.post || plain(o.post) === plain(post)),
      );
      if (!deeper) out.push({ card, unit, at: unit ? (place.get(unit) ?? place.size) : place.size + 1, line });
    }
  }
  return out.sort((a, b) => a.at - b.at || first(k, a) - first(k, b) || a.line - b.line);
}
const first = (k: Known, e: Entry) => (e.card.desk ? 2 : e.unit && headOf(k, e.unit) === e.card ? 0 : 1);
const sits = (c: Card, u: Unit) => c.stands.some((s) => s.when === 'now' && s.place.unit && under(s.place.unit, u));
export const entryRow = (k: Known, e: Entry): PersonRow => rowOf(k, e.card, e.unit);

const SOONEST: Record<PersonRow['when'], number> = { now: 0, next: 1, past: 2 };
/** Those who go by a name, whoever is there now before who was, unit by unit; or the one that an id means among them. */
export function peopleNamed(k: Known, name: string, id?: string): Card[] {
  if (id) {
    const one = k.directory.cards.find((c) => idsOf(c).includes(id));
    if (one) return [one];
  }
  const n = plain(name);
  const { place } = bookOf(k);
  return k.directory.cards
    .filter((c) => [...c.person.names.keys()].some((x) => plain(x) === n))
    .map((c) => ({ c, ...standing(c) }))
    .sort((a, b) => SOONEST[a.when] - SOONEST[b.when] || at(a.place.unit) - at(b.place.unit))
    .map(({ c }) => c);
  function at(unit: Unit | null) {
    return unit ? (place.get(unit) ?? place.size) : place.size + 1;
  }
}

export function personView(k: Known, c: Card): PersonView {
  const row = rowOf(k, c);
  const said = c.stands.map((s) => s.place.row.said);
  const traits = new Map<string, { name: string; value: string }>();
  for (const s of said) for (const t of s.traits) if (!traits.has(plain(t.name))) traits.set(plain(t.name), t);
  const boss = said.map((s) => s.reports_to).find(Boolean) ?? null;
  const bosses = boss ? peopleNamed(k, boss) : [];
  return {
    ...row,
    // "Weir" and "K. Weir" are no other names of Kate Weir's.
    names: [...c.person.names.keys()].filter((n) => plain(n) !== plain(c.person.name) && inFull(n)),
    room: said.map((s) => s.contact.room).find(Boolean) ?? null,
    traits: [...traits.values()],
    former: phonesOf(k, c).former,
    reports_to: boss ? { name: boss, to: bosses.length === 1 ? addressOf(k, bosses[0]!) : null } : null,
    places: placesOf(k, c),
    roles: rolesOf(k, c),
    duties: dutiesOf(k, (m) => isTheirs(k, m, c)),
    sources: unique(c.stands.map((s) => sourceAt(k, s.place.row))),
  };
}

/** Each place once, with every source that has them there and what each adds. */
export function placesOf(k: Known, c: Card): PlaceView[] {
  const out: Array<{ place: Place; view: PlaceView }> = [];
  const at = (p: Place) => p.unit ?? p.row.said.units.join('>');
  // A list that has "Chief Executive" and not of what is of the post that another list has in a unit.
  const fits = (p: Place, q: Place) =>
    at(p) === at(q) ? !p.post || !q.post || samePost(p, q) : (!at(p) || !at(q)) && !!p.post && samePost(p, q);
  const pathAt = (p: Place): UnitAt[] =>
    p.unit ? pathOf(p.unit) : p.row.said.units.map((name) => ({ id: null, name }));
  for (const { place, when } of c.stands) {
    const { said } = place.row;
    const source = sourceAt(k, place.row);
    const same = out.find(
      ({ place: p, view: v }) =>
        v.when === when &&
        fits(p, place) &&
        (!v.from || !said.from || v.from === said.from) &&
        (!v.until || !said.until || v.until === said.until),
    );
    if (same) {
      const had = same.view;
      if (!at(same.place) && at(place)) {
        same.place = place;
        had.path = pathAt(place);
      }
      if (place.post && (!had.post || place.post.length < had.post.length)) had.post = place.post;
      had.rank ??= said.rank;
      had.about ??= said.about;
      had.from ??= said.from;
      had.until ??= said.until;
      if (source) had.sources = unique([...had.sources, source]);
      continue;
    }
    out.push({
      place,
      view: {
        path: pathAt(place),
        post: place.post,
        rank: said.rank,
        when,
        state: said.state,
        from: said.from,
        until: said.until,
        about: said.about,
        sources: source ? [source] : [],
      },
    });
  }
  // What another place says more closely is no place of its own; nor is a rank with no unit to it.
  return out
    .filter((x) => !out.some((o) => o !== x && o.view.when === x.view.when && closer(o.place, x.place)))
    .filter((x) => x.view.path.length || x.view.post || out.length === 1)
    .map((x) => x.view);
}

function rolesOf(k: Known, c: Card): PersonView['roles'] {
  const { roles } = k.resolved;
  return roles.flatMap((r) => {
    if (!k.directory.words.roles.get(r.key)?.has(c)) return [];
    const row = k.rows.find((x) => x.kind === 'role' && plain(x.said.name) === r.key);
    return [{ name: r.name, source: row ? sourceAt(k, row) : null }];
  });
}

function isTheirs(k: Known, m: Meant, c: Card): boolean {
  if ('person' in m) return m.person === c.person;
  if ('role' in m) return !!k.directory.words.roles.get(m.role.key)?.has(c);
  if ('post' in m)
    return (k.directory.inPosts.get(m.unit)?.get(plain(m.post)) ?? []).some((h) => h.card === c && h.score === 1);
  return false;
}

// ───────────────────────── duties ─────────────────────────

export const nextOf = (due: readonly Due[], today: string): Falls | null =>
  falls(due, today, plusDays(today, AHEAD_DAYS))[0] ?? null;

/** What is to be done by whoever fits, what comes first first; what is over is left out. */
function dutiesOf(k: Known, fits: (m: Meant) => boolean): DutyView[] {
  const out = new Map<string, DutyView>();
  for (const r of k.rows) {
    if (r.kind !== 'duty' || !k.resolved.meant.get(r.id)?.subject.some(fits)) continue;
    const next = nextOf(r.said.due, k.today);
    if (isOver(r.said.due, k.today)) continue;
    const key = `${normForHash(r.said.what)}|${r.said.due.length ? JSON.stringify(r.said.due) : (r.said.when ?? '')}`;
    if (!out.has(key)) out.set(key, dutyView(k, r, next));
  }
  return [...out.values()].sort((a, b) => (a.next?.on ?? '9').localeCompare(b.next?.on ?? '9'));
}
export function dutyView(k: Known, r: Extract<Row, { kind: 'duty' }>, next: Falls | null): DutyView {
  const { what, who, when, deadline, time, place, to, form }: Duty = r.said;
  return {
    id: r.id.slice(r.id.indexOf(':') + 1),
    what,
    who,
    by: whoIs(k, k.resolved.meant.get(r.id)?.subject ?? []),
    when,
    next,
    deadline,
    time,
    place,
    to,
    form,
    source: sourceAt(k, r),
  };
}
/** The units a duty is somebody's of, or its own. */
export function unitsOfDuty(k: Known, r: Extract<Row, { kind: 'duty' }>): Unit[] {
  const out = new Set<Unit>();
  const at = (card: Card | undefined) => {
    const unit = card && standing(card).place.unit;
    if (unit) out.add(unit);
  };
  for (const m of k.resolved.meant.get(r.id)?.subject ?? [])
    if ('unit' in m) out.add(m.unit);
    else if ('person' in m) at(k.directory.byPerson.get(m.person));
    else for (const card of k.directory.words.roles.get(m.role.key) ?? []) at(card);
  return [...out];
}
/** The people a duty falls to, or the units where it is theirs. */
export function whoIs(k: Known, meant: readonly Meant[]): DutyView['by'] {
  const out = new Map<string, { name: string; to: string }>();
  const person = (p: Person) => {
    const c = k.directory.byPerson.get(p);
    if (c) out.set(idOf(c), { name: c.person.name, to: addressOf(k, c) });
  };
  for (const m of meant) {
    if ('person' in m) person(m.person);
    else if ('role' in m) for (const c of k.directory.words.roles.get(m.role.key) ?? []) person(c.person);
    else if ('post' in m) {
      const held = (k.directory.inPosts.get(m.unit)?.get(plain(m.post)) ?? []).filter((h) => h.score === 1);
      if (held.length) for (const h of held) person(h.card.person);
      else out.set(m.unit.key, { name: m.unit.name, to: unitAddress(m.unit) });
    } else out.set(m.unit.key, { name: m.unit.name, to: unitAddress(m.unit) });
  }
  return [...out.values()];
}
const unitAddress = (u: Unit) => `/people?${new URLSearchParams({ unit: u.key })}`;

// ───────────────────────── sources ─────────────────────────

function sourceAt(k: Known, r: Pick<Row, 'document_id' | 'said'>): SourceAt | null {
  const s = shownSource(k, r.document_id);
  return s ? { document_id: s.id, title: s.title, segment_id: r.said.segment_id || null, date: s.date } : null;
}
const unique = (all: ReadonlyArray<SourceAt | null>): SourceAt[] => {
  const out = new Map<string, SourceAt>();
  for (const s of all) if (s && !out.has(s.document_id)) out.set(s.document_id, s);
  return [...out.values()];
};

// ───────────────────────── a question ─────────────────────────

export interface Asked extends Omit<Found, 'people' | 'units' | 'desks' | 'where' | 'by'> {
  people: PersonRow[];
  units: Array<UnitHeaded & { path: UnitAt[] }>;
  /** Beside the units it names, numbers called by the same words, and of one unit its own. */
  desks: PersonRow[];
  /** How many of the units it names as well as the first: "HR" of six companies is six of them. */
  alike: number;
  /** How many of the people fit it as things stand; those after them did once, or fit it less. */
  now: number;
  /** And how many of those are somebody, and not a desk. */
  persons: number;
}
/** Whom or what a question names; whoever heads a unit, where it asks for that ("head of payroll", "인사팀 책임자"). */
export function answered(k: Known, query: string, limit: number, inCharge?: ReadonlySet<string>): Asked {
  const found = asWritten(k, query, limit, inCharge);
  return headsAsked(k, query, found) ?? found;
}
/** Those who head the units a question names beside a word for it, where no post is called so. */
function headsAsked(k: Known, query: string, found: Asked): Asked | null {
  if (found.named && found.whole && !found.rest.length) return null;
  const { heard } = k.directory;
  const words = wordsOf(query);
  const left = words.filter((w) => ![w, ...(heard.get(query)?.get(w)?.stems ?? [])].some(asksHead));
  if (left.length === words.length) return null;
  // The "of" of "head of IT"; the "IT" is a unit's name, whatever else it is a word of.
  while (left.length && joins(left[0]!) && !k.directory.words.units.has(plain(left[0]!))) left.shift();
  if (!left.length) return null;
  const of = left.join(' ');
  const same = heard.get(query);
  if (same && !heard.has(of)) heard.set(of, same);
  const { units, whole, sure, rest } = find(k.directory, of, UNITS_ASKED_MOST);
  if (!whole || !sure || rest.length) return null;
  const heads = new Map(
    units.flatMap(({ unit }) => {
      const head = headOf(k, unit);
      return head ? [[head, unit] as const] : [];
    }),
  );
  if (!heads.size) return null;
  return {
    ...found,
    people: [...heads].map(([card, unit]) => rowOf(k, card, unit)),
    now: heads.size,
    persons: heads.size,
    units: [],
    desks: [],
    alike: 0,
    rest: [],
    broad: [],
    whole: true,
    sure: true,
    tasked: false,
    tasks: [],
    named: words.join(' '),
  };
}
/** A unit with who heads it, how many are in it and what it lies in. */
export const unitNamed = (k: Known, unit: Unit) => ({ ...headed(k, unit), path: pathOf(unit.parent) });
/** Of the people a source lists, so many have to be of a unit for the source to be a list of that unit's people. */
const LIST_OF = 0.9;
/** The unit whose people a source lists, the closest that holds nearly all of them; null for one that lists few, or of several bodies. */
export function unitListedIn(k: Known, documentId: string): Unit | null {
  let people = 0;
  const n = new Map<Unit, number>();
  for (const c of k.directory.cards) {
    const listed = c.stands.find((s) => s.place.row.document_id === documentId && s.place.row.said.listed);
    if (!listed || c.desk) continue;
    people++;
    for (const u of over(listed.place.unit)) n.set(u, (n.get(u) ?? 0) + 1);
  }
  if (people < LISTED_LEAST) return null;
  const depth = (u: Unit) => [...over(u)].length;
  const held = [...n].filter(([u, of]) => !u.unclear && of >= people * LIST_OF).map(([u]) => u);
  return held.sort((a, b) => depth(b) - depth(a))[0] ?? null;
}
/** Units of one name whose heads are told of together. */
const UNITS_ASKED_MOST = 20;
function asWritten(k: Known, query: string, limit: number, inCharge?: ReadonlySet<string>): Asked {
  const { people, units: named, desks, where, by, ...found } = find(k.directory, query, limit, inCharge);
  const { place } = bookOf(k);
  const units = named.filter(({ unit }) => place.has(unit));
  // Those it fits alike come as the lists have them: unit by unit, whoever heads one first.
  const entry = (card: Card) => {
    const about = where(card);
    const s = about ?? standing(card);
    const { unit } = s.place;
    const at = (unit && place.get(unit)) ?? place.size;
    return { card, unit, at, line: lineIn(k, unit, s.place.row), told: !!about };
  };
  const all = people.map((h) => ({ ...entry(h.card), score: h.score }));
  const from = (people[0]?.score ?? 0) * FITS_FROM;
  if (all.some((h) => h.told))
    all.sort((a, b) => b.score - a.score || a.at - b.at || first(k, a) - first(k, b) || a.line - b.line);
  const now = all.filter((h) => h.score >= from);
  // Of those it fits alike, whoever an old source names comes after those a newer one does.
  const rows = all
    .map((h) => ({ score: h.score, row: withBy(rowOf(k, h.card, h.unit), by(h.card)) }))
    .sort((a, b) => b.score - a.score || newerFirst(a.row.as_of, b.row.as_of))
    .map((x) => x.row);
  const alike = units.filter((u) => u.score === units[0]!.score).length;
  const own = alike === 1 ? entriesOf(k, units[0]!.unit).filter((e) => e.card.desk && e.unit === units[0]!.unit) : [];
  return {
    ...found,
    now: now.length,
    persons: now.filter((h) => !h.card.desk).length,
    people: rows,
    units: units.map(({ unit }) => unitNamed(k, unit)),
    desks: [...new Set([...desks, ...own.map((e) => e.card)])].map((c) => rowOf(k, c)),
    alike,
  };
}
/** By the days sources are of; one of the last year has none to it, and is first. */
export const newerFirst = (a: string | null, b: string | null): number =>
  a === b ? 0 : !a ? -1 : !b ? 1 : b.localeCompare(a);
function withBy(row: PersonRow, by: MetBy[]): PersonRow {
  const shown = plain([row.about, row.post, row.rank].filter(Boolean).join(' '));
  const more = by.filter((x, i) => !shown.includes(plain(x.value)) && by.findIndex((y) => y.value === x.value) === i);
  return more.length ? { ...row, by: more } : row;
}
/** Below this part of the best, somebody fits it less. */
const FITS_FROM = 0.5;

// ───────────────────────── while it is typed ─────────────────────────

export interface NameSuggested {
  text: string;
  /** Where it leads. */
  to: string;
  unit: boolean;
  /** What somebody is. */
  as: string | null;
  /** The unit somebody is in, or a unit lies in, with the one over it: teams of one name are told apart by it. */
  at: string | null;
  /** The number somebody is reached by; of a unit, whoever heads it. */
  reach: string | null;
  /** People in a unit. */
  n: number | null;
  /** Whether it is what was typed, or begins so as names of people do: before pages. A unit merely beginning so comes after. */
  first: boolean;
}
/** Lines of each at most: of those that merely begin so, and of those that are named in full. */
const PEOPLE_MOST = { begins: 3, whole: 5 };
const UNITS_MOST = { begins: 2, whole: 4 };
/** Fewer syllables than this begin the name of half a company. */
const TYPED_LEAST = 2;

/**
 * Whom or what unit the letters typed so far are about: a name that begins so, while its last syllable is still being
 * put together, by its first consonants, or on a keyboard left in English; else whoever the words as a whole fit.
 */
export function suggested(k: Known, query: string): NameSuggested[] {
  const q = query.trim();
  const consonants = isChosungOnly(q);
  if (syllableKey(q).length < (consonants ? TYPED_LEAST + 1 : TYPED_LEAST)) return [];
  const keys = consonants ? [syllableKey(q)] : [jamoKey(q), qwertyToJamo(q)].filter((x) => x !== undefined);
  const book = bookOf(k);
  book.typed ??= [...k.directory.cards, ...book.units].map((of) => {
    const names = 'person' in of ? of.person.names : of.names;
    const whole = [...names.keys()].flatMap((n) => [jamoKey(n), chosungKey(n)]);
    // "Moreno" of Rachel Moreno.
    const parts = [...names.keys()].flatMap((n) => n.split(/\s+/).slice(1).map(jamoKey));
    return { of, whole, starts: [...whole, ...parts] };
  });
  const fits = book.typed.flatMap(({ of, whole, starts }) => {
    const all = keys.some((key) => whole.includes(key));
    return all || keys.some((key) => starts.some((n) => n.startsWith(key))) ? [{ of, all }] : [];
  });
  const here = (c: Card) => Number(standing(c).when !== 'past');
  const wholly = new Set(fits.flatMap((f) => (f.all ? f.of : [])));
  const cards: Card[] = [];
  const units: Array<{ unit: Unit; whole: boolean }> = [];
  for (const f of fits) {
    if ('person' in f.of) cards.push(f.of);
    else units.push({ unit: f.of, whole: f.all });
  }
  if (!fits.length) {
    const found = find(k.directory, q, PEOPLE_MOST.begins);
    if (!found.whole || !found.sure || found.rest.length) return [];
    if (found.units.length)
      units.push(...found.units.flatMap(({ unit }) => (book.place.has(unit) ? [{ unit, whole: true }] : [])));
    else cards.push(...found.people.map((h) => h.card));
  }
  const size = (u: Unit) => k.directory.members.get(u)?.length ?? 0;
  const among = ({ place }: Card['stands'][number]) => (place.unit ? size(place.unit) : 0);
  return [
    ...(fits.length ? cards.sort((a, b) => here(b) - here(a) || among(standing(b)) - among(standing(a))) : cards)
      .slice(0, PEOPLE_MOST[cards.some((c) => wholly.has(c)) ? 'whole' : 'begins'])
      .map((c) => personSuggested(k, c, !c.desk || !fits.length || wholly.has(c))),
    ...units
      .sort((a, b) => Number(b.whole) - Number(a.whole) || size(b.unit) - size(a.unit))
      .slice(0, UNITS_MOST[units.some((u) => u.whole) ? 'whole' : 'begins'])
      .map(({ unit, whole }) => unitSuggested(k, unit, whole)),
  ];
}
const lastOf = (path: readonly UnitAt[]) =>
  path
    .slice(-2)
    .map((u) => u.name)
    .join(' › ') || null;
function personSuggested(k: Known, c: Card, first: boolean): NameSuggested {
  const p = rowOf(k, c);
  return {
    text: p.name,
    to: p.to,
    unit: false,
    as: [...new Set([p.post, p.rank])].filter(Boolean).join(' · ') || null,
    at: lastOf(p.path),
    reach: p.phones[0]?.number ?? p.email,
    n: null,
    first,
  };
}
function unitSuggested(k: Known, u: Unit, whole: boolean): NameSuggested {
  const { name, n, head } = headed(k, u);
  return {
    text: name,
    to: unitAddress(u),
    unit: true,
    as: null,
    at: lastOf(pathOf(u.parent)),
    reach: head ? [head.name, head.post].filter(Boolean).join(' ') : null,
    n,
    first: whole,
  };
}
