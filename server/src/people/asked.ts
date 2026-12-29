/**
 * The directory as tables a query is written over (tables/catalogue.ts), for a question that names alone do not answer:
 * "올해 입사한 대리는 몇 명이야?", "급여는 누가 맡고 있어?".
 *
 * A model writes which rows; what is told of them is put beside them here. So a query is short, which is most of what
 * there is to wait for, and an answer never lacks the unit, the number or the very thing people were picked by.
 */

import { prompts } from '../content/index.ts';
import { describeColumn } from '../tables/reckon.ts';
import type { Reckoned } from '../tables/reckoner.ts';
import type { Cell, Column, WholeTable } from '../tables/whole.ts';
import { datesNear, TALLIED_FROM, tallyOf } from './ask-when.ts';
import { datedIn } from './calendar.ts';
import { type Falls, falls, isOver, lastDay, plusDays } from './due.ts';
import { type Card, type Found, find } from './find.ts';
import { classesOf, gradesOf } from './grades.ts';
import { closest, type Matter } from './meaning.ts';
import { type Otherwise, otherwise } from './otherwise.ts';
import { periodIn } from './period.ts';
import { shownSource } from './resolve.ts';
import { plain } from './short.ts';
import { askedOf, type Known } from './store.ts';
import {
  bySource,
  daysTold,
  FOUND_MOST,
  line,
  namesakes,
  ONE_OF_MOST,
  type PeopleTold,
  pathText,
  phones,
  rowLine,
  spreadOf,
  titled,
  unitPath,
} from './told.ts';
import { over, type Unit } from './units.ts';
import {
  answered,
  asOf,
  type DutyView,
  dutyView,
  emailOf,
  entriesOf,
  headOf,
  newerFirst,
  phonesOf,
  placesOf,
  rowOf,
  standing,
  treeOf,
  unitAt,
  unitsOfDuty,
} from './view.ts';

const t = prompts.people.told;
const c = t.columns;

/** What a word of the question means, at the most; and the units right under one that are named with it. */
const MEANS_MOST = 6;
const UNDER_TOLD = 15;
/** Things people look after that are closest in meaning to the question, and who is named for each. */
const CLOSEST_MOST = 5;
const EACH_MOST = 3;
/** Columns of a directory's own (where somebody studied, when they joined) that get one here. */
const TRAITS_MOST = 8;
/** Days of a task there is a row for: a season back, and a year on. */
const DAYS_BEHIND = 92;
const DAYS_AHEAD = 365;
/** Rows of a result told of. */
const ROWS_TOLD = 60;
/** Of a list longer than that, which nobody can be given whole. */
const ROWS_CUT = 25;
/** Those who are not there now, listed after those who are; of more than this only the number is said. */
const OTHERS_TOLD = 12;
/** Sources given of a count. */
const COUNTED_MOST = 4;

/** The names queries call the tables by. */
export interface TableNames {
  people: string;
  units: string;
  duties: string;
  desks: string;
}
interface Listed {
  tables: Record<keyof TableNames, WholeTable>;
  cards: Card[];
  units: Unit[];
  desks: Card[];
  /** Each task with its source, and its days in words (`daysTold`). */
  duties: Array<{ source: string | null; days: string | null; task: Task }>;
  /** The unit of each row of people, by its id. */
  places: Array<string | null>;
  /** The columns the model is shown the values of. */
  shown: number[];
}
const lists = new WeakMap<Known, Listed>();

const table = (columns: Column[], rows: Cell[][]): WholeTable => ({
  sheet: '',
  title: '',
  columns,
  rows,
  written: (r, i) => String(rows[r]?.[i] ?? ''),
  totals: [],
  missing: 0,
  passages: new Set(),
});
const columnsOf = (names: Record<string, string>, types: Record<string, Column['type']> = {}): Column[] =>
  Object.entries(names).map(([k, name]) => ({ name, type: types[k] ?? 'text' }));

