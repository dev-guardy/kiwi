/**
 * What a question takes a whole table to answer, reckoned from all its rows.
 *
 * "가장 많이 접수된 지역은?", "수리 중인 장비는 몇 대?", "3월 매출 합계는?": the answer stands in no passage, and a model that
 * counts the rows it was given counts a part and says it is all. Here the model is shown what the tables are (their columns, what
 * is in each, how many rows) and writes the query; the rows are counted and added up by the database it is run in (run.ts).
 * What came out is given before the passages, as one more of the source, saying that it is reckoned from every row.
 *
 * It is asked only where the search came on a spreadsheet: that costs one short reply of the model, a second or so, and a
 * question about a regulation pays nothing. A question that is no matter for the tables gets no query, and one whose query fails twice is
 * answered from its passages, as before, with the word that they are a part of the table.
 */
import { z } from 'zod';
import { config } from '../config.ts';
import { prompts, words } from '../content/index.ts';
import { sql } from '../db.ts';
import { chatJson } from '../llm/client.ts';
import { askOf, QUESTION_CHARS } from '../search/asked.ts';
import { Semaphore } from '../util/concurrency.ts';
import { localDay } from '../util/day.ts';
import { errorMessage, log } from '../util/log.ts';
import { sharedByScope } from '../util/scoped.ts';
import type { Reckoned } from './reckoner.ts';
import { openReckoner } from './run.ts';
import { type DayColumn, monthOfDays, monthsAsDays, strangeValues, type ToldColumn, withoutEach } from './values.ts';
import {
  type Cell,
  type Column,
  lettersOf,
  SHEETS,
  spelledAlike,
  type TablePassage,
  type WholeTable,
  wholeTables,
} from './whole.ts';

/** Sources whose tables a question is offered, tables of them, and cells of those: past that a question is about none in particular. */
const SOURCES_MOST = 3;
const TABLES_MOST = 6;
const CELLS_MOST = 1_500_000;
/** Columns described of a table, and letters all the descriptions may come to. */
const COLUMNS_MOST = 60;
const DESCRIBED_CHARS = 9000;
/** A column of words with no more different values than this is told with all of them; of any other, a few, and those the question names. */
export const VALUES_ALL = 30;
const VALUES_FEW = 4;
const VALUES_ASKED = 8;
const VALUE_CHARS = 60;
/** Queries of one question. */
const QUERIES_MOST = 3;
/** Questions reckoned at once: each has a process of its own. */
const atOnce = new Semaphore(4);
/** What one question came to over the same sources, for whoever asks it again this soon. */
const asked = sharedByScope<Reckoning[]>(60_000);

/** The queries a model writes over the tables it is shown; none where the question is no matter for them. */
export const QueriesReply = z.object({
  queries: z
    .array(z.object({ sql: z.string(), says: z.string().default('') }))
    .nullish()
    .transform((l) => (l ?? []).filter((x) => x.sql.trim()).slice(0, QUERIES_MOST)),
});

/** A source whose tables are read: its id, its name, and the name of its file, which often says the year and the unit. */
export interface TableSource {
  document_id: string;
  title: string;
  filename: string;
  tables: WholeTable[];
}

/** What was reckoned from a source's tables, as one passage of it says it. */
export interface Reckoning {
  document_id: string;
  title: string;
  /** The sheets it was reckoned from, where they have names. */
  sheet: string;
  text: string;
  /** The queries as they were run, for whoever checks. */
  sql: string[];
}

export interface FromTables {
  reckoned: Reckoning[];
  /** The passages of each spreadsheet that hold a part of a table: of its rows, nobody may say that they are all. */
  parts: Set<string>;
}

/** The spreadsheets among these sources, with their tables. Only what the reader's own search found is asked for. */
export async function tablesOf(documentIds: string[]): Promise<TableSource[]> {
  const ids = [...new Set(documentIds)];
  if (!ids.length) return [];
  const sources = await sql<{ id: string; title: string; filename: string; version_id: string }[]>`
    select d.id, d.title, v.filename, v.id as version_id
    from documents d join document_versions v on v.id = d.current_version_id
    where d.id = any(${ids}) and v.format = any(${SHEETS})`;
  sources.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  return Promise.all(
    sources.slice(0, SOURCES_MOST).map(async (d) => {
      const passages = await sql<TablePassage[]>`
        select s.id as segment_id, vs.label, vs.page_start as page, s.text
        from version_segments vs join segments s on s.id = vs.segment_id
        where vs.version_id = ${d.version_id} and s.kind not in ('figure', 'tally') order by vs.ordinal`;
      return {
        document_id: d.id,
        title: d.title,
        filename: d.filename,
        tables: wholeTables(passages, words.parse.rowsLeftOut),
      };
    }),
  );
}

