/**
 * The rows of a page put as they are read: what a page sets beside its lines and not on them. A mark of a note stands a
 * little above its line, and the "Q" of a question in large letters beside the middle of its lines. By their height alone
 * they are rows of their own, or run into the second line of what they open. Pure.
 */
import { raised } from '../util/raised.ts';

export interface RowItem {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
  font?: string;
  /** A large mark set beside the text of its line ("Q7", "A"): it says nothing of how large the line is printed. */
  hung?: boolean;
}

/** Figures set above a line and smaller than its letters: a power, or the mark of a note. */
const RAISED_MARK = /^[\d\s,，.*†‡§()+\-−–~∼]{1,14}$/;
/** They are this much smaller than the letters beside them, and stand this far above their line, in heights of those. */
const RAISED_SIZE = 0.8;
const RAISED_BY = [0.15, 0.75] as const;

/**
 * Rows with the figures set high over them put where they stand: a mark a little above its line reads as a line of its
 * own, and a guide with a note to each second sentence had a paragraph cut at every one of them.
 */
export function withRaised<T extends RowItem>(rows: T[][]): T[][] {
  const base = (row: T[]) => row.reduce((most, it) => (it.str.trim() && it.h > most.h ? it : most), row[0]!);
  const over = (it: T, line: T) => {
    const by = (it.y - line.y) / line.h;
    return it.h <= line.h * RAISED_SIZE && by >= RAISED_BY[0] && by <= RAISED_BY[1];
  };
  const high = (it: T): T => ({ ...it, str: raised(it.str) });
  const out: T[][] = [];
  let marks: T[] = [];
  for (const row of rows) {
    const line = base(row);
    const [left, right] = [Math.min(...row.map((it) => it.x)), Math.max(...row.map((it) => it.x + it.w))];
    const own = row.map((it) => (it !== line && RAISED_MARK.test(it.str) && over(it, line) ? high(it) : it));
    // Marks waiting from the row above stand over this one, or are a row themselves.
    const here = marks.filter((it) => over(it, line) && it.x >= left && it.x <= right + line.h);
    const apart = marks.filter((it) => !here.includes(it));
    if (apart.length) out.push(apart);
    marks = [];
    if (!here.length && row.every((it) => RAISED_MARK.test(it.str))) marks = own;
    else out.push([...own, ...here.map(high)]);
  }
  if (marks.length) out.push(marks);
  return out;
}

/** A mark hung beside a paragraph is this short, and this much larger than the letters beside it. */
const HUNG_CHARS = 5;
const HUNG_LARGER = 1.2;
/** The lines a mark is hung beside stand this near one another, in heights of their letters, and start at one place. */
const HUNG_STEP = 2.4;
const HUNG_EDGE = 3;
/** A mark between two lines is hung beside the nearer, this near to it, in heights of the mark. */
const HUNG_NEAR = 1.3;
/** The first of them is at most this far above the mark's own line, in heights of the mark. */
const HUNG_ABOVE = 2;

const isMark = (items: readonly RowItem[]): boolean => {
  const said = items.map((it) => it.str.trim()).join('');
  return said.length <= HUNG_CHARS && /^[\p{L}\p{N}]+[.)]?$/u.test(said);
};

/**
 * Marks hung beside a paragraph ("Q7" in large letters, "A", a number in a circle) read before its first line. Set level
 * with the middle of a question of two lines they stood between them: "등대 불이 꺼졌는데 / Q7 누구에게 알리나요?".
 */
export function hungAtTheirFirstLine<T extends RowItem>(rows: T[][]): T[][] {
  const out = rows.map((row) => [...row].sort((a, b) => a.x - b.x));
  const worded = (row: T[] | undefined) => (row ?? []).filter((it) => it.str.trim());
  for (const [i, row] of out.entries()) {
    const words = worded(row);
    if (!words.length) continue;
    // The text it is hung beside: the words after it on its own line, or on the nearer of the lines above and below.
    const near = [i - 1, i + 1]
      .filter((k) => worded(out[k]).length)
      .sort((a, b) => Math.abs(worded(out[a])[0]!.y - words[0]!.y) - Math.abs(worded(out[b])[0]!.y - words[0]!.y));
    const lowest = Math.min(...words.map((it) => it.h));
    let n = 0;
    while (n < words.length - 1 && words[n]!.h >= lowest * HUNG_LARGER) n++;
    let at = i;
    if (!n || isMark(words)) {
      const beside = near.find((k) => worded(out[k])[0]!.h * HUNG_LARGER <= lowest);
      if (beside === undefined || Math.abs(worded(out[beside])[0]!.y - words[0]!.y) > lowest * HUNG_NEAR) continue;
      at = beside;
      n = words.length;
    }
    const mark = words.slice(0, n);
    const text = at === i ? words[n]! : worded(out[at])[0]!;
    const last = mark.at(-1)!;
    if (!isMark(mark) || text.x < last.x + last.w) continue;
    for (const it of mark) it.hung = true;
    let first = at;
    for (let k = at - 1; k >= 0; k--) {
      if (k === i) continue;
      const above = worded(out[k])[0];
      const under = first === at ? text : worded(out[first])[0]!;
      if (
        !above ||
        Math.abs(above.x - text.x) > HUNG_EDGE ||
        Math.abs(above.h - text.h) > text.h * 0.05 ||
        above.font !== text.font ||
        above.y - under.y > text.h * HUNG_STEP ||
        above.y - mark[0]!.y > mark[0]!.h * HUNG_ABOVE
      )
        break;
      first = k;
    }
    if (first === i) continue;
    const { y } = worded(out[first])[0]!;
    out[first] = [...mark.map((it) => ({ ...it, y })), ...out[first]!];
    out[i] = row.filter((it) => !mark.includes(it));
  }
  return out.filter((row) => row.length);
}
