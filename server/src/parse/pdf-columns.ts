/**
 * Pages set in three columns or more, as a tax guide, a newsletter or a leaflet is.
 *
 * A page of two columns is known by the empty band between them (pdf.ts, readingBlocks), which in small print may be no
 * wider than the space between two words: there too the lines' edges tell where the second column begins
 * (pairedColumns). Where there are more, no band
 * in the middle of the page is empty, and in small print the space between two columns is no wider than the space some
 * lines leave between two words: read across, each line of the one ran on into the line beside it, "er of the lamps. If
 * the oil runs low in- tions; ask the harbour office for the forms". What such a page does show is where lines start:
 * at the left edge of each column, the columns as wide as one another and one as far from the next as that one from the
 * one after. A table without rulings has columns too, but its cells do not fill them. Pure.
 */

export interface SetRun {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Something on a page at a height, with the stretch of its width it takes: a line's runs, a table, a picture. */
export interface Across {
  spans: ReadonlyArray<readonly [number, number]>;
}

/** Lines that start in one place start this near one another, in page units. */
const SAME = 1.6;
/** A line's words are at most this many times its height apart; what stands further off may be a column of its own. */
const WORDS_APART = 0.7;
/** Lines that start at a column's edge, at the least, and their share of the page's lines. */
const STARTS_LEAST = 8;
const STARTS_SHARE = 0.1;
/** The columns of a page of text read down its columns' edges, at the least and at the most. */
const MANY: readonly [number, number] = [3, 5];
const TWO: readonly [number, number] = [2, 2];
/** From one column's edge to the next, in heights of the letters: a column of text holds a few words to a line. */
const PITCH_LEAST = 12;
/** The space between two columns, at the most, in page units, and how far short of its last column's edge a page may end. */
const GAP_MOST = 40;
/** Pages set in the same columns, for the pages between them to be asked for them too. */
const KNOWN_PAGES = 2;
/** The space between the columns of another page, where only its columns' edges are known. */
const KNOWN_GAP = 16;
/** A line of text takes up this share of its column, in this share of the column's lines at the least. */
const FILLS = 0.72;
const FILLED_SHARE = 0.35;
/** Of what a line of text takes up, its letters take this much: the rest is spaces, marks and a figure or two. */
const LETTERS_SHARE = 0.4;
/** How wide a letter is set, in heights of its line: a CJK one fills a square, any other about half of it. */
const lettersWide = (t: string): number =>
  [...t].reduce(
    (n, c) =>
      n +
      (/[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(c)
        ? 0.9
        : /\p{L}/u.test(c)
          ? 0.45
          : 0),
    0,
  );
/** How far in under its first line an entry goes on, at the most, in heights of the letters. */
const HANGS_MOST = 5;
/** A stretch of lines is read down its columns when it has this many lines. */
const STRETCH_LEAST = 4;
/** As many lines one after another with room at a column's edge are no chance: lines of words seldom end in one place. */
const PARTED_LEAST = 5;
/** By this much more lines have to part at another page's edge than at the page's own. */
const CLEARLY = 1.1;

/** A page's lines, each with its runs from left to right. */
function linesOf(runs: readonly SetRun[]): SetRun[][] {
  const rows: SetRun[][] = [];
  for (const it of runs.filter((r) => r.str.trim()).sort((a, b) => b.y - a.y || a.x - b.x)) {
    const ref = rows.at(-1)?.[0];
    if (ref && Math.abs(ref.y - it.y) <= Math.max(2, Math.min(ref.h, it.h) * 0.5)) rows.at(-1)!.push(it);
    else rows.push([it]);
  }
  return rows.map((row) => row.sort((a, b) => a.x - b.x));
}

/**
 * Where a page's columns begin, three of them or more (or as many as `counts` says, from the least to the most);
 * undefined for a page that is not set so. `known`: the columns other pages of the document are set in, which fewer
 * lines show here (a last page, one half taken by a table).
 */
export function columnStarts(
  runs: readonly SetRun[],
  known: ReadonlyArray<readonly number[]> = [],
  counts = MANY,
): number[] | undefined {
  const lines = linesOf(runs);
  if (lines.length < STRETCH_LEAST) return undefined;
  const starts: number[] = [];
  for (const line of lines) {
    let end = Number.NEGATIVE_INFINITY;
    let height = 0;
    for (const r of line) {
      if (r.x - end > Math.max(height, r.h) * WORDS_APART) starts.push(r.x);
      end = Math.max(end, r.x + r.w);
      height = r.h;
    }
  }
  const at = (x: number) => starts.filter((s) => Math.abs(s - x) <= SAME).length;
  for (const cols of known) {
    const pitch = cols[1]! - cols[0]!;
    if (cols.slice(1).filter((x) => at(x) >= STRETCH_LEAST).length >= 1 && filled(lines, cols, pitch - KNOWN_GAP, true))
      return [...cols];
  }
  if (lines.length < STARTS_LEAST * 2) return undefined;
  const least = Math.max(STARTS_LEAST, lines.length * STARTS_SHARE);
  const strong: number[] = [];
  for (const x of [...new Set(starts.map((s) => Math.round(s)))].sort((a, b) => at(b) - at(a)))
    if (at(x) >= least && !strong.some((s) => Math.abs(s - x) <= SAME * 2)) strong.push(x);
  strong.sort((a, b) => a - b);
  const right = [...runs]
    .filter((r) => r.str.trim())
    .map((r) => r.x + r.w)
    .sort((a, b) => a - b);
  const heights = lines.map((l) => l[0]!.h).sort((a, b) => a - b);
  const height = heights[heights.length >> 1]!;
  // The odd line that runs into the margin aside.
  const edge = right[Math.floor(right.length * 0.985)] ?? 0;
  let best: { cols: number[]; n: number } | undefined;
  for (const [i, first] of strong.entries())
    for (const second of strong.slice(i + 1)) {
      const pitch = second - first;
      if (pitch < height * PITCH_LEAST) continue;
      const count = Math.round((edge - first) / pitch);
      if (count < counts[0] || count > counts[1]) continue;
      const short = first + count * pitch - edge;
      if (short < 2 || short > GAP_MOST) continue;
      const cols = Array.from({ length: count }, (_, k) => first + k * pitch);
      const found = cols.map((x) => strong.find((s) => Math.abs(s - x) <= SAME * 2));
      if (found.some((x) => x === undefined)) continue;
      const own = found as number[];
      const n = own.reduce((sum, x) => sum + at(x), 0);
      if ((!best || n > best.n) && filled(lines, own, pitch - short)) best = { cols: own, n };
    }
  if (!best || counts !== TWO) return best?.cols;
  // Entries that go on under their first word ("[12] The Harbour Board," over "Notes on lamps") have most lines in from the
  // column's edge: the edge is as far to the left as both columns have lines start, one pitch apart.
  const [first, second] = best.cols as [number, number];
  const further = starts
    .filter((x) => x < first - SAME * 2 && x > first - height * HANGS_MOST)
    .sort((a, b) => a - b)
    .find((x) => at(x) >= STRETCH_LEAST && at(x + second - first) >= STRETCH_LEAST);
  return further === undefined ? best.cols : [further, further + second - first];
}

/** The columns of each page of a document: those it shows itself, or those of the pages like it. */
export function columnsOfPages(pages: ReadonlyArray<readonly SetRun[]>): Array<number[] | undefined> {
  const own = pages.map((runs) => columnStarts(runs));
  const known = shared(own);
  return known.length ? pages.map((runs, i) => own[i] ?? columnStarts(runs, known)) : own;
}

const like = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((x, k) => Math.abs(x - b[k]!) <= SAME * 2);

/** The columns several pages of a document are set in. */
function shared(own: ReadonlyArray<number[] | undefined>): number[][] {
  const known: number[][] = [];
  for (const cols of own)
    if (cols && !known.some((k) => like(k, cols)) && own.filter((o) => o && like(o, cols)).length >= KNOWN_PAGES)
      known.push(cols);
  return known;
}

/**
 * Where the two columns of each page begin, for the pages whose lines show two. A page that shows none, or a pair of its
 * own (a list of works, most of whose lines go on in from the edge), is asked for the pairs the other pages have.
 */
export function pairedColumns(pages: ReadonlyArray<readonly SetRun[]>): Array<[number, number] | undefined> {
  const own = pages.map((runs) => columnStarts(runs, [], TWO));
  const known = shared(own);
  return pages.map((runs, i) => {
    const mine = own[i];
    let cols = mine;
    if (!mine || !known.some((k) => like(k, mine))) {
      const lines = linesOf(runs);
      let most = mine ? partedAt(lines, mine[1]!).all * CLEARLY : 0;
      for (const k of known) {
        const { all, together } = partedAt(lines, k[1]!);
        if (together >= PARTED_LEAST && all > most) [cols, most] = [k, all];
      }
    }
    return cols && [cols[0]!, cols[1]!];
  });
}

/** Whether a line has room for another column to begin at `edge`: what is set before it ends short of it. */
export const beginsColumn = (run: SetRun, before: { end: number; h: number }, edge: number): boolean =>
  before.end < edge && run.x >= edge - SAME * 2 && run.x - before.end > Math.max(before.h, run.h) * WORDS_APART;

/**
 * How many lines have room at a column's edge for it to begin there, less those set over it, and how many of them stand
 * one after another. A line in one column only says nothing of the other.
 */
function partedAt(lines: readonly SetRun[][], edge: number): { all: number; together: number } {
  let all = 0;
  let run = 0;
  let together = 0;
  for (const line of lines) {
    const k = line.findIndex((r) => r.x >= edge - SAME * 2);
    const before = line[k === -1 ? line.length - 1 : k - 1];
    const over = !!before && before.x + before.w > edge;
    if (k <= 0 && !over) continue;
    const next = line[k];
    const begins =
      !over &&
      !!before &&
      !!next &&
      next.x - edge <= next.h * HANGS_MOST &&
      beginsColumn(next, { end: before.x + before.w, h: before.h }, edge);
    all += begins ? 1 : -1;
    run = begins ? run + 1 : 0;
    together = Math.max(together, run);
  }
  return { all, together };
}

/**
 * Whether the lines that start at the columns' edges are lines of text: they take up the columns they are in. `some`:
 * a column no line starts in says nothing against the others.
 */
function filled(lines: readonly SetRun[][], cols: readonly number[], width: number, some = false): boolean {
  return cols.every((x, k) => {
    const end = cols[k + 1] ?? x + width + GAP_MOST;
    const own = lines.flatMap((line) => {
      const inside = line.filter((r) => r.x >= x - SAME && r.x < end - SAME);
      const last = inside.at(-1);
      if (!inside[0] || !last || Math.abs(inside[0].x - x) > SAME * 2) return [];
      // A row of a table fills its column too, with figures and the room between them.
      const taken = last.x + last.w - x;
      const worded = inside.reduce((n, r) => n + lettersWide(r.str) * r.h, 0) >= taken * LETTERS_SHARE;
      return [taken >= width * FILLS && worded];
    });
    if (!own.length) return some;
    return own.filter(Boolean).length >= own.length * FILLED_SHARE;
  });
}

/** What of a page is read together, in its order: a stretch across the page, or a stretch down one column. */
export interface Stretch<T> {
  column: boolean;
  rows: T[];
  /** The part of the page's width it is of. */
  from: number;
  to: number;
}

/**
 * A page of columns in the order it is read: down the first, then down the next. A heading, a table or a picture over
 * several of them ends the columns under it and above it, and the columns it does not touch go on past it: under a table
 * over the first two columns, the third is read when both are done.
 */
export function readDown<T extends Across>(rows: readonly T[], cols: readonly number[], width: number): Stretch<T>[] {
  /** Where a page is cut between two columns: just before the second begins. */
  const cuts = cols.slice(1).map((x) => x - 2 * SAME);
  const over = (r: T, cut: number) => r.spans.some(([a, b]) => a < cut - 1 && b > cut + 1);
  const read = (own: readonly T[], from: number, to: number, column: boolean): Stretch<T>[] => {
    if (!own.length) return [];
    const inside = cuts.filter((c) => c > from && c < to);
    // The longest stretch of lines that leave a cut free, and every cut that all of them leave free.
    let best: { at: number; end: number; free: number[] } | undefined;
    for (const cut of inside)
      for (let i = 0; i < own.length; ) {
        if (over(own[i]!, cut)) {
          i++;
          continue;
        }
        let end = i;
        while (end < own.length && !over(own[end]!, cut)) end++;
        if (end - i >= STRETCH_LEAST && end - i > (best ? best.end - best.at : 0))
          best = {
            at: i,
            end,
            free: inside.filter((c) => own.slice(i, end).every((r) => !over(r, c))),
          };
        i = end;
      }
    const sides = best && [from, ...best.free, to];
    const part = (r: T, a: number, b: number) => r.spans.some(([s, e]) => (s + e) / 2 >= a && (s + e) / 2 < b);
    // Lines on one side of the cut only are no columns.
    if (
      !best ||
      !sides ||
      sides.slice(1).filter((b, k) => own.slice(best.at, best.end).some((r) => part(r, sides[k]!, b))).length < 2
    )
      return [{ column, rows: [...own], from, to }];
    const { at, end } = best;
    return [
      ...read(own.slice(0, at), from, to, column),
      ...sides.slice(1).flatMap((b, k) =>
        read(
          own.slice(at, end).filter((r) => part(r, sides[k]!, b)),
          sides[k]!,
          b,
          true,
        ),
      ),
      ...read(own.slice(end), from, to, column),
    ];
  };
  return read(rows, 0, width, false);
}
