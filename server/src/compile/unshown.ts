/**
 * A text without the marks of sources that are worked from and not shown (api/kept.ts), and the way back.
 *
 * A mark is one that cites a passage, shows one whole, or says which edition changed a line. Taken out with it go the
 * space before it, a line that held nothing else, and a heading left with nothing under it.
 *
 * Whoever edits such a page edits the text without them (api/edit.ts). They are not told that anything is missing, and
 * what they save would cut the page off from its sources; so the marks go back where they stood: on every line left as
 * it was, and on a line that was changed, on both sides of the change.
 */
import { lineDiff } from './change.ts';

export interface Unshown {
  passages: ReadonlySet<string>;
  /** Amendments, by the id their marks carry. */
  editions?: ReadonlySet<string>;
}

const TAKEN = /[ \t]*(?:\[@([a-z0-9_]+)\]|\{\{원문:([a-z0-9_]+)\}\}|\{\{(?:개정|신설|삭제):([a-z0-9_]+)\}\})/g;
/** How deep a heading is; 0 for any other line. */
const depthOf = (line: string | null): number => /^#{1,6}(?=\s)/.exec(line ?? '')?.[0].length ?? 0;
const WORDS = /[\p{L}\p{N}]/u;
/** A row of a table, and the rule under its head. */
const BAR = /^\s*\|/;
const RULE = /^\s*\|\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

/** A line of the text: as it stands, as it is shown (null: not at all), and what was taken out of it, by where it stood. */
interface Line {
  stored: string;
  shown: string | null;
  taken: Array<{ at: number; mark: string }>;
}

/** Where something stands in a line, from its first character to the one after its last. */
type Span = [from: number, to: number];

/** Where the marks to take out of a line stand. */
const marksIn = (line: string, { passages, editions }: Unshown): Span[] =>
  [...line.matchAll(TAKEN)].flatMap((m) =>
    (m[3] ? editions?.has(m[3]) : passages.has((m[1] ?? m[2])!)) ? [[m.index, m.index + m[0].length] as Span] : [],
  );

function cutLine(stored: string, spans: readonly Span[]): Line {
  if (spans.length === 0) return { stored, shown: stored, taken: [] };
  const taken: Line['taken'] = [];
  let shown = '';
  let from = 0;
  for (const [start, end] of spans) {
    if (start < from) continue;
    shown += stored.slice(from, start);
    taken.push({ at: shown.length, mark: stored.slice(start, end) });
    from = end;
  }
  shown += stored.slice(from);
  return { stored, shown: WORDS.test(shown) || RULE.test(stored) ? shown : null, taken };
}

/** The cells of a table's row, each with the bar before it. */
function cellsOf(row: string): Span[] {
  const bars = [...row.matchAll(/(?<!\\)\|/g)].map((m) => m.index);
  const ends = row.trimEnd().endsWith('|') ? bars.slice(1) : [...bars.slice(1), row.length];
  return ends.map((end, i) => [bars[i]!, end]);
}

/**
 * The columns of the tables of a text that hold nothing but the marks to take out ("Source"), as what to take out of
 * each of their rows: a column left empty under its heading says that something is missing.
 */
function columnsIn(lines: readonly string[], marks: readonly Span[][]): Map<number, Span[]> {
  const out = new Map<number, Span[]>();
  for (let i = 1; i < lines.length; i++) {
    if (!RULE.test(lines[i]!) || !BAR.test(lines[i - 1]!)) continue;
    let end = i + 1;
    while (end < lines.length && BAR.test(lines[end]!)) end++;
    const cells = lines.slice(i - 1, end).map(cellsOf);
    const width = cells[0]!.length;
    if (!cells.every((c) => c.length === width) || !marks.slice(i + 1, end).some((m) => m.length)) continue;
    const only = (row: number, column: number) => {
      const [from, to] = cells[row]![column]!;
      const left = cutLine(
        lines[i - 1 + row]!.slice(from + 1, to),
        marks[i - 1 + row]!.filter((m) => m[0] > from && m[1] <= to).map((m) => [m[0] - from - 1, m[1] - from - 1]),
      );
      return { empty: !(left.shown ?? '').trim(), cut: left.taken.length > 0 };
    };
    const rows = cells.map((_, row) => row).slice(2);
    const gone = cells[0]!.map((_, column) => {
      const each = rows.map((row) => only(row, column));
      return each.every((c) => c.empty) && each.some((c) => c.cut);
    });
    if (gone.every(Boolean)) continue;
    cells.forEach((row, r) => {
      const taken = row.filter((_, column) => gone[column]);
      if (taken.length) out.set(i - 1 + r, taken);
    });
    i = end - 1;
  }
  return out;
}

