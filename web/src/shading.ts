/**
 * Where a passage stands on a page of its file, as the page's runs of text give it (components/PageFrame.tsx and the
 * viewers that draw pages): the runs to shade. Pure.
 */

/** Text as it is compared: no spacing, and no bars (a table's row is read as its cells with bars between). */
const squash = (s: string) => s.replace(/[\s|]+/g, '');

/** A piece of a passage looked for to pick up its thread on a page, in letters (spacing aside), and how far apart along it pieces are tried. */
const PIECE = 16;
const STEP = 8;
/** A passage continued from the page before is taken up only where this much of it agrees: no phrase every item repeats. */
const TAKEN_UP = 24;
/** What may stand between two stretches of a passage on one page (a running header, a note, a page number), at the most. */
const BETWEEN = 160;

/**
 * Where a passage's words stand among a page's runs of text: the runs it covers. On the page it starts on (`continued`
 * false) the passage is found by the longest head of it the page holds, as a page is told to be the passage's own; on
 * a page it runs on to, by the first stretch of it that page holds. From there it is followed piece by piece: a passage
 * read from the file differs from the printed runs here and there (spacing, a quotation mark, a note or a page number
 * between its lines), and the shading picks up again after each difference rather than stopping at the first.
 * Pure: the runs' strings, the passage.
 */
export function coveredRuns(runs: readonly string[], passage: string, continued = false): number[] {
  const needle = squash(passage);
  if (needle.length < 4) return [];
  const starts: number[] = [];
  let joined = '';
  for (const r of runs) {
    starts.push(joined.length);
    joined += squash(r);
  }
  // As far as the page and the passage agree, from a letter of each.
  const agree = (from: number, at: number): [number, number] => {
    let e = from;
    let k = at;
    while (e < joined.length && k < needle.length && joined[e] === needle[k]) {
      e++;
      k++;
    }
    return [e, k];
  };
  const spans: Array<[number, number]> = [];
  let pos = 0;
  let o = 0;
  if (!continued) {
    let at = -1;
    for (const n of [needle.length, 160, 80, 40, 24, 12]) {
      if (n > needle.length) continue;
      const i = joined.indexOf(needle.slice(0, n));
      if (i >= 0) {
        at = i;
        break;
      }
    }
    if (at < 0) return [];
    const [e, k] = agree(at, 0);
    spans.push([at, e]);
    pos = e;
    o = k;
  }
  while (needle.length - o >= 8) {
    let next: [number, number, number] | undefined;
    for (let k = o; needle.length - k >= 8; k += STEP) {
      const i = joined.indexOf(needle.slice(k, k + PIECE), pos);
      if (i < 0 || (spans.length > 0 && i - pos > BETWEEN)) continue;
      let a = i;
      let b = k;
      while (a > pos && b > o && joined[a - 1] === needle[b - 1]) {
        a--;
        b--;
      }
      const [e, kk] = agree(a, b);
      if (spans.length === 0 && e - a < TAKEN_UP) continue;
      next = [a, e, kk];
      break;
    }
    if (!next) break;
    spans.push([next[0], next[1]]);
    pos = next[1];
    o = next[2];
  }
  const out: number[] = [];
  runs.forEach((r, i) => {
    const a = starts[i]!;
    const b = a + squash(r).length;
    if (b > a && spans.some(([x, y]) => b > x && a < y)) out.push(i);
  });
  return out;
}