function listOf(k: Known): Listed {
  const had = lists.get(k);
  if (had) return had;
  // As the lists have them: unit by unit, whoever is nowhere now after them.
  const cards = [...new Set([...entriesOf(k, null).map((e) => e.card), ...k.directory.cards])].filter((x) => !x.desk);
  const traits = traitsOf(cards);
  const places: Listed['places'] = [];
  const people = cards.flatMap((card, i) => {
    const said = card.stands.map((s) => s.place.row.said);
    const own = traits.map(
      (name) => said.flatMap((x) => x.traits).find((x) => plain(x.name) === plain(name))?.value ?? null,
    );
    const reach = [phones(phonesOf(k, card).now) || null, emailOf(card), said.map((x) => x.contact.room).find(Boolean)];
    const held = placesOf(k, card);
    places.push(...held.map((p) => p.path.at(-1)?.id ?? null));
    return held.map((p): Cell[] => [
      0,
      i + 1,
      card.person.name,
      pathText(p.path) || null,
      p.post,
      p.rank ?? card.stands.map((s) => s.place.row.said.rank).find(Boolean) ?? null,
      p.about,
      ...reach.map((x) => x ?? null),
      t.when[p.when],
      p.from,
      p.until,
      p.sources.map((s) => s.title).join('; ') || null,
      ...own,
    ]);
  });
  people.forEach((row, i) => {
    row[0] = i + 1;
  });
  const units = treeOf(k).map((u) => unitAt(k, u.id)!);
  /** Those with units of their own: a company is no council, though its directors sit on others' boards. */
  const treed = new Set(units.map((u) => u.parent));
  const desks = k.directory.cards.filter((x) => x.desk);
  const main = new Map<Unit, string[]>();
  for (const x of desks) {
    const { unit } = standing(x).place;
    if (unit) main.set(unit, [...(main.get(unit) ?? []), `${x.person.name} ${phones(phonesOf(k, x).now)}`.trim()]);
  }
  const duties = tasksOf(k);
  const listed: Listed = {
    cards,
    places,
    units,
    desks,
    duties: duties.map((d) => ({
      task: d,
      source: d.source?.document_id ?? null,
      days: d.on && daysTold({ ...d, on: d.on, from: d.from ?? undefined }),
    })),
    shown: [c.people.post, c.people.when, ...traits].map((name) =>
      [...Object.values(c.people), ...traits].indexOf(name),
    ),
    tables: {
      people: table(
        [
          ...columnsOf(c.people, { row: 'number', person: 'number' }),
          ...traits.map((name) => ({ name, type: 'text' as const })),
        ],
        people,
      ),
      units: table(
        columnsOf(c.units, { row: 'number', people: 'number' }),
        units.map((u, i) => {
          const head = headOf(k, u);
          const row = head && rowOf(k, head, u);
          return [
            i + 1,
            u.name,
            [...u.names.keys()].filter((n) => plain(n) !== plain(u.name)).join(', ') || null,
            unitPath(u),
            u.parent && unitPath(u.parent),
            k.directory.beside(u) && !treed.has(u) ? t.body : null,
            row?.name ?? null,
            row?.post ?? null,
            k.directory.members.get(u)?.length ?? 0,
            main.get(u)?.join(', ') ?? null,
          ];
        }),
      ),
      duties: table(
        columnsOf(c.duties, { row: 'number', on: 'date', from: 'date' }),
        duties.map((d, i) => [
          i + 1,
          d.what,
          d.who,
          d.units.map(unitPath).join('; ') || null,
          d.by.map((x) => x.name).join(', ') || null,
          [d.when, d.time && !d.when?.includes(d.time) ? d.time : null].filter(Boolean).join(' ') || null,
          d.on,
          d.from,
          d.round,
          d.deadline ? t.due : null,
          d.to,
          d.form,
          d.place,
          d.source?.title ?? null,
        ]),
      ),
      desks: table(
        columnsOf(c.desks, { row: 'number' }),
        desks.map((x, i) => {
          const row = rowOf(k, x);
          const said = x.stands[0]!.place.row;
          return [
            i + 1,
            row.name,
            pathText(row.path) || null,
            phones(row.phones) || null,
            row.about,
            said.said.contact.room ?? null,
            shownSource(k, said.document_id)?.title ?? null,
          ];
        }),
      ),
    },
  };
  lists.set(k, listed);
  return listed;
}

