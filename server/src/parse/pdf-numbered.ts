/**
 * Pages whose lines are numbered in the margin, as a bill, a court's record or a manuscript under review is printed: the
 * numbers are the page's and no part of what it says. Read with the text they stood in every line of it ("7 lamps are
 * lit at / 8 dusk"), and the headings were "15 FORM" and "3 FRASTRUCTURE". Pure.
 */
import type { RowItem } from './pdf-rows.ts';

/** Lines numbered on a page at the least, and the share of its lines, where each is numbered and not every fifth. */
const LINES_LEAST = 5;
const OF_LINES = 0.6;
/** Of the steps from one number to the next, this share is the same. */
const IN_STEP = 0.9;
/** Numbers of a margin end at one place, or start at one, within this many units. */
const IN_MARGIN = 2.5;
/** The text beside a number is a line of words: two of its words stand no further apart than this, in heights of a letter. */
const APART = 1.5;
const OF_WORDS = 0.6;
/** Pages numbered so at the least, and of the pages with text enough. */
const PAGES_LEAST = 2;
const OF_PAGES = 0.5;

interface Row<T> {
  y: number;
  items: T[];
}

function rowsOf<T extends RowItem>(items: readonly T[]): Array<Row<T>> {
  const rows: Array<Row<T>> = [];
  for (const it of items.filter((x) => x.str.trim()).sort((a, b) => b.y - a.y || a.x - b.x)) {
    const row = rows.at(-1);
    if (row && Math.abs(row.y - it.y) <= Math.max(2, it.h * 0.4)) row.items.push(it);
    else rows.push({ y: it.y, items: [it] });
  }
  for (const r of rows) r.items.sort((a, b) => a.x - b.x);
  return rows;
}

const inWords = (items: readonly RowItem[]): boolean =>
  items.every((it, i) => !i || it.x - (items[i - 1]!.x + items[i - 1]!.w) <= Math.max(it.h, 1) * APART);

/** The numbers in the margin of one page; undefined where its lines are not numbered. */
function marginOf<T extends RowItem>(items: readonly T[]): T[] | undefined {
  const rows = rowsOf(items);
  const firsts = rows.flatMap((r) => {
    const [it, next] = r.items;
    return /^\d{1,4}$/.test(it!.str.trim()) && (!next || next.x > it!.x + it!.w) ? [{ it: it!, row: r }] : [];
  });
  let margin: typeof firsts = [];
  for (const at of firsts)
    for (const edge of [(i: T) => i.x + i.w, (i: T) => i.x]) {
      const level = firsts.filter((f) => Math.abs(edge(f.it) - edge(at.it)) <= IN_MARGIN);
      if (level.length > margin.length) margin = level;
    }
  if (margin.length < LINES_LEAST) return undefined;
  const numbers = margin.map((f) => Number(f.it.str.trim()));
  const steps = numbers.slice(1).map((n, i) => n - numbers[i]!);
  const step = steps.toSorted((a, b) => a - b)[steps.length >> 1]!;
  if (step < 1 || steps.filter((s) => s === step).length < steps.length * IN_STEP) return undefined;
  if (step === 1 && margin.length < rows.length * OF_LINES) return undefined;
  const beside = margin.filter((f) => f.row.items.length > 1);
  if (!beside.length || beside.filter((f) => inWords(f.row.items.slice(1))).length < beside.length * OF_WORDS)
    return undefined;
  // It is the margin: the text of the page stands to the right of it.
  const left = Math.min(...margin.map((f) => f.it.x + f.it.w));
  const texts = rows.filter((r) => !margin.some((f) => f.row === r));
  if (texts.filter((r) => r.items[0]!.x < left).length > rows.length * (1 - IN_STEP)) return undefined;
  return margin.map((f) => f.it);
}

/** The pages without the numbers of their lines, where the document numbers them. */
export function withoutLineNumbers<T extends RowItem>(pages: ReadonlyArray<readonly T[]>): T[][] {
  const margins = pages.map(marginOf);
  const found = margins.filter(Boolean).length;
  const full = pages.filter((p) => rowsOf(p).length >= LINES_LEAST * 2).length;
  if (found < PAGES_LEAST || found < full * OF_PAGES) return pages.map((p) => [...p]);
  return pages.map((p, i) => {
    const drop = new Set(margins[i]);
    return drop.size ? p.filter((it) => !drop.has(it)) : [...p];
  });
}
