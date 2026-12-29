/**
 * The rows of a list of people, by which column is what (people/read.ts asks a model that, once for a table).
 *
 * Lists are written for people to read: a cell holds a rank and a name, or a whole path of units; a merged heading says
 * whose list it is. Where a column holds several things, what comes round in it and what does not tells them apart. Pure.
 */
import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { realDate } from '../ingest/profile-check.ts';
import { daySaid } from '../records/check.ts';
import { goesByPlace, type WholeTable } from '../tables/whole.ts';
import { shortHash } from '../util/ids.ts';
import { rowCells } from '../util/table.ts';
import { HANGUL, normForHash } from '../util/text.ts';
import { type Due, isDay } from './due.ts';
import { namesIn } from './names.ts';
import {
  blankSeat,
  dayIn,
  hourSaid,
  isBlank,
  isNumber,
  nothing,
  type Phone,
  type Said,
  type Seat,
  type Trait,
  unmarked,
  unnumbered,
} from './said.ts';
import { joins } from './short.ts';

const TRAITS_MOST = 12;
const ABOUT_CHARS = 300;
const WHAT_CHARS = 200;
/** A company, a rank and a name in one cell, and a post. */
const TOGETHER_MOST = 4;

const KINDS = ['people', 'units', 'desks', 'dates', 'moves', 'shifts', 'none'] as const;
/** What a column can hold. A cell that holds several things has them all, in their order. */
const HOLDS = [
  'name',
  'first_name',
  'surname',
  'also',
  'unit',
  'post',
  'rank',
  'phone',
  'email',
  'room',
  'duties',
  'reports_to',
  'id',
  'as',
  'to_unit',
  'to_post',
  'what',
  'on',
  'until',
  'time',
  'who',
  'place',
  'shift',
  'private',
  'more',
  'rest',
] as const;
export type Holds = (typeof HOLDS)[number];
const word = z.string().nullish().catch(null);
const list = z
  .union([
    z.array(z.string().nullable()).transform((v) => v.filter((x): x is string => !!x)),
    z.string().transform((s) => [s]),
  ])
  .nullish()
  .catch([])
  .transform((v) => v ?? []);
/** What a model says of a table. */
export const Columns = z.object({
  rows: z.enum(KINDS).catch('none'),
  columns: z
    .array(
      z.object({
        column: z.string(),
        is: list.transform((v) =>
          v
            .flatMap((x) => x.split(/[^a-z_]+/))
            .filter((x): x is Holds => HOLDS.includes(x as Holds))
            .slice(0, TOGETHER_MOST),
        ),
      }),
    )
    .catch([]),
  org: list,
  group: word,
  nested: z
    .boolean()
    .nullish()
    .catch(false)
    .transform((v) => !!v),
  empty: list,
  dial: list,
  day: word,
  year: z.coerce.number().int().min(1900).max(2200).nullish().catch(null),
  duty: word,
  as_of: word,
});
export type Columns = z.infer<typeof Columns>;

/** What a kind of row has no use for, and what is meant by it there: in a rota whoever is named has the duty. */
const MEANT: Record<Exclude<Columns['rows'], 'none'>, Partial<Record<Holds, Holds>>> = {
  people: { what: 'duties', who: 'more', shift: 'more', on: 'more', until: 'more', time: 'more', place: 'room' },
  units: { what: 'duties', who: 'name', shift: 'more', on: 'more', until: 'more', time: 'more', place: 'room' },
  desks: { name: 'post', what: 'post', who: 'more', shift: 'more', on: 'more', until: 'more', place: 'room' },
  dates: { unit: 'who', name: 'who', shift: 'who', post: 'who', duties: 'what', room: 'place' },
  moves: {},
  shifts: { name: 'shift', who: 'shift' },
};
/**
 * An answer put in the terms of its kind of row, and in the order of the table. Where two columns are said to hold the
 * name, the first is the person's, for a row is of one, and the other somebody's beside them; and of two places the
 * second is where they go, or what they hold besides.
 */
