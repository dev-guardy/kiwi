import { config } from '../config.ts';
import { words } from '../content/index.ts';
import { opensItem } from '../segment/grammar.ts';
import { opensWithParticle, wrapGlue } from '../segment/segmenter.ts';
import { errorMessage } from '../util/log.ts';
import { bothUnspaced, closedToWidth, closedUp, UNSPACED_GAP } from '../util/unspaced.ts';
import { joinWrapped } from '../util/wrapped.ts';
import { picturesIn } from './cell-pictures.ts';
import { canvas, FigureSink, isBlank } from './figures.ts';
import type { PdfLayout } from './layout.ts';
import { marginsOf, wrapped } from './margins.ts';
import { accentsOnLetters } from './pdf-accents.ts';
import { alignedTables } from './pdf-aligned.ts';
import { chartsIn } from './pdf-chart.ts';
import { type Across, beginsColumn, columnsOfPages, pairedColumns, readDown } from './pdf-columns.ts';
import { withoutCrowding } from './pdf-crowded.ts';
import { printedOnce } from './pdf-doubled.ts';
import {
  type Box,
  chunksOf,
  collectPainted,
  FIGURE_CAPTION,
  figureRegions,
  picturesInCells,
  proseOf,
} from './pdf-figures.ts';
import { layoutDrawings, layoutTables, onPage, PICTURE_WORDS } from './pdf-layout.ts';
import { withoutLineNumbers } from './pdf-numbered.ts';
import { printedOutline } from './pdf-outline.ts';
import { hungAtTheirFirstLine, withRaised } from './pdf-rows.ts';
import { collectRulings, findTables, type Matrix, type PdfTable, type TextRun, tableCells } from './pdf-table.ts';
import { PDF_OPENING } from './pdfjs.ts';
import { isNumberWord, numbersWithoutTable } from './quality.ts';
import { wingdingsText } from './symbols.ts';
import { boxedLines, expandCells, oneThingEach, rowLine, rowLines, tablesOf, titleInRow } from './table.ts';
import { textSize, titleInBox } from './title-box.ts';
import { damagedFile, type Line, markAt, type ParsedFile, ParseFailure, type ParseStats } from './types.ts';

type Item = TextRun;

/** Letters, not a date or a number alone. */
const NAMED = /\p{L}{2}/u;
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
  /** For the first row of a table: how many columns it has. */
  begins?: number;
  /** A picture at this height; `text` is its caption. Carried with `table` set so text rules leave it alone. */
  figure?: Line;
  /** The tallest glyph on the line, in page units: how large it is printed. */
  size?: number;
  /** For a line in a column of a page set in columns: which of them. */
  flow?: number;
  /** The face most of its letters are in, their share, and how large they are: a figure before them may be larger. */
  font?: string;
  share?: number;
  set?: number;
  /** A title set in a ruled box beside its number (table.ts, titleInRow). */
  boxed?: boolean;
  /** Words a ruled box was drawn round. */
  framed?: boolean;
}

interface RawPage {
  width: number;
  height: number;
  /** Text outside tables. */
  items: Item[];
  tables: PdfTable[];
  /** Pictures cut from the page, with where they were. */
  /** `named`: the picture has its caption already, and none is looked for beside it. */
  figures: Array<{ line: Line; box: Box; named?: { top: number } }>;
  /** Where its two columns of text begin, as its lines' edges show (pdf-columns.ts). */
  pair?: [number, number];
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
  writes: (word: string) => boolean,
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
        // ("동해안연구사업단" over "기획실장"), or before a particle, which never stands alone.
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
      out = joinWrapped(out, l.text, glue, writes);
    } else out = l.text;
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
  const cells = tableCells(table, (runs, _left, right) => {
    const c = layout.cells.get(runs)!;
    // A word of two letters or more the table or the document writes on its own: a single letter standing alone says
    // nothing (a label set a letter to a line leaves single letters everywhere).
    return cellText(
      c,
      right,
      // Without rulings nothing shows how much room a cell has: its lines are broken between words.
      table.unruled ? 0 : layout.roomOf(c),
      layout.byWords && !table.unruled,
      (w) => !!table.unruled || ([...w].length >= 2 && (layout.words.has(w) || written.has(w))),
      (w) => layout.words.has(w) || written.has(w),
    );
  });
  const grid = expandCells(cells);
  const rel = 1 - table.top / pageHeight;
  const said = (c: { paras: string[] }) => c.paras.join(' ').trim();
  /** How the words of a cell are printed: a title in a box is known by its print, as one without. */
  const printOf = (c: (typeof cells)[number][number]) => {
    const runs = cells.flatMap((row, i) => row.flatMap((own, k) => (own === c ? table.rows[i]![k]!.runs : [])));
    const words = runs.filter((r) => WORDED.test(r.str));
    return words.length ? { size: Math.max(...words.map((r) => r.h)), ...faceOf(words) } : {};
  };
  const title = titleInRow(cells, said);
  if (title) return [{ text: title.text, rel, endsWithSpace: false, right: 0, ...printOf(title.name), boxed: true }];
  if (oneThingEach(grid) && !grid.some((row) => row.some((c) => picturesIn(c).length)))
    return boxedLines(grid).map((text) => {
      const cell = cells.flat().find((c) => said(c) === text);
      return { text, rel, endsWithSpace: false, right: 0, ...(cell && printOf(cell)), framed: true };
    });
  return tablesOf(cells).flatMap((rows) =>
    rows.map((row, i) => ({
      text: rowLine(row),
      rel,
      endsWithSpace: false,
      right: 0,
      table: true,
      ...(i === 0 ? { begins: grid[0]!.length } : {}),
    })),
  );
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
  for (const row of withRaised(hungAtTheirFirstLine(rows))) {
    row.sort((a, b) => a.x - b.x);
    let text = '';
    let prev: Item | undefined;
    for (const it of row) {
      if (prev) {
        const gap = it.x - (prev.x + prev.w);
        const unit = Math.max(prev.h, it.h, 1);
        // A visible gap between runs is a space; table cells get a wider separator.
        if (gap > unit * 1.5) text += '  ';
        // Between two letters of Chinese or Japanese a narrow one only fills the line: a space is as wide as a letter there.
        else if (
          gap > unit * (bothUnspaced(text, it.str) ? UNSPACED_GAP : 0.18) &&
          !text.endsWith(' ') &&
          !it.str.startsWith(' ')
        )
          text += ' ';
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
      // 10 pt text) does not make the line larger, or the line under it would read as the start of something else. Nor does a
      // mark hung beside it.
      size: (row.some((it) => WORDED.test(it.str) && !it.hung)
        ? row.filter((it) => WORDED.test(it.str) && !it.hung)
        : row.filter((it) => it.str.trim())
      ).reduce((m, it) => Math.max(m, it.h), 0),
      ...faceOf(row),
    });
  }
  return lines;
}

