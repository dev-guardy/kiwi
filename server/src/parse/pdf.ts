import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { config } from '../config.ts';
import { words } from '../content/index.ts';
import { opensItem, opensWithParticle, wrapGlue } from '../segment/segmenter.ts';
import { picturesIn } from './cell-pictures.ts';
import { canvas, FigureSink, isBlank, MAX_OPENED_PIXELS } from './figures.ts';
import type { PdfLayout } from './layout.ts';
import { type Box, collectPainted, FIGURE_CAPTION, figureRegions, picturesInCells } from './pdf-figures.ts';
import { layoutDrawings, layoutTables, onPage, PICTURE_WORDS } from './pdf-layout.ts';
import { collectRulings, findTables, type Matrix, type PdfTable, type TextRun, tableCells } from './pdf-table.ts';
import { isNumberWord, numbersWithoutTable } from './quality.ts';
import { boxedLines, expandCells, oneThingEach, rowLine } from './table.ts';
import { type Line, markAt, type ParsedFile, ParseFailure, type ParseStats } from './types.ts';

const require = createRequire(import.meta.url);
const pdfRoot = dirname(require.resolve('pdfjs-dist/package.json'));

type Item = TextRun;

/** A run with a letter or a digit in it: words, not a bullet or a rule. */
const WORDED = /[\p{L}\p{N}]/u;

interface PageLine {
  text: string;
  /** Position as a fraction of page height, 0 = top. */
  rel: number;
  endsWithSpace: boolean;
  /** Where the line's words begin and end, in page units. */
  left?: number;
  right: number;
  /** A table row, already in "| a | b |" form. */
  table?: boolean;
  /** A picture at this height; `text` is its caption. Carried with `table` set so text rules leave it alone. */
  figure?: Line;
  /** The tallest glyph on the line, in page units: how large it is printed. */
  size?: number;
  /** For a line in a column of a page set in columns: where the column's lines end. */
  edge?: number;
}

interface RawPage {
  width: number;
  height: number;
  /** Text outside tables. */
  items: Item[];
  tables: PdfTable[];
  /** Pictures cut from the page, with where they were. */
  figures: Array<{ line: Line; box: Box }>;
}

/** `m` applied first, then `outer`: a point of `m`'s space in `outer`'s. */
const along = (outer: Matrix, m: Matrix): Matrix => [
  m[0] * outer[0] + m[1] * outer[2],
  m[0] * outer[1] + m[1] * outer[3],
  m[2] * outer[0] + m[3] * outer[2],
  m[2] * outer[1] + m[3] * outer[3],
  m[4] * outer[0] + m[5] * outer[2] + outer[4],
  m[4] * outer[1] + m[5] * outer[3] + outer[5],
];

/** Letters of scripts a word may be cut between without a hyphen. */
const CUT_ANYWHERE = /[\p{Script=Hangul}\p{Script=Han}]/u;

/** A column of a table by its edges. */
const columnKey = (left: number, right: number) => `${Math.round(left)}:${Math.round(right)}`;

/** How wide the first letter of a line is printed: a Hangul or Chinese letter about as wide as it is high, another half. */
const letterWidth = (text: string, glyph: number) =>
  /^[\p{Script=Hangul}\p{Script=Han}]/u.test(text) ? glyph : glyph * 0.55;

/** How wide a word is printed, by the same measure. */
const wordWidth = (word: string, glyph: number) =>
  [...word].reduce((w, ch) => w + (/[\p{Script=Hangul}\p{Script=Han}]/u.test(ch) ? glyph * 0.95 : glyph * 0.55), 0);

interface CellLines {
  left: number;
  right: number;
  lines: PageLine[];
  glyph: number;
}

/**
 * How the lines of a table's cells were broken, and the room a line had in each column.
 *
 * A page printed from a browser, or from a word processor, sets a cell's words in from its rulings, and in a narrow
 * column in the middle of it: a line that wrapped never reaches the ruling. The room a line had is the column's
 * width less the least that any of its lines stays clear of the rulings on either side (for a centred column, the
 * widest line's margin). Then a table breaks its lines one of two ways, and its lines show which:
 *   - by words: a line ends where a word ends, and a word is cut only when it is too long for a line of its own.
 *     A line that wrapped then often stops short of its room ("가람시 기획조정실" over "정책기획관", room for two
 *     more letters left);
 *   - by letters: a line is filled to its last letter, wherever a word stands ("가람시 시민위원회 위원" over "장").
 * A column with one cell in it shows nothing of its room (a box of two centred lines), and its lines are read as
 * before: full where they reach the ruling.
 */
function cellLayout(table: PdfTable, pageHeight: number) {
  const cells = new Map<Item[], CellLines>();
  const pad = new Map<string, number>();
  const filled = new Map<string, number>();
  for (const row of table.rows)
    for (const c of row) {
      const lines = buildLines(c.runs, pageHeight);
      const glyph = c.runs.reduce((m, r) => Math.max(m, r.h), 0) || 10;
      cells.set(c.runs, { left: c.left, right: c.right, lines, glyph });
      if (lines.length === 0) continue;
      const k = columnKey(c.left, c.right);
      filled.set(k, (filled.get(k) ?? 0) + 1);
      for (const l of lines)
        pad.set(k, Math.min(pad.get(k) ?? Number.POSITIVE_INFINITY, (l.left ?? c.left) - c.left, c.right - l.right));
    }
  const roomOf = (c: CellLines): number => {
    const k = columnKey(c.left, c.right);
    if ((filled.get(k) ?? 0) < 2) return 0;
    return Math.max(0, c.right - c.left - 2 * Math.max(0, pad.get(k) ?? 0));
  };
  // A line that wrapped and stopped short of its room by more than a space and a letter ended where a word did.
  let wrapped = 0;
  let short = 0;
  for (const c of cells.values()) {
    const room = roomOf(c);
    if (!room) continue;
    for (let i = 0; i + 1 < c.lines.length; i++) {
      const l = c.lines[i]!;
      const next = c.lines[i + 1]!.text;
      // Only a break between two letters a word may be cut between says how the table breaks: before a Latin word,
      // which no table cuts, a line stops short either way.
      if (!CUT_ANYWHERE.test(l.text.slice(-1)) || !CUT_ANYWHERE.test(next.charAt(0))) continue;
      wrapped++;
      if (room - (l.right - (l.left ?? l.right)) >= c.glyph * 0.3 + letterWidth(next, c.glyph)) short++;
    }
  }
  // The words the table writes where no line breaks them: whether a line's first word stands on its own elsewhere.
  const words = new Set<string>();
  for (const c of cells.values())
    c.lines.forEach((l, i) => {
      const ws = l.text.split(/\s+/).filter(Boolean);
      ws.forEach((w, j) => {
        const atBreak = (j === 0 && i > 0) || (j === ws.length - 1 && i + 1 < c.lines.length);
        if (!atBreak) words.add(w);
      });
    });
  // Most of its wrapped lines stopping short: broken by words. A line a paragraph of the cell ends on stops short in
  // any table, so a few such lines among lines filled to the last letter say nothing.
  return { cells, roomOf, words, byWords: short * 2 > wrapped };
}

/** A column whose lines have room for fewer letters than this holds no word whole. */
const NARROW_LETTERS = 3.5;

/** Lines of a cell whose letters differ in size by this share are two units, not one wrapped. */
const RESIZED = 0.2;

/**
 * The text of one table cell: its lines joined with a space where a line ended a word, and without one where the
 * break fell inside a word (cellLayout says how the table broke its lines). A line that opens an item of a list
 * stands apart.
 */
