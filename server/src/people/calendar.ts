/**
 * What falls on which day (people/): the meetings, deadlines and turns a reader's sources tell of, laid out over a
 * stretch of time. Worked out from the same rows as the directory, so whoever an entry names is somebody in it, and a
 * unit's calendar is that of everybody and every body of people in it. Pure but for the directory it is given.
 */
import { comesRound, type Falls, falls, firstOn, type Often, oftenOf, plusDays, SPANS, weekly } from './due.ts';
import { find } from './find.ts';
import type { Row } from './resolve.ts';
import { plain, wordsOf } from './short.ts';
import type { Known } from './store.ts';
import { over, type Unit, under } from './units.ts';
import { type DutyView, dutyView, pathOf, type SourceAt, unitsOfDuty } from './view.ts';

/** Units told apart beside a calendar. */
const UNITS_MOST = 12;

type DutyRow = Extract<Row, { kind: 'duty' }>;

/** Something a source gives a time for, as it is kept: the days it falls on are counted when they are asked for. */
export interface Thing {
  id: string;
  row: DutyRow;
  view: Omit<DutyView, 'next'>;
  /** The title of its source, where that is shown. */
  source: string;
  units: Unit[];
  /** All that is said of it, for words to be looked for in; its source's title is another matter. */
  text: string;
}
const things = new WeakMap<Known, Thing[]>();
export function thingsIn(k: Known): Thing[] {
  const had = things.get(k);
  if (had) return had;
  const all = k.rows
    .filter((r): r is DutyRow => r.kind === 'duty' && r.said.due.length > 0)
    .map((row): Thing => {
      const { next: _, ...view } = dutyView(k, row, null);
      const units = unitsOfDuty(k, row);
      const names = units.flatMap((u) => [...pathOf(u).map((x) => x.name), ...u.names.keys()]);
      const { what, who, when, place, to, form, by } = view;
      const said = [what, who, when, place, to, form, ...by.map((x) => x.name), ...names];
      return {
        id: view.id,
        row,
        view,
        source: view.source?.title ?? '',
        units,
        // Between two of them stands what is in no word, so that none is found across them.
        text: said.map((x) => (x ? plain(x) : '')).join(' '),
      };
    });
  things.set(k, all);
  return all;
}

/** One thing in the calendar; told by several sources, it is there once. */
export interface CalendarEntry extends Omit<DutyView, 'next' | 'source'>, Falls {
  /** It comes round: `when` says how. */
  round: boolean;
  /** Where it is told, the best telling first. Those not shown are not among them. */
  sources: SourceAt[];
  /** A roster's day: whose turn it is for what. */
  turns: Array<{ what: string; who: string | null; to: string | null }> | null;
}
/** What comes round every week, by the days it comes on. */
export interface CalendarHabit extends Omit<DutyView, 'next'> {
  weekdays: number[];
}
/** What is done so often, on a day no source gives. */
export interface CalendarOften extends Omit<DutyView, 'next'> {
  every: Often;
}
export interface CalendarView {
  entries: CalendarEntry[];
  weekly: CalendarHabit[];
  often: CalendarOften[];
  /** Whose it is, where that parts it: the units side by side that have some of it, the most first. */
  units: Array<{ id: string; name: string; n: number }>;
  /** Whether any source of the reader's tells of a day at all, whatever is asked for. */
  any: boolean;
}
export interface CalendarAsked {
  /** Both days counted. */
  from: string;
  to: string;
  words?: string;
  unit?: Unit | null;
  /** What has to be done by a day, and not what is held on one. */
  due?: boolean;
  /** Where the words are looked for: in what is said of a thing, or in the title of its source as well. */
  titles?: boolean;
  /** Of these alone. */
  only?: ReadonlySet<Thing>;
}

/** A thing on one of its days, with whose it is. */
export interface Dated {
  entry: CalendarEntry;
  units: Unit[];
  /** Somebody's turn on a roster. */
  turn: boolean;
}
/** "Between April and the end of the year" says of a deadline no more than when it ends; longer than this, nobody is at it all the while. */
const SPAN_MOST = 92;
const asEnd = (f: Falls): Falls => (f.from && !f.only && plusDays(f.from, SPAN_MOST) <= f.on ? { on: f.on } : f);

