/**
 * A long passage, in parts.
 *
 * Most passages are a clause or a paragraph: a few hundred characters that say one thing. One in ten
 * is not (a financial statement of sixty rows, an annex of forms, a section of a page with a long
 * table), and those hold a third of all the text. Kept whole, such a passage has one vector for
 * everything in it, so a question about one row is far from it in meaning; the cross-encoder reads
 * its opening; and whoever answers from it spends half its context on rows nobody asked for, or is
 * handed the table cut before the row. Measured against retrieval over fixed chunks
 * (docs/COMPARISON.md), many of the answers KiWi missed and the chunks found stood in such passages.
 *
 * So a long passage is indexed, found, judged and given by its parts: runs of whole lines of about
 * the same size. A part that begins inside a table opens with the table's head (its first row, and the
 * row under one that names groups of columns), without which its figures say nothing. The passage stays the unit that is cited and opened; a part is how it is
 * searched and how much of it is handed over at once. Pure.
 */
import { HEAD_ROWS, headRows } from '../util/table.ts';
import { estimateTokens } from '../util/text.ts';

/** A passage of Korean up to this many characters is one part. About five hundred tokens: what one vector says well. */
export const PART_CHARS = 1200;
/** What that many characters of Korean prose come to by the estimate every budget here uses (util/text.ts). */
export const PART_TOKENS = 700;

/**
 * How many characters of this text make one part: `PART_CHARS` of Korean, and as much of another script. A Latin
 * letter says about a third of what a letter of Hangul says, and a row of figures about half. Measured in
 * characters alone, a paragraph of English that the segmenter had cut to its usual size was always two parts:
 * it was found and judged by halves, and an assistant was given one of them (docs/COMPARISON.md).
 */
export const partLimit = (text: string): number =>
  Math.max(PART_CHARS, Math.floor((PART_TOKENS * text.length) / Math.max(1, estimateTokens(text))));

export interface Part {
  /** Its place among the passage's parts, from 1. */
  k: number;
  /** How many parts the passage has. */
  n: number;
  text: string;
}

const isRow = (line: string) => line.trimStart().startsWith('|');

/**
 * A line too long to keep whole, cut where a sentence ends (after its full stop, never the stop of a number
 * or a date: "3. 5.") or, failing that, at a space.
 */