export function settled(said: Columns, t: Table): Columns {
  if (said.rows === 'none') return said;
  const told = new Map(said.columns.map((c) => [normForHash(c.column), c.is]));
  const holds = <C extends { is: Holds[] }>(h: Holds, of: readonly C[]) => of.filter((c) => c.is.includes(h));
  // A column nobody filled in holds nothing, whatever stands over it.
  const values = t.columns.map((_, k) => t.rows.map((_, r) => t.written(r, k).trim()).filter(Boolean));
  const raw = t.columns.map(({ name }, k) => ({
    column: name,
    is: values[k]!.length || !t.rows.length ? (told.get(normForHash(name)) ?? []) : [],
  }));
  // A list of desks has no names beside its posts: it is one of people.
  const rows = said.rows === 'desks' && holds('name', raw).length && holds('post', raw).length ? 'people' : said.rows;
  const meant = MEANT[rows];
  const columns = raw.map((c) => {
    const all = [...new Set(c.is.map((h) => meant[h] ?? h))];
    return { ...c, is: rows === 'shifts' && all.includes('shift') ? (['shift'] as Holds[]) : all };
  });
  const turn = (from: Holds, to: Holds, of = columns) => {
    for (const c of of) c.is = c.is.map((h) => (h === from ? to : h));
  };
  // "Weir, Kofi" in one column is a whole name.
  const [given, family] = [holds('first_name', columns), holds('surname', columns)];
  if (family.length + given.length === 1 || (family.length === 1 && given[0] === family[0])) {
    turn('surname', 'name');
    turn('first_name', 'name');
    for (const c of columns) c.is = [...new Set(c.is)];
  }
  // A last day alone is the day, and of two days the second is the last; a desk goes by what it is for where nothing else names it.
  if (rows === 'dates' && !holds('on', columns).length) turn('until', 'on');
  if (rows === 'dates' && !holds('until', columns).length)
    turn('on', 'until', columns.filter((c) => c.is.includes('on')).slice(1));
  if (rows === 'desks' && !holds('post', columns).length) turn('duties', 'post');
  if (rows === 'desks' && !holds('post', columns).length) {
    const other = columns.find(
      (c, k) =>
        (!c.is.length || c.is.includes('more') || c.is.includes('rest')) && values[k]!.some((v) => WORD.test(v)),
    );
    if (other) other.is = ['post'];
  }
  if (rows === 'people') for (const c of holds('name', columns).slice(1)) c.is = ['more'];
  // A post in one word has no unit beside it, and where another column has the units none is looked for in it.
  if (columns.some((c) => c.is.includes('unit') && !c.is.includes('post')))
    columns.forEach((c, k) => {
      if (c.is.includes('unit') && c.is.includes('post') && !values[k]!.some(severalWords))
        c.is = c.is.filter((h) => h !== 'unit');
    });
  const placed = columns.filter((c) => c.is.includes('unit') || c.is.includes('post'));
  if (
    (rows === 'people' || rows === 'moves') &&
    !holds('to_unit', columns).length &&
    !holds('to_post', columns).length
  ) {
    const posts = holds('post', columns);
    const onlyUnits = rows === 'moves' && !posts.length && placed.length === 2;
    const second = placed.slice(onlyUnits ? 1 : posts.length > 1 ? placed.indexOf(posts[0]!) + 1 : placed.length);
    if (holds('unit', second).length) {
      turn('unit', 'to_unit', second);
      turn('post', 'to_post', second);
    }
  }
  return { ...said, rows, columns };
}

const WORD = /\p{L}{2}/u;
/** Whether a cell has more than one word, whatever stands in brackets: "영업본부 팀장", and not "부장(팀장)". */
const severalWords = (cell: string): boolean =>
  /[^\s,/·|>][\s,/·|>]+[^\s,/·|>]/.test(cell.replace(/[(（].*?[)）]/g, ' ').trim());

const holdsOf = (is: Columns, column: string): string =>
  is.columns.find((c) => normForHash(c.column) === normForHash(column))?.is.join('+') ?? '';
const sameHeld = (a: Columns, b: Columns, columns: readonly string[]) =>
  a.rows === b.rows &&
  (a.rows === 'none' ||
    (columns.every((c) => holdsOf(a, c) === holdsOf(b, c)) &&
      a.org.map(normForHash).join() === b.org.map(normForHash).join() &&
      normForHash(a.group ?? '') === normForHash(b.group ?? '')));
/** Whether two answers say the same of every column of a table, and whose it is. */
export const agree = (a: Columns, b: Columns, t: Pick<Table, 'columns'>): boolean =>
  sameHeld(
    a,
    b,
    t.columns.map((c) => c.name),
  );
