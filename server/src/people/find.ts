/**
 * Finding people, units and posts by what is typed (people/).
 *
 * "작업지원팀 과장", "품관 김대리", "4085", "Rachel sales": nobody says which word is a unit, which a rank and which a number, and
 * every organisation has its own. So each word is held against what this directory has, in every way it could be meant, and
 * somebody is found who fits all of them. A word that is written exactly so somewhere is meant so; only then is it read as
 * a short form, a beginning, or a slip of the finger. Pure, over a directory compiled once (`compile`).
 */
import { atOnce, type Steps } from '../util/in-turns.ts';
import { endsAs, figures, numbersOf } from '../util/phone.ts';
import { withinEdits } from '../util/text.ts';
import { type Alike, folded } from './names.ts';
import { apart, dayOf, type Stand, stands, type When } from './now.ts';
import type { Heard } from './parts.ts';
import type { Person, Place, Resolved, Source } from './resolve.ts';
import { beginnings, begins, cut, holds, initials, joins, plain, shortOf, wordsOf } from './short.ts';
import { over, titled, type Unit, under } from './units.ts';

export interface Card {
  person: Person;
  /** Nobody in particular: a desk or a unit's own number (resolve.ts). */
  desk: boolean;
  /** Where they sit, today first. */
  stands: Stand[];
  ranks: Array<{ value: string; when: When }>;
  phones: string[];
}
export interface Directory {
  cards: Card[];
  byPerson: Map<Person, Card>;
  units: Unit[];
  /** People in a unit and all it holds, now. */
  members: Map<Unit, Card[]>;
  /** Who holds each post of a unit, now if anybody does. */
  inPosts: ReadonlyMap<Unit, ReadonlyMap<string, Hit[]>>;
  /** Whether people sit in a unit beside their own: a council, a committee. */
  beside: (unit: Unit) => boolean;
  resolved: Resolved;
  words: Words;
  /** The words of a question as the analyzer hears them, by the question (parts.ts, hear). */
  heard: Map<string, ReadonlyMap<string, Heard>>;
  /** What words were read as, for the next question that has them. */
  read: { meanings: Map<string, Meaning[]>; pieces: Map<string, string[] | null> };
}
/** What was made of words and questions is worked out again: a directory has learnt what more of them mean. */
export function readAnew(d: Directory): void {
  d.heard.clear();
  d.read.meanings.clear();
  d.read.pieces.clear();
}
/** Words a directory keeps the reading of. */
const READ_MOST = 1000;
/** What is worked out for a word, once: a question is asked of a directory in many ways, and questions share their words. */
function wordRead<T>(kept: Map<string, T>, key: string, read: () => T): T {
  const had = kept.get(key);
  if (had !== undefined) return had;
  const made = read();
  if (kept.size >= READ_MOST) kept.delete(kept.keys().next().value!);
  kept.set(key, made);
  return made;
}
interface Words {
  names: Map<string, Set<Card>>;
  /** Names of several words by each of them. */
  nameWords: Map<string, Set<Card>>;
  units: Map<string, Set<Unit>>;
  /** What a unit's name is without what those beside it are called as well: "Energy" of Larkfield Energy. */
  proper: Map<string, Set<Unit>>;
  /** What a post in a unit is called with it: its unit and the post. */
  titles: Map<string, Array<{ unit: Unit; post: string }>>;
  ranks: Set<string>;
  /** What several grades are called together, once it is known (grades.ts). */
  classes: Map<string, { grades: ReadonlySet<string>; wide: boolean }>;
  posts: Set<string>;
  /** The units each post is held in. */
  held: Map<string, Set<Unit>>;
  traits: Map<string, string>;
  /** Posts and grades as they are written, to be known by a word of them ("engineer") or for short ("CFO"). */
  callings: Map<string, string>;
  /** Names of columns ("내선", "출신"): asked for, not searched by. */
  fields: Set<string>;
  roles: Map<string, Set<Card>>;
  parts: ReadonlyMap<string, string[]>;
  /** The parts of the names units go by, by the letters those begin with (short.ts, `beginnings`). */
  begun: Map<string, Array<readonly string[]>>;
}

/** One way a word can be meant, and for whom it holds and how well. */
interface Meaning {
  kind: 'name' | 'unit' | 'title' | 'rank' | 'class' | 'post' | 'trait' | 'phone' | 'email' | 'role' | 'about';
  word: string;
  score: number;
  unit?: Unit;
  test: (c: Card) => number;
  /** Whether it is meant of this place of somebody's, for one who has several. */
  at?: (p: Place) => boolean;
  /** What of somebody it is met by, where that is none of what a line about them has. */
  by?: (c: Card) => MetBy | undefined;
}
/** A role, another name, or a trait with what it is called ("Certificate: PMP"). */
export interface MetBy {
  name: string | null;
  value: string;
}
export interface Hit {
  card: Card;
  score: number;
}
export interface Found {
  people: Hit[];
  /** Units the words name, where they name nothing but units. */
  units: Array<{ unit: Unit; score: number }>;
  /** Beside those units, the numbers listed under a name that has the same words: "service desk" of "IT Service Desk". */
  desks: Card[];
  /** Words nothing in the directory answers to. */
  rest: string[];
  /** Words that ask for a field ("전화번호"). */
  asked: string[];
  /** Whether every word was met; otherwise the people found lack one. */
  whole: boolean;
  /** Whether a word is somebody's name, a unit's, a number or a role as it is written somewhere, and not a guess or a mere rank. */
  sure: boolean;
  /** Whether the words say only what somebody or some desk is called: a whole post ("CFO"), a piece of a desk's name ("front desk"). */
  called: boolean;
  /** The place of somebody's that the words are about: the committee, where its secretary is asked for by that. */
  where: (card: Card) => Stand | undefined;
  /** What somebody was found by that their name, unit, post and numbers do not show. */
  by: (card: Card) => MetBy[];
  /** What the words that name units name together ("에어로 인사팀" of a question that says more); each by itself, where they name no one unit. */
  within: Array<{ word: string; units: Unit[] }>;
  /** The words that say who it is, by a name, a number or what a post is called with its unit. */
  named: string;
  /** Whether the words, or one of them, say what somebody looks after ("급여", "자료 관리"). */
  tasked: boolean;
  /** Words met by nothing but what somebody looks after: the "담당" of "문의 담당" among them. */
  tasks: string[];
  /**
   * Words met by what some post is called alone, or by a grade or trait merely spelled like them, with how many people
   * those are: "managers" may take in many more than those listed as "manager".
   */
  broad: Array<{ word: string; n: number }>;
}

