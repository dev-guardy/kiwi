/**
 * A passage given by its lines: of a long passage of a source, the lines that answer the question, in the passage's
 * order, with … where lines are left out. `open` gives the rest.
 *
 * A passage is the unit a source is cited and opened by, and most are a paragraph. A news article cut into passages
 * still gives them at five or six hundred tokens, of which the line that answers is one: a podcast round-up held one
 * paragraph on the trial asked about among eight on other things. Whoever answers reads from the top until its
 * context is full, and three such passages were half of it. A question whose answer is a name, a figure or a yes needs
 * a sentence from each of its sources and room for all of them; given by the lines that answer, the passages of
 * MultiHop-RAG put every place of the answer in what fits three thousand tokens for 44% of its 450 answerable
 * questions, and given whole for 41% (docs/COMPARISON.md). A question that asks for an account, a list or a table is
 * not answered by one line, and its passages are given whole (search/plan.ts, `brief`; api/agent.ts, byTheirLines).
 *
 * Only where a line is what answers: the cross-encoder reads every line against the searches the question was read
 * as, and a passage is given by its lines when its best line earns at least LINES_EXPLAIN of what the passage earned
 * whole. A passage that answers as a whole (a list whose items are the answer, an argument that runs through it) has
 * no line that answers alone, and is given whole. Pure.
 */
import { linesAbove, overLine } from '../util/items.ts';
import { headRows, rowsAbove } from '../util/table.ts';
import { estimateTokens } from '../util/text.ts';
import { linesOf } from './parts.ts';

/**
 * What the lines given of a passage come to at most, in tokens: a paragraph or two, or a table's head and the rows asked
 * for. A passage no longer than this is given whole. Measured (docs/COMPARISON.md), 180 found as many places of answers
 * as 250, which keeps more of what stands around them.
 */
export const LINES_MOST = 250;
/** The share of what the cross-encoder made of a whole passage that its best line must earn for the passage to be given by its lines. */
export const LINES_EXPLAIN = 0.5;
/**
 * A line longer than this many tokens is read in pieces of whole sentences: a sentence or two in any script. Counted
 * in characters (four hundred), a piece of Korean was 250 tokens, what all the lines of a passage may come to, and a
 * passage whose two best lines held the two halves of an answer was given by the first alone.
 */
const LINE_TOKENS = 100;
/** Past this share of a passage, what its lines come to is most of it, and the passage is given whole. */
const MOST_OF_IT = 0.8;

/** What stands for the lines left out. */
const GAP = '…';

const isRow = (line: string) => line.trimStart().startsWith('|');