/** Of several answers what most of them say, column by column; of as many each, the earlier one's. */
export function agreed(answers: readonly Columns[], t: Pick<Table, 'columns'>): Columns {
  const most = <T>(of: readonly Columns[], get: (a: Columns) => T): T => {
    const n = new Map<string, { v: T; n: number }>();
    for (const a of of) {
      const v = get(a);
      const had = n.get(JSON.stringify(v));
      if (had) had.n++;
      else n.set(JSON.stringify(v), { v, n: 1 });
    }
    return [...n.values()].reduce((x, y) => (y.n > x.n ? y : x)).v;
  };
  const rows = most(answers, (a) => a.rows);
  const those = answers.filter((a) => a.rows === rows);
  const get = <K extends keyof Columns>(k: K) => most(those, (a) => a[k]);
  // What stands somewhere over the table is overlooked more often than it is made up: of those who saw it.
  const seen = <K extends 'dial' | 'day' | 'year' | 'duty' | 'as_of'>(k: K) => {
    const all = those.filter((a) => (Array.isArray(a[k]) ? a[k].length : a[k]));
    return most(all.length ? all : those, (a) => a[k]);
  };
  return {
    rows,
    columns: t.columns.map(({ name }) => ({
      column: name,
      is: most(those, (a) => holdsOf(a, name) || 'rest').split('+') as Holds[],
    })),
    org: get('org'),
    group: get('group'),
    nested: get('nested'),
    empty: get('empty'),
    dial: seen('dial'),
    day: seen('day'),
    year: seen('year'),
    duty: seen('duty'),
    as_of: seen('as_of'),
  };
}

export type Table = Pick<WholeTable, 'columns' | 'rows' | 'written'>;

/** What a cell holds, a thing at a time (cells.ts): its units the largest first; `from` is a branch of people and no place of work. */
export interface Apart {
  unit: string[];
  from: string | null;
  post: string | null;
  rank: string | null;
  name: string | null;
}
/** By the column and the cell as it is read (`cellOf`). */
export type CellsApart = ReadonlyMap<string, ReadonlyMap<string, Apart>>;

/** From when until when somebody was in a place, as far as a list says, and whether they left it. */
export interface Time {
  from: string | null;
  until: string | null;
  past: boolean;
}
/** Who on a list is there no longer (former.ts). */
export interface Former {
  /** Whether those on the list are where it has them. */
  now: boolean;
  /** The columns, by their place, of what somebody was before and is no longer. */
  was: ReadonlySet<number>;
  /** Of each row. */
  times: readonly Time[];
  /** The post all of them hold or held, where the heading has it and no column does. */
  office?: string | null;
}

/** A cell without what is not of it: marks that point to notes, and dashes for nothing. */
export function cellOf(t: Table, r: number, k: number): string | null {
  const s = unmarked(t.written(r, k));
  return s && !/^[-–—.·/\s]+$/.test(s) ? s : null;
}
/** What each column of a table holds, by its place. */
export const heldIn = (t: Table, is: Columns): Array<Set<Holds>> =>
  t.columns.map((c) => new Set(is.columns.find((x) => normForHash(x.column) === normForHash(c.name))?.is));

