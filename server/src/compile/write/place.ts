/**
 * Where on its page a line stands, in the words above it: its headings, the line that a table or a list stands under, the
 * item it is part of, the names of its columns.
 *
 * The verifier is given the lines of a page, and a row of a table says little by itself: "| under 5 million | caution |" is
 * true of one of the two tables of a rule and false of the other, and which one the row is in was said only by the line
 * above the table. Shown the rows alone, it compared the second table with the first one of the passage and "corrected"
 * three right values into wrong ones. Pure.
 */

import { prompts } from '../../content/index.ts';
import { rowCells } from '../../util/table.ts';
import { MARK } from '../markup.ts';
import { isTableRow, isTableRule } from './lines.ts';

/** The most letters of a line that are given as the place of others; of a longer one, its end, which is what leads on. */
const PLACE_CHARS = 120;

const HEADING = /^(#{1,6})\s+(.*)$/;
const ITEM = /^(\s*)(?:[-*+]|\d{1,2}[.)])\s+/;
const EMBED = /^\s*(?:[-*+]\s+)?\{\{[^}]+\}\}\s*$/;

const said = (line: string): string => {
  const plain = line
    .replace(MARK, '')
    .replace(/\[@[a-z0-9_]+\]/g, '')
    .replace(ITEM, '')
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > PLACE_CHARS ? `…${plain.slice(-PLACE_CHARS)}` : plain;
};

export interface Place {
  /** From the outermost: the headings, then the line over the table or list, or the items the line is under. */
  under: string[];
  /** The names of the columns, for a row of a table. */
  columns: string[];
}

export function placeOf(lines: readonly string[], at: number): Place {
  let top = at;
  let columns: string[] = [];
  const row = isTableRow(lines[at] ?? '');
  if (row) {
    while (top > 0 && isTableRow(lines[top - 1]!)) top--;
    if (isTableRule(lines[top + 1] ?? '') && top < at) columns = rowCells(lines[top]!).map(said).filter(Boolean);
  }
  const under: string[] = [];
  let depth = 7;
  let indent = /^\s*/.exec(lines[at] ?? '')![0].length;
  // The line right above a table or a list names what it holds; what stands above that says nothing of it.
  let led = !row && !ITEM.test(lines[at] ?? '');
  for (let i = top - 1; i >= 0 && depth > 2; i--) {
    const line = lines[i]!;
    if (!line.trim()) continue;
    const heading = HEADING.exec(line);
    if (heading) {
      led = true;
      if (heading[1]!.length >= depth) continue;
      depth = heading[1]!.length;
      under.unshift(said(heading[2]!));
      continue;
    }
    if (led) continue;
    const item = ITEM.exec(line);
    if (isTableRow(line) || EMBED.test(line)) led = true;
    else if (item && !row && item[1]!.length >= indent) continue;
    else {
      under.unshift(said(line));
      // An item may stand under another, and the list of them under a line of its own.
      if (item) indent = item[1]!.length;
      led = !item || row;
    }
  }
  return { under: under.filter(Boolean), columns };
}

/** A place as a reader of the lines is told of it; nothing for a line that stands under nothing. */
export const placeShown = (p: Place | null | undefined): string =>
  p && (p.under.length > 0 || p.columns.length > 0) ? prompts.verify.place(p.under, p.columns) : '';
