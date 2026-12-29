/**
 * The head of a table as the parsers write one: rows of cells between bars, a cell that covers several
 * columns written once for every column it covers. Pure.
 */

/** The cells of a row, as written. */
export const rowCells = (row: string): string[] =>
  row
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());

/**
 * Whether a row leaves its columns to be named under it: it holds a cell over several of them (the same words in the
 * cell beside it, or the mark that a long text goes on), or it is one cell as wide as the table, its title.
 */
const spansColumns = (row: string): boolean => {
  const cells = rowCells(row);
  return cells.length === 1 || cells.some((c, i) => i > 0 && cells[i - 1] !== '' && (c === '〃' || cells[i - 1] === c));
};

/** The most rows a head runs to. */
export const HEAD_ROWS = 3;

/**
 * A cell with more letters than this names no column (the longest are the questions of a survey): the table was drawn
 * around a text, as a frame, and its first row is the first page of it. Said again at the head of every part the text is
 * cut into, six thousand letters stood before each part, and its size was twice what a passage may be.
 */
const HEAD_CELL_CHARS = 500;
const namesColumns = (row: string): boolean => rowCells(row).every((c) => c.length <= HEAD_CELL_CHARS);

/**
 * How many of a table's rows, from its first, are its head: the first, and one more for as long as the row
 * above holds a cell over several columns; none that holds a text (HEAD_CELL_CHARS). "Measure | Measure | Measure" names a group; which of its columns
 * is which stands in the row under it. A table cut in two that carried the first row alone showed its marks
 * under columns nobody named: asked which measure a finding draws, in a table of marks under such a head,
 * the answering model named the column beside the right one (docs/COMPARISON.md).
 */
export function headRows(rows: string[]): number {
  const over = rowsOverHead(rows);
  let n = over;
  while (
    n < Math.min(over + HEAD_ROWS, rows.length) &&
    namesColumns(rows[n]!) &&
    (n === over || spansColumns(rows[n - 1]!))
  )
    n++;
  return n;
}

/** Rows that may stand over the head of a table, and the columns it has at the least where any do. */
const OVER_MOST = 4;
/** The most rows from a table's first to the last of its head. */
export const HEAD_WITHIN = OVER_MOST + HEAD_ROWS;
const OVER_COLUMNS = 4;
const ENTRY = /^[\d\s.,:/%()+\-–−△▲년월일시분]+$/;

/**
 * The rows over a table's head that say something of the whole of it: who keeps the register and as of when, in the
 * first cell and the last ("| Front office | | | | | as of 26 Dec |"). They hold a few of its cells, and the row under
 * them names its columns, each by a name of its own. Taken for the head, they left every part of the table but its first
 * without the names of its columns.
 */
export function rowsOverHead(rows: string[]): number {
  const first = rows.slice(0, OVER_MOST + 1).map(rowCells);
  const width = Math.max(0, ...first.map((r) => r.length));
  if (width < OVER_COLUMNS) return 0;
  const held = (cells: string[]) => cells.filter(Boolean);
  const over = first.findIndex((r) => held(r).length * 3 > width);
  if (over < 1) return 0;
  const names = held(first[over]!);
  const each = new Set(names).size === names.length && !names.some((c) => ENTRY.test(c) || c === '〃');
  return each && names.length * 3 >= width * 2 ? over : 0;
}

/** A row of one cell in a table of several, longer than this, is a note in it and not the name of a section. */
const SECTION_CHARS = 80;
/** Whether a row names the section of its table that the rows under it belong to ("| 2. 시청각기록물 |"). */
const namesSection = (row: string): boolean => row.length <= SECTION_CHARS && rowCells(row).length === 1;

/**
 * The rows of a table that its row `at` is read under: its head, and the row above it that names its section. Where the
 * table is cut before `at`, they are what the rest of it has to say again.
 */
export function rowsAbove(rows: string[], at: number): number[] {
  const head = headRows(rows.slice(0, at));
  const out = Array.from({ length: head }, (_, k) => k);
  if (at < rows.length && namesSection(rows[at]!)) return out;
  for (let k = at - 1; k >= head; k--) if (namesSection(rows[k]!)) return [...out, k];
  return out;
}