/** A line that ends as a sentence or a paragraph does: a full stop, a question or an exclamation, a colon, also inside a closing quote or bracket. */
const ENDS = /[.!?。…:;](?:["'”’»)\]]*)\s*$/;
/**
 * A line that stands on its own whatever it ends with: a row of a table, an item of a list, and a line that opens with
 * a mark that is no letter, figure or quotation (※, □, ◦, ▴, 【 …) or with a lone Korean letter (ㅇ, ㅁ), as the items
 * of a Korean report do. Their lines end with no full stop ("… 집중지원 필요"); run on, an item and the note under it
 * were one line, and the note that held half of an answer was read as a scrap of the item above it.
 */
const OWN = /^\s*(?:\||[-*•·]\s|\(?\d{1,3}[.)]\s|\(?[a-zA-Z가-힣][.)]\s|[①-⑳]|[ㄱ-ㆎ]\s|[^\p{L}\p{N}\s"'“‘([])/u;

/**
 * Prose broken across lines where it was printed to a width, as the paragraphs it is: a line that does not end a sentence
 * runs on into the next, unless either stands on its own (a row, an item). A story copied from a printed book breaks its
 * lines every seventy letters; read line by line, its best "lines" were halves of sentences, and given so they read as
 * scraps. Lines that end their sentences, as most texts' do, stay as they are.
 */
export function reflowed(text: string): string {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    const last = out[out.length - 1];
    if (
      t &&
      t !== GAP &&
      last &&
      last !== GAP &&
      !OWN.test(t) &&
      !OWN.test(last) &&
      !isRow(t) &&
      !isRow(last) &&
      !ENDS.test(last)
    )
      out[out.length - 1] = `${last} ${t}`;
    else out.push(t);
  }
  return out.join('\n');
}

/**
 * The units a passage is read in: its lines as they read (reflowed: a sentence broken across lines is one line again),
 * a line longer than LINE_TOKENS cut where a sentence ends (search/parts.ts, linesOf). A row of a table is a line.
 */
export function unitsOf(text: string): string[] {
  const units: string[] = [];
  let apart = false;
  for (const line of reflowed(text).split('\n')) {
    if (line.trim() === GAP) continue;
    if (!line.trim()) {
      apart = true;
      continue;
    }
    // The empty line between two tables stays with the first row of the second: where a table begins, its head is.
    const under = apart && isRow(line) && isRow(units.at(-1) ?? '') ? '\n' : '';
    apart = false;
    const tokens = estimateTokens(line);
    const cut = tokens > LINE_TOKENS ? linesOf(line, Math.floor((LINE_TOKENS * line.length) / tokens)) : [line];
    units.push(...cut.map((u, i) => (i === 0 ? under + u : u)));
  }
  return units;
}

/** Whether a unit is the first row of a table under another. */
const begins = (unit: string) => unit.startsWith('\n');

/**
 * For each row of a table among the units, the units it is read under: its table's head, and the row that names its
 * section. For each item of a list, the lines the list hangs from: the duties of the second of four offices, given
 * without the line that names it, were told as those of the first (util/items.ts).
 */
function headsOf(units: string[]): Map<number, number[]> {
  const out = new Map<number, number[]>();
  const above = linesAbove(units);
  for (const i of above.keys()) {
    const over = overLine(units, i, above);
    if (over.length) out.set(i, over);
  }
  for (let i = 0; i < units.length; ) {
    if (!isRow(units[i]!)) {
      i++;
      continue;
    }
    let end = i + 1;
    while (end < units.length && isRow(units[end]!) && !begins(units[end]!)) end++;
    const rows = units.slice(i, end);
    for (let k = i + headRows(rows); k < end; k++)
      out.set(
        k,
        rowsAbove(rows, k - i).map((r) => i + r),
      );
    i = end;
  }
  return out;
}

/** The units of the table a unit is a row of, first to last; none for a unit that is no row. */
function tableOf(units: string[], i: number): number[] {
  if (!isRow(units[i]!)) return [];
  let from = i;
  let to = i;
  while (from > 0 && !begins(units[from]!) && isRow(units[from - 1]!)) from--;
  while (to < units.length - 1 && isRow(units[to + 1]!) && !begins(units[to + 1]!)) to++;
  return Array.from({ length: to - from + 1 }, (_, k) => from + k);
}

/** Whether a passage is given by its lines: its best line earns enough of what the whole passage earned. */
export function answeredByALine(whole: number | undefined, lines: number[]): boolean {
  if (whole === undefined || lines.length === 0) return false;
  return Math.max(...lines) >= LINES_EXPLAIN * whole;
}

/**
 * The lines given of a passage, in the passage's order, with … where lines are left out; nothing where they would be
 * most of it (MOST_OF_IT), and the passage is then given whole. Within `most` tokens: first the lines that answer, those
 * that earn at least LINES_EXPLAIN of what the best line earned, best first (the best whatever its length), each row
 * of a table with that table's head and each item of a list with the lines it stands under; then what they stand in, for a row its whole table and the line above the table
 * that says what it is, for a line of prose the line before and after it, the best line's first; then whatever else
 * fits, best first. A line that answers may
 * lean on its neighbour, "her daughter" on the line that says whose, and a share of a total on the total: the cross-
 * encoder, reading each line alone, put a line a fiftieth under the one before it that it explained, and the row that
 * gave the total under rows of other matters. `text`, the passage as it was to be given, says whether it already went on
 * before or after (one part of a long passage, search/parts.ts): the lines given say so too.
 */
export function bestLines(units: string[], scores: number[], most = LINES_MOST, text = ''): string | undefined {
  const heads = headsOf(units);
  const cost = (k: number) => estimateTokens(units[k]!) + 1;
  const kept = new Set<number>();
  let spent = 0;
  // The units named that are not given yet, all of them if they fit what is left: the first ever taken always do.
  const take = (ks: number[]): boolean => {
    const fresh = [...new Set(ks)].filter((k) => k >= 0 && k < units.length && !kept.has(k));
    const c = fresh.reduce((n, k) => n + cost(k), 0);
    if (kept.size > 0 && spent + c > most) return false;
    for (const k of fresh) kept.add(k);
    spent += c;
    return true;
  };
  const best = scores.map((_, k) => k).sort((a, b) => scores[b]! - scores[a]! || a - b);
  const top = scores[best[0]!] ?? 0;
  const answering = best.filter((i) => scores[i]! >= LINES_EXPLAIN * top);
  for (const i of answering) take([i, ...(heads.get(i) ?? [])]);
  const given = answering.filter((i) => kept.has(i));
  for (const i of given) {
    const table = tableOf(units, i);
    // A row with its table, and the line above the table that says what it is; a line of prose with those around it.
    if (table.length)
      for (const ks of [table, [table[0]! - 1]]) take(ks.filter((k) => !isRow(units[k] ?? '|') || table.includes(k)));
    else for (const k of [i - 1, i + 1]) take([k, ...(heads.get(k) ?? [])]);
  }
  for (const i of best) {
    if (spent >= most) break;
    take([i, ...(heads.get(i) ?? [])]);
  }
  const total = units.reduce((n, _, k) => n + cost(k), 0);
  if (spent >= total * MOST_OF_IT) return undefined;
  const out: string[] = [];
  let last = -1;
  for (const k of [...kept].sort((a, b) => a - b)) {
    if (k !== last + 1 || (k === 0 && text.startsWith(`${GAP}\n`))) out.push(GAP);
    out.push(units[k]!);
    last = k;
  }
  if (last < units.length - 1 || text.endsWith(`\n${GAP}`)) out.push(GAP);
  return out.join('\n');
}