/** Something to be done, on one of the days it falls on; once without a day where it has none. */
interface Task extends Omit<DutyView, 'next' | 'id'> {
  units: Unit[];
  on: string | null;
  from: string | null;
  /** Its month or its week is all that is known of it. */
  only?: Falls['only'];
  /** Of the days of one thing, those gone, the next, and those after it. */
  round: string;
  deadline: boolean;
}
/** Every task on each of its days, from a season ago to a year from now, as a query about a stretch of time picks them. */
function tasksOf(k: Known): Task[] {
  const [first, last] = [plusDays(k.today, -DAYS_BEHIND), plusDays(k.today, DAYS_AHEAD)];
  const seen = new Set<string>();
  const dated = datedIn(k, { from: first, to: last })
    .sort((a, b) => a.entry.on.localeCompare(b.entry.on))
    .map(({ entry: { sources, ...e }, units }): Task => {
      const gone = e.on < k.today;
      const round = gone ? t.round.past : seen.has(e.id) ? t.round.later : t.round.next;
      if (!gone) seen.add(e.id);
      return { ...e, units, from: e.from ?? e.on, round, source: sources[0] ?? null };
    });
  const others = k.rows.flatMap((r): Task[] => {
    if (r.kind !== 'duty' || falls(r.said.due, first, last).length) return [];
    const on = lastDay(r.said.due);
    const round = isOver(r.said.due, k.today) ? t.round.past : t.round.next;
    return [{ ...dutyView(k, r, null), units: unitsOfDuty(k, r), on, from: on, round, deadline: r.said.deadline }];
  });
  return [...dated, ...others];
}

/** What a directory's own columns say of people, by the column's name: those said of most of them. */
function traitsOf(cards: readonly Card[]): string[] {
  const own = new Set(Object.values(c.people).map(plain));
  const n = new Map<string, { name: string; of: Set<Card> }>();
  for (const card of cards)
    for (const s of card.stands)
      for (const { name } of s.place.row.said.traits) {
        const key = plain(name);
        if (key && !own.has(key)) n.set(key, { name, of: (n.get(key)?.of ?? new Set()).add(card) });
      }
  return [...n.values()]
    .sort((a, b) => b.of.size - a.of.size)
    .slice(0, TRAITS_MOST)
    .map((x) => x.name);
}

export interface PeopleAsked {
  /** What a query may be written over, and what the question's names mean here. */
  told: string;
  tables: Record<keyof TableNames, WholeTable>;
  /** Whether the question names somebody or a unit: it is most likely about them. */
  names: boolean;
  /** What came out of the queries, for whoever answers; what there is by the question's names and meaning, where nothing did. */
  answer: (done: readonly Ran[], names: TableNames, one: boolean) => Promise<PeopleTold>;
  /** Begins what takes a moment and may be wanted for the answer, once the question is known to be about people. */
  begin: () => void;
}
export interface Ran {
  sql: string;
  says: string;
  result: Reckoned;
}