function cellText(
  c: CellLines,
  right: number,
  room: number,
  byWords: boolean,
  standsAlone: (word: string) => boolean,
): string {
  let out = '';
  let prev: PageLine | undefined;
  for (const l of c.lines) {
    if (prev) {
      const width = prev.right - (prev.left ?? prev.right);
      // The room the line had: learned from its column, or, alone in it, the ruling it may reach.
      const stoppedShort = room
        ? room - width >= c.glyph * 0.3 + letterWidth(l.text, c.glyph) * 0.9
        : prev.right < right - c.glyph * 0.75;
      // A line printed at another size is another unit, not the rest of the line above (a small "No. 27" over a name).
      const resized = !!prev.size && !!l.size && Math.abs(prev.size - l.size) >= RESIZED * Math.max(prev.size, l.size);
      // A column too narrow for any word (a label set one or two letters to a line, top to bottom): every break in it
      // falls inside a word.
      const narrow = room > 0 && room < NARROW_LETTERS * c.glyph;
      let glue: '' | ' ' = ' ';
      if (narrow && !resized && CUT_ANYWHERE.test(prev.text.slice(-1)) && CUT_ANYWHERE.test(l.text.charAt(0)))
        glue = '';
      else if (opensItem(l.text) || stoppedShort || resized) glue = ' ';
      else if (!byWords || !room) {
        // Filled to the last letter where the table breaks anywhere: two words the document writes on their own
        // elsewhere were two words here too; else the body text's inference decides.
        const last = prev.text.split(/\s+/).pop() ?? '';
        const first = l.text.split(/\s+/)[0] ?? '';
        glue = standsAlone(last) && standsAlone(first) ? ' ' : wrapGlue(out, l.text, prev.endsWithSpace);
      } else {
        // Broken by words: inside a word only where the word was too long for a line of its own (a three-letter name in a column
        // two letters wide) and the next line does not open with a word the table writes on its own elsewhere
        // ("육군특수전사령부" over "참모장"), or before a particle, which never stands alone.
        const last = prev.text.split(/\s+/).pop() ?? '';
        const first = l.text.split(/\s+/)[0] ?? '';
        const tooLong = wordWidth(last + first, c.glyph) > room && !standsAlone(first);
        // Cut letter from letter only in a script written without hyphens (Hangul, Chinese); a Latin word or a mark
        // after one ("[b]") goes by the body text's rule, which knows the hyphen.
        const lettered = CUT_ANYWHERE.test(last.slice(-1)) && CUT_ANYWHERE.test(first.charAt(0));
        glue =
          (tooLong && lettered) || opensWithParticle(l.text)
            ? ''
            : lettered
              ? ' '
              : wrapGlue(out, l.text, prev.endsWithSpace);
      }
      out += glue;
    }
    out += l.text;
    prev = l;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * The words a document writes where no line breaks them, in its tables and its text: a word a line of a cell opens
 * with that the document writes on its own elsewhere was a word of its own there too (cellText).
 */
function wordsWritten(raw: RawPage[]): Set<string> {
  const words = new Set<string>();
  for (const page of raw) {
    for (const t of page.tables) for (const w of cellLayout(t, page.height).words) words.add(w);
    // A line's first and last words may be the halves of a word its breaks cut.
    for (const l of buildLines(page.items, page.height)) for (const w of l.text.split(/\s+/).slice(1, -1)) words.add(w);
  }
  return words;
}

/**
 * A table as lines of text, one per row. Rows with nothing in them are dropped. Rulings round text with nothing side
 * by side in them are a box, not a table: its lines are text (a picture in it keeps it a table, its cell's own).
 */
export function tableLines(table: PdfTable, pageHeight: number, written: Set<string> = new Set()): PageLine[] {
  const layout = cellLayout(table, pageHeight);
  const grid = expandCells(
    tableCells(table, (runs, _left, right) => {
      const c = layout.cells.get(runs)!;
      // A word of two letters or more the table or the document writes on its own: a single letter standing alone says
      // nothing (a label set a letter to a line leaves single letters everywhere).
      return cellText(
        c,
        right,
        layout.roomOf(c),
        layout.byWords,
        (w) => [...w].length >= 2 && (layout.words.has(w) || written.has(w)),
      );
    }),
  );
  const rel = 1 - table.top / pageHeight;
  if (oneThingEach(grid) && !grid.some((row) => row.some((c) => picturesIn(c).length)))
    return boxedLines(grid).map((text) => ({ text, rel, endsWithSpace: false, right: 0 }));
  return grid
    .filter((row) => row.some((c) => c && c !== '〃'))
    .map((row) => ({ text: rowLine(row), rel, endsWithSpace: false, right: 0, table: true }));
}

/** The glyph size that carries the most characters: the size of the body text. */
function bodySize(lines: PageLine[]): number {
  const chars = new Map<number, number>();
  for (const l of lines) {
    if (l.table || l.figure || !l.size) continue;
    const size = Math.round(l.size * 2) / 2;
    chars.set(size, (chars.get(size) ?? 0) + l.text.length);
  }
  let best = 0;
  let most = 0;
  for (const [size, n] of chars) if (n > most) [best, most] = [size, n];
  return best;
}

function buildLines(items: Item[], pageHeight: number): PageLine[] {
  // Top to bottom, then left to right. Items on one visual line share a baseline
  // within a tolerance that scales with glyph height.
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: Item[][] = [];
  for (const it of sorted) {
    const row = rows[rows.length - 1];
    const ref = row?.[0];
    if (row && ref && Math.abs(ref.y - it.y) <= Math.max(2, Math.min(ref.h, it.h) * 0.5)) row.push(it);
    else rows.push([it]);
  }
  const lines: PageLine[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    let text = '';
    let prev: Item | undefined;
    for (const it of row) {
      if (prev) {
        const gap = it.x - (prev.x + prev.w);
        const unit = Math.max(prev.h, it.h, 1);
        // A visible gap between runs is a space; table cells get a wider separator.
        if (gap > unit * 1.5) text += '  ';
        else if (gap > unit * 0.18 && !text.endsWith(' ') && !it.str.startsWith(' ')) text += ' ';
      }
      text += it.str;
      prev = it;
    }
    if (!text.trim()) continue;
    const first = row[0]!;
    const last = row[row.length - 1]!;
    lines.push({
      text: text.replace(/ {3,}/g, '  ').trim(),
      rel: 1 - first.y / pageHeight,
      endsWithSpace: /\s$/.test(text),
      left: first.x,
      right: last.x + last.w,
      // How large the line's words are printed: a bullet or a sign set larger than the words beside it ("•" at 12 pt before
      // 10 pt text) does not make the line larger, or the line under it would read as the start of something else.
      size: (row.some((it) => WORDED.test(it.str))
        ? row.filter((it) => WORDED.test(it.str))
        : row.filter((it) => it.str.trim())
      ).reduce((m, it) => Math.max(m, it.h), 0),
    });
  }
  return lines;
}

/** Empty vertical bands of a page, as [start, end] fractions of the page width. */
function gutters(page: RawPage): Array<[number, number]> {
  const BINS = 240;
  const cover = new Uint16Array(BINS);
  let visible = 0;
  for (const it of page.items) {
    if (!it.str.trim()) continue;
    visible++;
    const from = Math.max(0, Math.floor((it.x / page.width) * BINS));
    const to = Math.min(BINS - 1, Math.floor(((it.x + Math.max(it.w, 1)) / page.width) * BINS));
    for (let k = from; k <= to; k++) cover[k]!++;
  }
  if (visible < 12) return [];
  const out: Array<[number, number]> = [];
  let start = -1;
  for (let k = Math.floor(BINS * 0.1); k <= Math.ceil(BINS * 0.9); k++) {
    if (cover[k] === 0) {
      if (start === -1) start = k;
    } else if (start !== -1) {
      if (k - start >= BINS * 0.02) out.push([start / BINS, k / BINS]);
      start = -1;
    }
  }
  return out;
}

/**
 * How many pages of text are printed side by side on each sheet.
 *
 * Regulations are often exported two or three pages to a landscape sheet. Reading
 * such a sheet line by line interleaves the pages. The layout is a property of the
 * whole file, so it is decided once from all sheets: a file is N-up when most
 * sheets have an empty band at every k/N of the width. Deciding per sheet would be
 * fooled by tables (whose columns also leave empty bands) and by sheets where a
 * dot leader or a centred page number happens to cross a boundary.
 */
function detectColumns(pages: RawPage[]): { n: number; cuts: (page: RawPage) => number[] } {
  const withText = pages.filter((p) => p.items.filter((i) => i.str.trim()).length >= 12);
  const none = { n: 1, cuts: () => [] as number[] };
  if (withText.length === 0) return none;
  const landscape = withText.filter((p) => p.width > p.height * 1.15).length / withText.length >= 0.6;
  const near = (g: [number, number], at: number) => g[0] - 0.035 <= at && at <= g[1] + 0.035;
  for (const n of landscape ? [3, 2] : [2]) {
    const boundaries = Array.from({ length: n - 1 }, (_, k) => (k + 1) / n);
    const votes = withText.filter((p) => {
      const gs = gutters(p);
      return boundaries.every((b) => gs.some((g) => near(g, b)));
    }).length;
    if (votes / withText.length >= (landscape ? 0.5 : 0.75)) {
      return {
        n,
        cuts: (page) => {
          const gs = gutters(page);
          return boundaries.map((b) => {
            const g = gs.find((x) => near(x, b));
            return (g ? (g[0] + g[1]) / 2 : b) * page.width;
          });
        },
      };
    }
  }
  return none;
}

/** A part of a page read as one flow of text: the full width, or one column of a stretch set in columns. */
interface Block {
  items: Item[];
  tables: PdfTable[];
  figures: RawPage['figures'];
  /** One column of a stretch in columns: its lines wrap at the column's edge, not the page's. */
  column: boolean;
}

/**
 * The order to read a page in.
 *
 * Text set in two columns is read down the left column, then down the right one. Lines
 * are grouped by height first, so reading such a page as it comes would run each line of
 * the left column into the line beside it. A stretch of the page is taken to be in two
 * columns when one vertical band near the middle is crossed by none of its lines (a line's
 * words closer together than a wide gap count as one), with at least five lines on each
 * side, and each side reading as text or as rows that start with their label (two tables
 * side by side). A side narrower than a quarter of the page is a column only when it is a
 * sidebar beside the text (an analyst's name, a rating, a price, as reports set their first
 * page): at least an eighth of the page wide, ten lines or more on each side, printed to a
 * spacing of its own (fewer than four in five of its lines stand level with a line beside
 * them), and beside text more than a third of the page wide whose lines nearly all start at
 * one edge. Labels beside values, as on a form, stand level with their values; a table drawn
 * without rules has narrow columns that start where their cells do. Lines that cross the
 * band, and tables or pictures that do, end the stretch; above and below it the page is read across as before. A stretch that has
 * the shape of columns but where one side is numbers without labels may be one table read
 * across or a column beside a table: it is read across, and reported (pages_order_uncertain).
 */
function readingBlocks(page: RawPage): { blocks: Block[]; uncertain: boolean } {
  const whole = (): { blocks: Block[]; uncertain: boolean } => ({
    blocks: [{ items: page.items, tables: page.tables, figures: page.figures, column: false }],
    uncertain: false,
  });
  const W = page.width;
  // A table's rows are lines of the page: a page of statements side by side holds little text outside its tables.
  if (page.items.filter((it) => it.str.trim()).length + page.tables.reduce((n, t) => n + t.rows.length, 0) < 12)
    return whole();

  // Lines by height, each with the stretches of text it covers.
  interface Row {
    y: number;
    items: Item[];
    spans: Array<[number, number]>;
    table?: PdfTable;
    figure?: RawPage['figures'][number];
  }
  const rows: Row[] = [];
  for (const it of [...page.items].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const row = rows[rows.length - 1];
    const ref = row?.items[0];
    if (row && ref && Math.abs(ref.y - it.y) <= Math.max(2, Math.min(ref.h, it.h) * 0.5)) row.items.push(it);
    else rows.push({ y: it.y, items: [it], spans: [] });
  }
  for (const row of rows) {
    let prev: Item | undefined;
    for (const it of row.items.filter((x) => x.str.trim()).sort((a, b) => a.x - b.x)) {
      const last = row.spans[row.spans.length - 1];
      if (last && prev && it.x - last[1] <= Math.max(prev.h, it.h, 1) * 1.5) last[1] = Math.max(last[1], it.x + it.w);
      else row.spans.push([it.x, it.x + it.w]);
      prev = it;
    }
  }
  const text = rows.filter((r) => r.spans.length);

  // The band crossed by the fewest lines, between 30% and 70% of the width; the middle of the widest such band.
  const BINS = 200;
  const lo = Math.ceil(BINS * 0.3);
  const hi = Math.floor(BINS * 0.7);
  const counts = Array.from({ length: hi - lo + 1 }, (_, i) => {
    const x = ((lo + i + 0.5) / BINS) * W;
    return text.filter((r) => r.spans.some(([a, b]) => a < x && b > x)).length;
  });
  const best = Math.min(...counts);
  if (best > text.length * 0.6) return whole();
  // Among the bands crossed by the fewest lines, those no table is drawn across, where there are any: a page whose
  // figures stand in tables side by side has little text to place the band by, and a cut through a table splits it.
  const tableAt = (k: number) =>
    page.tables.some((t) => t.left < ((k + 0.5) / BINS) * W && t.right > ((k + 0.5) / BINS) * W);
  const clearOfTables = counts.some((n, i) => n === best && !tableAt(lo + i));
  const fits = (k: number) => counts[k - lo] === best && (!clearOfTables || !tableAt(k));
  let run: [number, number] = [lo, lo];
  let start = -1;
  for (let k = lo; k <= hi + 1; k++) {
    if (k <= hi && fits(k)) {
      if (start === -1) start = k;
    } else if (start !== -1) {
      if (k - 1 - start > run[1] - run[0] || !fits(run[0])) run = [start, k - 1];
      start = -1;
    }
  }
  const cut = ((run[0] + run[1] + 1) / 2 / BINS) * W;

  const crosses = (r: Row) =>
    r.table
      ? r.table.left < cut - 4 && r.table.right > cut + 4
      : r.figure
        ? r.figure.box.x1 < cut - 4 && r.figure.box.x2 > cut + 4
        : r.spans.some(([a, b]) => a < cut && b > cut);
  const all: Row[] = [
    ...rows,
    ...page.tables.map((t) => ({ y: t.top, items: [], spans: [], table: t })),
    ...page.figures.map((f) => ({ y: f.box.y2, items: [], spans: [], figure: f })),
  ].sort((a, b) => b.y - a.y);

  // Stretches of lines none of which crosses the band, judged one by one.
  const sides = (stretch: Row[]) => {
    const half = (left: boolean) =>
      stretch.flatMap((r) => {
        // A table on one side is lines of that side, a row each, which start with their label: a report's sidebar
        // whose figures stand in tables (a layout model's, parse/pdf-layout.ts) is a column as much as one of text.
        if (r.table)
          return (r.table.left + r.table.right) / 2 < cut === left
            ? r.table.rows.map(() => ({
                width: (r.table!.right - r.table!.left) / W,
                start: r.table!.left / W,
                words: ['|'],
              }))
            : [];
        const spans = r.spans.filter(([a, b]) => (left ? b <= cut : a >= cut));
        if (!spans.length) return [];
        const words = r.items
          .filter((it) => it.str.trim() && (left ? it.x + it.w <= cut : it.x >= cut))
          .sort((a, b) => a.x - b.x)
          .map((it) => it.str)
          .join(' ')
          .trim()
          .split(/\s+/);
        return [
          {
            width: (Math.max(...spans.map((s) => s[1])) - Math.min(...spans.map((s) => s[0]))) / W,
            start: Math.min(...spans.map((s) => s[0])) / W,
            words,
          },
        ];
      });
    return [half(true), half(false)] as const;
  };
  const verdict = (stretch: Row[]): 'columns' | 'across' | 'uncertain' => {
    const [left, right] = sides(stretch);
    if (
      left.length < 5 ||
      right.length < 5 ||
      Math.min(left.length, right.length) / Math.max(left.length, right.length) < 0.3
    )
      return 'across';
    const median = (w: number[]) => w.sort((a, b) => a - b)[Math.floor(w.length / 2)]!;
    const widths = [median(left.map((l) => l.width)), median(right.map((l) => l.width))] as const;
    const narrow = Math.min(...widths);
    /** The share of a side's lines that start where most of them do. */
    const edge = (side: Array<{ start: number }>) =>
      Math.max(...side.map((l) => side.filter((o) => Math.abs(o.start - l.start) <= 0.015).length)) / side.length;
    if (narrow < 0.25) {
      if (narrow < 0.12) return 'across';
      const paired = stretch.filter((r) => r.spans.some(([, b]) => b <= cut) && r.spans.some(([a]) => a >= cut)).length;
      const few = Math.min(left.length, right.length);
      const text = widths[0] < widths[1] ? right : left;
      if (few < 10 || paired >= few * 0.8 || Math.max(...widths) < 0.35 || edge(text) < 0.85) return 'across';
    }
    // Text, or rows that start with their label: read down. Numbers without labels: perhaps one table read across.
    const kind = (side: Array<{ words: string[] }>) => {
      const numeric = side.filter((l) => numbersWithoutTable(l.words.join(' '))).length / side.length;
      const labelled = side.filter((l) => l.words[0] && !isNumberWord(l.words[0])).length / side.length;
      return numeric < 0.5 ? 'text' : labelled >= 0.5 ? 'labelled' : 'numbers';
    };
    return kind(left) !== 'numbers' && kind(right) !== 'numbers' ? 'columns' : 'uncertain';
  };

  const blocks: Block[] = [];
  let uncertain = false;
  let flow: Block | undefined;
  const toFlow = (r: Row) => {
    flow ??= { items: [], tables: [], figures: [], column: false };
    flow.items.push(...r.items);
    if (r.table) flow.tables.push(r.table);
    if (r.figure) flow.figures.push(r.figure);
  };
  /** A stretch of lines none of which crosses the band: read down its columns, or across. */
  const settle = (stretch: Row[]) => {
    const v = stretch.length ? verdict(stretch) : 'across';
    if (v !== 'columns') {
      if (v === 'uncertain') uncertain = true;
      for (const r of stretch) toFlow(r);
      return;
    }
    if (flow) blocks.push(flow);
    flow = undefined;
    const side = (left: boolean): Block => ({
      items: stretch.flatMap((r) => r.items.filter((it) => it.x + it.w / 2 < cut === left)),
      tables: stretch.flatMap((r) => (r.table && (r.table.left + r.table.right) / 2 < cut === left ? [r.table] : [])),
      figures: stretch.flatMap((r) =>
        r.figure && (r.figure.box.x1 + r.figure.box.x2) / 2 < cut === left ? [r.figure] : [],
      ),
      column: true,
    });
    blocks.push(side(true), side(false));
  };
  for (let i = 0; i < all.length; ) {
    if (crosses(all[i]!)) {
      toFlow(all[i++]!);
      continue;
    }
    let j = i;
    while (j < all.length && !crosses(all[j]!)) j++;
    // A running header or footer with a space in it is not part of the columns: lines in the band at the top or
    // the bottom of the page, set apart from the rest by more than twice the usual line spacing, are read across.
    // A table's rows are lines too, each at its share of the table's height: a page of tables has few lines of text to
    // measure the usual spacing by.
    const ys = all
      .slice(i, j)
      .flatMap((r) =>
        r.table
          ? r.table.rows.map(
              (_, k) => r.table!.top - ((k + 0.5) * (r.table!.top - r.table!.bottom)) / r.table!.rows.length,
            )
          : r.spans.length
            ? [r.y]
            : [],
      )
      .sort((a, b) => b - a);
    const spacing =
      ys
        .slice(1)
        .map((y, k) => ys[k]! - y)
        .sort((a, b) => a - b)[Math.floor((ys.length - 1) / 2)] ?? 0;
    const apart = (k: number) => spacing > 0 && ys[k]! - ys[k + 1]! > spacing * 2;
    let head = 0;
    for (let k = 0; k + 1 < ys.length && 1 - ys[k]! / page.height <= 0.09; k++) if (apart(k)) head = k + 1;
    let tail = ys.length;
    for (let k = ys.length - 2; k >= 0 && 1 - ys[k + 1]! / page.height >= 0.91; k--) if (apart(k)) tail = k + 1;
    const top = head > 0 ? ys[head - 1]! : Infinity;
    const bottom = tail < ys.length ? ys[tail]! : -Infinity;
    let a = i;
    while (a < j && all[a]!.y >= top) toFlow(all[a++]!);
    let e = j;
    while (e > a && all[e - 1]!.y <= bottom) e--;
    settle(all.slice(a, e));
    for (let k = e; k < j; k++) toFlow(all[k]!);
    i = j;
  }
  if (flow) blocks.push(flow);
  if (!blocks.some((b) => b.column)) return { ...whole(), uncertain };
  return { blocks, uncertain };
}

/**
 * The page numbers printed on the pages, when the file declares none: the number standing
 * alone in the header or footer band ("16", "- 16 -", "16 / 120"), kept only where the
 * next or the previous page has a number at the same distance from its own place in the
 * file. A number no neighbour agrees with may be anything (a figure number, a date) and
 * is left out.
 */
function printedNumbers(columns: Array<{ page: number; lines: PageLine[] }>, pages: number): Array<string | null> {
  const ALONE = /^[-–—\s]*(\d{1,4})(?:\s*[-–—/]\s*\d{1,4})?[-–—\s]*$/;
  const printed = new Map<number, number>();
  for (const { page, lines } of columns) {
    const text = lines.filter((l) => !l.table && !l.figure);
    const band = text.filter((l) => l.rel <= 0.09 || l.rel >= 0.91);
    const numbers = band.map((l) => ALONE.exec(l.text)?.[1]).filter((n): n is string => !!n);
    if (numbers.length === 1) printed.set(page, Number(numbers[0]));
  }
  const offset = (p: number) => (printed.has(p) ? printed.get(p)! - p : undefined);
  const out: Array<string | null> = [];
  for (let p = 1; p <= pages; p++) {
    const d = offset(p);
    out.push(d !== undefined && (offset(p - 1) === d || offset(p + 1) === d) ? String(printed.get(p)) : null);
  }
  return out;
}

/** A period a table is headed by: "2024", "2026F", "1Q26", "4Q25E", "FY24". */
const PERIOD = /^(?:(?:19|20)\d{2}[AEFP]?|[1-4][QH]\d{2}[AEFP]?|FY\d{2,4}[AEFP]?)$/i;
/** What a table prints where it has no figure. */
const NO_FIGURE = /^(?:[-–—]|n\/?a)$/i;

/** A line as a label and the words at its end that `cell` takes, as many as there are in a row. */
function trailing(text: string, cell: (w: string) => boolean): { label: string; cells: string[] } {
  const words = text.trim().split(/\s+/);
  let n = 0;
  while (n < words.length && cell(words[words.length - 1 - n]!)) n++;
  return { label: words.slice(0, words.length - n).join(' '), cells: words.slice(words.length - n) };
}

/**
 * A line read from its end as groups of a label and the cells after it. Two statements set side by side
 * ("매출액 412 438 465 유동자산 236 251 270") give two groups; a line that does not end in a cell gives none.
 */
function groups(text: string, cell: (w: string) => boolean): Array<{ label: string; cells: string[] }> {
  const words = text.trim().split(/\s+/);
  const out: Array<{ label: string; cells: string[] }> = [];
  let end = words.length;
  while (end > 0) {
    let start = end;
    while (start > 0 && cell(words[start - 1]!)) start--;
    if (start === end) break;
    let from = start;
    while (from > 0 && !cell(words[from - 1]!)) from--;
    out.unshift({ label: words.slice(from, start).join(' '), cells: words.slice(start, end) });
    end = from;
  }
  return end === 0 ? out : [];
}

/**
 * A table printed without rules under a head of periods, as financial statements are set:
 * "(억원) 2024 2025 2026F 2027F 2028F" over "매출액 1,462 1,503 1,720 1,935 2,118".
 * Read as lines of text its figures would lose their columns (table_flattened). Where three periods
 * or more head two rows or more, each a label and exactly as many figures, the columns are known,
 * and the lines become the table's rows. Two statements printed side by side under one line of two
 * heads stay side by side, a label and its figures for each. A row with another count (a figure left
 * out, one more figure, one side only) or without a label ends the table there; it and what follows
 * stay as they were read.
 */
export function tablesUnderPeriods(lines: Line[]): Line[] {
  const figure = (w: string) => isNumberWord(w) || NO_FIGURE.test(w);
  const out: Line[] = [];
  for (let i = 0; i < lines.length; ) {
    const l = lines[i]!;
    const one = l.table || l.figure ? undefined : trailing(l.text, (w) => PERIOD.test(w));
    const sides = one && one.cells.length >= 3 ? groups(l.text, (w) => PERIOD.test(w)) : [];
    // Side by side when every head has as many periods and each past the first is named.
    const head =
      sides.length > 1 && sides.every((g, k) => g.cells.length === sides[0]!.cells.length && (k === 0 || g.label))
        ? sides
        : one && one.cells.length >= 3
          ? [one]
          : undefined;
    if (head) {
      const width = head[0]!.cells.length;
      const rows: string[][] = [];
      let j = i + 1;
      for (; j < lines.length; j++) {
        const r = lines[j]!;
        if (r.table || r.figure || r.page !== l.page) break;
        const row = head.length === 1 ? [trailing(r.text, figure)] : groups(r.text, figure);
        if (
          row.length !== head.length ||
          row.some((g) => g.cells.length !== width || !g.label || !g.cells.some((c) => /\d/.test(c)))
        )
          break;
        rows.push(row.flatMap((g) => [g.label, ...g.cells]));
      }
      if (rows.length >= 2) {
        for (const cells of [head.flatMap((g) => [g.label, ...g.cells]), ...rows])
          out.push({ text: rowLine(cells), page: l.page, table: true });
        i = j;
        continue;
      }
    }
    out.push(l);
    i++;
  }
  return out;
}

/** Signature of a line for detecting running headers and footers: digits are wildcards. */
function furniture(text: string): string {
  return text.replace(/\d+/g, '#').replace(/\s+/g, '');
}

/** The scripts documents are written in. A letter of any other script in a page's text is a glyph read as a code point it is not. */
const WRITTEN =
  /[\p{Script=Latin}\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Bopomofo}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Georgian}\p{Script=Armenian}\p{Script=Ethiopic}]/u;