function cutLine(line: string, limit: number): string[] {
  const out: string[] = [];
  let rest = line;
  while (rest.length > limit) {
    const head = rest.slice(0, limit);
    const stops = [...head.matchAll(/(?<!\d)[.!?。](?=\s)/g)];
    const stop = stops.length ? stops[stops.length - 1]!.index! + stops[stops.length - 1]![0].length : -1;
    const space = head.lastIndexOf(' ');
    const at = stop > limit / 2 ? stop : space > limit / 2 ? space : limit;
    out.push(rest.slice(0, at).trimEnd());
    rest = rest.slice(at).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

/** The lines of a text as parts are made of them: a line longer than a part is cut where a sentence ends. */
export const linesOf = (text: string, limit = PART_CHARS): string[] =>
  text.split('\n').flatMap((l) => (l.length > limit ? cutLine(l, limit) : [l]));

/** A run of whole lines: `from` to `to` (not included), and, for a run that begins inside a table, the lines of that table's head. */
export interface Run {
  from: number;
  to: number;
  head?: { from: number; to: number };
}

/**
 * The rows a table opens with, for a run that begins at `at` inside one: they say what the columns are. More
 * than one row where the first names groups of columns (util/table.ts).
 */
function headOf(lines: string[], at: number): { from: number; to: number } | undefined {
  if (!isRow(lines[at] ?? '')) return undefined;
  let first = at;
  while (first > 0 && isRow(lines[first - 1]!)) first--;
  return first < at ? { from: first, to: first + headRows(lines.slice(first, at)) } : undefined;
}

/**
 * As few runs of whole lines as hold `lines` within `limit` each, all of about the same size (lines a little
 * over the limit are two halves, not a full run and a crumb). A run is cut where a line begins nearest to its
 * share, so it may go over the limit by part of a line. `size` is what a line counts for (its length, unless
 * the caller reads it without some of its marks).
 */
export function runsOf(lines: string[], limit = PART_CHARS, size: (line: string) => number = (l) => l.length): Run[] {
  // Where each line begins, counting the line break after every line before it.
  const starts: number[] = [];
  let total = 0;
  for (const l of lines) {
    starts.push(total);
    total += size(l) + 1;
  }
  const n = Math.max(1, Math.ceil((total - 1) / limit));
  const cuts = [0];
  for (let k = 1; k < n; k++) {
    const share = (total * k) / n;
    // The line that begins nearest to this share of the text, after the cut before it.
    let best = -1;
    for (let i = cuts[cuts.length - 1]! + 1; i < lines.length; i++) {
      if (best === -1 || Math.abs(starts[i]! - share) < Math.abs(starts[best]! - share)) best = i;
      else break;
    }
    if (best !== -1) cuts.push(best);
  }
  return cuts.map((from, i) => {
    const head = headOf(lines, from);
    return { from, to: cuts[i + 1] ?? lines.length, ...(head ? { head } : {}) };
  });
}

/**
 * The runs of a list taken item by item: a run begins where a line opens an item of the list ("- …" at the
 * margin), and what stands before the first item is a run of its own. Nothing when the lines hold fewer
 * than two items: there is no list to take apart.
 */
export function itemRuns(lines: string[]): Run[] | undefined {
  const opens = lines.flatMap((l, i) => (/^[-*]\s+\S/.test(l) ? [i] : []));
  if (opens.length < 2) return undefined;
  const cuts = [...(opens[0]! > 0 && lines.slice(0, opens[0]).some((l) => l.trim()) ? [0] : []), ...opens];
  if (cuts[0] !== 0) cuts[0] = 0;
  return cuts.map((from, i) => ({ from, to: cuts[i + 1] ?? lines.length }));
}

/** The lines of a run as text, under the head of the table it begins in. */
export const runText = (lines: string[], run: Run): string =>
  [...(run.head ? lines.slice(run.head.from, run.head.to) : []), ...lines.slice(run.from, run.to)].join('\n').trim();

/**
 * The parts of a passage: itself when it is at most `limit` characters (partLimit), otherwise as few runs of
 * whole lines as hold it, all of about the same size, each under the head of the table it begins in.
 */
export function partsOf(text: string, limit = partLimit(text)): Part[] {
  if (text.length <= limit) return [{ k: 1, n: 1, text }];
  const lines = linesOf(text, limit);
  const parts = runsOf(lines, limit)
    .map((run) => runText(lines, run))
    .filter(Boolean);
  return parts.map((t, i) => ({ k: i + 1, n: parts.length, text: t }));
}

/** What stands for the lines left out. */
const GAP = '…';

/** Which part of a passage is given, of how many; and the other part given with it, where two are. */
export interface PartGiven {
  k: number;
  n: number;
  also?: number;
}

/** A part as it is read: marked where the passage goes on before it or after it. */
export function partShown(text: string, part: PartGiven | undefined): string {
  if (!part || part.n <= 1) return text;
  const first = Math.min(part.k, part.also ?? part.k);
  const last = Math.max(part.k, part.also ?? part.k);
  return [first > 1 ? GAP : '', text, last < part.n ? GAP : ''].filter(Boolean).join('\n');
}

/**
 * When another part of a long passage is given with the part that answered best: the cross-encoder found it
 * on the point (`ALSO_FROM` of 1) and about as good as the best (within `ALSO_WITHIN`).
 *
 * The cross-encoder tells a statement of accounts from a paragraph about the weather; it does not tell the half
 * of a statement that holds the row asked for from the half that does not. Both halves name the company, the
 * years and the unit, and it gave them 0.9994 and 0.9989. Measured (docs/COMPARISON.md), a quarter of the
 * answers missed in tables stood in the part of the right passage that was not the one given. Two parts at
 * most: a third would be most of what an assistant reads.
 */
export const ALSO_WITHIN = 0.1;
export const ALSO_FROM = 0.5;
export const alsoGiven = (best: number | undefined, other: number | undefined): boolean =>
  best !== undefined && other !== undefined && best <= 1 && other >= ALSO_FROM && other >= best - ALSO_WITHIN;

/** A part's text without the head rows it carried from the table above, which the part before it shows. */
function withoutCarried(text: string, before: string): string {
  const above = new Set(before.split('\n'));
  const lines = text.split('\n');
  let i = 0;
  while (i < HEAD_ROWS && i < lines.length - 1 && isRow(lines[i]!) && above.has(lines[i]!)) i++;
  return lines.slice(i).join('\n');
}

/**
 * Two parts of one passage as one text, in the passage's order: joined where one follows the other (the
 * second without the head it carried), with the lines between left out marked where it does not. `part`
 * says which was the best (`k`) and which came with it (`also`); none when the two are the whole passage.
 */
export function twoParts(
  best: { k: number; text: string },
  other: { k: number; text: string },
  n: number,
): { text: string; part?: PartGiven } {
  const [first, second] = best.k < other.k ? [best, other] : [other, best];
  const text =
    second.k === first.k + 1
      ? `${first.text}\n${withoutCarried(second.text, first.text)}`
      : `${first.text}\n${GAP}\n${second.text}`;
  return { text, ...(n > 2 ? { part: { k: best.k, n, also: other.k } } : {}) };
}