// ───────────────────────── the directory ─────────────────────────

type Given = [
  resolved: Resolved,
  sources: ReadonlyMap<string, Source>,
  parts: ReadonlyMap<string, string[]>,
  today: string,
];
export const compile = (...given: Given): Directory => atOnce(compiling(...given));

/** The same in steps, for a server that has others to answer meanwhile. */
export function* compiling(...[resolved, sources, parts, today]: Given): Steps<Directory> {
  const lists = new Map<Unit, Map<string, string>>();
  const place = (p: Place) => {
    if (!p.row.said.listed || !p.unit) return;
    const date = dayOf(sources.get(p.row.document_id));
    if (date) lists.set(p.unit, (lists.get(p.unit) ?? new Map()).set(p.row.document_id, date));
  };
  for (const p of resolved.people) p.places.forEach(place);
  const beside = heldBeside(resolved.people);
  const covers = (u: Unit) => [...(lists.get(u) ?? [])].map(([document_id, date]) => ({ document_id, date }));

  const words: Words = {
    names: new Map(),
    nameWords: new Map(),
    units: new Map(),
    proper: new Map(),
    titles: new Map(),
    ranks: new Set(),
    posts: new Set(),
    held: new Map(),
    traits: new Map(),
    callings: new Map(),
    classes: new Map(),
    fields: new Set(),
    roles: new Map(),
    parts,
    begun: new Map(),
  };
  const put = <V>(m: Map<string, Set<V>>, k: string, v: V) => {
    if (k) m.set(k, (m.get(k) ?? new Set<V>()).add(v));
  };
  const order: Record<When, number> = { now: 0, next: 1, past: 2 };
  const members = new Map<Unit, Card[]>();
  const card = (person: Person, desk: boolean): Card => {
    const all = stands(person, sources, today, covers, beside).sort(
      (a, b) =>
        order[a.when] - order[b.when] ||
        (dayOf(sources.get(b.place.row.document_id)) ?? '').localeCompare(
          dayOf(sources.get(a.place.row.document_id)) ?? '',
        ) ||
        Number(b.place.row.said.listed) - Number(a.place.row.said.listed),
    );
    const card: Card = {
      person,
      desk,
      stands: all,
      ranks: ranksOf(all, (id) => dayOf(sources.get(id))),
      phones: [
        ...new Set(
          all.flatMap((s) =>
            s.place.row.said.contact.phones.flatMap((p) => [p.number, ...(p.full ?? [])].flatMap(numbersOf)),
          ),
        ),
      ],
    };
    const several = !desk && /\s/.test(person.name.trim());
    for (const n of person.names.keys()) {
      const each = n.trim().split(/\s+/);
      if (several) for (const x of each) if (x.length > 2) put(words.nameWords, folded(x), card);
      // "Sue" is what many a Susan goes by, and no whole name of the one whose list says so.
      if (!several || each.length > 1) put(words.names, folded(n), card);
    }
    if (!desk)
      for (const u of new Set(all.filter((s) => s.when === 'now').flatMap((s) => [...over(s.place.unit)])))
        members.set(u, [...(members.get(u) ?? []), card]);
    for (const s of all) {
      const said = s.place.row.said;
      if (said.rank) words.ranks.add(plain(said.rank));
      for (const post of [s.place.post, s.place.bare]) if (post) words.posts.add(plain(post));
      for (const x of [said.rank, s.place.post]) if (x) words.callings.set(plain(x), x);
      for (const t of said.traits) {
        words.traits.set(plain(t.value), t.value);
        words.fields.add(plain(t.name));
      }
      for (const p of said.contact.phones) if (p.name) words.fields.add(plain(p.name));
    }
    return card;
  };
  const cards: Card[] = [];
  for (const [all, desk] of [
    [resolved.people, false],
    [resolved.desks, true],
  ] as const)
    for (const p of all) {
      cards.push(card(p, desk));
      yield;
    }
  const units = resolved.units.filter((u) => !u.unclear);
  for (const u of resolved.units) for (const n of u.names.keys()) put(words.units, plain(n), u);
  for (const u of units)
    for (const n of u.names.keys()) {
      const own = parts.get(n) ?? [];
      for (const c of new Set(beginnings(own))) words.begun.set(c, [...(words.begun.get(c) ?? []), own]);
    }
  const families = new Map<Unit | null, Unit[]>();
  for (const u of units) families.set(u.parent, [...(families.get(u.parent) ?? (u.parent ? [u.parent] : [])), u]);
  for (const u of units) for (const own of properOf(u, families.get(u.parent)!, parts)) put(words.proper, own, u);
  yield;
  const inPosts = postsHeld(cards);
  yield;
  const title = (name: string, unit: Unit, post: string) => {
    const had = words.titles.get(name) ?? [];
    if (!had.some((x) => x.unit === unit && x.post === post)) words.titles.set(name, [...had, { unit, post }]);
  };
  for (const [u, posts] of inPosts)
    for (const post of posts.keys()) {
      put(words.held, post, u);
      for (const n of u.names.keys()) {
        const t = titled(n, post);
        if (t !== post) title(t, u, post);
      }
    }
  // "Head of Sales" says of which unit by itself.
  for (const c of cards)
    for (const { place } of c.stands)
      if (place.unit && place.post && place.bare !== place.post)
        title(plain(place.post), place.unit, plain(place.post));
  yield;
  const directory: Directory = {
    cards,
    byPerson: new Map(cards.map((c) => [c.person, c])),
    units,
    members,
    inPosts,
    beside,
    resolved,
    words,
    heard: new Map(),
    read: { meanings: new Map(), pieces: new Map() },
  };
  for (const [role, held] of holders(directory)) for (const c of held) put(words.roles, role, c);
  return directory;
}