export function rowsSaid(
  t: Table,
  is: Columns,
  passages: ReadonlyArray<{ segment_id: string; text: string }>,
  title = '',
  apart: CellsApart = new Map(),
  former?: Former,
): Said {
  const out = nothing();
  if (is.rows === 'none' || !passages.length) return out;
  const on = daySaid(is.as_of ?? null, [title, ...passages.map((p) => p.text)].join('\n'));
  if (on) out.as_of.push(on);
  const held = heldIn(t, is);
  const all = (...what: Holds[]) => held.flatMap((h, k) => (what.some((w) => h.has(w)) ? [k] : []));
  const one = (what: Holds) => held.findIndex((h) => h.has(what));
  const hidden = new Set(all('private'));
  const col = {
    post: one('post'),
    rank: one('rank'),
    as: one('as'),
    email: one('email'),
    room: one('room'),
    duties: one('duties'),
    reports: one('reports_to'),
    id: one('id'),
    also: one('also'),
    what: one('what'),
    on: one('on') >= 0 || (is.rows !== 'moves' && is.rows !== 'shifts') ? one('on') : onlyDate(t),
    until: one('until'),
    time: one('time'),
    who: one('who'),
    place: one('place'),
    toPost: one('to_post'),
  };
  // Beside a column that says where they work, what stands before their names is not one more unit inside it.
  const inCells = (k: number) => [...(apart.get(t.columns[k]!.name)?.values() ?? [])].some((a) => a.unit.length);
  const placing = t.columns.flatMap((_, k) =>
    held[k]!.has('unit') || (held[k]!.has('post') && inCells(k)) ? [k] : [],
  );
  const beside = placing.filter((k) => !held[k]!.has('name'));
  const units = bySize(t, beside.length ? beside : placing);
  const toUnits = all('to_unit');
  const [first, last] = [all('name', 'first_name'), all('surname')];
  // A column full of telephone numbers is one, whatever it was taken for.
  const phones = [
    ...new Set([...all('phone'), ...t.columns.flatMap((_, k) => (!hidden.has(k) && dials(t, k) ? [k] : []))]),
  ].sort((a, b) => a - b);
  const more = all('more').filter((k) => !phones.includes(k));
  const empty = new Set(is.empty.map(normForHash));
  const at = standsIn(t, passages);

  // A list with no place but one they had before, and one where the second place beside their own is that.
  const gone = held.some((h, k) => former?.was.has(k) && (h.has('unit') || h.has('post')) && former.now);
  const had = held.some((h, k) => former?.was.has(k) && (h.has('to_unit') || h.has('to_post')));

  const cell = (r: number, k: number): string | null => (k < 0 ? null : cellOf(t, r, k));
  const day = (r: number, k: number): string | null => (k < 0 ? null : (daysOf(k)[r] ?? null));
  const days = new Map<number, Array<string | null>>();
  /** A column of days. One that goes from December to January goes on into the next year, though the year is told but once. */
  const daysOf = (k: number): Array<string | null> => {
    const had = days.get(k);
    if (had) return had;
    let before: string | null = null;
    const dayOf = monthsAndDays(cells(k), HANGUL.test([title, ...t.columns.map((c) => c.name)].join(' ')));
    const made = t.rows.map((row, r) => {
      const v = row[k];
      if (typeof v === 'string' && isDay(v)) return v;
      const said = cell(r, k);
      let on = said && is.year ? dayOf(said, is.year) : null;
      if (on && before && Date.parse(before) - Date.parse(on) > HALF_YEAR_MS) on = dayOf(said!, is.year! + 1);
      before = on ?? before;
      return on;
    });
    days.set(k, made);
    return made;
  };
  const text = [title, ...passages.map((p) => p.text)].join('\n');
  const oneDay = dayIn(is.day, text, text) ?? null;
  const whole = is.dial.filter((d) => normForHash(text).includes(normForHash(d)));

  const cells = (k: number) => t.rows.map((_, r) => cell(r, k));
  const parted = new Map<number, { parts: Holds[]; cells: Halves[] }>();
  held.forEach((h, k) => {
    if (h.size === 2) parted.set(k, inHalves(cells(k), [...h]));
    // More than two that nobody took apart: the name, and the rest as one.
    else if (h.size > 2 && h.has('name')) parted.set(k, inHalves(cells(k), [h.has('rank') ? 'rank' : 'post', 'name']));
  });
  const told = (r: number, k: number): Apart | undefined => apart.get(t.columns[k]?.name ?? '')?.get(cell(r, k) ?? '');
  // "과장(파트장)" in a column of posts beside plain "과장": a rank, and in brackets the post.
  const sole = col.rank === col.post || col.rank < 0 ? col.post : col.post < 0 ? col.rank : -1;
  if (sole >= 0 && !parted.has(sole) && bracketed(cells(sole)))
    parted.set(sole, { parts: ['rank', 'post'], cells: halves(cells(sole), false, true) });
  /** What a row has for a thing: its cell, or the part of it where one cell holds several. */
  const value = (r: number, k: number, as: Holds): string | null => {
    const own = told(r, k);
    if (own) return as === 'name' || as === 'rank' ? own[as] : as === 'post' || as === 'to_post' ? own.post : null;
    const two = k < 0 ? [...parted.values()].find((p) => p.parts.includes(as)) : parted.get(k);
    const half = two ? two.parts.indexOf(as) : -1;
    return half >= 0 ? two!.cells[r]![half as 0 | 1] : cell(r, k);
  };
  /** Whom a row names: everybody in the cell; of a name in several columns, its words together as it is said. */
  const namesOf = (r: number): string[] => {
    const [own, family] = [first.flatMap((k) => value(r, k, 'name') ?? []), last.flatMap((k) => cell(r, k) ?? [])];
    if (!family.length) return own.flatMap(namesIn);
    return [
      own.concat(family).every((p) => HANGUL.test(p)) ? [...family, ...own].join('') : [...own, ...family].join(' '),
    ];
  };
  const paths = (cols: number[], as: Holds) => {
    const each = cols.map((k) => {
      const written = pathsOf(
        t.rows.map((_, r) => (held[k]!.has(as) ? value(r, k, as) : null)),
        is.nested,
      );
      return written.map((path, r) => told(r, k)?.unit ?? path);
    });
    return (r: number): string[] => each.flatMap((c) => c[r]!);
  };
  const [own, next] = [paths(units, 'unit'), paths(toUnits, 'to_unit')];
  // A name the rows themselves have among their units is not what all of them lie in.
  const inRows = new Set(t.rows.flatMap((_, r) => own(r).map(normForHash)));
  const firsts = new Set(t.rows.flatMap((_, r) => own(r).slice(0, 1).map(normForHash)));
  /** "본사 및 지방 사무소" over rows that begin with "본사": a heading that puts several together. */
  const several = (o: string) =>
    o.split(' ').some((w, i, all) => i > 0 && joins(w) && firsts.has(normForHash(all.slice(0, i).join(' '))));
  const whose = (is.rows === 'moves' ? [] : is.org)
    .map((o) => unnumbered(unmarked(o)))
    .filter((o) => o && !inRows.has(normForHash(o)) && !several(o));
  // Nor are several that the rows begin with in turn ("가온상사 총무팀", "가온물류 운영팀"): each says its own.
  const begins = (path: string[], o: string) => normForHash(path[0] ?? '').startsWith(normForHash(o));
  const named = whose.filter((o) => t.rows.some((_, r) => begins(own(r), o)));
  const inFull = (path: string[]) =>
    [...whose.filter((o) => !named.includes(o) || (named.length === 1 && !begins(path, o))), ...path].filter(
      (u, i, a) => normForHash(u) !== normForHash(a[i - 1] ?? ''),
    );
  const phonesOf = (r: number): Phone[] =>
    phones.flatMap((k) => {
      const number = cell(r, k);
      if (!number || !isNumber(number)) return [];
      const full = whole.flatMap((d) => dialled(d, number) ?? []);
      const { name } = t.columns[k]!;
      return [{ name: goesByPlace(name) ? null : name, number, ...(full.length ? { full } : {}) }];
    });

  /** Whoever the line above is of. */
  let above: { name: string | null; row: number } | undefined;
  t.rows.forEach((_, r) => {
    const segment_id = at(r);
    if (is.rows === 'dates') {
      const [title, first, until] = [cell(r, col.what), day(r, col.on), day(r, col.until)];
      if (!title || (!cell(r, col.on) && !cell(r, col.who))) return;
      const last = first && until && until < first ? (yearOn(until) ?? until) : until;
      const hour = cell(r, col.time);
      const time = hour && hourSaid(/\d{1,2}:\d{2}/.exec(hour)?.[0], hour);
      const due: Due[] = last && first && last > first ? [{ from: first, on: last }] : first ? [{ on: first }] : [];
      const when = [cell(r, col.on), cell(r, col.until)].filter(Boolean).join(' ~ ') || null;
      // An hour in words ("오후 2시") is made out with its day (when.ts).
      const inWords = !!hour && !time && first && !last;
      out.duties.push({
        ...duty(segment_id, title, cell(r, col.who), inWords ? `${first} ${hour}` : when, inWords ? [] : due),
        head: t.columns[col.until < 0 ? col.on : col.until]?.name,
        time,
        place: cell(r, col.place),
      });
      return;
    }
    if (is.rows === 'shifts') {
      const on = day(r, col.on);
      for (const k of all('shift')) {
        const all = cell(r, col.on) ? namesIn(cell(r, k) ?? '') : [];
        for (const who of all.filter(Boolean))
          out.duties.push({
            ...duty(segment_id, turnOf(t.columns[k]!.name, is.duty), who, cell(r, col.on), on ? [{ on }] : []),
            turn: true,
          });
      }
      return;
    }
    const [called, ...others] = is.rows === 'desks' ? [] : namesOf(r);
    const vacant = !called || empty.has(normForHash(called)) || isBlank(called);
    const path = own(r);
    // "Night desk" among the names is what the number is listed under.
    const thing = called ? null : first.map((k) => told(r, k)?.post).find(Boolean);
    const post =
      thing ??
      value(r, col.post, 'post')?.replace(BESIDE, '') ??
      (is.rows === 'desks' ? (first.map((k) => cell(r, k)).find(Boolean) ?? null) : (called && former?.office) || null);
    const [email, room] = [cell(r, col.email), cell(r, col.room)];
    const contact = { phones: phonesOf(r), ...(email ? { email } : {}), ...(room ? { room } : {}) };
    // Nobody named: a place that is vacant, or a desk or a unit with a number of its own.
    const reached = contact.phones.length > 0 || !!email;
    if (vacant && !(is.rows === 'units' ? path.length : post || (path.length && reached))) return;
    const { from, until, past } = former?.times[r] ?? NO_TIME;
    const left = past || gone;
    // Nobody was there, and nobody is.
    if (vacant && left) return;
    const time = {
      from,
      until,
      state: left ? ('past' as const) : ('now' as const),
      listed: !left && former?.now !== false,
    };
    const traits: Trait[] = [
      ...first.flatMap((k) => {
        const own = told(r, k);
        const branch = own && [own.from, ...(units.includes(k) ? [] : own.unit)].filter(Boolean).join(' ');
        return branch ? [{ name: prompts.people.cells.from, value: branch }] : [];
      }),
      ...more.flatMap((k) => {
        const value = besideName(cell(r, k), called);
        const { name } = t.columns[k]!;
        return value ? [{ name: goesByPlace(name) ? prompts.people.cells.note : name, value }] : [];
      }),
    ];
    const id = cell(r, col.id);
    // "겸 안전보건실장" under somebody's own line is a second post of theirs, and not another of that name.
    const same = !!called && above?.name === called && BESIDE.test(cell(r, col.post) ?? '');
    above = { name: called ?? null, row: same ? above!.row : r };
    const seat: Seat = {
      ...blankSeat(segment_id),
      person: vacant ? null : called,
      units: inFull(path),
      post,
      rank: value(r, col.rank, 'rank'),
      contact,
      about: cell(r, col.duties)?.slice(0, ABOUT_CHARS) ?? null,
      traits: traits.slice(0, TRAITS_MOST),
      also:
        cell(r, col.also)
          ?.split(/\s*[,/]\s*/)
          .filter(Boolean) ?? [],
      key: id ? shortHash(normForHash(id)) : null,
      reports_to: cell(r, col.reports),
      row: above.row,
      // The term of a member is that of their seat in the body, and not of their place at work.
      ...(is.group ? { listed: true } : time),
    };
    const [there, then] = [next(r), value(r, col.toPost, 'to_post')];
    if (is.rows === 'moves') {
      const on = day(r, col.on) ?? oneDay;
      out.seats.push({ ...seat, listed: false, until: on });
      if (there.length || then) out.seats.push({ ...seat, listed: false, units: there, post: then, from: on });
      return;
    }
    out.seats.push(seat);
    // Two who share a line of the list are two people: neither the row's number nor its other names are theirs alone.
    for (const person of others) out.seats.push({ ...seat, person, also: [], key: null, row: null });
    // A second place beside the first: one held in another unit, or a seat in a body of people of many.
    if (there.length || then)
      out.seats.push({
        ...seat,
        units: there,
        post: then,
        about: null,
        ...(had ? { ...BEFORE, contact: { phones: [] } } : {}),
      });
    if (is.group) out.seats.push({ ...seat, ...time, units: [is.group], post: cell(r, col.as), about: null });
  });
  if (is.rows === 'people' || is.rows === 'units' || is.rows === 'desks') out.units = liesIn(out.seats);
  return out;
}