/**
 * The lines of a page by height, each with the stretches of text it covers: words closer together than a wide gap are
 * one, but for a line of the second column, which begins at `edge` however near the first one's line ends.
 */
function spansByLine(
  items: Item[],
  edge?: number,
): Array<{ y: number; items: Item[]; spans: Array<[number, number]> }> {
  const rows: Array<{ y: number; items: Item[]; spans: Array<[number, number]> }> = [];
  for (const it of [...items].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const row = rows[rows.length - 1];
    const ref = row?.items[0];
    if (row && ref && Math.abs(ref.y - it.y) <= Math.max(2, Math.min(ref.h, it.h) * 0.5)) row.items.push(it);
    else rows.push({ y: it.y, items: [it], spans: [] });
  }
  for (const row of rows) {
    let prev: Item | undefined;
    for (const it of row.items.filter((x) => x.str.trim()).sort((a, b) => a.x - b.x)) {
      const last = row.spans[row.spans.length - 1];
      const near = last && prev && it.x - last[1] <= Math.max(prev.h, it.h, 1) * 1.5;
      if (near && !(edge !== undefined && beginsColumn(it, { end: last[1], h: prev!.h }, edge)))
        last[1] = Math.max(last[1], it.x + it.w);
      else row.spans.push([it.x, it.x + it.w]);
      prev = it;
    }
  }
  return rows;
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

/** The name of a face a page is printed in, without the mark of its subset ("ABCDEF+"), once the page has been read. */
function faceName(page: { commonObjs: { has(id: string): boolean; get(id: string): unknown } }, id?: string) {
  const face = id && page.commonObjs.has(id) ? (page.commonObjs.get(id) as { name?: string } | null) : undefined;
  return face?.name?.replace(/^[A-Z]{6}\+/, '');
}

/** The face most letters of a line are in, their share and their size: its figures and marks are often in another. */
function faceOf(row: readonly Item[]): Pick<PageLine, 'font' | 'share' | 'set'> {
  const letters = new Map<string, { n: number; size: number }>();
  let all = 0;
  for (const it of row) {
    const n = it.str.match(/\p{L}/gu)?.length ?? 0;
    all += n;
    const of = letters.get(it.font ?? '');
    if (n) letters.set(it.font ?? '', { n: (of?.n ?? 0) + n, size: Math.max(of?.size ?? 0, it.h) });
  }
  const [most] = [...letters].sort((a, b) => b[1].n - a[1].n);
  return most ? { ...(most[0] ? { font: most[0] } : {}), share: most[1].n / all, set: most[1].size } : {};
}

/** How far from where one page of a sheet ends, of the sheet's width, the empty band between two pages may stand. */
const NEAR_CUT = 0.035;

/** Whether a sheet's lines run across the places where one page would end and the next begin: more than the odd dot leader. */
function setAcross(page: RawPage, boundaries: number[]): boolean {
  const near = NEAR_CUT * page.width;
  const lines = spansByLine(page.items).filter((r) => r.spans.length);
  const over = lines.filter((r) =>
    r.spans.some(([a, b]) => boundaries.some((at) => a < at * page.width - near && b > at * page.width + near)),
  ).length;
  return over >= 3 && over >= lines.length / 10;
}

/** The lines of a page of text take up this share of its width at least, most of them; a table's cells do not. */
const PAGE_OF_TEXT = 0.35;

/**
 * Whether what stands on both sides of the empty bands is the rows of one table printed without rules, "사과 1상자" beside
 * "32,000원": nearly every line of the side with fewest stands level with one on the other sides, and those of one side
 * at least are far shorter than the lines of a page. Read as pages side by side, each name lost its value.
 */
function rowsAcross(page: RawPage, boundaries: number[]): boolean {
  const edges = [0, ...boundaries, 1].map((b) => b * page.width);
  const lines = spansByLine(page.items).filter((r) => r.spans.length);
  const parts = edges.slice(1).map((end, k) =>
    lines.flatMap((r, row) => {
      const own = r.spans.filter(([a, b]) => (a + b) / 2 >= edges[k]! && (a + b) / 2 < end);
      if (!own.length) return [];
      return [{ row, width: (own.at(-1)![1] - own[0]![0]) / (end - edges[k]!) }];
    }),
  );
  if (parts.some((p) => !p.length)) return false;
  const few = parts.reduce((a, b) => (b.length < a.length ? b : a));
  const level = few.filter((l) => parts.every((p) => p === few || p.some((o) => o.row === l.row))).length;
  const middle = (p: Array<{ width: number }>) => p.map((l) => l.width).sort((a, b) => a - b)[p.length >> 1]!;
  return level >= few.length * 0.8 && parts.some((p) => middle(p) < PAGE_OF_TEXT);
}

/**
 * How many pages of text are printed side by side on each sheet.
 *
 * Regulations are often exported two or three pages to a landscape sheet. Reading
 * such a sheet line by line interleaves the pages. The layout is a property of the
 * whole file, so it is decided once from all sheets: a file is N-up when most
 * sheets have an empty band at every k/N of the width. Deciding per sheet would be
 * fooled by tables (whose columns also leave empty bands) and by sheets where a
 * dot leader or a centred page number happens to cross a boundary. What is told per
 * sheet is one that is no such sheet: a cover, a wide table's page or an appendix set
 * across the whole width among the others is one page. Where more than one sheet in
 * four is, the file is slides, many of which have two charts side by side.
 */
function detectColumns(pages: RawPage[]): { n: number; cuts: (page: RawPage) => number[] } {
  const withText = pages.filter((p) => p.items.filter((i) => i.str.trim()).length >= 12);
  const none = { n: 1, cuts: () => [] as number[] };
  if (withText.length === 0) return none;
  // Half of an upright sheet is no page, three times as high as it is wide: what stands side by side on it is columns.
  if (withText.filter((p) => p.width > p.height * 1.15).length / withText.length < 0.6) return none;
  const near = (g: [number, number], at: number) => g[0] - NEAR_CUT <= at && at <= g[1] + NEAR_CUT;
  for (const n of [3, 2]) {
    const boundaries = Array.from({ length: n - 1 }, (_, k) => (k + 1) / n);
    const votes = withText.filter((p) => {
      const gs = gutters(p);
      return boundaries.every((b) => gs.some((g) => near(g, b))) && !rowsAcross(p, boundaries);
    }).length;
    if (votes / withText.length >= 0.5) {
      if (withText.filter((p) => setAcross(p, boundaries)).length > withText.length / 4) continue;
      return {
        n,
        cuts: (page) => {
          if (setAcross(page, boundaries)) return [];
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

/** Where a page's two columns stand, as shares of its width: where each starts, and the middle of the space between them. */
interface Columns {
  left: number;
  right: number;
  cut: number;
  /** Where the lines of each start: at the column's edge, or in from it (an item, what goes on under one). */
  starts: { left: number[]; right: number[] };
}
/** The columns a book is set in, on the pages of one side of it. */
interface Grid extends Columns {
  /** Which pages: those of even index, those of odd index. */
  side: 0 | 1;
}
/** Columns of one book start this near one another from page to page. */
const ON_GRID = 0.012;
/** A line starts where others of its column do when it starts this near to them. */
const AT_START = 0.004;
/** Pages set to one grid, for the grid to be the document's; and pages a line's start is seen on, to be one of the column's. */
const GRID_PAGES = 3;
/** How far in from its column's edge a line may start: an item under an item under an item. */
const INDENT = 0.1;

/**
 * The grid each side of a document is set to: an open book has one for its left pages and one for its right.
 *
 * Most lines of a page may start in from the column's edge (a page of numbered items), so the pages of one side are
 * taken together: the columns most of them have, and every place lines start in from there on several pages.
 */
function gridsOf(pages: ReadonlyArray<readonly Columns[]>): Grid[] {
  const out: Grid[] = [];
  for (const side of [0, 1] as const) {
    const seen = pages.flatMap((columns, i) => (i % 2 === side ? columns.map((c) => ({ ...c, page: i })) : []));
    const same = (a: Columns) =>
      seen.filter((o) => Math.abs(o.left - a.left) <= AT_START && Math.abs(o.right - a.right) <= AT_START);
    const most = seen.map((c) => ({ c, n: new Set(same(c).map((o) => o.page)).size })).sort((a, b) => b.n - a.n)[0];
    if (!most || most.n < GRID_PAGES) continue;
    const { left, right, cut } = most.c;
    const among = seen.filter((o) => Math.abs(o.cut - cut) <= 0.05);
    const starts = (of: 'left' | 'right', edge: number) => {
      const at = among.flatMap((o) =>
        o.starts[of].filter((x) => x >= edge - ON_GRID && x <= edge + INDENT).map((x) => ({ x, page: o.page })),
      );
      const kept: number[] = [];
      for (const { x } of at) {
        if (kept.some((k) => Math.abs(k - x) <= AT_START)) continue;
        if (new Set(at.filter((o) => Math.abs(o.x - x) <= AT_START).map((o) => o.page)).size >= GRID_PAGES)
          kept.push(x);
      }
      return kept;
    };
    out.push({ left, right, cut, side, starts: { left: starts('left', left), right: starts('right', right) } });
  }
  return out;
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
 *
 * That judges a page by itself, and leaves out what a page alone cannot tell: two columns of short items, three lines
 * on each side under a picture. In a book set in two columns throughout, `grid` is where they stand (gridsOf), and lines
 * that start there are read down them, however few. Read across, "하루에 두 번" of the one ran on into the other.
 */
function readingBlocks(page: RawPage, grid?: Grid): { blocks: Block[]; uncertain: boolean; grids: Columns[] } {
  const whole = (): { blocks: Block[]; uncertain: boolean; grids: Columns[] } => ({
    blocks: [{ items: page.items, tables: page.tables, figures: page.figures, column: false }],
    uncertain: false,
    grids: [],
  });
  const W = page.width;
  // A table's rows are lines of the page: a page of statements side by side holds little text outside its tables.
  if (
    !grid &&
    page.items.filter((it) => it.str.trim()).length + page.tables.reduce((n, t) => n + t.rows.length, 0) < 12
  )
    return whole();

  // Lines by height, each with the stretches of text it covers.
  interface Row {
    y: number;
    items: Item[];
    spans: Array<[number, number]>;
    table?: PdfTable;
    figure?: RawPage['figures'][number];
  }
  const rows: Row[] = spansByLine(page.items, page.pair?.[1]);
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
  if (best > text.length * 0.6 && !grid) return whole();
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
  const cut = grid ? grid.cut * W : ((run[0] + run[1] + 1) / 2 / BINS) * W;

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
  /** Whether the lines of a side are lines of the book's column: they start where its lines do. */
  const ofColumn = (side: Array<{ start: number }>, starts: number[], share: number) =>
    side.length > 0 &&
    side.filter((l) => starts.some((x) => Math.abs(l.start - x) <= AT_START)).length >= side.length * share;
  /** Where most lines of a side start. */
  const startOf = (side: Array<{ start: number }>): number => {
    const near = (at: number) => side.filter((o) => Math.abs(o.start - at) <= 0.004).length;
    return side.map((l) => l.start).sort((a, b) => near(b) - near(a))[0] ?? 0;
  };
  // Text, or rows that start with their label: read down. Numbers without labels: perhaps one table read across.
  const kind = (side: Array<{ words: string[] }>) => {
    const numeric = side.filter((l) => numbersWithoutTable(l.words.join(' '))).length / side.length;
    const labelled = side.filter((l) => l.words[0] && !isNumberWord(l.words[0])).length / side.length;
    return numeric < 0.5 ? 'text' : labelled >= 0.5 ? 'labelled' : 'numbers';
  };
  const grids: Columns[] = [];
  const verdict = (stretch: Row[]): 'columns' | 'across' | 'uncertain' => {
    const [left, right] = sides(stretch);
    // Under a formula set in the middle of its column a line may start anywhere: half of the left column's, more of the right's.
    if (
      grid &&
      ofColumn(left, grid.starts.left, 0.5) &&
      ofColumn(right, grid.starts.right, 0.6) &&
      kind(right) !== 'numbers'
    )
      return 'columns';
    if (left.length < 5 || right.length < 5) return 'across';
    // Two columns the lines' edges have shown: neither has to be as long or as wide as the text of most pages is. The
    // lines of a list of contents are short, and go on further in.
    const within = (side: Array<{ start: number }>, x: number) =>
      side.filter((l) => l.start >= x / W - AT_START && l.start <= x / W + INDENT).length >= side.length * 0.8;
    const shown = !!page.pair && within(left, page.pair[0]) && within(right, page.pair[1]);
    if (!shown && Math.min(left.length, right.length) / Math.max(left.length, right.length) < 0.3) return 'across';
    const median = (w: number[]) => w.sort((a, b) => a - b)[Math.floor(w.length / 2)]!;
    const widths = [median(left.map((l) => l.width)), median(right.map((l) => l.width))] as const;
    const narrow = Math.min(...widths);
    /** The share of a side's lines that start where most of them do. */
    const edge = (side: Array<{ start: number }>) =>
      Math.max(...side.map((l) => side.filter((o) => Math.abs(o.start - l.start) <= 0.015).length)) / side.length;
    if (narrow < 0.25 && !shown) {
      if (narrow < 0.12) return 'across';
      const paired = stretch.filter((r) => r.spans.some(([, b]) => b <= cut) && r.spans.some(([a]) => a >= cut)).length;
      const few = Math.min(left.length, right.length);
      const text = widths[0] < widths[1] ? right : left;
      if (few < 10 || paired >= few * 0.8 || Math.max(...widths) < 0.35 || edge(text) < 0.85) return 'across';
    }
    if (kind(left) === 'numbers' || kind(right) === 'numbers') return 'uncertain';
    if (narrow >= 0.25 || shown)
      grids.push({
        left: startOf(left),
        right: startOf(right),
        cut: cut / W,
        starts: { left: left.map((l) => l.start), right: right.map((l) => l.start) },
      });
    return 'columns';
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
    const apart = (k: number, by = 2) => spacing > 0 && ys[k]! - ys[k + 1]! > spacing * by;
    let head = 0;
    // A page smaller than the sheet it is printed on has its header further in: the first line of all, over two columns.
    if (page.pair && i === 0 && 1 - ys[0]! / page.height <= SMALL_PAGE && apart(0, 1.6)) head = 1;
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
  return { blocks, uncertain, grids };
}

/** The order to read a page set in three columns or more in (pdf-columns.ts), its tables and pictures where they stand. */
function readingColumns(page: RawPage, cols: readonly number[]): ReturnType<typeof readingBlocks> {
  type Row = Across & { y: number; items: Item[]; table?: PdfTable; figure?: RawPage['figures'][number] };
  const rows: Row[] = [
    ...spansByLine(page.items).map((r) => ({
      y: r.y,
      items: r.items,
      spans: r.items.filter((it) => it.str.trim()).map((it) => [it.x, it.x + it.w] as const),
    })),
    ...page.tables.map((t) => ({ y: t.top, items: [], spans: [[t.left, t.right] as const], table: t })),
    ...page.figures.map((f) => ({ y: f.box.y2, items: [], spans: [[f.box.x1, f.box.x2] as const], figure: f })),
  ]
    .filter((r) => r.spans.length)
    .sort((a, b) => b.y - a.y);
  const blocks = readDown(rows, cols, page.width).map(({ rows: own, from, to, column }): Block => {
    const inside = (a: number, b: number) => (a + b) / 2 >= from && (a + b) / 2 < to;
    return {
      items: own.flatMap((r) => r.items.filter((it) => inside(it.x, it.x + it.w))),
      tables: own.flatMap((r) => (r.table && inside(r.table.left, r.table.right) ? [r.table] : [])),
      figures: own.flatMap((r) => (r.figure && inside(r.figure.box.x1, r.figure.box.x2) ? [r.figure] : [])),
      column,
    };
  });
  return { blocks, uncertain: false, grids: [] };
}

/**
 * The order to read a page of a book in two columns in: as the page alone told it, or, where lines of it start as
 * those of the book's second column do and were read across, down the book's columns.
 */
function onGrid(page: RawPage, idx: number, alone: ReturnType<typeof readingBlocks>, grids: readonly Grid[]) {
  // The lines read across that a grid would part: something starts where its second column's lines do, with nothing over
  // the space between the columns.
  const across = alone.blocks.filter((b) => !b.column).flatMap((b) => spansByLine(b.items, page.pair?.[1]));
  const parted = (g: Grid) =>
    across.filter(
      ({ spans }) =>
        spans.some(([a]) => g.starts.right.some((x) => Math.abs(a / page.width - x) <= AT_START)) &&
        !spans.some(([a, b]) => a < g.cut * page.width && b > g.cut * page.width),
    ).length;
  // The grid of the page's own side, unless the other's parts far more: a page left out turns the sides round.
  const [best] = grids
    .map((g) => ({ g, n: parted(g) }))
    .sort((a, b) => b.n * (b.g.side === idx % 2 ? 2 : 1) - a.n * (a.g.side === idx % 2 ? 2 : 1));
  if (!best?.n) return alone;
  // A page with columns of its own, elsewhere, is as it is.
  if (alone.grids.some((g) => Math.abs(g.right - best.g.right) > INDENT)) return alone;
  const read = readingBlocks(page, best.g);
  return read.blocks.some((b) => b.column) ? { ...read, uncertain: read.uncertain && alone.uncertain } : alone;
}

/**
 * The page numbers printed on the pages, when the file declares none: the number standing
 * alone in the header or footer band ("16", "- 16 -", "16 / 120"), kept only where the
 * next or the previous page has a number at the same distance from its own place in the
 * file. A number no neighbour agrees with may be anything (a figure number, a date) and
 * is left out. "2-14" is the fourteenth page of part 2 where the page beside it is "2-13" or "2-15".
 */
function printedNumbers(columns: Array<{ page: number; lines: PageLine[] }>, pages: number): Array<string | null> {
  const ALONE = /^[-–—\s]*(\d{1,4})(?:\s*[-–—/]\s*\d{1,4})?[-–—\s]*$/;
  const PAGE_OF_PART = /^[-–—\s]*(\d{1,3})\s*[-–—]\s*(\d{1,4})[-–—\s]*$/;
  const printed = new Map<number, number>();
  const inPart = new Map<number, readonly [part: number, page: number]>();
  for (const { page, lines } of columns) {
    const text = lines.filter((l) => !l.table && !l.figure);
    const band = text.filter((l) => l.rel <= 0.09 || l.rel >= 0.91);
    const numbers = band.map((l) => ALONE.exec(l.text)?.[1]).filter((n): n is string => !!n);
    if (numbers.length === 1) printed.set(page, Number(numbers[0]));
    const [pair, ...more] = band.map((l) => PAGE_OF_PART.exec(l.text)).filter((m) => m !== null);
    if (pair && !more.length) inPart.set(page, [Number(pair[1]), Number(pair[2])]);
  }
  const goesOn = (p: number, by: 1 | -1) => {
    const [here, there] = [inPart.get(p), inPart.get(p + by)];
    return !!here && !!there && here[0] === there[0] && there[1] === here[1] + by;
  };
  const offset = (p: number) => (printed.has(p) ? printed.get(p)! - p : undefined);
  const out: Array<string | null> = [];
  for (let p = 1; p <= pages; p++) {
    if (goesOn(p, 1) || goesOn(p, -1)) {
      out.push(inPart.get(p)!.join('-'));
      continue;
    }
    const d = offset(p);
    out.push(d !== undefined && (offset(p - 1) === d || offset(p + 1) === d) ? String(printed.get(p)) : null);
  }
  return out;
}

/** Pages of one side that carry the name of their chapter, at the least, and their share of those between the first and the last. */
const HEADED_PAGES = 4;
const HEADED_SHARE = 0.6;
/** As many where another chapter's name is known to be printed at that place: a chapter may be short. */
const HEADED_AGAIN = 2;
/** Pages of the side without the head (a picture over the whole page) between two with it, at the most. */
const HEADED_GAP = 3;
/** A line keeps its place from page to page within this share of the page's height. */
const SAME_PLACE = 0.012;
/** How far down its page, as a share of its height, the second line of a head stands at most. */
const SECOND_LINE = 0.16;
/** On a small page in the middle of a sheet it stands lower, as far under the first line as elsewhere. */
const secondLine = (band: EdgeBands) => Math.max(SECOND_LINE, band.top + 0.03);
/** A head on more of its side's pages than this names the document, not a part of it. */
const HEADED_ALL = 0.6;
/** The pages a document's title stands on: its cover, and the title page after it. */
const COVER_PAGES = 5;
/** How far down the page the top band goes, where the name of a part is printed. */
const TOP_BAND = 0.09;
/** As far as a head or a foot stands into the page, in a book with deep margins. */
const DEEP_BAND = 0.16;
/** And on a page smaller than the sheet it is printed on: a pocket edition's page in the middle of a letter sheet. */
const SMALL_PAGE = 0.25;
/** A number at either end of a line: a page's own beside the name of its chapter. */
const BESIDE_NUMBER = /^\d{1,4}(?=\s+\D)|(?<=\D\s+)\d{1,4}$/g;

/** Where a page's text begins and ends, as shares of its height: what stands outside may be its head or its foot. */
interface EdgeBands {
  top: number;
  foot: number;
}

/**
 * The bands heads and feet are looked for in. A book with deep margins sets them further in than most: where the first or
 * the last line of page after page keeps one place, the band goes as far as that.
 */
function edgeBands(columns: ReadonlyArray<{ lines: PageLine[] }>): EdgeBands {
  const most = (rels: number[]): number | undefined => {
    const near = (rel: number) => rels.filter((r) => Math.abs(r - rel) <= SAME_PLACE).length;
    const best = rels.map((rel) => ({ rel, n: near(rel) })).sort((a, b) => b.n - a.n)[0];
    return best && best.n >= Math.max(HEADED_PAGES, columns.length * 0.4) ? best.rel : undefined;
  };
  const rels = columns
    .map((c) => c.lines.filter((l) => !l.table && !l.figure).map((l) => l.rel))
    .filter((r) => r.length);
  const head = most(rels.map((r) => Math.min(...r)).filter((rel) => rel <= DEEP_BAND));
  const foot = most(rels.map((r) => Math.max(...r)).filter((rel) => rel >= 1 - DEEP_BAND));
  return {
    top: Math.max(TOP_BAND, (head ?? 0) + SAME_PLACE),
    foot: Math.min(1 - TOP_BAND, (foot ?? 1) - SAME_PLACE),
  };
}

/**
 * The heads that a book prints over the pages of one chapter: on too few of all its pages to count as running, but at one
 * place on page after page. Left in, "둘레 3킬로미" ran on over the page into the head before "터 이상".
 *
 * They leave the text, and are not lost: `over` is the part each page says it belongs to. A report on five companies
 * prints each one's name over its pages and nowhere in its statements.
 *
 * The part may be named on the second line of the head, under the name of the whole: a ruling prints "Opinion of the
 * Court" and then "KAGAN, J., dissenting" below the line that says how it is cited, and all 115 were left standing in
 * the middle of its sentences.
 */
function chapterHeads(
  columns: ReadonlyArray<{ page: number; lines: PageLine[] }>,
  band: EdgeBands,
): { is: (l: PageLine, page: number) => boolean; over: Map<number, string> } {
  const letters = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, '');
  // What the first pages print large is the document's own title: over the pages of one side of a book, and of no part.
  const body = bodySize(columns.flatMap((c) => c.lines));
  const cover = new Set(
    columns
      .filter((c) => c.page <= COVER_PAGES)
      .flatMap((c) => c.lines.filter((l) => l.size && l.size >= body * 1.5).map((l) => letters(l.text))),
  );
  const titled = (name: string) => {
    const [first = '', rest = ''] = name.split(/(?<=\p{Script=Hangul})\s+(?!\p{Script=Hangul})(.*)/su);
    return cover.has(letters(name)) || cover.has(letters(first)) || (!!rest && cover.has(letters(rest)));
  };
  const nearEdge = (l: PageLine) => l.rel <= band.top || l.rel >= band.foot;
  // The number of the page beside the name of its chapter ("8  Ⅰ. 등대의 구조"): another on each page, and no part of the name.
  const ahead = new Map<number, number>();
  for (const { page, lines } of columns)
    for (const l of lines)
      if (!l.table && nearEdge(l))
        for (const n of l.text.match(BESIDE_NUMBER) ?? [])
          ahead.set(Number(n) - page, (ahead.get(Number(n) - page) ?? 0) + 1);
  // A file of several papers counts its pages from 1 again in each: the opinions of a ruling, the chapters of a reader.
  const counted = new Set([...ahead].filter(([, pages]) => pages >= HEADED_PAGES).map(([by]) => by));
  const keyOf = (l: PageLine, page: number) => {
    const text = l.text.replace(/\s+/g, ' ').trim();
    return text.replace(BESIDE_NUMBER, (n) => (counted.has(Number(n) - page) ? '' : n)).trim();
  };
  /** The lines a page may be headed by: those at its edges, and the one under a line at its top. */
  const headsOf = (lines: PageLine[]): PageLine[] => {
    const text = lines.filter((l) => !l.table && !l.figure);
    const under = text[1] && text[0]!.rel <= band.top && text[1].rel <= secondLine(band) ? text[1] : undefined;
    return text.filter((l) => nearEdge(l) || l === under);
  };
  type Seen = { page: number; rel: number };
  const by = new Map<string, Seen[]>();
  const pagesOf: [Set<number>, Set<number>] = [new Set(), new Set()];
  for (const { page, lines } of columns) {
    pagesOf[(page % 2) as 0 | 1].add(page);
    for (const l of headsOf(lines)) {
      if (!WORDED.test(l.text)) continue;
      const key = `${page % 2} ${keyOf(l, page)}`;
      const list = by.get(key) ?? [];
      if (list.at(-1)?.page !== page) list.push({ page, rel: l.rel });
      by.set(key, list);
    }
  }
  /** The pages of a run: one after another on their side, but for a few without the head, at one place. */
  const runs = (list: Seen[]): Seen[][] => {
    const out: Seen[][] = [];
    for (const at of list) {
      const run = out.at(-1);
      if (run && at.page - run.at(-1)!.page <= HEADED_GAP * 2 && Math.abs(at.rel - run[0]!.rel) <= SAME_PLACE)
        run.push(at);
      else out.push([at]);
    }
    return out.filter((run) => run.length >= ((run.at(-1)!.page - run[0]!.page) / 2 + 1) * HEADED_SHARE);
  };
  const found = [...by].flatMap(([key, list]) => runs(list).map((run) => ({ key, run })));
  const long = found.filter((f) => f.run.length >= HEADED_PAGES);
  const known = (f: (typeof found)[number]) =>
    f.run.length >= HEADED_AGAIN &&
    long.some((o) => o.key !== f.key && Math.abs(o.run[0]!.rel - f.run[0]!.rel) <= SAME_PLACE);
  const heads = new Set<string>();
  const named = new Map<number, string[]>();
  for (const f of found) {
    if (f.run.length < HEADED_PAGES && !known(f)) continue;
    const name = f.key.slice(2);
    const ofAll = by.get(f.key)!.length > pagesOf[Number(f.key[0]) as 0 | 1].size * HEADED_ALL;
    for (const { page, rel } of f.run) {
      heads.add(`${page} ${f.key}`);
      if (!ofAll && rel <= secondLine(band) && NAMED.test(name) && !titled(name))
        named.set(page, [...(named.get(page) ?? []), name]);
    }
  }
  // Of two lines over a page, the part's is the one that stands over the facing page too: a ruling has its name on the left,
  // how it is cited on the right, and "Opinion of the Court" under both.
  const over = new Map(
    [...named].map(([page, names]) => {
      const facing = [page - 1, page + 1].flatMap((p) => named.get(p) ?? []);
      return [page, names.find((n) => facing.includes(n)) ?? names[0]!];
    }),
  );
  // A page without its head, between two pages of one part, is of that part. The page a part opens with carries no head
  // either: the one between the last page of a part and the first headed page of the next; two, where every page is headed.
  const headed = [...over].sort((a, b) => a[0] - b[0]);
  for (const [i, [page, name]] of headed.entries()) {
    const next = headed[i + 1];
    if (!next) continue;
    const gap = next[0] - page - 1;
    const eachPage = over.get(page - 1) === name && over.get(next[0] + 1) === next[1];
    if (next[1] === name ? gap < HEADED_GAP * 2 : gap === 1 || (gap === 2 && eachPage))
      for (let p = page + 1; p < next[0]; p++) over.set(p, next[1]);
  }
  return { is: (l, page) => heads.has(`${page} ${page % 2} ${keyOf(l, page)}`), over };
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
        out.push(...rowLines([head.flatMap((g) => [g.label, ...g.cells]), ...rows].map(rowLine), l.page));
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
  return (total >= 20 && bad / total >= 0.3) || movedAlong(text);
}

/** The letters English, and every language near it, is mostly written with. */
const COMMON_LETTER = /[etaoinsr]/i;
/**
 * Latin text whose letters all stand the same distance from the ones printed ("5IF GPOU" for "The font", "7KH" for
 * "The"): a font without a map gives the numbers of its glyphs, and those follow the alphabet from wherever the font
 * starts it. It reads as letters, so only what the letters are tells: common ones once moved back, and few as they stand.
 */
function movedAlong(text: string): boolean {
  const codes = [...text].map((c) => c.charCodeAt(0)).filter((c) => c > 0x20 && c < 0x7f);
  const common = (by: number): { letters: number; small: number; share: number } => {
    let letters = 0;
    let small = 0;
    let hits = 0;
    for (const c of codes) {
      const ch = String.fromCharCode(c + by);
      if (!/[a-z]/i.test(ch)) continue;
      letters++;
      if (ch >= 'a') small++;
      if (COMMON_LETTER.test(ch)) hits++;
    }
    return { letters, small, share: letters ? hits / letters : 0 };
  };
  const asIs = common(0);
  if (codes.length < 60 || codes.length < 0.7 * characters(text) || asIs.share > 0.4) return false;
  for (let by = 26; by <= 34; by++) {
    const moved = common(by);
    if (moved.letters >= 0.7 * codes.length && moved.small >= 0.7 * moved.letters && moved.share >= 0.55) return true;
  }
  return false;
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

/** How much of what is written inside a drawing is kept with it: every name on a map of sixty companies. */
const DRAWN_WORDS = 2000;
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
    ...PDF_OPENING,
    // The names of its faces: a heading may be told from the text by nothing else (pdf-outline.ts).
    fontExtraProperties: true,
  });
  let doc: Awaited<typeof task.promise>;
  try {
    doc = await task.promise;
  } catch (e) {
    if ((e as { name?: string }).name === 'PasswordException')
      throw new ParseFailure('encrypted', 'password', words.parse.pdfEncrypted);
    if ((e as { name?: string }).name === 'InvalidPDFException') throw damagedFile(errorMessage(e));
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
  /** The size the text is printed in, as the last page with text to tell it by has it. */
  let printedAt = 0;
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
    // What is painted on the page. Read first, since only then are the names of its faces known.
    let ops: Awaited<ReturnType<typeof page.getOperatorList>> | undefined;
    try {
      ops = await page.getOperatorList();
    } catch {
      // The text is there without it; its tables and pictures are not (below).
    }
    const texts = content.items.flatMap((it) =>
      'str' in it && it.str ? [{ ...it, str: wingdingsText(it.str, faceName(page, it.fontName)) }] : [],
    );
    // Text that is garbage is no text: a font that gave it is dropped, and a page that loses much to that is read from its picture instead.
    const garbled = garbledFonts(texts.map((it) => ({ str: it.str, font: it.fontName })));
    let unreadable = garbled.unreadable;
    const drawn: Item[] = [];
    for (const it of unreadable ? [] : texts) {
      if (garbled.fonts.has(it.fontName)) continue;
      const t = upright ? along(upright, it.transform as Matrix) : (it.transform as number[]);
      const w = it.width ?? 0;
      const h = (upright ? Math.hypot(t[2] ?? 0, t[3] ?? 0) : it.height) || Math.abs(t[3] ?? 0) || 10;
      drawn.push({
        str: closedToWidth(it.str, w, h),
        x: t[4] ?? 0,
        y: t[5] ?? 0,
        w,
        h,
        font: it.fontName,
      });
    }
    // Words drawn twice in one place (a heading printed again over itself to look bold, a page drawn over its template)
    // are read once: read twice they come out letter by letter in turn ("목목 차차").
    const items = printedOnce(accentsOnLetters(drawn));
    // Tables are found from the lines drawn on the page; their text leaves the normal flow.
    let tables: PdfTable[] = [];
    const inTable = new Set<Item>();
    // Lines that cross like a table's but are a chart's grid or a plotted line: pictures, not tables.
    const charts: Box[] = [];
    const OPS = pdfjs.OPS as unknown as Record<string, number>;
    try {
      if (!ops) throw new Error('nothing painted could be read');
      const faces = new Map(items.map((it) => [it.font, faceName(page, it.font)]));
      for (const it of items) it.font = faces.get(it.font);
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
      tables = tables.map(withoutCrowding);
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
          unreadable ? [] : items.filter((it) => !inTable.has(it)),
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
            // A chart under its name ends where the name and the note of its source begin.
            const pad = r.kind === 'scan' ? 0 : r.name && r.kind === 'drawing' ? 1 : 4;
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
            let within =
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
            // A paragraph inside it is the page's text all the same, and is read as text.
            const paragraphs = new Set<unknown>(
              proseOf(chunksOf(within)).flatMap((t) => t.lines.flatMap((l) => l.runs)),
            );
            if (paragraphs.size) within = within.filter((it) => !paragraphs.has(it));
            // A box drawn round a title is the title: read as text, over what it opens (parse/title-box.ts).
            if (within.length && !r.name) {
              const boxed = new Set(within);
              const beside = items.filter((it) => !boxed.has(it));
              if (beside.reduce((n, it) => n + it.str.trim().length, 0) >= 200) printedAt = textSize(beside);
              const title = titleInBox(within, printedAt);
              if (title) {
                for (const { run, x, y } of title) Object.assign(run, { x, y });
                continue;
              }
            }
            for (const it of within) inFigure.add(it);
            for (const it of r.name?.runs ?? []) inFigure.add(it as Item);
            const big = w * h > 700_000;
            const stored =
              big && r.kind !== 'drawing'
                ? { data: new Uint8Array(cut.toBuffer('image/jpeg', 88)), mime: 'image/jpeg', width: w, height: h }
                : { data: new Uint8Array(cut.toBuffer('image/png')), mime: 'image/png', width: w, height: h };
            // Joined as lines of text are, so that a figure split into runs ("200,0" "00") reads as printed.
            // What stands over what in a chart is a table of its own; the other words are said as they stand.
            const chart = r.kind === 'drawing' ? chartsIn(within) : undefined;
            const inner = buildLines(
              chart?.rows.length ? within.filter((it) => !chart.said.has(it)) : within,
              viewport.height,
            )
              .map((l) => l.text.trim())
              .filter(Boolean)
              .join(' ')
              .slice(0, DRAWN_WORDS);
            // As much of them as stands for a caption is its caption where it has none; the rest goes with it.
            const caption = r.name?.text ?? inner.slice(0, PICTURE_WORDS);
            const line = sink.keep(stored, { page: p, scan: r.kind === 'scan', caption: caption || undefined });
            const more = [r.name ? inner : inner.slice(PICTURE_WORDS), ...(chart?.rows ?? [])]
              .filter(Boolean)
              .join('\n');
            if (more && line.figure) line.figure = { ...line.figure, words: more };
            figures.push({ line, box: r, ...(r.name ? { named: { top: r.name.top } } : {}) });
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

  withoutLineNumbers(raw.map((page) => page.items)).forEach((items, idx) => {
    raw[idx]!.items = items;
  });
  // One entry per column of text: a normal page has one, an N-up sheet has N.
  const layout = detectColumns(raw);
  // A page of one sheet is read in the order its columns of text give (readingBlocks).
  const cutsOf = raw.map((page) => layout.cuts(page));
  const several = columnsOfPages(raw.map((page, idx) => (cutsOf[idx]!.length ? [] : page.items)));
  pairedColumns(raw.map((page, idx) => (cutsOf[idx]!.length || several[idx] ? [] : page.items))).forEach(
    (pair, idx) => {
      if (pair) raw[idx]!.pair = pair;
    },
  );
  const alone = raw.map((page, idx) =>
    cutsOf[idx]!.length ? undefined : several[idx] ? readingColumns(page, several[idx]) : readingBlocks(page),
  );
  const grids = gridsOf(alone.map((o) => o?.grids ?? []));
  const order = raw.map((page, idx) =>
    several[idx] ? alone[idx] : alone[idx] && onGrid(page, idx, alone[idx], grids),
  );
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
  let flows = 0;
  /** The lines of one flow of text, with its tables and pictures put in at the height where they start. */
  const place = (
    page: RawPage,
    items: Item[],
    tables: PdfTable[],
    figures: RawPage['figures'],
    column: boolean,
  ): PageLine[] => {
    // Tables with no rulings, whose figures stand in columns all the same: looked for once the page's own columns are
    // known, which the lines of such a table beside the text show too.
    const aligned = alignedTables(items);
    const lines = buildLines(aligned.rest, page.height);
    if (column) {
      flows++;
      for (const l of lines) l.flow = flows;
    }
    for (const table of [...tables, ...aligned.tables]) {
      const rows = tableLines(table, page.height, written);
      if (rows.length === 0) continue;
      let at = lines.findIndex((l) => !l.table && l.rel > rows[0]!.rel);
      if (at === -1) at = lines.length;
      lines.splice(at, 0, ...rows);
    }
    for (const l of lines) chars += l.text.length;
    // Each picture goes in at the height of its top edge. A line just under or over it that names a figure is its caption.
    for (const f of figures) {
      const top = 1 - (f.named?.top ?? f.box.y2) / page.height;
      const bottom = 1 - f.box.y1 / page.height;
      const captionAt = lines.findIndex(
        (l) =>
          !f.named &&
          !l.table &&
          FIGURE_CAPTION.test(l.text) &&
          ((l.rel >= bottom - 0.01 && l.rel <= bottom + 0.06) || (l.rel <= top + 0.01 && l.rel >= top - 0.05)),
      );
      let line = f.line;
      if (captionAt !== -1 && !f.line.figure!.scan) {
        const caption = lines[captionAt]!.text;
        // The words drawn inside the picture (a chart's axes and legend) stay with it, under the caption that names it.
        const words = `${f.line.figure!.caption ?? ''}${f.line.figure!.words ?? ''}`;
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
    const cuts = cutsOf[idx]!;
    const columnOf = (centre: number) => {
      let k = 0;
      while (k < cuts.length && centre >= cuts[k]!) k++;
      return k;
    };
    const parts: Item[][] = Array.from({ length: cuts.length + 1 }, () => []);
    // A line that runs well over a boundary (a heading over both pages) stays whole, on the page it starts on.
    const over = spansByLine(page.items).flatMap((r) =>
      r.spans
        .filter(([a, b]) => cuts.some((at) => a < at - NEAR_CUT * page.width && b > at + NEAR_CUT * page.width))
        .map(([a, b]) => ({ items: new Set(r.items.filter((it) => it.x >= a && it.x < b)), k: columnOf(a) })),
    );
    for (const it of page.items)
      parts[over.find((line) => line.items.has(it))?.k ?? columnOf(it.x + it.w / 2)]!.push(it);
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
  const band = edgeBands(columns);
  const nearEdge = (l: PageLine) => l.rel <= band.top || l.rel >= band.foot;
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
  const inBand = (l: PageLine) => l.rel <= SECOND_LINE || l.rel >= 1 - SECOND_LINE;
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
    const same = (places.get(sig) ?? []).filter((rel) => Math.abs(rel - l.rel) <= SAME_PLACE).length;
    return same >= Math.max(2, (anywhere.get(sig) ?? 0) * 0.6);
  };
  const ofChapter = chapterHeads(columns, band);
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
    ((nearEdge(l) && (repeated(l, page) || PAGE_NO.test(l.text) || ofChapter.is(l, page))) ||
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
        if (
          isFurniture(l, ends, page) ||
          (out.size > 0 && (top ? l.rel <= SECOND_LINE : l.rel >= 1 - SECOND_LINE) && again(l)) ||
          (top && out.size === 1 && ofChapter.is(l, page))
        )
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
  // What of the text is a heading by how it is printed, and the title its first page gives it.
  const echoed = (l: PageLine, i: number) => dropped[i]!.size > 0 && headerWords.has(furniture(l.text));
  const read = columns.flatMap(({ page, lines }, i) =>
    lines.filter((l) => !dropped[i]!.has(l)).map((line) => ({ line, page, echo: echoed(line, i) })),
  );
  const outline = printedOutline(
    read.map(({ line, page, echo }) => ({
      text: line.text,
      page,
      rel: line.rel,
      right: line.right,
      ...(line.size ? { size: line.set ?? line.size } : {}),
      ...(line.font ? { font: line.font, share: line.share } : {}),
      ...(line.flow === undefined ? {} : { flow: line.flow }),
      ...(line.table || line.figure ? { aside: true } : {}),
      ...(line.boxed ? { boxed: true } : {}),
      ...(line.framed ? { framed: true } : {}),
      ...(echo ? { echo } : {}),
    })),
  );
  const said = (from: number, to: number) =>
    read
      .slice(from, to + 1)
      .map((r) => r.line.text.trim())
      .reduce((above, t) => joinWrapped(above, t, /\p{L}{2}-$/u.test(above) ? '' : ' ', (w) => written.has(w)))
      .replace(/\s+/g, ' ');
  const headed = new Map(
    outline.headings.map((h) => [read[h.from]!.line, { level: h.level, text: said(h.from, h.to) }]),
  );
  const restOfHeading = new Set(outline.headings.flatMap((h) => read.slice(h.from + 1, h.to + 1).map((r) => r.line)));
  /** The columns of the last table read. */
  let columnsAbove = 0;
  for (const [i, { lines }] of columns.entries()) {
    const kept = lines.filter((l) => {
      if (!dropped[i]!.has(l)) return true;
      removedLines++;
      const sig = furniture(l.text);
      if (!removed.has(sig) && removed.size < 20) removed.set(sig, l.text.replace(/\d+/g, '#').trim());
      return false;
    });
    const page = columns[i]!.page;
    const echoes = (l: PageLine) => echoed(l, i);
    // Lines wrap at the edge of their own column.
    const edges = new Map<PageLine, number>();
    const goesOnBelow = new Set<PageLine>();
    const text = kept.filter((l) => !l.table && !l.figure);
    for (const flow of new Set(text.map((l) => l.flow))) {
      const own = text.filter((l) => l.flow === flow);
      const margins = marginsOf(own);
      const went = wrapped(own, margins);
      for (const [k, l] of own.entries()) {
        edges.set(l, margins[k]!);
        if (went[k]) goesOnBelow.add(l);
      }
    }
    for (const l of kept) {
      if (l.figure) {
        out.push({ ...l.figure, text: closedUp(l.figure.text), page });
        continue;
      }
      if (l.table) {
        // A table that goes on over the page is one table: under one of as many columns that ended the page before.
        const goesOn = l.begins === columnsAbove && !!out.at(-1)?.table && out.at(-1)!.page !== page;
        if (l.begins) columnsAbove = l.begins;
        out.push({ text: closedUp(l.text), page, table: true, ...(l.begins && !goesOn ? { begins: true } : {}) });
        continue;
      }
      if (restOfHeading.has(l)) continue;
      const head = headed.get(l);
      // Record whether the visual line ran to the right margin and whether it ended
      // with a space: the segmenter uses both to rejoin text split by line wrapping.
      const edge = edges.get(l) ?? l.right;
      const full = (edge > 0 && l.right >= edge - Math.max(8, edge * 0.03)) || goesOnBelow.has(l);
      const scale = body && l.size ? Math.round((l.size / body) * 10) / 10 : 0;
      // A row of numbers outside any table found: a table whose structure was lost (parse/quality.ts).
      const flattened = numbersWithoutTable(l.text);
      // Small print is recorded too: a heading over notes set smaller than the body stands out against them, not against the body.
      const marked = (scale >= 1.2 || (scale > 0 && scale <= 0.9)) && !echoes(l);
      // A heading's room left on its line, in its own letters: what decides whether its next line is its rest.
      const room = scale >= 1.2 && l.size ? Math.max(0, Math.round(((edge - l.right) / l.size) * 10) / 10) : undefined;
      out.push({
        text: closedUp(head?.text ?? l.text),
        page,
        full: full && !head,
        ...(head ? { printed: head.level } : {}),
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
    ...(outline.title ? { printedTitle: outline.title.map((i) => said(i, i)).join(' ') } : {}),
    warnings,
    media: sink.media,
    stats,
    ...(pageLabels?.some((l) => l) ? { pageLabels } : {}),
    ...(ofChapter.over.size
      ? { pageParts: Array.from({ length: readPages }, (_, i) => ofChapter.over.get(i + 1) ?? null) }
      : {}),
  };
}
