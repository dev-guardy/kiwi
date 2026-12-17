/** Table helpers shared by the formats that can tell where a table's cells are. */
import { withoutPictures } from './cell-pictures.ts';

export interface TableCell {
  /** Paragraphs of the cell, in order. */
  paras: string[];
  rowSpan: number;
  colSpan: number;
}

/**
 * Lay rows of cells out on a grid with merged cells expanded: a cell spanning three
 * rows has its text repeated in each of them. A reader, a search index and a
 * language model all handle "교통국 | 동부사업소 | 견인1팀" on every row far better
 * than a value that appears once and silently applies to the rows below it.
 *
 * A short label is repeated in every cell it spans; a long text is given once and
 * the cells it also covers hold "〃".
 */
export function expandCells(rows: TableCell[][]): string[][] {
  const grid: string[][] = [];
  /** Row `i` of the grid, begun when no cell has reached it yet. */
  const rowAt = (i: number): string[] => {
    grid[i] ??= [];
    return grid[i];
  };
  rows.forEach((row, r) => {
    const line = rowAt(r);
    let c = 0;
    for (const cell of row) {
      while (line[c] !== undefined) c++;
      const value = cell.paras.join(' ');
      // A picture is shown once, where its cell starts; the rows it also covers repeat only its words.
      const words = withoutPictures(value).trim();
      for (let dr = 0; dr < cell.rowSpan; dr++) {
        const target = rowAt(r + dr);
        for (let dc = 0; dc < cell.colSpan; dc++)
          target[c + dc] = dr === 0 && dc === 0 ? value : words.length <= 30 ? words : '〃';
      }
      c += cell.colSpan;
    }
  });
  const width = grid.reduce((n, r) => Math.max(n, r.length), 0);
  return grid.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ''));
}

/**
 * Whether each row holds one thing at most: a box drawn round text, not a table. Nothing in it stands beside
 * anything else (a frame round a note, a banner whose emblem leaves its cell empty beside the title, a list set in
 * rulings), so its rows are the lines of text they hold. `rows` gives what each cell holds, '' for nothing.
 */
export const oneThingEach = (rows: string[][]): boolean =>
  rows.every((row) => new Set(row.map((c) => c.trim()).filter((c) => c && c !== '〃')).size <= 1);

/** The one thing each row of a box drawn round text holds (oneThingEach), its rows of nothing left out. */
export const boxedLines = (rows: string[][]): string[] =>
  rows.flatMap((row) => row.map((c) => c.trim()).find((c) => c && c !== '〃') ?? []);

/** A table row as one line of text. The same form is used in articles. */
export const rowLine = (cells: string[]) => `| ${cells.map((c) => c.replace(/\|/g, '/')).join(' | ')} |`;