const NO_TIME: Time = { from: null, until: null, past: false };
const BEFORE = { state: 'past' as const, from: null, until: null, listed: false };

/** What somebody is on duty for: the column, and what the rota is of where the column does not say so ("On-call: Primary"). */
const turnOf = (column: string, duty: string | null | undefined): string =>
  !duty || normForHash(column).includes(normForHash(duty)) ? column : `${duty}: ${column}`;

const duty = (segment_id: string, what: string, who: string | null, when: string | null, due: Due[]) => ({
  segment_id,
  who,
  what: what.slice(0, WHAT_CHARS),
  when,
  due,
  deadline: false,
  time: null,
  place: null,
  to: null,
  form: null,
});

/**
 * Columns of units, the largest first, whichever way round the table has them. A team lies in one division, and divisions
 * hold several: a column is moved before another only where that shows, with every unit of the other in one of this one's
 * and more than one of this one's holding several. Else the table's own order stands: that every division has a "Finance"
 * makes it no larger than they are.
 */
function bySize(t: Table, cols: number[]): number[] {
  const larger = (a: number, b: number): boolean => {
    const over = new Map<string, string>();
    const holds = new Map<string, Set<string>>();
    for (let r = 0; r < t.rows.length; r++) {
      const [x, y] = [t.written(r, a).trim(), t.written(r, b).trim()];
      if (!x || !y) continue;
      if ((over.get(y) ?? x) !== x) return false;
      over.set(y, x);
      holds.set(x, (holds.get(x) ?? new Set()).add(y));
    }
    return [...holds.values()].filter((s) => s.size > 1).length > 1;
  };
  const out: number[] = [];
  for (const k of cols) {
    const at = out.findIndex((x) => larger(k, x));
    out.splice(at < 0 ? out.length : at, 0, k);
  }
  return out;
}