/** What is left of a unit's names without the words others in the family begin with too. */
function properOf(u: Unit, family: readonly Unit[], parts: Words['parts']): string[] {
  const split = (x: Unit) => [...x.names.keys()].map((n) => (parts.get(n) ?? []).map(plain).filter(Boolean));
  const others = family.filter((x) => x !== u).flatMap(split);
  return split(u).flatMap((own) => {
    const shared = Math.max(
      0,
      ...others.map((other) => {
        const at = own.findIndex((p, i) => p !== other[i]);
        return at < 0 ? own.length : at;
      }),
    );
    const left = own.slice(shared).join('');
    return shared && left.length > 1 ? [left] : [];
  });
}

/** A rank held once: the newest list that tells one has another. */
function ranksOf(stands: readonly Stand[], dateOf: (document_id: string) => string | null | undefined): Card['ranks'] {
  const told = stands.flatMap(({ place, when }) => {
    const { rank } = place.row.said;
    return rank ? [{ value: plain(rank), when, date: dateOf(place.row.document_id) }] : [];
  });
  const newest = told.find((r) => r.when === 'now');
  return told.map(({ value, when, date }) => ({
    value,
    when: when === 'now' && value !== newest!.value && apart(date, newest!.date) ? 'past' : when,
  }));
}

/** Units people sit in beside their own: a council, a committee. Its source names most of its people with another unit of theirs. */
function heldBeside(people: readonly Person[]): (unit: Unit) => boolean {
  const n = new Map<Unit, { all: number; also: number }>();
  for (const p of people)
    for (const u of new Set(p.places.flatMap((x) => x.unit ?? []))) {
      const told = new Set(p.places.filter((x) => x.unit === u).map((x) => x.row.document_id));
      const also = p.places.some(
        (x) => told.has(x.row.document_id) && x.unit && !under(x.unit, u) && !under(u, x.unit),
      );
      const had = n.get(u) ?? { all: 0, also: 0 };
      n.set(u, { all: had.all + 1, also: had.also + Number(also) });
    }
  return (u) => {
    const { all, also } = n.get(u) ?? { all: 0, also: 0 };
    return also > 1 && also * 2 >= all;
  };
}

/** Who holds each role, through whatever it is said to be: "정보보호책임자" is 정보보안팀장, who is 박서준. */
function holders(d: Directory): Map<string, Set<Card>> {
  const is = d.resolved.holds;
  const who = (key: string, depth: number): Card[] =>
    depth > 4
      ? []
      : (is.get(key) ?? []).flatMap((o) => {
          if ('person' in o) return d.byPerson.get(o.person) ?? [];
          if ('role' in o) return who(o.role.key, depth + 1);
          if ('post' in o) return inPost(d, o.unit, plain(o.post));
          return [];
        });
  return new Map([...is.keys()].map((k) => [k, new Set(who(k, 0))]));
}
/** Who holds a post of a unit now. */
export const inPost = (d: Directory, unit: Unit, post: string): Card[] =>
  (d.inPosts.get(unit)?.get(post) ?? []).filter((h) => h.score === 1).map((h) => h.card);

/**
 * The posts of each unit and who holds them: those held in the unit itself; and those one person alone holds anywhere in
 * it, for whoever heads a company is mostly listed under its head office, and is called by the company all the same.
 */
function postsHeld(cards: readonly Card[]): Map<Unit, Map<string, Hit[]>> {
  const [own, below] = [new Map<Unit, Map<string, Hit[]>>(), new Map<Unit, Map<string, Hit[]>>()];
  const add = (to: typeof own, u: Unit, post: string, hit: Hit) => {
    const posts = to.get(u) ?? new Map<string, Hit[]>();
    const had = posts.get(post) ?? [];
    const same = had.find((h) => h.card === hit.card);
    if (same) same.score = Math.max(same.score, hit.score);
    else posts.set(post, [...had, { ...hit }]);
    to.set(u, posts);
  };
  for (const card of cards)
    for (const s of card.stands) {
      if (!s.place.unit || !s.place.post || card.desk) continue;
      const hit = { card, score: of(s.when) };
      for (const u of over(s.place.unit)) add(u === s.place.unit ? own : below, u, plain(s.place.post), hit);
      if (s.place.bare !== s.place.post) add(own, s.place.unit, plain(s.place.bare!), hit);
    }
  for (const [u, posts] of below)
    for (const [post, hits] of posts)
      if (!own.get(u)?.has(post) && hits.filter((h) => h.score === 1).length === 1)
        for (const h of hits) if (h.score === 1) add(own, u, post, h);
  // A post nobody is named for has its number all the same.
  for (const card of cards)
    for (const s of card.stands) {
      const { unit, post } = s.place;
      if (!card.desk || !unit || !post) continue;
      if (
        !own
          .get(unit)
          ?.get(plain(post))
          ?.some((h) => h.score === 1 && !h.card.desk)
      )
        add(own, unit, plain(post), { card, score: of(s.when) });
    }
  return own;
}

// ───────────────────────── the words ─────────────────────────

const EXACT = 1;
const PAST = 0.35;
const NEXT = 0.6;
const of = (when: When) => (when === 'now' ? 1 : when === 'next' ? NEXT : PAST);
/** Under this a way of meaning a word is a guess nobody would make. */
const LEAST = 0.45;
/** From here on a word is taken to be meant so, and guesses at it are not made. */
const PLAIN = 0.9;
/** How well a name fits that is typed otherwise than it is written. */
const MEANT_AS: Record<Alike, number> = { same: EXACT, middle: 0.97, form: 0.95, initial: PLAIN, family: 0.85 };
/** "R. Smith" */
const INITIALS = /^(?:\p{L}\.?\s+)+\p{L}{2,}/u;