/** The lines of a text, each as it is shown. */
function cut(text: string, unshown: Unshown): Line[] {
  const stored = text.split('\n');
  const marks = stored.map((l) => marksIn(l, unshown));
  const columns = marks.some((m) => m.length) ? columnsIn(stored, marks) : undefined;
  const lines = stored.map((l, i) =>
    cutLine(
      l,
      [...(columns?.get(i) ?? []), ...marks[i]!].toSorted((a, b) => a[0] - b[0] || b[1] - a[1]),
    ),
  );
  if (!lines.some((l) => l.shown === null)) return lines;
  // A heading whose section held nothing but what was taken out goes with it, the innermost first.
  for (let i = lines.length - 1; i >= 0; i--) {
    const depth = depthOf(lines[i]!.shown);
    if (!depth) continue;
    let gone = false;
    let left = false;
    for (const l of lines.slice(i + 1)) {
      const next = depthOf(l.stored);
      if (next && next <= depth) break;
      if (l.shown === null) gone = true;
      else if (l.shown.trim()) left = true;
    }
    if (gone && !left) lines[i]!.shown = null;
  }
  // What stood on both sides of a line taken out stands apart by one blank line, as before.
  let after = false;
  let last = '';
  for (const l of lines) {
    if (l.shown === null) after = true;
    else if (after && !l.shown.trim() && !last.trim()) l.shown = null;
    else {
      after = false;
      last = l.shown;
    }
  }
  return lines;
}

const nothing = ({ passages, editions }: Unshown) => passages.size === 0 && !editions?.size;

/** The text as a reader who is not shown these sources is served it. Pure. */
export function withoutUnshown(text: string, unshown: Unshown): string {
  if (!text || nothing(unshown)) return text;
  return cut(text, unshown)
    .flatMap((l) => (l.shown === null ? [] : [l.shown]))
    .join('\n');
}

/** What was taken out of a line, put back into the line as it was changed: what stood before the change and after it. */
function putBack(line: Line, sent: string): string {
  const was = line.shown!;
  let head = 0;
  while (head < was.length && head < sent.length && was[head] === sent[head]) head++;
  let tail = 0;
  while (tail < was.length - head && tail < sent.length - head && was.at(-1 - tail) === sent.at(-1 - tail)) tail++;
  let out = sent;
  // From the last to the first, so that the places of those before stay true.
  for (const { at, mark } of line.taken.toReversed()) {
    const place = at <= head ? at : at >= was.length - tail ? sent.length - (was.length - at) : null;
    if (place !== null) out = out.slice(0, place) + mark + out.slice(place);
  }
  return out;
}

/** `sent`, written over the text as `withoutUnshown` gives it, with what was taken out of `stored` put back. Pure. */
export function withUnshown(stored: string, unshown: Unshown, sent: string): string {
  if (!stored || nothing(unshown)) return sent;
  const lines = cut(stored, unshown);
  if (lines.every((l) => l.taken.length === 0)) return sent;
  const shown = lines.filter((l) => l.shown !== null);
  if (sent === shown.map((l) => l.shown).join('\n')) return stored;
  /** The lines not shown that followed each line shown; -1, those before the first. */
  const under = new Map<number, string[]>();
  let at = -1;
  for (const l of lines) {
    if (l.shown !== null) at++;
    else under.set(at, [...(under.get(at) ?? []), l.stored]);
  }
  const out = [...(under.get(-1) ?? [])];
  const ops = lineDiff(
    shown.map((l) => l.shown!),
    sent.split('\n'),
  );
  let i = 0;
  for (let k = 0; k < ops.length; ) {
    if (ops[k]!.kind === 'same') {
      out.push(shown[i]!.stored, ...(under.get(i) ?? []));
      i++;
      k++;
      continue;
    }
    // A run of changes: the lines taken away and the lines written, matched in the order they stand.
    const gone: number[] = [];
    const written: string[] = [];
    for (; k < ops.length && ops[k]!.kind !== 'same'; k++) {
      if (ops[k]!.kind === 'del') gone.push(i++);
      else written.push(ops[k]!.line);
    }
    const pairs = paired(
      gone.map((g) => shown[g]!.shown!),
      written,
    );
    written.forEach((line, w) => {
      const g = pairs.get(w);
      out.push(g === undefined ? line : putBack(shown[gone[g]!]!, line));
    });
    // A passage shown whole stands under words of its own: it stays unless those of its section went.
    if (written.some((l) => l.trim())) for (const g of gone) out.push(...(under.get(g) ?? []));
  }
  return out.join('\n');
}

/** Which of the lines taken away each line written is a new wording of, in order: the ones that share most of it. */
function paired(gone: string[], written: string[]): Map<number, number> {
  const pairs = new Map<number, number>();
  let from = 0;
  written.forEach((line, w) => {
    if (!WORDS.test(line)) return;
    let best = -1;
    let most = 0.5;
    for (let g = from; g < gone.length; g++) {
      const alike = shared(gone[g]!, line);
      if (alike > most) [best, most] = [g, alike];
    }
    if (best < 0) return;
    pairs.set(w, best);
    from = best + 1;
  });
  return pairs;
}

/** How much of two lines is the same words, of the shorter one: 0 to 1. */
function shared(a: string, b: string): number {
  const words = (x: string) => x.match(/[\p{L}\p{N}]+/gu) ?? [];
  const [x, y] = [words(a), words(b)];
  if (!x.length || !y.length) return 0;
  const left = new Map<string, number>();
  for (const w of x) left.set(w, (left.get(w) ?? 0) + 1);
  let same = 0;
  for (const w of y) {
    const n = left.get(w) ?? 0;
    if (n > 0) {
      same++;
      left.set(w, n - 1);
    }
  }
  return same / Math.min(x.length, y.length);
}
