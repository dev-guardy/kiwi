/**
 * The row of a table a question asks about, told cell by cell with the name of its column beside each.
 *
 * Whoever answers sees a table as lines of text, and has to count the bars to tell which column a cell stands in. Of a
 * row of four columns that holds one mark ("| 등대 점검 지연 | | ◉ | | |") a model says "주의" where the mark stands
 * under "경고", and of twelve years of figures it takes the value of the year before. The name of the column is known to
 * the code that reads the table. Told only of a row the question names, or nearly names: the rest is there to be read.
 * Pure.
 */
import { bigrams, normName } from '../util/text.ts';
import { headed, ROW_UNIT } from './facts.ts';
import { cellOf, readColumns } from './tally.ts';
import { wholeTables } from './whole.ts';

/** With fewer columns than this there is nothing to count. */
const COLUMNS_LEAST = 4;
/** Cells told of a row, and rows of a table: a question that names more asks about the table. */
const CELLS_MOST = 16;
const ROWS_MOST = 3;
/** Which columns may name a row: "부문" and "품목" before its figures. */
const NAMES_IN = 2;
/** A name said in other words ("환수 업무를 게을리하면", "환수업무 해태"): how long it is at least, and how much of it is said. */
const NEARLY_CHARS = 7;
const NEARLY = 0.65;

/** How much of a row's name a question says: over 1 where all of it, the more the longer it is; 0 where too little. */
function saidIn(asked: string, pairs: Map<string, number>, name: string): number {
  const n = normName(name.replace(ROW_UNIT, ''));
  if ([...n].length < 2 || !/\p{L}/u.test(n)) return 0;
  if (asked.includes(n)) return 1 + n.length / 1000;
  if (n.length < NEARLY_CHARS) return 0;
  const own = [...bigrams(n).keys()];
  const share = own.filter((g) => pairs.has(g)).length / own.length;
  return share >= NEARLY ? share : 0;
}

/** The rows of the tables of a passage that a question names, a line to each: "이름 — 열: 값 · 열: 값". */
export function rowsAsked(p: { label: string; text: string }, asked: string): string[] {
  if (!p.text.includes('\n|') && !p.text.startsWith('|')) return [];
  const question = normName(asked);
  const pairs = bigrams(question);
  return wholeTables([{ segment_id: '', label: p.label, page: null, text: p.text }]).flatMap((t) => {
    const columns = readColumns(t);
    if (columns.length < COLUMNS_LEAST || !headed(t, columns)) return [];
    const naming = columns.slice(0, NAMES_IN).filter((c) => c.column.type === 'text');
    if (naming.length === 0) return [];
    const named = t.rows.flatMap((_, r) => {
      const best = naming
        .map((c) => ({ at: c.at, name: t.written(r, c.at), how: saidIn(question, pairs, t.written(r, c.at)) }))
        .reduce((a, b) => (b.how > a.how ? b : a));
      return best.how ? [{ ...best, r }] : [];
    });
    const most = Math.max(0, ...named.map((x) => x.how));
    // "매출총이익" says "매출" as well, and a name said whole leaves out those nearly said.
    const rows = named.filter((x) => (most > 1 ? x.how > 1 && !within(x.name, named) : x.how === most));
    if (rows.length === 0 || rows.length > ROWS_MOST) return [];
    return rows.flatMap(({ r, at, name }) => {
      const cells = columns.flatMap((c) => {
        const value = c.at === at ? '' : cellOf(t.written(r, c.at));
        return value ? [{ name: c.name, value }] : [];
      });
      // Of a row too long to tell, the cells of the columns the question names come first.
      const told =
        cells.length > CELLS_MOST
          ? [...cells].sort((a, b) => Number(names(question, b.name)) - Number(names(question, a.name)))
          : cells;
      const line = told.slice(0, CELLS_MOST).map((c) => `${cellOf(c.name)}: ${c.value}`);
      return line.length ? [`${cellOf(name)} — ${line.join(' · ')}`] : [];
    });
  });
}

const names = (question: string, column: string): boolean => {
  const n = normName(column);
  return n.length > 1 && question.includes(n);
};

/** Whether a name is a part of a longer one the question says as well. */
function within(name: string, named: Array<{ name: string; how: number }>): boolean {
  const n = normName(name);
  return named.some((x) => x.how > 1 && normName(x.name).length > n.length && normName(x.name).includes(n));
}