/** The directory as tables a query is written over, for a question its names alone do not answer. */
export async function peopleAsked(known: Known, question: string, names: TableNames): Promise<PeopleAsked | null> {
  if (!known.directory.cards.length) return null;
  const [matters, dates] = await Promise.all([
    closest(known, 'matters', question, CLOSEST_MOST),
    datesNear(known, question),
    askedOf(known, question),
  ]);
  const list = listOf(known);
  const { tables } = list;
  const read = find(known.directory, question, FOUND_MOST);
  return {
    told: t.tables({
      names,
      people: tables.people.rows.length,
      units: tables.units.rows.length,
      duties: tables.duties.rows.length,
      desks: tables.desks.rows.length,
      grades: gradesOf(known),
      classes: classesOf(known),
      columns: list.shown
        .map((i) =>
          describeColumn(
            tables.people.columns[i]!,
            tables.people.rows.map((r) => r[i] ?? null),
            question,
          ),
        )
        .join('\n'),
      read: meansOf(known, read, question),
      near: matters.map((m) => matterLine(known, m)),
      dates,
    }),
    tables,
    names: read.sure,
    // Words nobody answers to: something here may go by another name, which takes a model a moment to tell.
    begin: () => void (read.rest.length && otherwise(known, question, read.rest)),
    answer: async (done, names, one) => {
      const good = done.filter((x) => x.result.rows.length && !x.result.rows.every((r) => r.every((v) => !v)));
      const told = good.length ? tell(known, list, good, names, one, read.within) : null;
      const other = read.rest.length && !told?.anybody ? await otherwise(known, question, read.rest) : null;
      const missing = other?.missing ?? null;
      const here = other && !missing && calledHere(known, other, read.within);
      if (told) return here ? together([here, told]) : told;
      if (here && other.same) return here;
      const fit = read.named ? answered(known, question, MEANS_MOST).people : [];
      const units = read.within.flatMap((w) => w.units);
      const near = missing ? matters.filter((m) => plain(m.text).includes(plain(missing))) : matters;
      const none = {
        text: t.none({
          missing,
          says: [...new Set(done.map((x) => x.says.trim()).filter(Boolean))],
          fit: [...fit.map(rowLine), ...units.slice(0, MEANS_MOST).map((u) => unitLine(known, u))],
          near: near.map((m) => matterLine(known, m)),
          dates,
        }),
        sources: sourcesOf(
          known,
          new Set([
            ...read.people.slice(0, fit.length).map((x) => x.card),
            ...near.flatMap((m) => m.cards.slice(0, EACH_MOST)),
          ]),
          new Map(),
          [],
        ),
      };
      return here ? together([here, none]) : none;
    },
  };
}
function together(told: readonly PeopleTold[]): PeopleTold {
  const records = new Map<string, string[]>();
  for (const { id, record } of told.flatMap((x) => x.sources)) records.set(id, [...(records.get(id) ?? []), record]);
  return {
    text: told.map((x) => x.text).join('\n\n'),
    sources: [...records].map(([id, list]) => ({ id, record: [...new Set(list)].join('\n') })),
  };
}

/** What the question asks for by the name it has here, with whoever that is; in the units the question names, where some of them are there. */
function calledHere(k: Known, { same, matters }: Otherwise, within: Found['within']): PeopleTold {
  const named = within.flatMap((w) => w.units);
  const inside = (u: Unit | null) => [...over(u)].some((x) => named.includes(x));
  const there = matters.flatMap((m) => {
    const cards = m.cards.filter((x) => x.stands.some((s) => s.when === 'now' && inside(s.place.unit)));
    const units = m.units.filter(inside);
    return cards.length || units.length ? [{ ...m, cards, units }] : [];
  });
  const told = there.length ? there : matters;
  const cards = told.flatMap((m) => [...m.cards, ...m.units.flatMap((u) => headOf(k, u) ?? [])].slice(0, EACH_MOST));
  return {
    text: t.other(
      same,
      told.map((m) => matterLine(k, m)),
    ),
    sources: sourcesOf(k, new Set(cards), new Map(), []),
  };
}

/** Something people look after, with the first of those who do; a unit, with whoever heads it. */
function matterLine(k: Known, { text, cards, units }: Matter): string {
  const who = [
    ...cards.map((x) => {
      const row = rowOf(k, x);
      return [x.desk ? '' : row.name, pathText(row.path), phones(row.phones)].filter(Boolean).join(', ');
    }),
    ...units.map((u) => unitLine(k, u)),
  ];
  const more = who.length - EACH_MOST;
  return `${text} (${who.slice(0, EACH_MOST).join('; ')}${more > 0 ? `; ${t.means.others(more)}` : ''})`;
}

/** A unit as one line: where it lies, who heads it and the number of its desk. */
function unitLine(k: Known, u: Unit): string {
  const head = headOf(k, u);
  const desk = entriesOf(k, u).find((e) => e.card.desk && e.unit === u);
  return [
    unitPath(u),
    head && `${c.units.head} ${rowOf(k, head, u).name}`,
    desk && `${c.units.phone} ${phones(phonesOf(k, desk.card).now)}`,
  ]
    .filter(Boolean)
    .join(', ');
}

