/**
 * The first rows of a query, with every row level with the last of them.
 *
 * "Which took longest?" is answered from the first five in that order. Seven cases had taken ten days; the query showed
 * five, and the answer said that there were five. SQLite has no "with ties", so the query is read for what it is ordered
 * by: its own first rows are given, and after them those that stand no lower. Pure.
 */

/** Rows given beyond the limit, at the most: with more than this level, the order says nothing and the limit stands. */
const LEVEL_MOST = 40;

interface Word {
  word: string;
  from: number;
  to: number;
}

/** The words of a statement that stand in no quotes and no brackets, and the commas among them. */
function outerWords(sql: string): Word[] {
  const out: Word[] = [];
  let depth = 0;
  for (const m of sql.matchAll(
    /'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|--[^\n]*|\/\*[\s\S]*?\*\/|[()]|,|[\p{L}\p{N}_]+/gu,
  )) {
    if (m[0] === '(') depth++;
    else if (m[0] === ')') depth--;
    else if (depth === 0 && /^[\p{L}\p{N}_,]/u.test(m[0]))
      out.push({ word: m[0].toLowerCase(), from: m.index, to: m.index + m[0].length });
  }
  return out;
}

export interface Leveled {
  /** The statement without a limit of its own but one that leaves room for those level with the last. */
  sql: string;
  limit: number;
  /** What it is ordered by first, as a column of its result: its place, its name, or a column put in for it at the end. */
  by: { place: number } | { name: string } | 'last';
}

const NAME = /^(?:[\p{L}\p{N}_]+\s*\.\s*)?(?:"((?:[^"]|"")+)"|([\p{L}_][\p{L}\p{N}_]*))$/u;

/** The ways to run a query that takes the first of an order so that none level with the last is left out, the plainest first; none for any other query. */
export function withLevel(sql: string): Leveled[] {
  const words = outerWords(sql);
  const last = words.findLastIndex((w) => w.word === 'limit');
  const count = words[last + 1];
  if (last < 0 || !count || last + 2 !== words.length || !/^\d+$/.test(count.word)) return [];
  if (words.some((w) => /^(?:union|intersect|except)$/.test(w.word))) return [];
  const order = words.findLastIndex((w, i) => w.word === 'order' && words[i + 1]?.word === 'by');
  const select = words.findLastIndex((w) => w.word === 'select');
  const source = words.findIndex((w, i) => i > select && w.word === 'from');
  if (order < 0 || order > last || select < 0 || source < 0 || source > order) return [];
  const comma = words.find((w, i) => i > order && w.word === ',');
  const term = sql
    .slice(words[order + 1]!.to, comma && comma.from < words[last]!.from ? comma.from : words[last]!.from)
    .trim()
    .replace(/\s+nulls\s+(?:first|last)$/i, '')
    .replace(/\s+(?:asc|desc)$/i, '')
    .trim();
  const limit = Number(count.word);
  const roomy = `${sql.slice(0, words[last]!.from)}limit ${limit + LEVEL_MOST + 1}`;
  const name = NAME.exec(term);
  const added: Leveled[] =
    words[select + 1]?.word === 'distinct'
      ? []
      : [
          {
            sql: `${roomy.slice(0, words[source]!.from).trimEnd()}, (${term}) as "level with" ${roomy.slice(words[source]!.from)}`,
            limit,
            by: 'last',
          },
        ];
  if (/^\d+$/.test(term)) return [{ sql: roomy, limit, by: { place: Number(term) - 1 } }];
  if (name) return [{ sql: roomy, limit, by: { name: (name[1] ?? name[2]!).replace(/""/g, '"') } }, ...added];
  return added;
}

/** The rows a limit gives and those level with the last of them, by what they are ordered by; the limit's alone where too many are. */
export function levelRows<T>(rows: readonly T[], limit: number, key: (row: T) => unknown): T[] {
  const at = rows[limit - 1] === undefined ? undefined : key(rows[limit - 1]!);
  if (at === undefined || at === null) return rows.slice(0, limit);
  let n = limit;
  while (n < rows.length && key(rows[n]!) === at) n++;
  return rows.slice(0, n - limit > LEVEL_MOST ? limit : n);
}