/** What falls between two days, one by one: each thing once, however many sources tell of it. */
export function datedIn(k: Known, asked: CalendarAsked): Dated[] {
  const own = new Map<CalendarEntry, Dated>();
  for (const x of fitting(k, asked)) {
    const { due, turn } = x.row.said;
    const { source, ...view } = x.view;
    for (const told of falls(due, asked.from, asked.to)) {
      const f = view.deadline ? asEnd(told) : told;
      if ((f.from ?? f.on) > asked.to) continue;
      const sources = source ? [source] : [];
      const entry = { ...view, ...f, round: comesRound(due), sources, turns: null };
      own.set(entry, { entry, units: x.units, turn: !!turn });
    }
  }
  const all = [...own.values()];
  const once = onceEach(all.filter((x) => !x.turn).map((x) => x.entry)).map((e) => own.get(e)!);
  return [...once, ...all.filter((x) => x.turn)];
}

/** What is due between two days, of whoever or whatever is asked for. The first day comes first, and in a day the hour. */
export function calendarOf(k: Known, asked: CalendarAsked): CalendarView {
  const dated = datedIn(k, asked);
  const rosters = new Map<string, Dated>();
  for (const { entry: e, units } of dated.filter((x) => x.turn)) {
    // A roster is one thing of its day, however many take their turns.
    const key = `${e.sources[0]?.document_id ?? ''}|${e.on}`;
    const roster = rosters.get(key) ?? { entry: { ...e, who: null, by: [], turns: [] }, units: [], turn: true };
    roster.entry.turns!.push({ what: e.what, who: e.who, to: e.by.length === 1 ? e.by[0]!.to : null });
    roster.units.push(...units);
    rosters.set(key, roster);
  }
  const all = [...dated.filter((x) => !x.turn), ...rosters.values()];
  return {
    entries: all.map((x) => x.entry).sort(inOrder),
    units: partedBy(
      all.map((x) => x.units),
      asked.unit ?? null,
    ),
    weekly: weeklyOf(k, asked),
    often: oftenIn(k, asked),
    any: thingsIn(k).length > 0,
  };
}

/** What comes round every week, each once. */
function weeklyOf(k: Known, asked: CalendarAsked): CalendarHabit[] {
  const out = new Map<string, CalendarHabit>();
  for (const x of fitting(k, asked)) {
    const weekdays = weekly(x.row.said.due);
    const key = [plain(x.view.what), weekdays, x.view.time].join('|');
    if (weekdays.length && !out.has(key)) out.set(key, { ...x.view, weekdays });
  }
  return [...out.values()].sort(
    (a, b) => a.weekdays[0]! - b.weekdays[0]! || (a.time ?? '').localeCompare(b.time ?? ''),
  );
}

/** What is done every month, quarter or year with no day to it, each once and the most often first. */
function oftenIn(k: Known, asked: CalendarAsked): CalendarOften[] {
  const out = new Map<string, CalendarOften>();
  for (const x of fitting(k, asked)) {
    const every = oftenOf(x.row.said.due);
    const key = every && [plain(x.view.what), plain(x.view.who ?? ''), every.every, every.n].join('|');
    if (key && !out.has(key)) out.set(key, { ...x.view, every });
  }
  const rare = ({ every: e }: CalendarOften) => SPANS.indexOf(e.every) * SPANS_APART + (e.n ?? 1);
  return [...out.values()].sort((a, b) => rare(a) - rare(b) || a.what.localeCompare(b.what));
}
const SPANS_APART = 1000;

/** What comes round every week as it stands in a list of days: by the first of its days between two. */
export function onItsDay(h: CalendarHabit, from: string, to: string): CalendarEntry | null {
  const { weekdays, source, ...view } = h;
  const on = firstOn(weekdays, from);
  return on <= to ? { ...view, on, round: true, sources: source ? [source] : [], turns: null } : null;
}

/** The units right under one that things are of; and where all of it is of a single one, those under that. */
function partedBy(owned: ReadonlyArray<readonly Unit[]>, within: Unit | null): CalendarView['units'] {
  const n = new Map<Unit, number>();
  for (const units of owned)
    for (const u of new Set(units.flatMap((x) => [...over(x)].find((o) => o.parent === within) ?? [])))
      n.set(u, (n.get(u) ?? 0) + 1);
  const [only] = n.size === 1 ? n.keys() : [];
  if (only) {
    const under = partedBy(owned, only);
    if (under.length) return under;
  }
  return [...n]
    .sort((a, b) => b[1] - a[1] || a[0].name.localeCompare(b[0].name))
    .slice(0, UNITS_MOST)
    .map(([u, count]) => ({ id: u.key, name: u.name, n: count }));
}