/** What the names in a question mean: the units they name together, the people where a name is among them, and a list of that name. */
function meansOf(k: Known, read: Found, question: string): string[] {
  const out: string[] = [];
  const list = titled(k, question);
  if (list) out.push(t.means.source(list));
  const period = periodIn(question, k.today, (w) => k.directory.heard.get(question)?.get(w)?.stems ?? []);
  if (period) out.push(t.means.period(period.words.join(' '), period.from, period.to));
  for (const { word, units } of read.within) {
    for (const u of units.slice(0, MEANS_MOST)) {
      const under = treeOf(k).filter((x) => unitAt(k, x.id)?.parent === u);
      out.push(
        t.means.unit(
          word,
          unitPath(u),
          k.directory.members.get(u)?.length ?? 0,
          under.length <= UNDER_TOLD ? under.map((x) => x.name) : [],
        ),
      );
    }
    if (units.length > MEANS_MOST) out.push(t.means.more(word, units.length - MEANS_MOST));
  }
  for (const { word, n } of read.broad) out.push(t.means.post(word, n));
  if (read.named) {
    const { cards } = listOf(k);
    const people = read.people.filter((h) => !h.card.desk);
    for (const h of people.slice(0, MEANS_MOST))
      out.push(t.means.person(read.named, rowLine(rowOf(k, h.card)), cards.indexOf(h.card) + 1));
    if (people.length > MEANS_MOST) out.push(t.means.more(read.named, people.length - MEANS_MOST));
  }
  return out;
}

// ───────────────────────── what came out ─────────────────────────

/** What is told of a row whatever was asked, by the table it is of. */
const ALWAYS: Record<keyof TableNames, string[]> = {
  people: [c.people.name, c.people.unit, c.people.post, c.people.rank, c.people.phone],
  units: [c.units.name, c.units.unit, c.units.kind, c.units.head, c.units.post, c.units.people, c.units.phone],
  duties: [
    c.duties.what,
    c.duties.who,
    c.duties.names,
    c.duties.when,
    c.duties.on,
    c.duties.to,
    c.duties.form,
    c.duties.place,
  ],
  desks: [c.desks.name, c.desks.unit, c.desks.phone, c.desks.about, c.desks.room],
};
/** The columns that say only which row it is. */
const NUMBERS = new Set([c.people.row, c.people.person]);

const isFrom = (sql: string, name: string) => new RegExp(`\\b${name}\\b`).test(sql);
/** The table whose rows a query took, by their numbers. */
function tableOf(sql: string, result: Reckoned, names: TableNames): keyof TableNames | null {
  if (!result.columns.includes(c.people.row)) return null;
  const over = (Object.keys(names) as Array<keyof TableNames>).filter((k) => isFrom(sql, names[k]));
  // Of several, the one the numbers are said to be of: "select t6."행" from t6 join t7 …".
  return over.length === 1
    ? over[0]!
    : (over.find((k) => new RegExp(`select[^)]*?\\b${names[k]}\\."${c.people.row}"`, 'i').test(sql)) ?? null);
}