/** The one column of days a table has, where the model named none. */
function onlyDate(t: Table): number {
  const dates = t.columns.flatMap((c, k) => (c.type === 'date' ? [k] : []));
  return dates.length === 1 ? dates[0]! : -1;
}

/** Whole numbers as they are dialled: a zero or a plus before nine figures and more. */
const DIALLED = /^\s*(?:\+|\(?0)[\d\s().-]{7,}\d\s*$/;
const MOSTLY = 0.8;
function dials(t: Table, k: number): boolean {
  const full = t.rows.map((_, r) => t.written(r, k).trim()).filter(Boolean);
  return (
    full.length > 0 &&
    full.filter((v) => DIALLED.test(v) && v.replace(/\D/g, '').length >= 9).length >= full.length * MOSTLY
  );
}

/** The passage each row stands in. */
function standsIn(t: Table, passages: ReadonlyArray<{ segment_id: string; text: string }>): (r: number) => string {
  const rows = new Map(
    passages.flatMap((p) =>
      p.text
        .split('\n')
        .filter((l) => l.trim().startsWith('|'))
        .map((l) => [normForHash(rowCells(l).join('')), p.segment_id] as const),
    ),
  );
  return (r) => rows.get(normForHash(t.columns.map((_, k) => t.written(r, k)).join(''))) ?? passages[0]!.segment_id;
}

/** The columns of units, one inside the other, say how the units lie. */
function liesIn(seats: readonly Seat[]): Said['units'] {
  const out = new Map<string, Said['units'][number]>();
  for (const s of seats)
    s.units.forEach((name, i) => {
      const under = s.units[i - 1];
      const k = `${normForHash(name)}|${normForHash(under ?? '')}`;
      if (under && !out.has(k)) out.set(k, { segment_id: s.segment_id, name, under, short: [], was: [] });
    });
  return [...out.values()];
}

type Halves = [string | null, string | null];
const BRACKETS = /^(.+?)\s*[(（[]\s*(.+?)\s*[)）\]]$/;
const MARKED = /^(.+?)\s*[,，/·|]\s*(.+)$/;
/**
 * A column of cells that hold two things each, apart. Which of a name and what stands with it comes first is seen in the
 * column rather than believed: names are many and what is beside them comes round ("박하늘 대리", "이바다 대리"). A unit and a post
 * in one ("영업본부 영업1팀장") are apart only where a mark parts them; else all of it is the unit's, whose end says the post
 * once every unit is known (units.ts).
 */
function inHalves(cells: ReadonlyArray<string | null>, parts: Holds[]): { parts: Holds[]; cells: Halves[] } {
  const place = parts.findIndex((p) => p === 'unit' || p === 'to_unit');
  if (place >= 0) {
    const apart = cells.map((c): Halves => {
      const m = c ? (BRACKETS.exec(c) ?? MARKED.exec(c)) : null;
      if (m) return [m[1]!, m[2]!];
      return place === 0 ? [c, null] : [null, c];
    });
    return { parts, cells: apart };
  }
  const name = parts.indexOf('name');
  if (name < 0) return { parts, cells: halves(cells, false) };
  const other = parts[1 - name]!;
  const [first, last] = [halves(cells, true), halves(cells, false)];
  const kinds = (of: Halves[], i: 0 | 1) => new Set(of.map((h) => h[i])).size;
  const [behind, before] = [kinds(first, 1), kinds(last, 0)];
  const ahead = behind === before ? name === 0 : behind < before;
  const [seen, at] = ahead ? [first, 1 as const] : [last, 0 as const];
  // A cell of one word is a name, unless it is what stands beside the others' names.
  const beside = new Set(seen.flatMap((h) => (h[1] === null ? [] : [h[at]])));
  return {
    parts: ['name', other],
    cells: seen.map((h, r): Halves => {
      if (h[1] === null) return beside.has(cells[r]!) ? [null, cells[r]!] : [cells[r] ?? null, null];
      return ahead ? h : [h[1], h[0]];
    }),
  };
}
/** Whether a column writes two things as "A(B)", and A alone where there is no B. */
const bracketed = (cells: ReadonlyArray<string | null>): boolean => {
  const all = new Set(cells);
  const before = cells.flatMap((c) => (c && BRACKETS.exec(c)?.[1]) || []);
  return before.filter((b) => all.has(b)).length > 1;
};
/**
 * Cells that hold two things, a name and a rank or a rank and a post, taken apart: at a bracket or a mark where there is
 * one; else between the words, there where what is not the name comes round most in the column.
 */
export function halves(cells: ReadonlyArray<string | null>, nameFirst: boolean, bracketsOnly = false): Halves[] {
  const ways = cells.map((c): Array<[string, string]> => {
    if (!c) return [];
    const marked = BRACKETS.exec(c) ?? (bracketsOnly ? null : MARKED.exec(c));
    if (marked) return [[marked[1]!, marked[2]!]];
    if (bracketsOnly) return [];
    const words = c.split(/\s+/);
    return words.slice(1).map((_, i) => [words.slice(0, i + 1).join(' '), words.slice(i + 1).join(' ')]);
  });
  const other = nameFirst ? 1 : 0;
  const seen = new Map<string, number>();
  for (const w of ways) for (const h of new Set(w.map((x) => x[other]))) seen.set(h, (seen.get(h) ?? 0) + 1);
  return ways.map((w, r) => {
    if (!w.length) return [cells[r] ?? null, null];
    return w.reduce((best, x) => (seen.get(x[other])! > seen.get(best[other])! ? x : best));
  });
}

const HALF_YEAR_MS = 180 * 86_400_000;
/** The same day a year on. */
const yearOn = (day: string): string | null => {
  const next = `${Number(day.slice(0, 4)) + 1}${day.slice(4)}`;
  return isDay(next) ? next : null;
};
const TWO_FIGURES = /^(\d{1,2})\s*([./-]|월|月)\s*(\d{1,2})\s*(?:\.|일|日)?$/;
const twoFigures = (said: string | null) => TWO_FIGURES.exec(said?.replace(/\s*[(（]\D*[)）]$/, '') ?? '');
/**
 * The days of a column of which the year is told once for the table: "1. 5.", "1/5", "1월 5일". Which figure is the month is
 * told by its word, by a figure past twelve anywhere in the column, or by the language of the list where that has one
 * order for all, as Korean has (`monthFirst`);
 * where nothing tells, and for days in words ("4 Jan to 10 Jan"), they are left to be read (when.ts).
 */
function monthsAndDays(
  cells: ReadonlyArray<string | null>,
  monthFirst: boolean,
): (said: string, year: number) => string | null {
  const found = cells.map(twoFigures).filter((m) => !!m);
  const past = (i: 1 | 3) => found.some((m) => Number(m[i]) > 12);
  const inWords = found.some((m) => /[월月]/.test(m[2]!));
  const [first, second] = [past(1), past(3)];
  const at = inWords || (second && !first) ? 1 : first && !second ? 3 : !first && monthFirst ? 1 : null;
  return (said, year) => {
    const m = twoFigures(said);
    if (!m || !at) return null;
    const day = `${year}-${m[at]!.padStart(2, '0')}-${m[4 - at]!.padStart(2, '0')}`;
    return realDate(day) ? day : null;
  };
}
/** The whole number of an extension: "02-555-XXXX" and 1234. */
function dialled(form: string, extension: string): string | null {
  const m = /^(.*?\d.*?)([xX×○*#●]+)$/.exec(form.trim());
  return m && /^\d+$/.test(extension) && m[2]!.length === extension.length ? `${m[1]}${extension}` : null;
}

/** What a cell has beside the name it is read for: "박서준 (3기)" says "3기" of 박서준. */
function besideName(cell: string | null, called: string | null | undefined): string | null {
  if (!cell || !called || !cell.includes(called)) return cell;
  const rest = cell.replace(called, ' ').replace(/\s+/g, ' ').trim();
  return (/^[(（]([^()（）]*)[)）]$/.exec(rest)?.[1] ?? rest).trim() || null;
}

/** A post held beside another begins with this in a list that has a row for each. */
const BESIDE = /^(?:겸|concurrently)\s+/i;
/**
 * Units written as one path in a cell ("영업본부 영업1팀", "Sales > North"), as units. A mark between them says so. Words
 * alone say it where the model saw paths in the column, and there where one path ends and another goes on, or where two part.
 */
export function pathsOf(cells: ReadonlyArray<string | null>, nested: boolean): string[][] {
  const marked = cells.map((c) => (c ? c.split(/\s*[>›→]\s*/).filter(Boolean) : []));
  if (!nested) return marked;
  const words = cells.map((c) => (c ? c.split(/\s*[>›→/]\s*|\s+/).filter(Boolean) : []));
  const ends = new Set(words.map((w) => w.join(' ')));
  const goes = new Map<string, Set<string>>();
  for (const w of words)
    for (let n = 1; n < w.length; n++) {
      const k = w.slice(0, n).join(' ');
      goes.set(k, (goes.get(k) ?? new Set()).add(w[n]!));
    }
  return words.map((w) => {
    const out: string[] = [];
    let from = 0;
    for (let n = 1; n <= w.length; n++) {
      const k = w.slice(0, n).join(' ');
      if (n === w.length || ends.has(k) || goes.get(k)!.size > 1 || HANGUL.test(w[n - 1]!)) {
        out.push(w.slice(from, n).join(' '));
        from = n;
      }
    }
    return out;
  });
}
