/**
 * The part of a long passage that a query is about.
 *
 * A passage is shown whole where it is short enough. One that is not (a financial statement of
 * sixty rows, a section of a page with a long table) used to be shown by its opening, whatever in
 * it had matched: the row asked for stood past the cut, the cross-encoder judged the passage by
 * lines that had nothing to do with the query, and an assistant was handed a table without the
 * row it had searched for. The excerpt is taken around the place that matched instead, in whole
 * lines, and a table cut into keeps its head row, without which its figures say nothing. Pure.
 */

import { fencesAround } from '../util/code.ts';

/** The engine's HTML encoder (highlight.encoder = html), undone. */
const decode = (s: string) =>
  s.replace(
    /&(amp|lt|gt|quot|#x27|#39|#x2F);/g,
    (_m, name: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#x27': "'", '#39': "'", '#x2F': '/' })[name]!,
  );

/**
 * Where in `text` the fragment the engine highlighted stands: the offset of its first marked
 * word. The fragment is `text` cut somewhere, escaped, with <mark>…</mark> around what matched.
 */
export function matchAt(text: string, fragment: string | undefined): number | undefined {
  if (!fragment) return undefined;
  const open = fragment.indexOf('<mark>');
  if (open === -1) return undefined;
  const plain = decode(fragment.replace(/<\/?mark>/g, ''));
  const lead = decode(fragment.slice(0, open)).length;
  const at = text.indexOf(plain);
  if (at !== -1) return at + lead;
  // The fragment is not found as a whole (the engine normalised something): its first marked word alone.
  const word = decode(fragment.slice(open + 6, fragment.indexOf('</mark>', open)));
  const found = word ? text.indexOf(word) : -1;
  return found === -1 ? undefined : found;
}

const isRow = (line: string) => line.trimStart().startsWith('|');

export interface Excerpt {
  text: string;
  /** Whether anything of the passage was left out. */
  cut: boolean;
}

/** What stands for the lines left out. */
const GAP = '…';

/**
 * At most about `limit` characters of `text` around the offset `at`, in whole lines: a little
 * before the match and the rest after it. Where the excerpt begins inside a table, the table's
 * first row comes with it. `at` undefined: the opening.
 */
export function excerptAround(text: string, at: number | undefined, limit: number): Excerpt {
  if (text.length <= limit) return { text, cut: false };
  const lines: Array<{ start: number; end: number }> = [];
  for (let i = 0; i <= text.length; ) {
    const nl = text.indexOf('\n', i);
    const end = nl === -1 ? text.length : nl;
    lines.push({ start: i, end });
    i = end + 1;
  }
  const lineOf = (offset: number) =>
    Math.max(
      0,
      lines.findIndex((l) => offset <= l.end),
    );
  const hit = lineOf(Math.min(Math.max(at ?? 0, 0), text.length));
  // A quarter of the room goes to what stands before the match: enough to see what it belongs to.
  let first = hit;
  let used = lines[hit]!.end - lines[hit]!.start + 1;
  while (first > 0 && used + (lines[first - 1]!.end - lines[first - 1]!.start + 1) <= limit * 0.25)
    used += lines[--first]!.end - lines[first]!.start + 1;
  let last = hit;
  while (last + 1 < lines.length && used + (lines[last + 1]!.end - lines[last + 1]!.start + 1) <= limit)
    used += lines[++last]!.end - lines[last]!.start + 1;
  // Room left at the end of the passage goes back to the lines before.
  while (first > 0 && used + (lines[first - 1]!.end - lines[first - 1]!.start + 1) <= limit)
    used += lines[--first]!.end - lines[first]!.start + 1;

  const slice = (a: number, b: number) => text.slice(lines[a]!.start, lines[b]!.end);
  // One line longer than the room: its stretch around the match, cut by length.
  if (first === last && lines[hit]!.end - lines[hit]!.start > limit) {
    const from = Math.max(lines[hit]!.start, Math.min((at ?? 0) - Math.floor(limit * 0.25), lines[hit]!.end - limit));
    return {
      text: `${from > 0 ? GAP : ''}${text.slice(from, from + limit)}${from + limit < text.length ? GAP : ''}`,
      cut: true,
    };
  }
  const parts: string[] = [];
  const around = fencesAround(
    lines.map((l) => text.slice(l.start, l.end)),
    first,
    last + 1,
  );
  if (first > 0 && around.above !== undefined) parts.push(around.above, GAP);
  else if (first > 0) {
    // Inside a table: the row the table opens with says what its columns are.
    let head = first;
    while (head > 0 && isRow(text.slice(lines[head - 1]!.start, lines[head - 1]!.end))) head--;
    if (isRow(text.slice(lines[first]!.start, lines[first]!.end)) && head < first) parts.push(slice(head, head));
    parts.push(GAP);
  }
  parts.push(slice(first, last));
  if (last < lines.length - 1) parts.push(GAP);
  if (around.below !== undefined) parts.push(around.below);
  return { text: parts.join('\n'), cut: true };
}