const inUnit = (c: Card, u: Unit): number => Math.max(0, ...c.stands.map((s) => (liesIn(s.place, u) ? of(s.when) : 0)));
const liesIn = (p: Place, u: Unit): boolean => !!p.unit && under(p.unit, u);

/**
 * The ways a word can be meant; `wide`, with the guesses beside what it is written exactly so for. `several` is asked of a
 * word said of many: "engineers" are the senior ones as well, where "the engineer" is whoever is called just that.
 */
function meanings(d: Directory, word: string, { wide = false, several = false } = {}): Meaning[] {
  // A name of several words is known by its parts once somebody has asked for just that.
  const key = `${wide}|${several}|${d.words.parts.has(word)}|${word}`;
  return wordRead(d.read.meanings, key, () => meaningsOf(d, word, wide, several));
}
function meaningsOf(d: Directory, word: string, wide: boolean, many: boolean): Meaning[] {
  const w = plain(word);
  const { words } = d;
  const out: Meaning[] = [];
  const unit = (u: Unit, score: number) =>
    out.push({
      kind: 'unit',
      word,
      score,
      unit: u,
      test: (c) => inUnit(c, u) * score,
      at: (p) => liesIn(p, u),
    });
  const digits = figures(word);

  if (word.includes('@')) {
    const at = word.toLowerCase();
    out.push({
      kind: 'email',
      word,
      score: EXACT,
      test: (c) => (c.stands.some((s) => s.place.row.said.contact.email?.toLowerCase().startsWith(at)) ? 1 : 0),
    });
    return out;
  }
  // A number: whole, by its last figures, or an extension.
  if (digits.length >= 3 && !/\p{L}{2}/u.test(word))
    out.push({
      kind: 'phone',
      word,
      // Three figures are the end of many a number, unless they are the whole of one, an extension.
      score: digits.length >= 4 || d.cards.some((c) => c.phones.includes(digits)) ? EXACT : 0.6,
      test: (c) =>
        c.phones.includes(digits) ? 1 : c.phones.some((p) => endsAs(p, digits)) ? (digits.length > 4 ? 1 : 0.85) : 0,
    });
  if (w.length < 1) return out;
  const has = (list: Iterable<Card>, score: number, by?: Meaning['by'], kind: 'name' | 'role' = 'name') => {
    const set = new Set(list);
    out.push({ kind, word, score, test: (c) => (set.has(c) ? score : 0), by });
  };

  const own = folded(word);
  const named = words.names.get(own);
  if (named)
    has(named, EXACT, ({ person }) => {
      const as = folded(person.name) === own ? undefined : [...person.names.keys()].find((n) => folded(n) === own);
      return as === undefined ? undefined : { name: null, value: as };
    });
  // "Bob Smith" of Robert, "Smith, R."; and an initial is anybody's whose name begins so, though a rota has it so written.
  if (/\s/.test(word) && (!named || INITIALS.test(word)))
    for (const { name, as } of d.resolved.names.meant(word)) {
      const cards = words.names.get(folded(name));
      if (cards && folded(name) !== own) has(cards, MEANT_AS[as]);
    }
  const units = words.units.get(w);
  for (const u of units ?? []) unit(u, EXACT);
  // One company has an "IT", and its sister an "Information Technology": who asks for the one may well mean the other.
  if (units)
    for (const u of d.units)
      if (!units.has(u) && [...u.names.keys()].some((n) => initials(word, words.parts.get(n) ?? []))) unit(u, PLAIN);
  const title = (titles: ReadonlyArray<{ unit: Unit; post: string; score: number }>) =>
    titles.length &&
    out.push({
      kind: 'title',
      word,
      score: Math.max(...titles.map((t) => t.score)),
      test: (c) =>
        Math.max(
          0,
          ...titles.map(
            (t) =>
              (d.inPosts
                .get(t.unit)
                ?.get(t.post)
                ?.find((h) => h.card === c)?.score ?? 0) * t.score,
          ),
        ),
      at: (p) => titles.some((t) => goesBy(p, t.post) && liesIn(p, t.unit)),
    });
  title((words.titles.get(w) ?? []).map((t) => ({ ...t, score: EXACT })));
  if (words.ranks.has(w)) out.push({ kind: 'rank', word, score: EXACT, test: (c) => rankOf(c, (r) => r === w) });
  const several = words.ranks.has(w) ? undefined : words.classes.get(w);
  if (several)
    out.push({
      kind: 'class',
      word,
      score: EXACT,
      // Of somebody whose grade is not written it is told by their post, or by its taking in nearly everybody ("staff").
      test: (c) =>
        c.ranks.length
          ? rankOf(c, (r) => several.grades.has(r))
          : Math.max(inPosts(c, w), several.wide && !c.desk ? PLAIN : 0),
    });
  else if (words.posts.has(w))
    out.push({
      kind: 'post',
      word,
      score: EXACT,
      test: (c) => inPosts(c, w),
      at: (p) => goesBy(p, w),
    });
  // A role by its whole name; else by what its name ends in ("위원장" of a committee), or what it is short for ("CISO").
  const role = words.roles.get(w);
  const called = (name: string) => () => ({ name: null, value: name });
  if (role) has(role, EXACT, called(d.resolved.roles.find((r) => r.key === w)?.name ?? word), 'role');
  else
    for (const { key, name } of d.resolved.roles) {
      const held = words.roles.get(key);
      const score = w.length > 3 && key.endsWith(w) ? PLAIN : shortOf(w, words.parts.get(name) ?? []) * 0.95;
      if (held?.size && score >= LEAST) has(held, score, called(name), 'role');
    }
  // Somebody's name in full is them, and not those who have it in a column of theirs: whom they stand in for.
  const isSomebody = [...(words.names.get(w) ?? [])].some((c) => !c.desk);
  for (const [value] of isSomebody ? [] : words.traits) {
    const score =
      value === w ? EXACT : w.length > 1 && holds(w, words.parts.get(words.traits.get(value)!) ?? []) ? 0.9 : 0;
    if (!score) continue;
    const by = (c: Card) => c.stands.flatMap((s) => s.place.row.said.traits).find((t) => plain(t.value) === value);
    out.push({ kind: 'trait', word, score, test: (c) => (by(c) ? score : 0), by });
  }
  const calling = (called: ReadonlyMap<string, number>) => {
    if (!called.size) return;
    const like = (name: string | null) => called.get(plain(name ?? '')) ?? 0;
    out.push({
      kind: 'post',
      word,
      score: Math.max(...called.values()),
      test: (c) =>
        Math.max(
          0,
          ...c.stands.map(({ place, when }) => like(place.post) * of(when)),
          ...c.ranks.map((r) => like(r.value) * of(r.when)),
        ),
      at: (p) => like(p.post) > 0,
    });
  };
  if (!wide && out.some((m) => m.score >= PLAIN && m.kind !== 'trait')) {
    // "(대표)" is what a phone book calls a line, and the beginning of 대표이사: who asks for the one may as well mean the other.
    const line = out.every((m) => LINES.has(m.kind) && !d.cards.some((c) => !c.desk && m.test(c) > 0));
    if (line) calling(new Map([...callings(d, w).keys()].map((post) => [post, EXACT])));
    else if (many && out.every((m) => CALLED.has(m.kind))) calling(callings(d, w));
    return out;
  }

  // Not written so anywhere: a short form, the beginning of a name, or a piece of one. A word that is somebody's trait in
  // full is no short form as well.
  const exact = !wide && out.some((m) => m.score === EXACT);
  for (const u of d.units) {
    const best = likeUnit(d, u, word, exact);
    if (best >= LEAST) unit(u, best);
  }
  if (!exact) title(shortTitles(d, w));
  if (!exact) calling(callings(d, w));
  if (w.length >= 2) {
    const like = new Map<Card, number>();
    for (const c of d.cards) {
      const s = c.desk ? likeName(d, c.person.names.keys(), word) : 0;
      if (s >= LEAST) like.set(c, s);
    }
    const put = (cards: Iterable<Card> | undefined, s: number) => {
      for (const c of cards ?? []) like.set(c, Math.max(like.get(c) ?? 0, s));
    };
    put(words.nameWords.get(own), 0.85);
    for (const { name } of d.resolved.names.meant(word)) put(words.names.get(folded(name)), 0.75);
    if (LATIN.test(own)) for (const [n, cards] of words.nameWords) if (slip(n, own)) put(cards, 0.55);
    for (const [n, cards] of words.names) {
      const latin = /^[a-z]/.test(n);
      const s =
        n.startsWith(own) && (latin || own.length < n.length)
          ? 0.8
          : latin && own.length > 2 && n.endsWith(own)
            ? 0.85
            : !latin && own.length === n.length - 1 && n.endsWith(own)
              ? 0.75
              : own.length >= 3 && n.length === own.length && withinEdits(n, own, 1)
                ? 0.5
                : 0;
      if (s) put(cards, s);
    }
    if (like.size) out.push({ kind: 'name', word, score: Math.max(...like.values()), test: (c) => like.get(c) ?? 0 });
    // Not a unit's or a person's: what somebody looks after, or where they sit.
    out.push({
      kind: 'about',
      word,
      score: 0.65,
      test: (c) =>
        Math.max(
          0,
          ...c.stands.map(({ place: { row }, when }) =>
            [row.said.about, row.said.contact.room].some((x) => x && within(x, w)) ? 0.65 * of(when) : 0,
          ),
        ),
    });
  } else if (!/[a-z\d]/.test(w)) {
    // One syllable: the family's name, beside a rank or a unit ("김 대리").
    out.push({ kind: 'name', word, score: 0.7, test: (c) => (plain(c.person.name).startsWith(w) ? 0.7 : 0) });
  }
  return out;
}
/** Whether a line has a word in it; one in Latin letters from where a word begins: no "R&D" is in "hardware". */
const within = (line: string, w: string): boolean =>
  LATIN.test(w)
    ? wordsOf(line).some((_, i, all) => plain(all.slice(i).join('')).startsWith(w))
    : plain(line).includes(w);