/** A column as the model is told of it: what it is called, what it holds, and the values a condition may name. */
export function describeColumn(c: Column, cells: Cell[], question: string): string {
  const held = cells.filter((v) => v !== null);
  const empty = cells.length - held.length;
  const t = prompts.table;
  const told = [t.types[c.type], ...(c.unit ? [t.unit(c.unit)] : [])].join(', ');
  const rest = [
    ...(c.called?.length ? [t.called(c.called)] : []),
    ...(empty ? [t.empty(empty)] : []),
    ...(c.odd?.length ? [t.odd(c.odd.slice(0, 5).map((v) => v.slice(0, VALUE_CHARS)))] : []),
  ];
  const line = (what: string, tail = rest.join(', ')) =>
    `- "${c.name}" (${told}): ${[what, tail].filter(Boolean).join('; ')}`;
  if (!held.length) return line('');
  if (c.type !== 'text') {
    let [least, most] = [held[0]!, held[0]!];
    for (const v of held) {
      if (v < least) least = v;
      if (v > most) most = v;
    }
    const month = c.type === 'date' ? monthOfDays(held as string[]) : undefined;
    return line(`${least} ~ ${most}`, [...(month ? [t.days(c.name, month)] : []), ...rest].join(', '));
  }
  const values = [...new Set(held as string[])];
  const alike = spelledAlike(values);
  const tail = [...rest, ...(alike.length ? [t.alike(alike)] : [])].join(', ');
  const short = (list: string[]) => list.map((v) => `'${v.slice(0, VALUE_CHARS)}'`).join(', ');
  if (values.length <= VALUES_ALL) return line(short(values), tail);
  // Of a column of names, those the question says: the query then has them as they are written.
  const asked = lettersOf(question);
  const said = values.filter((v) => lettersOf(v).length > 1 && asked.includes(lettersOf(v))).slice(0, VALUES_ASKED);
  return line(
    [t.values(values.length, short(values.slice(0, VALUES_FEW))), ...(said.length ? [t.asked(short(said))] : [])].join(
      '; ',
    ),
    tail,
  );
}

/** The tables as the model is shown them, each under the name a query calls it by. */
export function describe(
  list: Array<{ name: string; source: TableSource; table: WholeTable }>,
  question: string,
): string {
  const out: string[] = [];
  let room = DESCRIBED_CHARS;
  for (const { name, source, table } of list) {
    const lines = [
      prompts.table.of({
        name,
        file: source.filename,
        sheet: [table.sheet, table.title].filter(Boolean).join(' › '),
        rows: table.rows.length,
        totals: table.totals.length,
      }),
      ...table.columns.slice(0, COLUMNS_MOST).map((c, k) =>
        describeColumn(
          c,
          table.rows.map((r) => r[k] ?? null),
          question,
        ),
      ),
    ].join('\n');
    if (out.length && lines.length > room) break;
    room -= lines.length;
    out.push(lines);
  }
  return out.join('\n\n');
}

/** The columns of a table whose values were all told, as describeColumn tells them. */
export const toldInFull = (t: Pick<WholeTable, 'columns' | 'rows'>): ToldColumn[] =>
  t.columns.flatMap((c, k) => {
    if (c.type !== 'text') return [];
    const values = [...new Set(t.rows.map((r) => r[k]).filter((v): v is string => typeof v === 'string'))];
    return values.length && values.length <= VALUES_ALL ? [{ name: c.name, values }] : [];
  });

/** The columns of a table that hold dates, with their days. */
const daysOf = (t: Pick<WholeTable, 'columns' | 'rows'>): DayColumn[] =>
  t.columns.flatMap((c, k) =>
    c.type === 'date'
      ? [{ name: c.name, days: t.rows.map((r) => r[k]).filter((v): v is string => typeof v === 'string') }]
      : [],
  );

/** What became of a query, for the model to write it once more: why it did not run, or what it looked for that is not there. */
export async function cameTo(
  came: (sql: string, error?: string) => string,
  x: { sql: string; error?: string },
  told: readonly ToldColumn[],
  run: (sql: string) => Promise<Reckoned>,
): Promise<string> {
  if (x.error) return came(x.sql, x.error);
  const strange = strangeValues(x.sql, told);
  const found = await Promise.all(
    withoutEach(x.sql).map(({ column, query }) =>
      run(query).then(
        (r) => (comesToNothing(r) ? [] : [column]),
        () => [],
      ),
    ),
  );
  return [
    came(x.sql),
    ...strange.map((s) =>
      prompts.table.strange(s.column, s.sought, s.values.map((v) => `'${v.slice(0, VALUE_CHARS)}'`).join(', ')),
    ),
    ...(found.flat().length ? [prompts.table.without(found.flat())] : []),
  ].join(' ');
}

