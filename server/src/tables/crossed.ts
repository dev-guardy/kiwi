import type { Cell } from './whole.ts';

/**
 * What a count over two things at once comes to for each of the first: how many are a person's, and of what subjects.
 *
 * Grouped by person and subject, a register gives a hundred and sixty rows, of which the first sixty are shown, in the
 * order of the alphabet. Asked what each person mostly asks about, a model told who asks the most and left the
 * subjects out. Gathered here, every person has one row, and the busiest come first.
 */
export interface Crossed {
  /** The columns, as the query names them. */
  each: string;
  by: string;
  rows: Array<Group & { values: Group[]; rest?: Left }>;
  rest?: Left & { most: number };
  /** All of the first, with how many each has: `rows` are those told of one by one. */
  every: Group[];
}
/** One of what a count is by, and its count. */
export interface Group {
  name: string;
  count: number;
}
interface Left {
  values: number;
  count: number;
}

const EACH_SHOWN = 12;
/** Months and years are a line of time, of which the last are shown where they are not all. */
const DATES_SHOWN = 24;
const VALUES_SHOWN = 5;
/** Fewer rows than so many are read at a glance. */
const LEAST = 4;

const COUNT = /\bcount\s*\((?:[^()]|\([^()]*\))*\)(?:\s+as\s+(?:"([^"]+)"|([^\s,"()]+)))?/i;
const LIMIT = /\s+limit\s+\d+(?:\s+offset\s+\d+)?\s*;?\s*$/i;
/** Years and days go in their own order, whatever the count. */
const DATED = /^\d{4}(?:-\d{2}){0,2}$/;

/** The query whose rows are to be gathered, all of them; undefined where it counts nothing or leaves some out. Pure. */
export const crossable = (sql: string): string | undefined =>
  COUNT.test(sql) && /\bgroup\s+by\b/i.test(sql) && !/\bhaving\b/i.test(sql) ? sql.replace(LIMIT, '') : undefined;

type Rows = { columns: readonly string[]; rows: ReadonlyArray<readonly Cell[]> };

/** Which column the count is, and which say what is counted. */
const columnsOf = (sql: string, { columns, rows }: Rows): { at: number; of: number[] } => {
  const said = COUNT.exec(sql);
  const called = said?.[1] ?? said?.[2] ?? said?.[0];
  const at = columns.findIndex((c) => c.toLowerCase() === called?.toLowerCase());
  return { at, of: columns.flatMap((_, k) => (k === at || rows.some((r) => typeof r[k] === 'number') ? [] : [k])) };
};

/** Rows counted by one thing: each with its count, in the order asked for; undefined where that is not what they are. Pure. */
export function groups(sql: string, result: Rows): Group[] | undefined {
  const { at, of } = columnsOf(sql, result);
  if (at < 0 || of.length !== 1) return undefined;
  const all = result.rows.flatMap((row): Group[] => {
    const [name, count] = [row[of[0]!], row[at]];
    return typeof name === 'string' && name && typeof count === 'number' ? [{ name, count }] : [];
  });
  return new Set(all.map((x) => x.name)).size === all.length ? all : undefined;
}

/** Rows counted by two things, gathered by the first; undefined where that is not what they are. Pure. */
export function crossed(sql: string, result: Rows, unsaid: string): Crossed | undefined {
  const { columns, rows } = result;
  const {
    at,
    of: [a, b],
  } = columnsOf(sql, result);
  if (at < 0 || a === undefined || b === undefined || rows.length < LEAST) return undefined;
  const nameOf = (v: Cell | undefined) => (v === null || v === undefined || v === '' ? unsaid : String(v));
  const by = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const [name, value, n] = [nameOf(row[a]), nameOf(row[b]), row[at]];
    const of = by.get(name) ?? new Map<string, number>();
    // The same two twice over is a count by three things.
    if (typeof n !== 'number' || of.has(value)) return undefined;
    by.set(name, of.set(value, n));
  }
  if (by.size < 2 || by.size === rows.length) return undefined;
  const sum = (of: Iterable<number>) => [...of].reduce((n, x) => n + x, 0);
  const dated = [...by.keys()].every((name) => name === unsaid || DATED.test(name));
  const all = [...by]
    .map(([name, of]) => ({
      name,
      count: sum(of.values()),
      values: [...of].map(([value, count]) => ({ name: value, count })).sort((x, y) => y.count - x.count),
    }))
    .sort(
      (x, y) =>
        Number(x.name === unsaid) - Number(y.name === unsaid) ||
        (dated ? x.name.localeCompare(y.name) : y.count - x.count),
    );
  const shown = dated ? all.slice(-DATES_SHOWN) : all.slice(0, EACH_SHOWN);
  const left = all.filter((x) => !shown.includes(x));
  return {
    each: columns[a]!,
    by: columns[b]!,
    every: all.flatMap(({ name, count }) => (name === unsaid ? [] : [{ name, count }])),
    rows: shown.map(({ values, ...x }) => {
      const most = shownOf(values);
      const rest = values.slice(most);
      return {
        ...x,
        values: values.slice(0, most),
        ...(rest.length ? { rest: { values: rest.length, count: sum(rest.map((v) => v.count)) } } : {}),
      };
    }),
    ...(left.length
      ? {
          rest: {
            values: left.length,
            count: sum(left.map((x) => x.count)),
            most: Math.max(...left.map((x) => x.count)),
          },
        }
      : {}),
  };
}

/** How many values are shown: those level with the first all are, up to twice as many, and one left over is as well. */
function shownOf(values: ReadonlyArray<{ count: number }>): number {
  const level = values.filter((v) => v.count === values[0]!.count).length;
  const shown = Math.max(VALUES_SHOWN, Math.min(level, VALUES_SHOWN * 2));
  return values.length === shown + 1 ? shown + 1 : shown;
}