/**
 * One letter too many, too few or wrong, or two the other way round: most of what is mistyped (Damerau 1964). Of four
 * letters one changed is as often another name (Dana, Dina), and only two that changed places are a slip.
 */
function slip(name: string, typed: string): boolean {
  if (Math.max(name.length, typed.length) > 4 && withinEdits(name, typed, 1)) return true;
  if (name.length < 4) return false;
  const at = [...name].findIndex((c, i) => c !== typed[i]);
  return at >= 0 && name === `${typed.slice(0, at)}${typed[at + 1]}${typed[at]}${typed.slice(at + 2)}`;
}
const likeUnit = (d: Directory, u: Unit, word: string, piecesOnly = false) =>
  Math.max(likeName(d, u.names.keys(), word, piecesOnly), d.words.proper.get(plain(word))?.has(u) ? AS_IT_BEGINS : 0);
/** By the whole beginning of its name, or by all of it that is its own. */
const AS_IT_BEGINS = 0.88;
/** How well a word names a unit or a desk it is not written so for: short for it, the beginning of its name, a piece, or a slip. */
function likeName(d: Directory, names: Iterable<string>, word: string, piecesOnly = false): number {
  const w = plain(word);
  let best = 0;
  for (const n of names) {
    const p = d.words.parts.get(n) ?? [];
    best = Math.max(best, begins(w, p) ? AS_IT_BEGINS : 0, holds(w, p) ? 0.7 : 0);
    if (piecesOnly) continue;
    best = Math.max(best, shortOf(w, p) * 0.95);
    // The other way round: the unit is written short and the word is its name in full.
    const own = d.words.parts.get(word) ?? [];
    if (w.length > plain(n).length && cut(n, own)) best = Math.max(best, shortOf(n, own) * 0.9);
    // Another number is another unit, and no slip.
    if (w.length >= 4 && figures(plain(n)) === figures(w) && withinEdits(plain(n), w, 1)) best = Math.max(best, 0.6);
  }
  return best;
}
/** The posts and grades a word is a part of or short for: "engineer" of a "Senior Sales Engineer", "CFO". */
function callings(d: Directory, w: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const [key, written] of d.words.callings) {
    const p = d.words.parts.get(written) ?? [];
    const score = Math.max(shortOf(w, p) * 0.95, holds(w, p) ? 0.8 : 0);
    if (score >= LEAST) out.set(key, score);
  }
  return out;
}
/** "품보팀장", "2공장장": a post behind a unit that is written short. */
function shortTitles(d: Directory, w: string): Array<{ unit: Unit; post: string; score: number }> {
  const out: Array<{ unit: Unit; post: string; score: number }> = [];
  for (const post of d.words.posts)
    for (let shared = 0; shared < post.length; shared++) {
      const behind = post.slice(shared);
      const unit = w.slice(0, -behind.length);
      if (!w.endsWith(behind) || unit.length < 2 || !unit.endsWith(post.slice(0, shared))) continue;
      const holds = d.words.held.get(post) ?? new Set<Unit>();
      for (const u of holds) {
        const score = likeUnit(d, u, unit);
        if (score >= PLAIN - 0.1) out.push({ unit: u, post, score });
      }
    }
  return out;
}
/** Whether somebody holds a post called so, anywhere. */
const inPosts = (c: Card, post: string) =>
  Math.max(0, ...c.stands.map((s) => (goesBy(s.place, post) ? of(s.when) : 0)));