/** A query's result with nothing in it: no row, or one of nothing but noughts and blanks. */
export const comesToNothing = (r: Reckoned): boolean =>
  r.rows.length === 0 || (r.rows.length === 1 && r.rows[0]!.every((v) => v === null || v === 0));

/** Of the first rows of an order, whether those level with the last are there and others follow: "five took ten days" was said of the first five. */
export const firstOf = ({ first }: Reckoned): string[] =>
  first && (first.level || first.more) ? [prompts.table.result.first(first.level, first.more)] : [];

const cell = (v: Cell, cents: boolean): string =>
  v === null ? '' : typeof v === 'number' ? grouped(v, cents) : v.replace(/\s*\|\s*/g, '/');
/** A quantity with its thousands set off; four digits stand as they are: most are a year. */
const grouped = (v: number, cents: boolean): string => {
  const [whole, fraction] = (cents && /\.\d$/.test(String(v)) ? v.toFixed(2) : String(v)).split('.');
  const set = whole!.replace('-', '').length > 4 ? whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : whole!;
  return fraction ? `${set}.${fraction}` : set;
};
/** `cents`: it is reckoned from sums of money, which are written with both their hundredths. */
export const asRows = (r: Reckoned, cents = false): string =>
  [r.columns, ...r.rows.map((row) => row.map((v) => cell(v, cents)))].map((row) => `| ${row.join(' | ')} |`).join('\n');

/**
 * What the tables of these sources (best first) say to a question, reckoned over all their rows; nothing where there is no
 * spreadsheet, the question is none for them, or no query of the model's runs.
 */
export async function reckon(question: string, documentIds: string[]): Promise<FromTables> {
  const out: FromTables = { reckoned: [], parts: new Set() };
  if (!config.tables.on || !question.trim()) return out;
  try {
    const sources = await tablesOf(documentIds);
    for (const t of sources.flatMap((x) => x.tables))
      if (t.passages.size > 1) for (const id of t.passages) out.parts.add(id);
    if (sources.length && config.llm.baseUrl && config.llm.model)
      out.reckoned = await asked.get(JSON.stringify([question, documentIds]), () =>
        atOnce.run(() => reckonFrom(question, sources)),
      );
  } catch (e) {
    log.warn('reckoning from a table failed', { error: errorMessage(e) });
  }
  return out;
}

async function reckonFrom(question: string, sources: TableSource[]): Promise<Reckoning[]> {
  const list: Array<{ name: string; source: TableSource; table: WholeTable }> = [];
  let cells = 0;
  for (const source of sources)
    for (const table of source.tables) {
      cells += table.rows.length * table.columns.length;
      if (list.length < TABLES_MOST && cells <= CELLS_MOST) list.push({ name: `t${list.length + 1}`, source, table });
    }
  if (!list.length) return [];
  const asked = askOf(question, QUESTION_CHARS);
  const shown = describe(list, asked);
  const today = localDay();
  const ask = (before?: string) =>
    chatJson(
      {
        purpose: 'search.table',
        system: prompts.table.system,
        user: prompts.table.user({ tables: shown, question: asked, today, before }),
        maxTokens: 900,
        temperature: 0,
      },
      QueriesReply,
    );
  // Loaded while the model reads: the tables are in place by the time it has written.
  const reckoner = openReckoner(list);
  try {
    const first = await ask();
    const done = await Promise.all(first.queries.map((x) => tried(reckoner, x)));
    // A query that fails, or finds nothing, is written once more with what became of it: a name misspelled, a value that
    // is written another way. So is one that took a month for its first day.
    const days = list.flatMap((l) => daysOf(l.table));
    const months = new Map(done.map((x) => [x, monthsAsDays(x.sql, days, asked)] as const));
    const again = done.filter((x) => 'error' in x || comesToNothing(x.result) || months.get(x)!.length);
    const settled = new Map(done.map((x) => [x.sql, x]));
    if (again.length) {
      const known = list.flatMap((l) => toldInFull(l.table));
      const t = prompts.table;
      const came = await Promise.all(
        again.map((x) =>
          months.get(x)!.length
            ? [x.sql, '→', ...months.get(x)!.map((m) => t.month(m.column, m.month, m.more))].join(' ')
            : cameTo(t.came, x, known, (q) => reckoner.run(q)),
        ),
      );
      const second = await ask(came.join('\n\n')).catch(() => ({ queries: [] }));
      for (const x of again) settled.delete(x.sql);
      for (const x of await Promise.all(second.queries.map((y) => tried(reckoner, y)))) settled.set(x.sql, x);
      // Nothing found twice is an answer: there is none such.
      if (![...settled.values()].some((x) => 'result' in x))
        for (const x of again) if ('result' in x) settled.set(x.sql, x);
    }
    const good = [...settled.values()].flatMap((x) => ('result' in x ? [x] : []));
    return tell(list, good);
  } finally {
    reckoner.close();
  }
}

