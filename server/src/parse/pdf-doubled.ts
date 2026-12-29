/**
 * Words printed more than once in one place.
 *
 * Software without a bold face prints a line two or three times a hair apart, and some draw a line in overlapping
 * pieces ("등대", "대지", "지기"). Read as printed the letters come out twice, side by side or in turn ("등등대대지지기기"), and
 * nobody who looks for the word finds it. A piece is read as far as it says what stands there already; where it goes on
 * past that, only the rest is read. Two pieces that overlap and say different things are both kept: that is tight
 * setting, or a stamp over the text. Pure.
 */

export interface Printed {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Two printings of one line stand this near to one another, in heights of their letters. */
const APART = 0.16;
/** The letters two pieces share take up what the pieces overlap by, give or take this much of a letter's height. */
const SLACK = 0.35;
/** Pieces that overlap by less than this, in heights of their letters, only stand close. */
const OVERLAP_LEAST = 0.4;

/** How wide a letter is beside the others of its line: a CJK letter fills a square, a Latin one half of it. */
const breadth = (c: string): number =>
  /\s/.test(c) ? 0.33 : /[\u1100-\u11ff\u2e80-\ud7ff\uf900-\ufaff\uff00-\uff60]/.test(c) ? 1 : 0.52;
const breadths = (t: string): number => [...t].reduce((n, c) => n + breadth(c), 0);

/** What of `next` is new where it lies over the end of `prev`, or undefined where the two say different things. */
function rest(prev: Printed, next: Printed): string | undefined {
  const over = prev.x + prev.w - next.x;
  if (over < next.h * OVERLAP_LEAST) return undefined;
  const slack = next.h * SLACK;
  // All of it lies within what is printed: it says nothing new if the same words stand at that place.
  if (next.x + next.w <= prev.x + prev.w + slack) {
    const said = next.str.trim();
    const per = prev.w / breadths(prev.str);
    for (let at = prev.str.indexOf(said); said && at >= 0; at = prev.str.indexOf(said, at + 1))
      if (Math.abs(prev.x + breadths(prev.str.slice(0, at)) * per - next.x) <= slack * 2) return '';
    return undefined;
  }
  const chars = [...next.str];
  const per = next.w / breadths(next.str);
  const end = prev.str.trimEnd();
  for (let n = chars.length - 1; n > 0; n--) {
    const head = chars.slice(0, n).join('');
    if (head.trim() && end.endsWith(head.trimEnd()) && Math.abs(breadths(head) * per - over) <= slack)
      return chars.slice(n).join('');
  }
  return undefined;
}

/** The pieces of a page without what is printed a second time in the same place, in the order they came. */
export function printedOnce<T extends Printed>(items: readonly T[]): T[] {
  const gone = new Set<T>();
  const cut = new Map<T, T>();
  const cell = (y: number) => Math.round(y / 4);
  const rows = new Map<number, T[]>();
  for (const it of items)
    if (it.str.trim()) (rows.get(cell(it.y)) ?? rows.set(cell(it.y), []).get(cell(it.y))!).push(it);
  const order = (a: T, b: T) => a.x - b.x || b.w - a.w;
  const near = (a: T, b: T) => Math.abs(a.y - b.y) <= a.h * APART && Math.abs(a.h - b.h) <= a.h * APART;
  for (const [at, row] of rows) {
    // A line's second printing may fall into the next band of the page: both are looked through.
    const around = [...row, ...(rows.get(at + 1) ?? [])];
    if (around.length < 2) continue;
    around.sort(order);
    // Pieces a hair apart sort by chance: one that starts a little further left and says less comes after the longer.
    const said: T[] = [];
    for (const it of around) {
      if (gone.has(it)) continue;
      let now = cut.get(it) ?? it;
      for (const before of said) {
        if (!near(before, now) || before.x > now.x + now.h * APART) continue;
        const left = rest(before, now);
        if (left === undefined) continue;
        if (!left.trim()) {
          gone.add(it);
          break;
        }
        const str = left.trimStart();
        // The space the rest opened with is left as room before it, which is what a space is told by here.
        const x = before.x + before.w + (left.length - str.length) * breadth(' ') * now.h;
        now = { ...now, str, w: Math.max(0, now.x + now.w - x), x };
      }
      if (gone.has(it)) continue;
      if (now !== it) cut.set(it, now);
      said.push(now);
    }
  }
  return gone.size || cut.size ? items.filter((it) => !gone.has(it)).map((it) => cut.get(it) ?? it) : [...items];
}