const goesBy = (p: Place, post: string) => [p.post, p.bare].some((x) => x && plain(x) === post);
const rankOf = (c: Card, test: (rank: string) => boolean) =>
  Math.max(0, ...c.ranks.map((r) => (test(r.value) ? of(r.when) : 0)));

/** A word written together of several ("작업지원팀과장", "김대리"): the fewest pieces that are each written so somewhere, a family name before a rank among them. */
const pieces = (d: Directory, word: string): string[] | null => wordRead(d.read.pieces, word, () => piecesOf(d, word));
function piecesOf(d: Directory, word: string): string[] | null {
  const w = plain(word);
  const { words } = d;
  if (w.length < 3 || LATIN.test(w)) return null;
  const known = (s: string) =>
    words.ranks.has(s) ||
    words.posts.has(s) ||
    (s.length > 1 &&
      (words.units.has(s) ||
        words.names.has(s) ||
        words.titles.has(s) ||
        words.roles.has(s) ||
        words.traits.has(s) ||
        asks(d, s) ||
        shortUnit(d, s)));
  const best: Array<string[] | undefined> = [[]];
  for (let to = 1; to <= w.length; to++)
    for (let from = 0; from < to; from++) {
      const s = w.slice(from, to);
      // One syllable by itself is a family name only with a rank or a post right behind it.
      const family =
        s.length === 1 &&
        [...words.ranks, ...words.posts].some((r) => w.startsWith(r, to)) &&
        [...words.names.keys()].some((n) => n.startsWith(s));
      if (best[from] && (known(s) || family) && (!best[to] || best[to]!.length > best[from]!.length + 1))
        best[to] = [...best[from]!, s];
    }
  const got = best[w.length];
  return got && got.length > 1 && got.length <= 4 ? got : null;
}
/** Whether a word asks for what stands in a column: the column's name, or the end of it ("번호" of "전화번호"). */
const asks = (d: Directory, w: string) =>
  d.words.fields.has(w) || (w.length > 1 && [...d.words.fields].some((f) => f.endsWith(w)));
const shortUnit = (d: Directory, s: string, least = PLAIN) =>
  !!d.words.begun.get(plain(s)[0] ?? '')?.some((name) => shortOf(s, name) >= least);

// ───────────────────────── finding ─────────────────────────