/** Whether one character of a page's text is one no document writes: what a font without a usable character map gives. */
function misread(ch: string): boolean {
  const c = ch.codePointAt(0)!;
  // A replacement character, a private-use code point, a control code, a Latin-1 letter standing for a byte of CP949 ("ÇÑ±Û" for "한글").
  if (
    c === 0xfffd ||
    (c >= 0xe000 && c <= 0xf8ff) ||
    c < 0x20 ||
    (c >= 0x7f && c <= 0x9f) ||
    (c >= 0xa1 && c <= 0xff && c !== 0xb7 && c !== 0xd7)
  )
    return true;
  // CJK Extension A: Han letters almost no running text uses, where a broken map lands often.
  if (c >= 0x3400 && c <= 0x4dbf) return true;
  // A letter of a script no document here is written in (Coptic, Balinese, Cherokee, Mongolian …), or a symbol (☐↷⚀♫┇):
  // a map that sends glyph numbers to code points scatters them over all of these.
  if (/\p{L}/u.test(ch)) return !WRITTEN.test(ch);
  return /\p{So}/u.test(ch);
}

/**
 * Whether the text pdf.js took out of a page (or of one of its fonts) is garbage: a font without a usable
 * character map gives private-use code points, replacement characters, control codes, Latin-1 letters
 * standing for the bytes of CP949, or, when the map sends glyph numbers to arbitrary code points, letters of
 * a dozen scripts and symbols in one word ("ⲏፏէ ϴὓ Ἳᄔ ೛᜷᭧ ☐↷⚀ 㑏"). No language has a third of its characters
 * there, a page's bullets and boxes (□ ● ▶) included; a page that does is read from its picture.
 */
