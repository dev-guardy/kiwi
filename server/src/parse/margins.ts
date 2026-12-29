/**
 * Where the lines of a page's text are meant to end: what tells a line that wrapped from one that its writer ended.
 *
 * The longest line of a column does not tell it. A tab at the page's edge, a caption set wide or a formula ends beyond
 * the text, and measured against it no line of the column had reached its margin: in four textbooks of 1,200 pages every
 * line stayed a line of its own, "여행경" / "로를 정해야", and no search for "여행경로" found it. Text set beside a picture
 * ends short of the column, all of it at one place. So the margin is where the lines themselves say it is: the place
 * most of them end at, and, for lines one after another that end at a place of their own, that place. Pure.
 */

export interface SetLine {
  text: string;
  left?: number;
  right: number;
  /** The tallest glyph on the line. */
  size?: number;
  /** Its height on the page, as a share of the page's from the top. */
  rel?: number;
}

/** Lines that end at one place end this near one another, in page units. */
const SAME = 1;
/** Lines that share an end, for it to be the margin of a column: this many, and this share of the column's lines of text. */
const SHARED_LEAST = 4;
const SHARED_SHARE = 0.25;
/** A line of running text is this many letters wide at least: names and labels in a row end alike as well. */
const LETTERS_LEAST = 12;
/** Lines one after another that end at a place of their own: this many, or two that are wider still. */
const RUN_LEAST = 3;
const PAIR_LETTERS = 18;

const lettersWide = (l: SetLine): number => (l.left === undefined || !l.size ? 0 : (l.right - l.left) / l.size);
/** A row's last cell, a value beside its label, an entry's page: figures set to the right end at one place without being wrapped. */
const endsInFigure = (l: SetLine): boolean => /\d[\d,.]*\s*\S{0,4}\s*$/.test(l.text);
/** A sentence that ends its line may end its paragraph. */
const endsSentence = (l: SetLine): boolean => /[.!?。:][)”’"'」』]?[⁰¹²³⁴-⁹⁺⁻⁽⁾,]*\s*$/.test(l.text);

/** Where each line of one column is meant to end, in the order of the lines. */
export function marginsOf(lines: readonly SetLine[]): number[] {
  const longest = lines.reduce((m, l) => Math.max(m, l.right), 0);
  const out = lines.map(() => longest);
  const text = lines.filter((l) => lettersWide(l) >= LETTERS_LEAST && !endsInFigure(l));
  const ending = (at: number) => text.filter((l) => Math.abs(l.right - at) <= SAME).length;
  let margin = longest;
  let most = 0;
  for (const l of text) {
    const n = ending(l.right);
    if (n > most || (n === most && l.right > margin)) [most, margin] = [n, l.right];
  }
  if (most >= SHARED_LEAST && most >= text.length * SHARED_SHARE)
    for (const [i, l] of lines.entries()) if (l.right <= margin + SAME) out[i] = margin;
  for (let from = 0; from < lines.length; ) {
    let to = from + 1;
    while (to < lines.length && goesOn(lines[to - 1]!, lines[to]!)) to++;
    const run = lines.slice(from, to);
    if (isText(run)) {
      const end = Math.max(...run.map((l) => l.right));
      for (let i = from; i < to; i++) out[i] = end;
    }
    from = to;
  }
  return out;
}

const goesOn = (a: SetLine, b: SetLine): boolean =>
  Math.abs(a.right - b.right) <= SAME && Math.abs((a.size ?? 0) - (b.size ?? 0)) <= (a.size ?? 0) * 0.05;

/** Whether lines that end at one place are text set to a measure, and not things of one length or figures set to the right. */
function isText(run: readonly SetLine[]): boolean {
  const least = run.length >= RUN_LEAST ? LETTERS_LEAST : PAIR_LETTERS;
  return (
    run.length >= 2 &&
    run.every((l) => lettersWide(l) >= least) &&
    new Set(run.map((l) => l.text.length)).size > 1 &&
    run.filter(endsInFigure).length * 2 < run.length &&
    (run.length >= RUN_LEAST || !endsSentence(run[0]!))
  );
}

/** The share of a column's lines that end at its margin, for its text to be set to a measure. */
const MEASURED = 0.5;
/** A line that wrapped takes up this share of its column's width at the least. */
const WRAPPED_WIDTH = 0.5;
/** The step from a line to the next inside a paragraph, against the usual one of its column. */
const STEP = 1.3;
/** How wide a word is set, in letters of a Hangul face: a Latin letter or a figure takes about half of one. */
const wide = (s: string): number =>
  [...s].reduce((n, c) => n + (/[\p{Script=Hangul}\p{Script=Han}]/u.test(c) ? 1 : c === ' ' ? 0.3 : 0.55), 0);

/**
 * Which lines of a column wrapped though they stop short of its margin. Text that is not set to a measure ends its lines
 * wherever the next word no longer fits, and no two of them at one place: held against the margin, not one had reached
 * it, and a paragraph of six lines was six paragraphs. A line wrapped where the first word of the next would not have
 * fitted in the room it left. A line that ends a sentence, or in a figure, says nothing by it.
 */
export function wrapped(lines: readonly SetLine[], edges: readonly number[]): boolean[] {
  // Text set to a measure ends its lines at the margin, a word cut in two where it must: a line that stops short of it
  // there ended on purpose, however little was left.
  const long = lines.flatMap((l, i) =>
    lettersWide(l) >= LETTERS_LEAST && !endsInFigure(l) ? [edges[i]! - l.right] : [],
  );
  if (long.length >= SHARED_LEAST && long.filter((gap) => gap <= SAME).length >= long.length * MEASURED)
    return lines.map(() => false);
  const left = Math.min(...lines.map((l) => l.left ?? Number.POSITIVE_INFINITY));
  const steps = lines
    .slice(1)
    .map((l, i) => (l.rel ?? 0) - (lines[i]!.rel ?? 0))
    .filter((d) => d > 0)
    .sort((a, b) => a - b);
  const usual = steps[steps.length >> 1] ?? 0;
  return lines.map((l, i) => {
    const next = lines[i + 1];
    if (!next || l.left === undefined || next.left === undefined || !l.size || !next.size) return false;
    const step = (next.rel ?? 0) - (l.rel ?? 0);
    const letter = (next.right - next.left) / Math.max(1, wide(next.text));
    return (
      Math.abs(l.size - next.size) <= l.size * 0.05 &&
      step > 0 &&
      step <= usual * STEP &&
      next.left <= l.left + l.size * 4 &&
      l.right - l.left >= (edges[i]! - left) * WRAPPED_WIDTH &&
      lettersWide(l) >= LETTERS_LEAST &&
      !endsSentence(l) &&
      !endsInFigure(l) &&
      edges[i]! - l.right < letter * (wide(next.text.trim().split(/\s+/, 1)[0]!) + 0.3)
    );
  });
}
