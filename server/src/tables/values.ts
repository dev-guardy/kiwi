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