export function garbledText(text: string): boolean {
  let total = 0;
  let bad = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0xa0 || c === 0x3000) continue;
    total++;
    if (misread(ch)) bad++;
  }
  return total >= 20 && bad / total >= 0.3;
}

/** The characters of a page's text, without spaces: what is weighed when some of it is garbage. */
const characters = (text: string): number => text.replace(/\s/g, '').length;

/**
 * Of the fonts of a page, those whose text is garbage (garbledText), and whether the page is to be read from
 * its picture: when its text as a whole is garbage, or when the garbled fonts held a share of it worth reading
 * (GARBLED_FONT_SHARE). A few garbled characters (the bullets of a symbol font) are dropped and the page is read
 * as text. Pure.
 */
export function garbledFonts(items: Array<{ str: string; font: string }>): { fonts: Set<string>; unreadable: boolean } {
  const byFont = new Map<string, string>();
  for (const it of items) byFont.set(it.font, (byFont.get(it.font) ?? '') + it.str);
  const fonts = new Set([...byFont].filter(([, t]) => garbledText(t)).map(([f]) => f));
  const all = characters(items.map((it) => it.str).join(''));
  const lost = [...fonts].reduce((n, f) => n + characters(byFont.get(f)!), 0);
  return {
    fonts,
    unreadable: garbledText(items.map((it) => it.str).join('')) || (lost > 0 && lost >= GARBLED_FONT_SHARE * all),
  };
}

