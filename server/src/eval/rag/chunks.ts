/**
 * The baseline's chunks: a document's text cut into pieces of a fixed size that overlap, as a
 * plain retrieval pipeline cuts it. Pure.
 *
 * Lines are kept whole where they fit (a sentence or a table row is not cut in the middle when the
 * cut can fall at its end), and each chunk begins with the last lines of the one before, so that a
 * statement straddling a cut is whole in one of the two. A line longer than a chunk is cut by length.
 * Sizes are in tokens as util/text.ts estimates them: the estimate every budget of this system uses.
 */
import { estimateTokens } from '../../util/text.ts';

export interface Span {
  start: number;
  end: number;
}

/** The lines of a text as stretches of it, each cut further where it alone is longer than `size` tokens. */
function units(text: string, size: number): Span[] {
  const out: Span[] = [];
  let at = 0;
  for (const line of text.split('\n')) {
    const end = at + line.length;
    if (line.trim()) {
      if (estimateTokens(line) <= size) out.push({ start: at, end });
      else {
        // Cut by length, which is all an over-long line offers: each piece the longest that stays within the size.
        let from = at;
        while (from < end) {
          let lo = from + 1;
          let hi = end;
          while (lo < hi) {
            const mid = Math.ceil((lo + hi) / 2);
            if (estimateTokens(text.slice(from, mid)) <= size) lo = mid;
            else hi = mid - 1;
          }
          out.push({ start: from, end: lo });
          from = lo;
        }
      }
    }
    at = end + 1;
  }
  return out;
}

/** Where to cut `text` into chunks of at most `size` tokens, each repeating up to `overlap` tokens of the one before. */
export function chunkSpans(text: string, size: number, overlap: number): Span[] {
  if (size < 1 || overlap < 0 || overlap >= size)
    throw new Error(`chunks of ${size} tokens cannot overlap by ${overlap}`);
  const us = units(text, size);
  const cost = us.map((u) => estimateTokens(text.slice(u.start, u.end)) + 1);
  const out: Span[] = [];
  let first = 0;
  while (first < us.length) {
    let last = first;
    let tokens = cost[first]!;
    while (last + 1 < us.length && tokens + cost[last + 1]! <= size) tokens += cost[++last]!;
    out.push({ start: us[first]!.start, end: us[last]!.end });
    if (last + 1 >= us.length) break;
    // The next chunk starts as far back as the overlap reaches, and always past where this one started.
    let next = last + 1;
    let carried = 0;
    while (next - 1 > first && carried + cost[next - 1]! <= overlap) carried += cost[--next]!;
    first = next;
  }
  return out;
}