function tell(
  k: Known,
  list: Listed,
  done: readonly Ran[],
  names: TableNames,
  one: boolean,
  within: Found['within'],
): PeopleTold & { anybody: boolean } {
  const cards = new Set<Card>();
  const duties = new Map<string, string[]>();
  let anybody = false;
  const text = done.map(({ sql, says, result }) => {
    const over = tableOf(sql, result, names);
    if (!over) {
      anybody = true;
      for (const x of namedIn(list, result)) cards.add(x);
      return [t.result.rows(says.trim(), result.total), asLines(result.columns, result.rows)].join('\n');
    }
    const table = list.tables[over];
    const at = result.columns.indexOf(c.people.row);
    const all = result.rows.flatMap((r) => {
      const row = table.rows[Number(r[at]) - 1];
      return row ? [{ row: over === 'duties' ? inWords(list, row) : row, own: r }] : [];
    });
    // A task that comes round is there for every day of it: a query that says nothing of days took them all, and means the next.
    const days = [c.duties.on, c.duties.from, c.duties.round].some(
      (x) => sql.includes(`"${x}"`) && !isOrderedBy(sql, x),
    );
    const next = all.filter((r) => r.row[ROUND_AT] === t.round.next);
    const people = over === 'people';
    const rows = (over === 'duties' && !days && next.length ? next : all).map((r) => ({
      ...r,
      asOf: people ? asOfRow(k, list, r.row) : null,
    }));
    // In no order of the query's own, whoever a newer source names comes first.
    if (!/\border\s+by\b/i.test(sql)) rows.sort((a, b) => newerFirst(a.asOf, b.asOf));
    for (const { row } of rows) {
      const i = Number(row[0]) - 1;
      if (over === 'people') cards.add(list.cards[Number(row[1]) - 1]!);
      else if (over === 'desks') cards.add(list.desks[i]!);
      else if (over === 'units') for (const e of entriesOf(k, list.units[i]!)) cards.add(e.card);
      else {
        const id = list.duties[i]?.source;
        if (id) duties.set(id, [...(duties.get(id) ?? []), dutyLine(table, row)]);
      }
    }
    // Whoever was there, or is yet to come, is told of apart: a query that says nothing of when took them all.
    const when = people && !sql.includes(`"${c.people.when}"`);
    const [now, other] = when ? parted(rows, (r) => r.row[WHEN_AT] === t.when.now) : [rows, []];
    if (now.length) anybody = true;
    // A post held twice is two rows of one person.
    const total = result.total - (all.length - rows.length);
    const n = people && total <= rows.length ? persons(now) : total;
    const spread = people && n > ONE_OF_MOST ? spreadOf(now.map((r) => String(r.row[UNIT_AT] ?? ''))) : '';
    const what = t.result[over](says.trim(), n);
    if (one && people && n > ONE_OF_MOST) return t.result.narrow(what, spread);
    // What the query says a word of is told too: the people were picked by it, or put in order.
    const said = new Set([...ALWAYS[over], ...[...sql.matchAll(/"([^"]+)"/g)].map((m) => m[1]!)]);
    const own = result.columns.flatMap((name, i) =>
      table.columns.some((x) => x.name === name) || NUMBERS.has(name) ? [] : [{ name, i }],
    );
    const lines = (list: typeof rows, more: readonly string[] = []) => {
      // A column with nothing in it, or with "now" in all of it, says nothing.
      const kept = table.columns.flatMap(({ name }, i) =>
        !NUMBERS.has(name) &&
        (said.has(name) || more.includes(name)) &&
        list.some(({ row }) => row[i]) &&
        !(name === c.people.when && list.every(({ row }) => row[i] === t.when.now))
          ? [{ name, i }]
          : [],
      );
      const old = list.some((r) => r.asOf);
      return asLines(
        [...[...kept, ...own].map((x) => x.name), ...(old ? [t.result.asOf] : [])],
        list.map((r) => [
          ...kept.map(({ i }) => r.row[i] ?? null),
          ...own.map(({ i }) => r.own[i] ?? null),
          ...(old ? [r.asOf] : []),
        ]),
      );
    };
    const told = now.slice(0, now.length > ROWS_TOLD ? ROWS_CUT : ROWS_TOLD);
    const left = (when ? now.length : total) - told.length;
    return [
      what,
      ...(over === 'duties' && rows.length >= TALLIED_FROM && rows.length === total ? tallied(list, rows) : []),
      ...(spread && n > ROWS_TOLD ? [t.result.spread(spread)] : []),
      ...(told.length ? [lines(told)] : []),
      ...(left > 0 ? [t.result.more(left)] : []),
      ...(told.some((r) => r.asOf) ? [t.result.old] : []),
      ...(other.length ? [t.result.elsewhen(persons(other))] : []),
      ...(other.length && other.length <= OTHERS_TOLD
        ? [lines(other, [c.people.when, c.people.from, c.people.until])]
        : []),
      ...(people
        ? namesakes([...told, ...other].map(({ row }) => ({ who: Number(row[1]), name: String(row[NAME_AT]) })))
        : []),
    ].join('\n');
  });
  return { text: text.join('\n\n'), sources: sourcesOf(k, cards, duties, within), anybody };
}
/** How many of the tasks told of there are on each day: of a long list only the first are written out. */
function tallied(list: Listed, rows: ReadonlyArray<{ row: readonly Cell[] }>): string[] {
  const tasks = rows.flatMap(({ row }) => list.duties[Number(row[0]) - 1]?.task ?? []);
  const days = tasks.flatMap((x) => x.on ?? []).sort();
  const [from, to] = [days[0], days.at(-1)];
  return from && to ? [t.dates.tally(tallyOf(tasks, { from, to }))] : [];
}
/** The day of the source somebody is from, where that is long ago (view.ts). */
function asOfRow(k: Known, list: Listed, row: readonly Cell[]): string | null {
  const at = list.places[Number(row[0]) - 1];
  return row[WHEN_AT] === t.when.now ? asOf(k, list.cards[Number(row[1]) - 1]!, at ? unitAt(k, at) : null) : null;
}
const dutyAt = (name: string) => Object.values(c.duties).indexOf(name);
const [ROUND_AT, ON_AT, FROM_AT] = [dutyAt(c.duties.round), dutyAt(c.duties.on), dutyAt(c.duties.from)];
/** A task as it is told: a query compares its first and last day, and whoever reads it is given what is known of them. */
const inWords = (list: Listed, row: readonly Cell[]): Cell[] =>
  row.map((v, i) => (i === ON_AT ? (list.duties[Number(row[0]) - 1]?.days ?? null) : i === FROM_AT ? null : v));
/** Whether a query names a column only to put its rows in order. */
const isOrderedBy = (sql: string, name: string) => !sql.split(/\border\s+by\b/i)[0]!.includes(`"${name}"`);
const at = (name: string) => Object.values(c.people).indexOf(name);
const [NAME_AT, UNIT_AT, WHEN_AT] = [at(c.people.name), at(c.people.unit), at(c.people.when)];
const persons = (rows: ReadonlyArray<{ row: readonly Cell[] }>) => new Set(rows.map((r) => r.row[1])).size;
const parted = <T>(list: readonly T[], is: (x: T) => boolean): [T[], T[]] => [
  list.filter(is),
  list.filter((x) => !is(x)),
];

const asLines = (columns: readonly string[], rows: ReadonlyArray<readonly Cell[]>): string =>
  [columns, ...rows.map((r) => r.map((v) => (v === null ? '' : String(v).replace(/\s*\|\s*/g, '/'))))]
    .map((r) => `| ${r.join(' | ')} |`)
    .join('\n');
const dutyLine = (table: WholeTable, row: readonly Cell[]): string =>
  line(
    table.columns.map((x, i) => [x.name, i ? row[i] : null] as const),
    ' | ',
  );

/** People told by their name and their unit, of a result without the numbers of its rows. */
function namedIn(list: Listed, result: Reckoned): Card[] {
  const [name, unit] = [result.columns.indexOf(c.people.name), result.columns.indexOf(c.people.unit)];
  return name < 0
    ? []
    : result.rows.flatMap((row) =>
        list.tables.people.rows.flatMap((r) =>
          r[NAME_AT] === row[name] && (unit < 0 || r[UNIT_AT] === row[unit]) ? [list.cards[Number(r[1]) - 1]!] : [],
        ),
      );
}

/** The sources of what came out; of a count, which names nobody, those of the units the question names. */
function sourcesOf(
  k: Known,
  cards: ReadonlySet<Card>,
  duties: ReadonlyMap<string, string[]>,
  within: Found['within'],
): PeopleTold['sources'] {
  const lines = (x: Card) => rowLine(rowOf(k, x));
  if (cards.size || duties.size)
    return [...bySource(k, cards, lines), ...[...duties].map(([id, lines]) => ({ id, record: lines.join('\n') }))];
  const units = within.flatMap((w) => w.units);
  const all = (units.length ? units.flatMap((u) => entriesOf(k, u)) : entriesOf(k, null)).map((e) => e.card);
  return bySource(k, all, lines).slice(0, COUNTED_MOST);
}
