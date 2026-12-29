/**
 * The title a chapter opens with, set in a drawn box ("3장 별자리와 계절" on a blue band, its number in a ring).
 *
 * Such a box is found as a drawing, and the words of a drawing are kept with its picture: the chapter had no heading,
 * and its sections went on under the last chapter that had one. A box that holds a title and nothing else is read as
 * the text it is.
 */

/** Text as the page places it. */
interface Run {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Letters this many times larger than the page's text are a title's. */
const TITLE_SCALE = 1.6;
/** What a title comes to: letters in all, and lines (the title, its rest, the same in another language). */
const TITLE_LETTERS = 160;
const TITLE_LINES = 4;
/** What numbers a part: "3", "3장", "제3장", "Chapter 3", "Ⅲ", "03". */
const NUMBER = /^(?:제\s*)?(?:\d{1,2}|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]|[IVX]{1,4})(?:\s*[장편부절.])?$|^(?:chapter|part)\s*\d{1,2}$/i;
const UNIT = /^[장편부절]$/;

const letters = (s: string) => (s.match(/\p{L}/gu) ?? []).length;

/** The size most of the letters are set in. */
export function textSize(runs: ReadonlyArray<{ str: string; h: number }>): number {
  const by = new Map<number, number>();
  for (const r of runs) {
    const size = Math.round(r.h * 2) / 2;
    if (size > 0) by.set(size, (by.get(size) ?? 0) + r.str.trim().length);
  }
  return [...by].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
}

/**
 * Where the words of a drawn box are to be read as text, when they are a title and nothing else: the runs that move,
 * with their new places. A number set beside the title across its lines goes in front of the first of them. Undefined for
 * any other drawing. `text` is the size of the page's own text.
 */
export function titleInBox<T extends Run>(
  within: readonly T[],
  text: number,
): Array<{ run: T; x: number; y: number }> | undefined {
  const runs = within.filter((r) => r.str.trim());
  if (!runs.length || !text) return undefined;
  const all = runs.map((r) => r.str).join('');
  if (letters(all) > TITLE_LETTERS) return undefined;
  const isNumber = (r: T) => NUMBER.test(r.str.trim()) || UNIT.test(r.str.trim());
  const named = runs.filter((r) => !isNumber(r));
  const numbers = runs.filter(isNumber).sort((a, b) => a.x - b.x);
  const large = named.filter((r) => r.h >= text * TITLE_SCALE);
  if (!large.length || letters(large.map((r) => r.str).join('')) < 2) return undefined;
  // Mostly title: a chart's few large figures stand among small words, and a figure in large print is what it says.
  if (letters(large.map((r) => r.str).join('')) * 2 < letters(named.map((r) => r.str).join(''))) return undefined;
  if (named.some((r) => !letters(r.str) && /\d/.test(r.str))) return undefined;
  const lines: T[][] = [];
  for (const r of [...named].sort((a, b) => b.y - a.y)) {
    const at = lines.find((l) => Math.abs(l[0]!.y - r.y) <= Math.max(l[0]!.h, r.h) * 0.4);
    if (at) at.push(r);
    else lines.push([r]);
  }
  if (lines.length > TITLE_LINES) return undefined;
  // One title: every line of it starts where the first does, or stands in the middle under it.
  const left = (l: T[]) => Math.min(...l.map((r) => r.x));
  const right = (l: T[]) => Math.max(...l.map((r) => r.x + r.w));
  const first = lines[0]!;
  const size = Math.max(...first.map((r) => r.h));
  const aligned = lines.every(
    (l) =>
      Math.abs(left(l) - left(first)) <= size * 1.5 ||
      Math.abs(left(l) + right(l) - left(first) - right(first)) <= size * 3,
  );
  if (!aligned || numbers.length > 3) return undefined;
  if (!numbers.length) return [];
  // The number stands left of the title, or over it.
  if (numbers.some((n) => n.x + n.w > left(first) + size && n.y < first[0]!.y)) return undefined;
  let x = left(first) - size * 0.3;
  const moved: Array<{ run: T; x: number; y: number }> = [];
  for (const n of [...numbers].reverse()) {
    x -= n.w;
    moved.push({ run: n, x, y: first[0]!.y });
  }
  return moved;
}