type Query = { sql: string; says: string };
type Tried = (Query & { result: Reckoned }) | (Query & { error: string });
const tried = (r: ReturnType<typeof openReckoner>, x: Query): Promise<Tried> =>
  r.run(x.sql).then(
    (result) => ({ ...x, result }),
    (e) => ({ ...x, error: errorMessage(e) }),
  );

/** Cells of those left aside that are given as examples. */
const ASIDE_SHOWN = 3;

/**
 * The columns a query names in which something other than one figure or one date is written in some rows: held as
 * nothing, those rows are in no average, no most and no least of it. "Reckoned from all 503 rows" stood over the mean of
 * a column of years where 36 rows said "2013 (1888)", and was answered as the mean of all.
 */
export function setAside(tables: Iterable<Pick<WholeTable, 'columns' | 'rows' | 'written'>>, query: string): string[] {
  return [...tables].flatMap((t) =>
    t.columns.flatMap((c, k) => {
      if (!c.odd?.length || !query.includes(`"${c.name}"`)) return [];
      const odd = new Set(c.odd);
      const n = t.rows.filter(
        (r, i) => (r[k] ?? null) === null && odd.has(t.written(i, k).replace(/\s+/g, ' ').trim()),
      ).length;
      return n
        ? [
            prompts.table.result.aside(
              c.name,
              n,
              c.odd.slice(0, ASIDE_SHOWN).map((v) => v.slice(0, VALUE_CHARS)),
            ),
          ]
        : [];
    }),
  );
}

/** Whether a query names a column of sums of money. */
const ofMoney = (tables: Iterable<WholeTable>, query: string): boolean =>
  [...tables].some((t) => t.columns.some((c) => c.cents && query.includes(c.name)));

/** What came out, told by source: which table it is reckoned from, over how many rows, and what was left aside. */
function tell(
  list: Array<{ name: string; source: TableSource; table: WholeTable }>,
  done: Array<Query & { result: Reckoned }>,
): Reckoning[] {
  const bySource = new Map<string, { source: TableSource; tables: Set<WholeTable>; done: typeof done }>();
  for (const x of done) {
    const used = list.filter(({ name }) => new RegExp(`\\b${name}\\b`).test(x.sql));
    const { source } = used[0] ?? list[0]!;
    const own = bySource.get(source.document_id) ?? { source, tables: new Set(), done: [] };
    for (const u of used.length ? used : [list[0]!]) own.tables.add(u.table);
    own.done.push(x);
    bySource.set(source.document_id, own);
  }
  return [...bySource.values()].map(({ source, tables, done }) => {
    const t = prompts.table.result;
    const sum = (f: (x: WholeTable) => number) => [...tables].reduce((n, x) => n + f(x), 0);
    const [missing, totals] = [sum((x) => x.missing), sum((x) => x.totals.length)];
    return {
      document_id: source.document_id,
      title: source.title,
      sheet: [...tables]
        .map((x) => x.sheet)
        .filter(Boolean)
        .join(', '),
      sql: done.map((x) => x.sql),
      text: [
        [
          t.of(sum((x) => x.rows.length)),
          ...(totals ? [t.totals(totals)] : []),
          ...(missing ? [t.missing(missing)] : []),
        ].join(' '),
        ...done.map(({ sql: query, says, result }) =>
          [
            [says.trim(), ...setAside(tables, query)].join(' '),
            ...(comesToNothing(result) ? [t.nothing] : []),
            ...(result.rows.length ? [asRows(result, ofMoney(tables, query))] : []),
            ...(result.total > result.rows.length ? [t.more(result.total, result.rows.length)] : []),
            ...firstOf(result),
          ]
            .filter(Boolean)
            .join('\n'),
        ),
      ].join('\n\n'),
    };
  });
}