/** The share of a page's characters in garbled fonts above which the page is read from its picture: what is lost would be missed. */
export const GARBLED_FONT_SHARE = 0.1;

/** A page with no text at all but this many curved paths has its text drawn as outlines. */
const OUTLINED_PATHS = 200;

/**
 * `layout`: where a layout model found the tables of the pages and their cells (parse/layout.ts), asked for before the
 * file is read, since reading it happens in a process of its own (parse/isolate.ts). Without it, as before.
 */
export async function parsePdf(data: Uint8Array, opts: { layout?: PdfLayout } = {}): Promise<ParsedFile> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({
    data: new Uint8Array(data),
    cMapUrl: `${join(pdfRoot, 'cmaps')}/`,
    cMapPacked: true,
    standardFontDataUrl: `${join(pdfRoot, 'standard_fonts')}/`,
    useSystemFonts: false,
    disableFontFace: true,
    // No picture in the file is opened larger than any picture may be (figures.ts).
    maxImageSize: MAX_OPENED_PIXELS,
    verbosity: 0,
  });
  let doc: Awaited<typeof task.promise>;
  try {
    doc = await task.promise;
  } catch (e) {
    if ((e as { name?: string }).name === 'PasswordException')
      throw new ParseFailure('encrypted', 'password', words.parse.pdfEncrypted);
    throw e;
  }
  const stats: ParseStats = {};
  let garbledPages = 0;

  const warnings: string[] = [];
  const raw: RawPage[] = [];
  const sink = new FigureSink();
  let tableErrors = 0;
  let figureErrors = 0;
  let layoutTablesFound = 0;
  const readPages = Math.min(doc.numPages, config.parse.maxPdfPages);
  for (let p = 1; p <= readPages; p++) {
    const page = await doc.getPage(p);
    const viewport = page.getViewport({ scale: 1 });
    // A page turned on its side (/Rotate 90 or 270) is read as it is shown: its text, rulings and pictures taken into
    // the space of the page set upright, y up as the PDF has it. Read in its own space, each line of such a page
    // stands on end and every word of it reads as a line of its own. A page not turned is read as it always was.
    const upright: Matrix | undefined = page.rotate
      ? along([1, 0, 0, -1, 0, viewport.height], viewport.transform as Matrix)
      : undefined;
    const content = await page.getTextContent();
    const texts = content.items.flatMap((it) => ('str' in it && it.str ? [it] : []));
    // Text that is garbage is no text: a font that gave it is dropped, and a page that loses much to that is read from its picture instead.
    const garbled = garbledFonts(texts.map((it) => ({ str: it.str, font: it.fontName })));
    let unreadable = garbled.unreadable;
    const items: Item[] = [];
    // Words drawn twice in the same place (a heading printed again over itself, a page drawn over its template) are
    // read once: read twice they come out letter by letter in turn ("목목 차차").
    const drawn = new Set<string>();
    for (const it of unreadable ? [] : texts) {
      if (garbled.fonts.has(it.fontName)) continue;
      const t = upright ? along(upright, it.transform as Matrix) : (it.transform as number[]);
      const item = {
        str: it.str,
        x: t[4] ?? 0,
        y: t[5] ?? 0,
        w: it.width ?? 0,
        h: (upright ? Math.hypot(t[2] ?? 0, t[3] ?? 0) : it.height) || Math.abs(t[3] ?? 0) || 10,
      };
      const at = `${item.str}\u0000${Math.round(item.x * 2)}\u0000${Math.round(item.y * 2)}\u0000${Math.round(item.h)}`;
      if (drawn.has(at)) continue;
      drawn.add(at);
      items.push(item);
    }
    // Tables are found from the lines drawn on the page; their text leaves the normal flow.
    let tables: PdfTable[] = [];
    const inTable = new Set<Item>();
    // Lines that cross like a table's but are a chart's grid or a plotted line: pictures, not tables.
    const charts: Box[] = [];
    const OPS = pdfjs.OPS as unknown as Record<string, number>;
    let ops: Awaited<ReturnType<typeof page.getOperatorList>> | undefined;
    try {
      ops = await page.getOperatorList();
      if (!unreadable)
        tables = findTables(
          collectRulings(ops, OPS, upright),
          items,
          inTable,
          { width: viewport.width, height: viewport.height },
          charts,
        );
      // Tables printed without rulings, where a layout model found them: filled with this page's own text, where the
      // rulings found no table and no chart (parse/pdf-layout.ts). A rotated page is left to the rulings.
      const seen =
        !unreadable && !page.rotate && opts.layout?.pages[p]
          ? onPage(opts.layout.pages[p]!, viewport.viewBox as number[])
          : undefined;
      if (seen) {
        const ruled = [
          ...tables.map((t) => ({
            x1: t.left,
            x2: t.right,
            y1: Math.min(t.top, t.bottom),
            y2: Math.max(t.top, t.bottom),
          })),
          ...charts,
        ];
        const found = layoutTables(seen, items, inTable, ruled);
        if (found.length) {
          tables.push(...found);
          layoutTablesFound += found.length;
          markAt(stats, 'tables_by_layout', p);
        }
        // A chart drawn as plain paths, which the model saw and the rulings did not: a drawing, as a chart found from
        // its lines is, its words (axis, legend) the picture's own where they stand whole as its caption.
        const [, bottomEdge = 0, , topEdge = viewport.height] = viewport.viewBox as number[];
        const band = (topEdge - bottomEdge) * 0.08;
        charts.push(
          ...layoutDrawings(
            seen,
            items,
            inTable,
            [
              ...ruled,
              ...found.map((t) => ({
                x1: t.left,
                x2: t.right,
                y1: Math.min(t.top, t.bottom),
                y2: Math.max(t.top, t.bottom),
              })),
            ],
            { below: bottomEdge + band, above: topEdge - band },
          ),
        );
      }
    } catch {
      tableErrors++;
      markAt(stats, 'tables_lost', p);
    }
    // Pictures: found by where things are painted, then cut out of a rendering of the page.
    const figures: RawPage['figures'] = [];
    const inFigure = new Set<Item>();
    if (ops) {
      try {
        const chars = items.reduce((n, it) => n + it.str.trim().length, 0);
        const painted = collectPainted(ops, OPS, upright);
        // A table's photographs and icons are its cells' own: each is cut out by itself and put in its cell.
        const held = unreadable
          ? { cells: [], rest: painted.images }
          : picturesInCells(painted.images, tables, viewport);
        let regions = figureRegions(
          { ...painted, images: held.rest },
          viewport,
          chars,
          tables.map((t) => ({
            x1: t.left,
            x2: t.right,
            y1: Math.min(t.top, t.bottom),
            y2: Math.max(t.top, t.bottom),
          })),
        );
        // No text layer, no picture of the page, but its letters drawn as shapes: that too is read from the picture.
        if (
          !unreadable &&
          chars === 0 &&
          !regions.some((r) => r.kind === 'scan') &&
          painted.paths.filter((x) => x.shaped).length >= OUTLINED_PATHS
        )
          unreadable = true;
        if (unreadable) regions = [{ x1: 0, y1: 0, x2: viewport.width, y2: viewport.height, kind: 'scan' }];
        // A chart taken for a table at first is a drawing, unless a picture found already covers it.
        else
          for (const c of charts) {
            // Labels sit centred on a chart's outer lines (the lowest tick, the axis ends): take in half a glyph around it.
            const pad = 6;
            const box = {
              x1: Math.max(0, c.x1 - pad),
              y1: Math.max(0, c.y1 - pad),
              x2: Math.min(viewport.width, c.x2 + pad),
              y2: Math.min(viewport.height, c.y2 + pad),
            };
            const size = (box.x2 - box.x1) * (box.y2 - box.y1);
            if (size <= 0 || size > viewport.width * viewport.height * 0.6) continue;
            const overlaps = regions.some(
              (r) =>
                Math.min(r.x2, box.x2) - Math.max(r.x1, box.x1) > 0 &&
                Math.min(r.y2, box.y2) - Math.max(r.y1, box.y1) > 0,
            );
            if (!overlaps) regions.push({ ...box, kind: 'drawing' });
          }
        if (regions.length || held.cells.length) {
          const scan = regions.find((r) => r.kind === 'scan');
          // A scan is read by a model: give it the resolution small print needs. A figure is for looking at.
          const scale = scan ? Math.min(3, 2000 / Math.max(viewport.width, viewport.height)) : 2;
          const view = page.getViewport({ scale });
          const { createCanvas } = await canvas();
          const sheet = createCanvas(Math.ceil(view.width), Math.ceil(view.height));
          const g = sheet.getContext('2d');
          g.fillStyle = '#fff';
          g.fillRect(0, 0, sheet.width, sheet.height);
          await page.render({ canvas: sheet as never, canvasContext: g as never, viewport: view }).promise;
          for (const r of scan ? [scan] : regions) {
            const pad = r.kind === 'scan' ? 0 : 4;
            const x = Math.max(0, Math.floor((r.x1 - pad) * scale));
            const y = Math.max(0, Math.floor((viewport.height - r.y2 - pad) * scale));
            const w = Math.min(sheet.width - x, Math.ceil((r.x2 - r.x1 + pad * 2) * scale));
            const h = Math.min(sheet.height - y, Math.ceil((r.y2 - r.y1 + pad * 2) * scale));
            if (w < 64 || h < 48) continue;
            const cut = createCanvas(w, h);
            cut.getContext('2d').drawImage(sheet, x, y, w, h, 0, 0, w, h);
            // A picture that shows nothing is not a figure (figures.ts, isBlank). A scanned page is read whatever it shows.
            if (r.kind !== 'scan' && (await isBlank(cut, w, h))) {
              sink.skipped.blank++;
              continue;
            }
            // Words drawn inside a drawing are part of the picture, not of the text around it.
            const within =
              r.kind === 'drawing'
                ? items.filter(
                    (it) =>
                      !inTable.has(it) &&
                      it.x >= r.x1 - 2 &&
                      it.x + it.w <= r.x2 + 2 &&
                      it.y >= r.y1 - 2 &&
                      it.y <= r.y2 + 2,
                  )
                : [];
            for (const it of within) inFigure.add(it);
            const big = w * h > 700_000;
            const stored =
              big && r.kind !== 'drawing'
                ? { data: new Uint8Array(cut.toBuffer('image/jpeg', 88)), mime: 'image/jpeg', width: w, height: h }
                : { data: new Uint8Array(cut.toBuffer('image/png')), mime: 'image/png', width: w, height: h };
            // Joined as lines of text are, so that a figure split into runs ("200,0" "00") reads as printed.
            const inner = buildLines(within, viewport.height)
              .map((l) => l.text.trim())
              .filter(Boolean)
              .join(' ')
              .slice(0, PICTURE_WORDS);
            figures.push({
              line: sink.keep(stored, { page: p, scan: r.kind === 'scan', caption: inner || undefined }),
              box: r,
            });
          }
          for (const c of scan ? [] : held.cells) {
            // Inside the cell's rulings: a hair in from the box, so that no line of the table is cut out with it.
            const x = Math.max(0, Math.ceil(c.x1 * scale) + 1);
            const y = Math.max(0, Math.ceil((viewport.height - c.y2) * scale) + 1);
            const w = Math.min(sheet.width - x, Math.floor((c.x2 - c.x1) * scale) - 2);
            const h = Math.min(sheet.height - y, Math.floor((c.y2 - c.y1) * scale) - 2);
            if (w < 16 || h < 16) continue;
            const cut = createCanvas(w, h);
            cut.getContext('2d').drawImage(sheet, x, y, w, h, 0, 0, w, h);
            if (await isBlank(cut, w, h)) {
              sink.skipped.blank++;
              continue;
            }
            const stored = { data: new Uint8Array(cut.toBuffer('image/png')), mime: 'image/png', width: w, height: h };
            const hash = sink.keep(stored, { page: p }).figure!.hash;
            const cell = tables[c.table]!.rows[c.row]![c.cell]!;
            cell.pictures = [...(cell.pictures ?? []), hash];
          }
        }
      } catch {
        figureErrors++;
        markAt(stats, 'figures_lost', p);
      }
    }
    if (unreadable) {
      garbledPages++;
      markAt(stats, 'pages_garbled', p);
    }
    raw.push({
      width: viewport.width,
      height: viewport.height,
      items: items.filter((it) => !inTable.has(it) && !inFigure.has(it)),
      tables,
      figures,
    });
    page.cleanup();
  }

  let titleHint: string | undefined;
  try {
    const meta = await doc.getMetadata();
    const t = (meta.info as { Title?: string } | undefined)?.Title?.trim();
    if (t && !/^untitled|\.hwpx?$|\.pdf$|\.docx?$|^microsoft word/i.test(t)) titleHint = t;
  } catch {
    /* metadata is optional */
  }
  const numPages = doc.numPages;
  // The labels a PDF declares for its pages (its catalog's /PageLabels): "i", "ii", "1", "A-3".
  let declared: string[] | null = null;
  try {
    declared = await doc.getPageLabels();
  } catch {
    /* optional */
  }
  await task.destroy();

  // One entry per column of text: a normal page has one, an N-up sheet has N.
  const layout = detectColumns(raw);
  // A page of one sheet is read in the order its columns of text give (readingBlocks).
  const order = raw.map((page) => (layout.n === 1 ? readingBlocks(page) : undefined));
  order.forEach((o, idx) => {
    if (o?.uncertain) markAt(stats, 'pages_order_uncertain', idx + 1);
  });
  const uncertain = stats.at?.pages_order_uncertain ?? [];
  if (uncertain.length) {
    stats.pagesOrderUncertain = uncertain.length;
    warnings.push(words.parse.pdfOrderUncertain(uncertain));
  }
  const columns: Array<{ page: number; lines: PageLine[] }> = [];
  let chars = 0;
  const written = wordsWritten(raw);
  /** The lines of one flow of text, with its tables and pictures put in at the height where they start. */
  const place = (
    page: RawPage,
    items: Item[],
    tables: PdfTable[],
    figures: RawPage['figures'],
    column: boolean,
  ): PageLine[] => {
    const lines = buildLines(items, page.height);
    if (column) {
      const edge = lines.reduce((m, l) => Math.max(m, l.right), 0);
      for (const l of lines) l.edge = edge;
    }
    for (const table of tables) {
      const rows = tableLines(table, page.height, written);
      if (rows.length === 0) continue;
      let at = lines.findIndex((l) => !l.table && l.rel > rows[0]!.rel);
      if (at === -1) at = lines.length;
      lines.splice(at, 0, ...rows);
    }
    for (const l of lines) chars += l.text.length;
    // Each picture goes in at the height of its top edge. A line just under or over it that names a figure is its caption.
    for (const f of figures) {
      const top = 1 - f.box.y2 / page.height;
      const bottom = 1 - f.box.y1 / page.height;
      const captionAt = lines.findIndex(
        (l) =>
          !l.table &&
          FIGURE_CAPTION.test(l.text) &&
          ((l.rel >= bottom - 0.01 && l.rel <= bottom + 0.06) || (l.rel <= top + 0.01 && l.rel >= top - 0.05)),
      );
      let line = f.line;
      if (captionAt !== -1 && !f.line.figure!.scan) {
        const caption = lines[captionAt]!.text;
        // The words drawn inside the picture (a chart's axes and legend) stay with it, under the caption that names it.
        const words = f.line.figure!.caption;
        line = { ...f.line, text: caption, figure: { ...f.line.figure!, caption, ...(words ? { words } : {}) } };
        lines.splice(captionAt, 1);
      }
      let at = lines.findIndex((l) => l.rel > top);
      if (at === -1) at = lines.length;
      lines.splice(at, 0, { text: line.text, rel: top, endsWithSpace: false, right: 0, table: true, figure: line });
    }
    return lines;
  };
  raw.forEach((page, idx) => {
    const blocks = order[idx]?.blocks;
    if (blocks) {
      columns.push({
        page: idx + 1,
        lines: blocks.flatMap((b) => place(page, b.items, b.tables, b.figures, b.column)),
      });
      return;
    }
    const cuts = layout.cuts(page);
    const columnOf = (centre: number) => {
      let k = 0;
      while (k < cuts.length && centre >= cuts[k]!) k++;
      return k;
    };
    const parts: Item[][] = Array.from({ length: cuts.length + 1 }, () => []);
    for (const it of page.items) parts[columnOf(it.x + it.w / 2)]!.push(it);
    parts.forEach((part, k) => {
      const tables = page.tables.filter((t) => columnOf((t.left + t.right) / 2) === k);
      const figures = page.figures.filter((f) => columnOf((f.box.x1 + f.box.x2) / 2) === k);
      columns.push({ page: idx + 1, lines: place(page, part, tables, figures, false) });
    });
  });

  const scans = raw.filter((r) => r.figures.some((f) => f.line.figure?.scan)).length;
  if (numPages > 0 && chars / numPages < 40 && scans === 0) warnings.push(words.parse.pdfNoText);
  if (figureErrors > 0) warnings.push(words.parse.pdfFiguresLost(figureErrors));
  warnings.push(...sink.warnings());
  if (tableErrors > 0) warnings.push(words.parse.pdfTablesLost(tableErrors));
  if (layout.n > 1) warnings.push(words.parse.pdfSeveralUp(layout.n));
  if (garbledPages) {
    stats.pagesGarbled = garbledPages;
    warnings.push(words.parse.pdfGarbled(garbledPages));
  }
  if (readPages < numPages) {
    stats.pagesNotRead = numPages - readPages;
    warnings.push(words.parse.pdfPagesCut(numPages, readPages));
  }
  if (tableErrors) stats.tablesLost = tableErrors;
  if (figureErrors) stats.figuresLost = figureErrors;
  if (opts.layout) {
    stats.layout = opts.layout.engine;
    if (layoutTablesFound) stats.tablesByLayout = layoutTablesFound;
    const without = opts.layout.failed.filter((p) => p <= readPages);
    if (without.length) {
      stats.pagesWithoutLayout = without.length;
      for (const p of without) markAt(stats, 'pages_without_layout', p);
    }
  }

  // Running headers/footers: the same line (digits ignored) at the top or bottom of at
  // least 40% of columns. "Top or bottom" is by position on the page, or by being the
  // first or last line of the column: a sheet printed several pages to a side has page
  // numbers that sit well inside the physical page.
  const PAGE_NO = /^[-–—\s]*\d{1,4}(?:\s*[-–—/]\s*\d{1,4})?[-–—\s]*$/;
  const nearEdge = (l: PageLine) => l.rel <= 0.09 || l.rel >= 0.91;
  const outermost = (lines: PageLine[]) => {
    const text = lines.filter((l) => !l.table);
    return new Set([text[0], text[text.length - 1]]);
  };
  const counts = new Map<string, number>();
  // Counted again among the pages on each side: running headers often alternate, the author on the right-hand
  // pages and the title on the left, and in a short report each is then on fewer than 40% of the pages.
  const sides = [new Map<string, number>(), new Map<string, number>()] as const;
  for (const { page, lines } of columns) {
    const ends = outermost(lines);
    const seen = new Set<string>();
    for (const l of lines) {
      if (l.table || !(nearEdge(l) || ends.has(l))) continue;
      const sig = furniture(l.text);
      if (sig.length < 2 && !PAGE_NO.test(l.text)) continue;
      if (seen.has(sig)) continue;
      seen.add(sig);
      counts.set(sig, (counts.get(sig) ?? 0) + 1);
      if (!nearEdge(l)) continue;
      const side = (page % 2) as 0 | 1;
      sides[side].set(sig, (sides[side].get(sig) ?? 0) + 1);
    }
  }
  const threshold = Math.max(3, Math.ceil(columns.length * 0.4));
  const onSide = [0, 1].map((s) => columns.filter((c) => c.page % 2 === s).length);
  // Where each line stands when it repeats: a second header line keeps its place on every page, while a note such as
  // "자료: …" under the last chart of a page falls wherever the chart ends.
  const anywhere = new Map<string, number>();
  const places = new Map<string, number[]>();
  const banded = new Map<string, number>();
  const inBand = (l: PageLine) => l.rel <= 0.16 || l.rel >= 0.84;
  for (const { lines } of columns) {
    const seen = new Set<string>();
    for (const l of lines) {
      if (l.table) continue;
      const sig = furniture(l.text);
      if (sig.length < 2 || seen.has(sig)) continue;
      seen.add(sig);
      anywhere.set(sig, (anywhere.get(sig) ?? 0) + 1);
      places.set(sig, [...(places.get(sig) ?? []), l.rel]);
      // Counted by its very words: "Section 1: …" and "Section 2: …" under one header are the pages' own text.
      const exact = l.text.replace(/\s+/g, ' ').trim();
      if (inBand(l)) banded.set(exact, (banded.get(exact) ?? 0) + 1);
    }
  }
  const keepsItsPlace = (l: PageLine) => {
    const sig = furniture(l.text);
    const same = (places.get(sig) ?? []).filter((rel) => Math.abs(rel - l.rel) <= 0.012).length;
    return same >= Math.max(2, (anywhere.get(sig) ?? 0) * 0.6);
  };
  const common = (l: PageLine) => (counts.get(furniture(l.text)) ?? 0) >= threshold;
  const repeated = (l: PageLine, page: number) => {
    if (common(l)) return true;
    const side = (page % 2) as 0 | 1;
    return (
      columns.length >= 4 && (sides[side].get(furniture(l.text)) ?? 0) >= Math.max(2, Math.ceil(onSide[side]! * 0.4))
    );
  };
  // A line that only ends its column, away from the page's edge, is furniture where it keeps its place from page to
  // page (a page number aside, which a form can push up): "자료: …" under the last chart of a column ends that column
  // on most pages, wherever the chart stops. Repeating
  // on one side only is weaker evidence again, so it is counted and taken at the page's edge alone.
  const isFurniture = (l: PageLine, ends: Set<PageLine | undefined>, page: number) =>
    !l.table &&
    ((nearEdge(l) && (repeated(l, page) || PAGE_NO.test(l.text))) ||
      (ends.has(l) && common(l) && (keepsItsPlace(l) || PAGE_NO.test(l.text))) ||
      // "20 - 19" in the document's own page-number style is a page number wherever a form pushed it.
      (repeated(l, page) && PAGE_NO.test(l.text) && furniture(l.text).length >= 3));
  /**
   * A header of two lines or more: past the first, the next is one too while it stands in the header's band, in
   * the same place, on as many pages as a running header is on. The second line sits below the page's edge, where
   * a header is otherwise not looked for.
   */
  const stacked = (lines: PageLine[], page: number) => {
    const ends = outermost(lines);
    const text = lines.filter((l) => !l.table);
    const out = new Set<PageLine>();
    const again = (l: PageLine) =>
      (banded.get(l.text.replace(/\s+/g, ' ').trim()) ?? 0) >= threshold && keepsItsPlace(l);
    for (const [order, top] of [
      [text, true],
      [[...text].reverse(), false],
    ] as const) {
      for (const l of order) {
        if (isFurniture(l, ends, page) || (out.size > 0 && (top ? l.rel <= 0.16 : l.rel >= 0.84) && again(l)))
          out.add(l);
        else break;
      }
    }
    return out;
  };

  // The size most of the text is printed in: the measure a line's prominence is given against.
  const body = bodySize(columns.flatMap((c) => c.lines));
  const out: Line[] = [];
  // Headers and footers leave the text but not the record: what was taken out is kept with the version.
  const removed = new Map<string, string>();
  let removedLines = 0;
  const dropped = columns.map(({ page, lines }) => {
    const ends = outermost(lines);
    const header = stacked(lines, page);
    return new Set(lines.filter((l) => isFurniture(l, ends, page) || header.has(l)));
  });
  // A running header's words set again as a title on a page that carries the header (the company's name over the
  // financial statements) are the header's: they stay in the text but do not name the passage.
  const headerWords = new Set(dropped.flatMap((d) => [...d].map((l) => furniture(l.text))));
  for (const [i, { lines }] of columns.entries()) {
    const kept = lines.filter((l) => {
      if (!dropped[i]!.has(l)) return true;
      removedLines++;
      const sig = furniture(l.text);
      if (!removed.has(sig) && removed.size < 20) removed.set(sig, l.text.replace(/\d+/g, '#').trim());
      return false;
    });
    const page = columns[i]!.page;
    const echoes = (l: PageLine) => dropped[i]!.size > 0 && headerWords.has(furniture(l.text));
    const maxRight = kept.reduce((m, l) => (l.table ? m : Math.max(m, l.right)), 0);
    const minLeftEdge = maxRight; // right edges are compared within one column
    for (const l of kept) {
      if (l.figure) {
        out.push({ ...l.figure, page });
        continue;
      }
      if (l.table) {
        out.push({ text: l.text, page, table: true });
        continue;
      }
      // Record whether the visual line ran to the right margin and whether it ended
      // with a space: the segmenter uses both to rejoin text split by line wrapping.
      const edge = l.edge ?? maxRight;
      const full = minLeftEdge > 0 && edge > 0 && l.right >= edge - Math.max(8, edge * 0.03);
      const scale = body && l.size ? Math.round((l.size / body) * 10) / 10 : 0;
      // A row of numbers outside any table found: a table whose structure was lost (parse/quality.ts).
      const flattened = numbersWithoutTable(l.text);
      // Small print is recorded too: a heading over notes set smaller than the body stands out against them, not against the body.
      const marked = (scale >= 1.2 || (scale > 0 && scale <= 0.9)) && !echoes(l);
      // A heading's room left on its line, in its own letters: what decides whether its next line is its rest.
      const room = scale >= 1.2 && l.size ? Math.max(0, Math.round(((edge - l.right) / l.size) * 10) / 10) : undefined;
      out.push({
        text: l.text,
        page,
        full,
        trailingSpace: l.endsWithSpace,
        ...(marked ? { scale } : {}),
        ...(marked && room !== undefined ? { room } : {}),
        ...(flattened ? { quality: ['table_flattened' as const] } : {}),
      });
    }
  }
  if (removedLines) {
    stats.furnitureRemoved = removedLines;
    stats.furniture = [...removed.values()];
  }

  const pageLabels = declared?.some((l) => l)
    ? declared.slice(0, numPages).map((l) => l || null)
    : layout.n === 1
      ? printedNumbers(columns, readPages)
      : undefined;
  return {
    format: 'pdf',
    pageCount: numPages,
    lines: tablesUnderPeriods(out),
    titleHint,
    warnings,
    media: sink.media,
    stats,
    ...(pageLabels?.some((l) => l) ? { pageLabels } : {}),
  };
}
