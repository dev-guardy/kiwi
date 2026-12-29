/**
 * What a query looked for in a column that holds nothing of the kind. A model shown that "Kind" is 'ticket', 'finding' or
 * 'complaint' still writes "Kind" = 'feedback record' when the question says so, finds no row, and told only that there was
 * none writes it again. Told which value is not there and which are, it takes the one that is meant.
 */
export interface ToldColumn {
  name: string;
  /** Every value it holds, where all of them were told; a column with more than that is left out. */
  values: readonly string[];
}
export interface Strange {
  column: string;
  sought: string;
  values: readonly string[];
}

const VALUE = `'(?:[^']|'')*'`;
const bare = (literal: string): string => literal.slice(1, -1).replace(/''/g, "'");

const strangeOf = (
  listed: string[],
  strange: (sought: string, held: (v: string) => boolean) => void,
  values: readonly string[],
): void => {
  if (!listed.some((l) => values.includes(l))) for (const l of listed) strange(l, (x) => x === l);
};

/**
 * A query once for each column it sets a condition on, without that condition: the one that finds something says which
 * condition nothing met. A query that looked for open cases in a source of a name made up for it was put right in its
 * state, where nothing was wrong, and found none again. Pure.
 */
export function withoutEach(query: string): Array<{ column: string; query: string }> {
  const where = /\bwhere\b/i.exec(query);
  if (!where) return [];
  const [head, rest] = [query.slice(0, where.index), query.slice(where.index)];
  const conditions = (name: string) =>
    new RegExp(
      `(?:\\w+\\()?(?:\\w+\\.)?${name}(?:\\s*,\\s*\\d+)*\\)?(?:\\s*(?:={1,2}|!=|<>)\\s*${VALUE}|\\s+(?:not\\s+)?like\\s+${VALUE}|\\s+(?:not\\s+)?in\\s*\\([^)]*\\))`,
      'gi',
    );
  const columns = [...new Set([...rest.matchAll(conditions('"([^"]+)"'))].map((m) => m[1]!))];
  if (columns.length < 2) return [];
  return columns.map((column) => ({
    column,
    query: head + rest.replace(conditions(`"${column.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`), '1 = 1'),
  }));
}

/** A column of dates, with its days, each once. */
export interface DayColumn {
  name: string;
  days: readonly string[];
}

/** The first of a month with other days of a column in it: the month cannot be told from its first day there. */
export const monthOfDays = (days: readonly string[]): string | undefined => {
  const seen = new Set<string>();
  for (const d of new Set(days.map((x) => x.slice(0, 10)))) {
    if (seen.has(d.slice(0, 7))) return d.slice(0, 7);
    seen.add(d.slice(0, 7));
  }
  return undefined;
};

/** The first day of a month, said in a question: "on 1 March", "3월 1일"; and not "1분기". */
const FIRST_DAY = /(?<![\d\p{L}])0?1(?!\d|\s?(?:분기|quart|trim))/iu;

/**
 * The months a query takes for their first day. Over a column called "Month" that holds days, "what was spent in
 * February" was written "Month" = '2025-02-01' every time, and the rent, paid on the first, given for all of it. Pure.
 */
export function monthsAsDays(
  query: string,
  columns: readonly DayColumn[],
  question: string,
): Array<{ column: string; month: string; more: number }> {
  if (FIRST_DAY.test(question)) return [];
  return columns.flatMap(({ name, days }) => {
    const column = `"${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\)?`;
    const first = `'(\\d{4}-\\d{2})-01'`;
    const taken = [
      ...query.matchAll(new RegExp(`${column}\\s*(?:={1,2}|<=)\\s*${first}`, 'g')),
      ...query.matchAll(new RegExp(`${column}\\s+between\\s+${VALUE}\\s+and\\s+${first}`, 'gi')),
      ...[...query.matchAll(new RegExp(`${column}\\s+in\\s*\\(([^)]*)\\)`, 'gi'))].flatMap((m) => [
        ...m[1]!.matchAll(new RegExp(first, 'g')),
      ]),
    ];
    return [...new Set(taken.map((m) => m[1]!))].flatMap((month) => {
      const more = new Set(days.map((d) => d.slice(0, 10)).filter((d) => d.startsWith(month) && !d.endsWith('-01')));
      return more.size ? [{ column: name, month, more: more.size }] : [];
    });
  });
}

/** The values a query asks of such a column that it does not hold, each once. Pure. */
export function strangeValues(query: string, columns: readonly ToldColumn[]): Strange[] {
  const out = new Map<string, Strange>();
  for (const { name, values } of columns) {
    const column = `"${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\)?`;
    const strange = (sought: string, held: (v: string) => boolean) => {
      if (sought && !values.some(held)) out.set(`${name}|${sought}`, { column: name, sought, values });
    };
    for (const m of query.matchAll(new RegExp(`${column}\\s*={1,2}\\s*(${VALUE})`, 'g'))) {
      const v = bare(m[1]!);
      strange(v, (x) => x === v);
    }
    // Of a list, one that is there is enough: the others are not why nothing was found.
    for (const m of query.matchAll(new RegExp(`${column}\\s+in\\s*\\(([^)]*)\\)`, 'gi')))
      strangeOf((m[1]!.match(new RegExp(VALUE, 'g')) ?? []).map(bare), strange, values);
    for (const m of query.matchAll(new RegExp(`${column}\\s+like\\s+(${VALUE})`, 'gi'))) {
      const part = bare(m[1]!)
        .replace(/^%+|%+$/g, '')
        .toLowerCase();
      strange(part, (x) => x.toLowerCase().includes(part));
    }
  }
  return [...out.values()];
}
