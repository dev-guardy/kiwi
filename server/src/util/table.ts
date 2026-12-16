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

/** Whether a row holds a cell over several columns: the same words in the cell beside it. */
const spansColumns = (row: string): boolean => {
  const cells = rowCells(row);
  return cells.some((c, i) => c !== '' && i > 0 && cells[i - 1] === c);
};

/** The most rows a head runs to. */
export const HEAD_ROWS = 3;

/**
 * How many of a table's rows, from its first, are its head: the first, and one more for as long as the row
 * above holds a cell over several columns. "Measure | Measure | Measure" names a group; which of its columns
 * is which stands in the row under it. A table cut in two that carried the first row alone showed its marks
 * under columns nobody named: asked which measure a finding draws, in a table of marks under such a head,
 * the answering model named the column beside the right one (docs/COMPARISON.md).
 */
export function headRows(rows: string[]): number {
  let n = Math.min(1, rows.length);
  while (n > 0 && n < HEAD_ROWS && n < rows.length && spansColumns(rows[n - 1]!)) n++;
  return n;
}