const beginning = (e: Falls) => e.from ?? e.on;
const inOrder = (a: CalendarEntry, b: CalendarEntry): number =>
  beginning(a).localeCompare(beginning(b)) ||
  // What takes the whole month or week stands over its days; what has an hour goes by it, and a deadline is the end of its day.
  Number(!!b.only) - Number(!!a.only) ||
  Number(a.deadline) - Number(b.deadline) ||
  Number(!!a.turns) - Number(!!b.turns) ||
  (a.time ?? '').localeCompare(b.time ?? '') ||
  a.what.localeCompare(b.what);

/** The same thing told by a notice and by the minutes that set it: once, with both of them under it. */
function onceEach(entries: readonly CalendarEntry[]): CalendarEntry[] {
  const byDays = new Map<string, CalendarEntry[]>();
  for (const e of entries) {
    const key = `${e.from ?? ''}/${e.on}/${e.only ?? ''}`;
    const same = byDays.get(key) ?? [];
    if (!same.length) byDays.set(key, same);
    const had = same.find((x) => isSame(x, e));
    if (!had) {
      same.push(e);
      continue;
    }
    for (const s of e.sources) if (!had.sources.some((x) => x.document_id === s.document_id)) had.sources.push(s);
    // The fuller telling is the one that stands.
    if (e.what.length > had.what.length) had.what = e.what;
    if (!had.by.length) had.by = e.by;
    for (const f of ['who', 'time', 'place', 'to', 'form', 'when'] as const) had[f] ??= e[f];
  }
  const once = [...byDays.values()].flat();
  // "The forum meets monthly", and its next meeting is on the 21st: that month it is on the 21st, and not some day of it.
  const days = once.filter((e) => !e.only);
  return once.filter((e) => {
    const known = e.only && days.find((d) => d.on >= e.from! && d.on <= e.on && isSame(d, e));
    if (known)
      for (const s of e.sources) if (!known.sources.some((x) => x.document_id === s.document_id)) known.sources.push(s);
    return !known;
  });
}
/** "Safety Committee meeting" and "Safety Committee monthly meeting": several words, all of them in the other. */
const allIn = (what: string, other: string): boolean => {
  const [words, there] = [wordsOf(what).map(plain), new Set(wordsOf(other).map(plain))];
  return words.length > 1 && words.every((w) => there.has(w));
};
/** Words shorter than this are in too many others for that to mean they are the same. */
const NAMING = 4;
export function isSame(a: CalendarEntry, b: CalendarEntry): boolean {
  if (a.time && b.time && a.time !== b.time) return false;
  // One room at one hour is one meeting, whatever each source calls it.
  if (a.time && b.time && a.place && b.place && plain(a.place) === plain(b.place)) return true;
  const [x, y] = [plain(a.what), plain(b.what)].sort((p, q) => p.length - q.length) as [string, string];
  if (x !== y && !(x.length >= NAMING && y.includes(x)) && !allIn(a.what, b.what) && !allIn(b.what, a.what))
    return false;
  if (!a.who || !b.who || plain(a.who) === plain(b.who)) return true;
  return a.by.some((p) => b.by.some((q) => p.to === q.to));
}

/** What is of the unit, and of what the words say: a unit or somebody by any name of theirs, or words of it. */
function fitting(k: Known, asked: CalendarAsked): Thing[] {
  const tests: Array<(x: Thing) => boolean> = [];
  const { unit, only } = asked;
  if (only) tests.push((x) => only.has(x));
  if (asked.due) tests.push((x) => x.row.said.deadline);
  if (unit) tests.push((x) => x.units.some((u) => under(u, unit)));
  if (asked.words) {
    const { within, people, sure, named } = find(k.directory, asked.words);
    const names = new Set(wordsOf(named).map(plain));
    const cards = new Set(sure && !within.length ? people.map((h) => h.card.person) : []);
    const units = new Map(within.map((w) => [plain(w.word), w.units]));
    for (const word of wordsOf(asked.words)) {
      const w = plain(word);
      if (!w) continue;
      const these = [...units].find(([said]) => said.includes(w))?.[1];
      const isTheirs = (x: Thing) =>
        (k.resolved.meant.get(x.row.id)?.subject ?? []).some((m) => 'person' in m && cards.has(m.person));
      tests.push(
        (x) =>
          x.text.includes(w) ||
          (!!asked.titles && plain(x.source).includes(w)) ||
          (!!these && x.units.some((u) => these.some((at) => under(u, at)))) ||
          (names.has(w) && isTheirs(x)),
      );
    }
  }
  return thingsIn(k).filter((x) => tests.every((test) => test(x)));
}