export function find(d: Directory, query: string, limit = 50, inCharge: ReadonlySet<string> = NOBODY): Found {
  const heard = d.heard.get(query);
  if (!heard) return look(d, query, limit, inCharge);
  const key = [limit, ...inCharge, query].join('\n');
  const kept = answers.get(heard) ?? new Map<string, Found>();
  answers.set(heard, kept);
  return wordRead(kept, key, () => look(d, query, limit, inCharge));
}
/** What each question found, for as long as it is known how it was heard. */
const answers = new WeakMap<ReadonlyMap<string, Heard>, Map<string, Found>>();
function look(d: Directory, query: string, limit: number, inCharge: ReadonlySet<string>): Found {
  const found = readAs(d, query, limit, inCharge, true);
  if (found.whole || !found.joined) return found;
  // "자료 관리 과장": no head of a "관리과" looks after them, but there is a head of another who does.
  const apart = readAs(d, query, limit, inCharge, false);
  return apart.whole && apart.people.length ? apart : found;
}
function readAs(
  d: Directory,
  query: string,
  limit: number,
  inCharge: ReadonlySet<string>,
  join: boolean,
): Found & { joined: boolean } {
  // Two or three words can be one name: "Rachel Moreno", "정보보호협의회 간사".
  const heard = d.heard.get(query);
  // One syllable left of a longer word is no family name: "몇 명이야" asks for no 명.
  const stems = (w: string) => heard?.get(w)?.stems.filter((s) => s.length > 1) ?? [];
  const words = joinedUp(d, wordsOf(query), stems, join ? JOINED_MOST : 1);
  const tokens = words.flatMap((t) => (inOne(d, t) ? [t] : (pieces(d, t) ?? [t])));
  const asked: string[] = [];
  const asking: string[] = [];
  const rest: string[] = [];
  const groups: Meaning[][] = [];
  const met: string[] = [];
  const naming = tokens.some((t) => !heard?.get(t)?.asking);
  for (const t of tokens) {
    if (t.length === 1 && heard?.get(t)?.asking) {
      asking.push(t);
      continue;
    }
    // As it is typed; else without what is hung on it, where only then it means somebody ("백신은": what they look after).
    // "May" and "Will" in a sentence are nobody, unless they are written so somewhere.
    const least = heard?.get(t)?.asking && naming && joins(t) ? EXACT : LEAST;
    let best: { word: string; taken: Meaning[]; field: boolean; score: number } | undefined;
    for (const w of OWNER.test(t) ? [...stems(t), t] : [t, ...stems(t)]) {
      const all = meanings(d, w, { several: w !== t && !OWNER.test(t) }).filter((m) => m.score >= least);
      // A column's name asks for what stands in it.
      const field = asks(d, plain(w)) && !all.some((m) => m.score >= PLAIN);
      const live = field ? [] : all.filter((m) => d.cards.some((c) => m.test(c) > 0));
      const taken = live.length || field ? live : all.filter((m) => m.unit);
      const score = field ? PLAIN : Math.max(0, ...taken.map((m) => m.score));
      if (score > (best?.score ?? 0)) best = { word: w, taken, field, score };
      if (score >= PLAIN) break;
    }
    if (!best) (heard?.get(t)?.asking ? asking : rest).push(t);
    else if (best.field || inCharge.has(best.word)) asked.push(best.word);
    else {
      met.push(best.word);
      groups.push(best.taken);
    }
  }
  // Words that only ask are nothing to miss, unless there is nothing else.
  if (!groups.length) rest.push(...asking);
  const score = (c: Card, gs: Meaning[][]): number => {
    let n = 1;
    for (const g of gs) {
      const best = Math.max(...g.map((m) => m.test(c)));
      if (best <= 0) return 0;
      n *= best;
    }
    return n;
  };
  const ranked = (gs: Meaning[][]): Hit[] =>
    gs.length
      ? d.cards
          .map((card) => ({ card, score: score(card, gs) }))
          .filter((h) => h.score >= 0.05)
          .sort(
            (a, b) =>
              b.score - a.score ||
              standing(d, b.card) - standing(d, a.card) ||
              a.card.person.name.localeCompare(b.card.person.name),
          )
      : [];
  let people = ranked(groups);
  let whole = true;
  // "1공장" is written so for one unit; beside "구미" it is another's short name.
  if (!people.length && groups.length > 1) {
    // Somebody's name in full is no slip for another's.
    const wide = groups.map((g, i) =>
      g.some((m) => m.kind === 'name' && m.score === EXACT)
        ? g
        : meanings(d, met[i]!, { wide: true }).filter((m) => m.score >= LEAST),
    );
    people = ranked(wide);
    if (people.length) groups.splice(0, groups.length, ...wide);
  }
  if (!people.length && groups.length > 1) {
    // Nobody fits all of it: those who fit all but one word, whichever word that is. A rank is sooner wrong than a name.
    whole = false;
    const partly = new Map<Card, number>();
    groups.forEach((g, i) => {
      const less = isNamed(g) ? 0.25 : 0.5;
      for (const h of ranked(groups.filter((_, k) => k !== i)))
        partly.set(h.card, Math.max(partly.get(h.card) ?? 0, h.score * less));
    });
    people = [...partly].map(([card, s]) => ({ card, score: s })).sort((a, b) => b.score - a.score);
  }
  // Only units named: the one that lies in all the others, the best written first.
  const ofUnits = groups.flatMap((g, i) => {
    const units = g.filter((m) => m.unit);
    // What is somebody's grade or trait in full is no unit whose short name it might be; and "executives" are more than
    // those a phone book lists under that heading.
    const top = Math.max(...units.map((m) => m.score));
    const other = g.some((m) => m.kind === 'class' || (!m.unit && m.score === EXACT && top < EXACT));
    return units.length && !other ? [{ word: met[i]!, units }] : [];
  });
  const units = unitsNamed(ofUnits.map((g) => g.units));
  const best = groups.length && ofUnits.length === groups.length ? units : [];
  const top = Math.max(0, ...units.map((u) => u.score));
  const broad = groups.map((g) => {
    const top = Math.max(...g.map((m) => m.score));
    return g.every(
      (m) => m.score < top || m.kind === 'post' || ((m.kind === 'rank' || m.kind === 'trait') && top < EXACT),
    );
  });
  // "자료 관리" is what they look after, all of it, though there are units that begin with "관리".
  const looksAfter = (gs: Meaning[][]) => (h: Hit) =>
    gs.every((g) => g.some((m) => m.kind === 'about' && m.test(h.card) > 0));
  const narrow = groups.filter((_, i) => !broad[i]);
  const tasked =
    groups.some((g) => g.every((m) => m.kind === 'about')) || (!!narrow.length && people.some(looksAfter(narrow)));
  return {
    joined: words.some((w) => w.includes(' ')),
    people: people.slice(0, limit),
    units: best.sort((a, b) => b.score - a.score || size(d, b.unit) - size(d, a.unit)).slice(0, limit),
    desks: best.length
      ? d.cards.filter(
          (c) =>
            c.desk && [...c.person.names.keys()].some((n) => met.every((w) => holds(w, d.words.parts.get(n) ?? []))),
        )
      : [],
    rest,
    asked,
    whole,
    sure: groups.some(isNamed) && !(tasked && people.every(looksAfter(groups))),
    called:
      whole &&
      !!people.length &&
      ((groups.length === 1 && groups[0]!.some((m) => m.kind === 'post' && m.score >= PLAIN)) ||
        (people.every((h) => h.card.desk) && groups.every((g) => g.some((m) => m.kind === 'name')))),
    where: (c) => {
      const met = c.stands.map((s) => groups.filter((g) => g.some((m) => m.at?.(s.place))).length);
      const most = Math.max(0, ...met);
      return most ? c.stands[met.indexOf(most)] : undefined;
    },
    by: (c) =>
      groups.flatMap((g) => {
        const top = Math.max(...g.map((m) => m.test(c)));
        const met = top > 0 ? g.filter((m) => m.test(c) === top) : [];
        return met.some((m) => !m.by?.(c)) ? [] : (met[0]?.by?.(c) ?? []);
      }),
    within: units.length
      ? [{ word: ofUnits.map((g) => g.word).join(' '), units: units.filter((u) => u.score === top).map((u) => u.unit) }]
      : ofUnits.map((g) => ({ word: g.word, units: likeliest(g.units) })),
    named: met.filter((_, i) => groups[i]!.some((m) => PERSON.has(m.kind) && m.score >= PLAIN - 0.1)).join(' '),
    tasked,
    tasks: met.filter((_, i) => groups[i]!.every((m) => m.kind === 'about')),
    broad: groups.flatMap((g, i) =>
      broad[i] ? [{ word: met[i]!, n: d.cards.filter((c) => g.some((m) => m.test(c) > 0)).length }] : [],
    ),
  };
}
const LATIN = /^[a-z\d]+$/;
const NOBODY: ReadonlySet<string> = new Set();
/** Said of whatever comes next: "Mara's number". */
const OWNER = /['’]s$/i;
/** Words of a question that may be one name together. */
const JOINED_MOST = 4;
/** What a line of a phone book may be called by as well as a person. */
const LINES: ReadonlySet<Meaning['kind']> = new Set(['name', 'post', 'title']);
/** What somebody is, and not who. */
const CALLED: ReadonlySet<Meaning['kind']> = new Set(['rank', 'post', 'class']);
const PERSON: ReadonlySet<Meaning['kind']> = new Set(['name', 'title', 'phone', 'email', 'role']);
/** Of the units a word may mean, those it fits best. */
const likeliest = (of: Meaning[]): Unit[] => {
  const top = Math.max(...of.map((m) => m.score));
  return of.filter((m) => m.score === top).map((m) => m.unit!);
};
/**
 * The units that words name together: each that lies in one of every word's. The last word has the smallest unit
 * ("에어로 인사팀"), and more seldom an earlier one ("Logistics at Larkfield").
 */
function unitsNamed(words: Meaning[][]): Array<{ unit: Unit; score: number }> {
  const units = new Map<Unit, number>();
  for (const m of words.flat()) {
    const up = [...over(m.unit!)];
    const s = words.reduce((n, g) => n * Math.max(0, ...g.map((x) => (up.includes(x.unit!) ? x.score : 0))), 1);
    if (s >= LEAST) units.set(m.unit!, Math.max(units.get(m.unit!) ?? 0, s));
  }
  const last = words.at(-1) ?? [];
  const all = [...units].map(([unit, score]) => ({ unit, score }));
  const own = all.filter(({ unit }) => last.some((m) => m.unit === unit));
  return own.length ? own : all;
}
/** What names somebody or something; a rank, a trait or a line of work only narrows. */
const NAMES: ReadonlySet<Meaning['kind']> = new Set(['name', 'unit', 'title', 'phone', 'email', 'role']);
const isNamed = (g: readonly Meaning[]) => g.some((m) => NAMES.has(m.kind) && m.score >= PLAIN - 0.1);

const size = (d: Directory, u: Unit) => d.members.get(u)?.length ?? 0;
/** Heads before their people: the higher the unit somebody sits in directly, the more people under it. */
const standing = (d: Directory, c: Card) =>
  Math.max(0, ...c.stands.filter((s) => s.when === 'now' && s.place.unit).map((s) => size(d, s.place.unit!)));

/** Whether a word names one thing as it stands, if only for short, so that it is not taken apart. */
const inOne = (d: Directory, token: string): boolean =>
  sureOf(d, token) || shortTitles(d, plain(token)).length > 0 || shortUnit(d, plain(token), PLAIN - 0.1);
function sureOf(d: Directory, token: string): boolean {
  const w = plain(token);
  const { names, units, titles, ranks, posts, roles, traits, fields } = d.words;
  return (
    names.has(folded(token)) ||
    units.has(w) ||
    titles.has(w) ||
    ranks.has(w) ||
    posts.has(w) ||
    roles.has(w) ||
    traits.has(w) ||
    fields.has(w)
  );
}
/**
 * Words that together are one name in the directory, taken as one; the longest run first. The last of a name may have
 * something hung on it ("정보보호 심의위원회는"): it is taken off where that makes a name of it, and only there.
 */
function joinedUp(d: Directory, words: string[], stems: (word: string) => string[], most: number): string[] {
  const out: string[] = [];
  const { names, units, titles, roles, posts, ranks, traits, classes } = d.words;
  const one = (run: string[]) => {
    const w = plain(run.join(''));
    const n = figures(run.join(''));
    return (
      names.has(folded(run.join(''))) ||
      (run.length > 1 && d.resolved.names.meant(run.join(' ')).length > 0) ||
      units.has(w) ||
      titles.has(w) ||
      roles.has(w) ||
      posts.has(w) ||
      ranks.has(w) ||
      traits.has(w) ||
      classes.has(w) ||
      (n.length >= 7 && /^[\d\-.+()]+$/.test(run.join('')))
    );
  };
  // One in Latin letters stays as it is typed: "engineers" are more than whoever is called "engineer".
  const stands = (w: string) => LATIN.test(plain(w)) || inOne(d, w) || !!pieces(d, w);
  for (let i = 0; i < words.length; ) {
    let n = Math.min(most, words.length - i);
    let taken: string | undefined;
    for (; n > 1 && !taken; n--) {
      const run = words.slice(i, i + n);
      const last = run.pop()!;
      const end = [last, ...stems(last)].find((w) => one([...run, w]));
      if (end) taken = [...run, end].join(' ');
    }
    if (taken) n++;
    const word = words[i]!;
    out.push(taken ?? (stands(word) ? word : (stems(word).find(stands) ?? word)));
    i += n;
  }
  return out;
}
