/**
 * A table as a file for a spreadsheet. It opens as UTF-8 (the mark at its start), and a cell that a spreadsheet would
 * take for a formula is written as text: what stands in a source must not run on the reader's machine. Pure.
 */
type Cell = string | number | null | undefined;

const cell = (v: Cell): string => {
  if (typeof v === 'number') return String(v);
  const s = v ?? '';
  const text = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export const csvOf = (rows: ReadonlyArray<readonly Cell[]>): string =>
  `\ufeff${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
