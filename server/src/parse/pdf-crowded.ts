/**
 * Cells of a ruled table that hold several rows or columns of figures.
 *
 * A table set for print is often ruled only round its blocks: one line under the head, one between the groups, one
 * down the side of each year. Its rulings then give one cell that holds "매출액 / DRAM / NAND / 기타" and beside it one
 * that holds the sixteen figures of four quarters, and read as cells they come out as a list of names and a list of
 * figures nobody can match again. The figures themselves show the rows and columns the rulings leave out: they stand
 * level with their names and under each other. Such cells are cut there:
 *   - a column of the rulings into as many as the figures of its lines stand in, where empty space runs down between
 *     them on every line that has figures;
 *   - a row of the rulings into the lines its figures stand on, where each of those lines has a name, or figures
 *     across the table.
 * Words are not cut: a cell of text, a heading over several columns of figures and a cell whose lines keep a spacing
 * of their own stay whole across the rows and columns they stand over.
 */
import { opensItem } from '../segment/grammar.ts';
import { endOf, type Line, linesOf, pieces, textOf } from './pdf-runs.ts';
import { cutAtWalls, type PdfCell, type PdfTable, type TextRun } from './pdf-table.ts';
import { isNumberWord } from './quality.ts';

/** What a table prints where a figure would be: a dash, "n/a", a turn from loss to profit. */
const NO_FIGURE = /^(?:[-–—―]|n\.?\/?[am]\.?|흑전|적전|적지|흑자전환|적자전환|적자지속|흑자지속)$/i;
/** A sign that ticks a column: which penalty, which duty, yes or no. */
const MARK = /^[◉●○◎◯✓✔√∨×✕△▲▽▼☑☒★☆◇◆OXVYoxv]$/u;
/** A figure with its sign, unit or note, or the period a column is headed by: "45세", "1Q26E", "2026.12", "'25년", "12/25". */
const FIGURE_LIKE = /^[^\p{L}\d]{0,3}\d[\d.,:/%~()\-–+*' ]*(?:[QHq]\d{2,4}|월|년|분기)?\p{L}{0,3}[)%*]*$/u;

const isFigure = (text: string): boolean => {
  const t = text.trim();
  // "’20." of a date written with spaces is not a figure of its own.
  if (/[.,:/]$/.test(t)) return false;
  return (
    isNumberWord(t.replace(/\s+/g, '')) || NO_FIGURE.test(t) || MARK.test(t) || (t.length <= 14 && FIGURE_LIKE.test(t))
  );
};

/** The least empty space between two columns of figures, in glyph heights. Within a figure or a name spaces are narrower. */
const COLUMN_GAP = 0.45;
/** Of the lines with figures, the share that must stand in the columns found. */
const HELD = 0.9;

/** The columns a column of the rulings is in truth: the walls between them, not drawn, and whether the first holds names. */
interface Columns {
  walls: number[];
  named: boolean;
}

/** Where a column of the rulings is several, from the lines of all its cells. No walls where it is one. */
function columnsOf(lines: Line[], left: number, right: number): Columns {
  const one: Columns = { walls: [], named: false };
  const figured = lines
    .map((l) => ({ l, parts: pieces(l.runs, l.h * COLUMN_GAP) }))
    .filter((x) => x.parts.filter((p) => isFigure(textOf(p))).length >= 2);
  if (figured.length < 2) return { ...one, walls: wallsOfMarks(lines) };
  const heights = figured.map((x) => x.l.h).sort((a, b) => a - b);
  const glyph = heights[heights.length >> 1]!;
  // Where the lines with figures leave the page empty, all of them.
  const spans = figured
    .flatMap((x) => x.parts.map((p) => [p[0]!.x, endOf(p)] as [number, number]))
    .sort((a, b) => a[0] - b[0]);
  const bands: Array<[number, number]> = [];
  let end = spans[0]![1];
  for (const [from, to] of spans.slice(1)) {
    if (from - end >= glyph * COLUMN_GAP) bands.push([end, from]);
    end = Math.max(end, to);
  }
  if (!bands.length) return one;
  const edges = [left, ...bands.map(([a, b]) => (a + b) / 2), right];
  // What stands between two walls is figures, or names; words beside words are one column of names.
  const figures = edges.slice(1).map((to, k) => {
    const from = edges[k]!;
    const held = figured.flatMap((x) => {
      const inside = x.l.runs.filter((r) => r.x + r.w / 2 >= from && r.x + r.w / 2 < to);
      return inside.length ? [textOf(inside)] : [];
    });
    return held.filter(isFigure).length >= held.length * HELD;
  });
  if (figures.filter(Boolean).length < 2) return one;
  return { walls: edges.slice(1, -1).filter((_, k) => figures[k] || figures[k + 1]), named: !figures[0] };
}

/** So many signs under a line of heads tick its columns. */
const TICKED = 3;

/**
 * The walls between the heads that signs stand under: "징계 / 경고 / 주의" in one cell, and below it on each line one
 * sign, set under the head it ticks. Without them a sign says nothing of which.
 */
function wallsOfMarks(lines: Line[]): number[] {
  const parts = lines.map((l) => pieces(l.runs, l.h * COLUMN_GAP));
  const marks = parts.filter((ps) => ps.every((p) => MARK.test(textOf(p)))).flat();
  const heads = parts.filter((ps) => !ps.some((p) => isFigure(textOf(p)))).sort((a, b) => b.length - a.length)[0];
  if (marks.length < TICKED || !heads || heads.length < 2) return [];
  const walls = heads.slice(1).map((h, k) => (endOf(heads[k]!) + h[0]!.x) / 2);
  const under = marks.every((m) => {
    const mid = (m[0]!.x + endOf(m)) / 2;
    const head = heads[columnAt(walls, mid)]!;
    return mid > head[0]!.x - m[0]!.h * 0.5 && mid < endOf(head) + m[0]!.h * 0.5;
  });
  return under ? walls : [];
}

/** Which of the columns between `walls` a run stands in. */
const columnAt = (walls: number[], x: number) => walls.filter((w) => w <= x).length;

/** A line's runs, one that is written across a wall cut at the space where the wall falls. */
const cutRuns = (runs: TextRun[], walls: number[]): TextRun[] =>
  runs.flatMap((r) => {
    const across = walls.filter((w) => w > r.x + 1 && w < r.x + r.w - 1);
    return across.length ? cutAtWalls(r, across) : [r];
  });

/** Words written in one go across a wall, none of them set over the column it would be left in: one heading ("변경 전"). */
function isPhrase(r: TextRun, walls: number[], under: Line): boolean {
  const words = cutRuns([r], walls);
  if (words.length < 2 || words.some((w) => isFigure(w.str))) return false;
  return !words.some((w) => {
    const mid = w.x + w.w / 2;
    return pieces(under.runs, under.h * COLUMN_GAP).some((p) => mid > p[0]!.x && mid < endOf(p));
  });
}

const crosses = (runs: TextRun[], walls: number[]) =>
  runs.some((r) => walls.some((w) => w > r.x + r.h * 0.2 && w < r.x + r.w - r.h * 0.2));

/** A cell of the rulings, the column it begins in, and its lines. */
interface Held {
  cell: PdfCell;
  col: number;
  lines: Line[];
}

/** The part of a cell in one of its own columns, or in all of them where its words stand over several. */
interface Part {
  held: Held;
  /** The first of the ruling's sub-columns it covers, and how many. */
  from: number;
  span: number;
  lines: Line[];
  figures: boolean;
}

const figuresOnly = (lines: Line[]) => lines.length > 0 && lines.every((l) => isFigure(textOf(l.runs)));

/** Whether a line has a figure or a period of its own in every column but the first, which may hold a name. */
const headsOf = (line: Line, walls: number[]): boolean =>
  walls.every((_, k) => {
    const own = line.runs.filter((r) => columnAt(walls, r.x + r.w / 2) === k + 1);
    return own.length > 0 && isFigure(textOf(own));
  });

/** The parts of a cell between the walls of its column: its words in one part where they stand over a wall. */
function partsOf(held: Held, { walls, named }: Columns, spans: boolean): Part[] {
  const whole = (): Part[] => [
    { held, from: 0, span: walls.length + 1, lines: held.lines, figures: figuresOnly(held.lines) },
  ];
  if (!walls.length || !held.lines.length) return whole();
  // Over the first figures stand the headings of the columns.
  const body = held.lines.findIndex((l) => pieces(l.runs, l.h * COLUMN_GAP).some((p) => isFigure(textOf(p))));
  const cut = held.lines.map((l, i) => ({
    ...l,
    runs: l.runs.flatMap((r) => (i < body && isPhrase(r, walls, held.lines[body]!) ? [r] : cutRuns([r], walls))),
  }));
  const columns = cut.map((l) => new Set(l.runs.map((r) => columnAt(walls, r.x + r.w / 2))));
  const first = cut.findIndex((l, i) => columns[i]!.size > 1 && !crosses(l.runs, walls));
  // A cell the rulings run together over several columns is one, unless its line is the head of them all.
  if (spans && (first < 0 || cut.length > 1 || cut[first]!.runs.length < 3 || !headsOf(cut[first]!, walls)))
    return whole();
  // Words alone in the cell: the name of a row where the first column holds names, else a heading over them all.
  if (first < 0) {
    const lone = held.lines.every((_l, i) => columns[i]!.size === 1 && !crosses(cut[i]!.runs, walls));
    const at = [...columns[0]!][0] ?? 0;
    const sameColumn = lone && columns.every((c) => c.has(at));
    const figures = figuresOnly(held.lines);
    const ticked = held.lines.every((l) => MARK.test(textOf(l.runs)));
    if (!ticked && !(sameColumn && (figures || (named && at === 0)))) return whole();
  }
  // Words above the first line that stands in columns head the ones they are set over ("수정후" over "2025 2026").
  const under = cut[first];
  const over = new Map<Line, number[][]>();
  if (under)
    for (const [i, l] of cut.entries()) {
      if (i >= first || (named && !crosses(l.runs, walls) && columns[i]!.has(0))) continue;
      if (columns[i]!.size === walls.length + 1 && !crosses(l.runs, walls)) continue;
      over.set(l, columnsUnder(pieces(held.lines[i]!.runs, l.h * COLUMN_GAP), under, walls));
    }
  if (cut.some((l) => !over.has(l) && crosses(l.runs, walls))) return whole();
  return Array.from({ length: walls.length + 1 }, (_, k) => {
    const lines = cut
      .map((l, i) => {
        const heads = over.get(l);
        if (!heads) return { ...l, runs: l.runs.filter((r) => columnAt(walls, r.x + r.w / 2) === k) };
        return {
          ...l,
          runs: pieces(held.lines[i]!.runs, l.h * COLUMN_GAP).flatMap((p, n) => (heads[n]!.includes(k) ? p : [])),
        };
      })
      .filter((l) => l.runs.length);
    return { held, from: k, span: 1, lines, figures: figuresOnly(lines) };
  });
}

/**
 * The columns each heading of a line stands over: as many beside each other as have it in their middle, as the line
 * under it shows them, no further than half way to the heading beside it.
 */
function columnsUnder(headings: TextRun[][], line: Line, walls: number[]): number[][] {
  const held = Array.from({ length: walls.length + 1 }, (_, k) =>
    line.runs.filter((r) => columnAt(walls, r.x + r.w / 2) === k),
  );
  const middle = (p: TextRun[]) => (p[0]!.x + endOf(p)) / 2;
  // Beside others a heading is over as many as it can be; alone, over all of them or as few as it can be.
  const better = (i: number, j: number, best: number[]) => {
    if (!best.length || headings.length > 1) return j - i + 1 > best.length;
    return j - i === held.length - 1 || (best.length < held.length && j - i + 1 < best.length);
  };
  return headings.map((heading, n) => {
    const [from, to, mid] = [heading[0]!.x, endOf(heading), middle(heading)];
    const least = n > 0 ? (middle(headings[n - 1]!) + mid) / 2 : Number.NEGATIVE_INFINITY;
    const most = n + 1 < headings.length ? (mid + middle(headings[n + 1]!)) / 2 : Number.POSITIVE_INFINITY;
    let best: number[] = [];
    const slot = columnAt(walls, mid);
    const inside = from >= (walls[slot - 1] ?? from) && to <= (walls[slot] ?? to);
    for (let i = 0; i < held.length; i++)
      for (let j = i; j < held.length; j++) {
        if (!held[i]!.length || !held[j]!.length || !better(i, j, best)) continue;
        const [left, right] = [held[i]![0]!.x, endOf(held[j]!)];
        if (Math.abs((left + right) / 2 - mid) >= line.h * 0.75) continue;
        if ((left + endOf(held[i]!)) / 2 < least || (held[j]![0]!.x + right) / 2 > most) continue;
        // A heading wider than what it is over is over more than that.
        if (to - from > right - left + line.h * 3) continue;
        best = Array.from({ length: j - i + 1 }, (_, k) => i + k);
      }
    if (inside && headings.length === 1 && best.length < held.length) return [slot];
    if (best.length) return best;
    return held.flatMap((_, k) => {
      const [left, right] = [walls[k - 1] ?? Number.NEGATIVE_INFINITY, walls[k] ?? Number.POSITIVE_INFINITY];
      return Math.min(to, right) - Math.max(from, left) > line.h * 0.3 ? [k] : [];
    });
  });
}

const level = (a: number, b: number, h: number) => Math.abs(a - b) <= Math.max(2, h * 0.4);

/** A line that goes on with the one above begins no further left, unless both are set round one middle. */
function outdented(above: Line, below: Line): boolean {
  const middle = (l: Line) => (l.runs[0]!.x + endOf(l.runs)) / 2;
  const slack = below.h * 0.3;
  return below.runs[0]!.x < above.runs[0]!.x - slack && Math.abs(middle(above) - middle(below)) > slack;
}

/** Whether two lines of a column are one that wrapped: the first left no room for the word the second opens with. */
function wraps(above: Line, below: Line, room: number): boolean {
  if (outdented(above, below) || opensItem(textOf(below.runs))) return false;
  if (isFigure(textOf(above.runs)) && isFigure(textOf(below.runs))) return false;
  const first = below.runs[0]!;
  const text = first.str.trim();
  const word = text.split(/\s+/)[0] ?? '';
  const wide = (first.w / Math.max(1, text.length)) * word.length;
  return endOf(above.runs) - above.runs[0]!.x + above.h * 0.25 + wide > room;
}

/** The rows a row of the rulings is in truth: where each stands, and which of them each line of a part belongs to. */
interface Rows {
  at: number[];
  /** The row of each line of a part, or undefined for a part that stands beside them all. */
  place: (p: Part) => number[] | undefined;
  /** Whether every line of every part is one of the rows', none left between them. */
  fits: boolean;
}

/** The column each part begins at, for what stands left of what. */
const startOf = (p: Part, cols: Columns[]) =>
  p.from === 0 ? p.held.cell.left : (cols[p.held.col]?.walls[p.from - 1] ?? p.held.cell.left);

/** A cell's one line beside several rows: a name left of the names is all of theirs, a note right of them its row's own. */
function placeOne(line: Line, at: number[], beside: boolean): number[] | undefined {
  const k = at.findIndex((y) => level(y, line.y, line.h));
  if (k < 0 || !beside || (at.length % 2 === 1 && k === at.length >> 1)) return undefined;
  return [k];
}

/** Where the figures of a part begin, under the lines that head them; undefined for a part of names. */
function figuresFrom(p: Part): number | undefined {
  if (p.figures) return 0;
  const from = p.lines.findLastIndex((l) => !isFigure(textOf(l.runs))) + 1;
  return from <= 3 && p.lines.length - from >= 2 ? from : undefined;
}

/** The rows that figures show: the baselines they stand on, each with a name beside it. */
function rowsByFigures(parts: Part[], cols: Columns[], room: (p: Part) => number): Rows | undefined {
  const figures = parts.filter((p) => figuresFrom(p) !== undefined);
  const lines: Array<{ y: number; h: number }> = [];
  for (const p of figures)
    for (const l of p.lines.slice(figuresFrom(p)))
      if (!lines.some((a) => level(a.y, l.y, Math.min(a.h, l.h)))) lines.push({ y: l.y, h: l.h });
  if (lines.length < 2) return undefined;
  lines.sort((a, b) => b.y - a.y);
  // Two baselines closer than a line of print are figures set at two heights of one row, not two rows.
  if (lines.some((a, i) => i > 0 && lines[i - 1]!.y - a.y < Math.min(a.h, lines[i - 1]!.h) * 0.9)) return undefined;
  // What stands above the first figures heads the columns.
  const top = lines[0]!;
  const heads = (l: Line) => l.y > top.y + top.h * 0.6;
  const under = (p: Part) => p.lines.filter((l) => !heads(l));
  // The periods over the figures stand above the first name.
  const periods = (p: Part) => lines.filter((a) => a.y > (under(p)[0]?.y ?? 0) + a.h * 0.6);
  const covers = (p: Part) =>
    periods(p).length <= 1 &&
    lines.every((a) => periods(p).includes(a) || p.lines.some((l) => level(l.y, a.y, Math.min(l.h, a.h))));
  const wrapped = (p: Part) => under(p).filter((l, i, all) => i > 0 && wraps(all[i - 1]!, l, room(p))).length;
  const named = parts.filter((p) => !figures.includes(p) && covers(p)).sort((a, b) => a.lines.length - b.lines.length);
  const label = named.find((p) => !wrapped(p)) ?? named[0];
  const head = [...figures, ...(label ? [label] : [])]
    .flatMap((p) => p.lines.filter(heads))
    .sort((a, b) => a.y - b.y)[0];
  let at: number[];
  let names = Number.NEGATIVE_INFINITY;
  if (label) {
    // A name of two lines beside a figure of two (a value over its share): one row.
    if (lines.length === 2 && wrapped(label) && figures.length < 3) return undefined;
    names = startOf(label, cols);
    // A name with no figure beside it heads the rows under it, unless it is the rest of the name above.
    const own = under(label).filter(
      (l, i, all) =>
        i === 0 || lines.some((a) => level(l.y, a.y, Math.min(l.h, a.h))) || !wraps(all[i - 1]!, l, room(label)),
    );
    at = [...periods(label).map((a) => a.y), ...own.map((l) => l.y)];
  } else {
    // No names beside them: rows all the same where the first column is figures too, and they stand level right across.
    const first = parts.filter((p) => p.lines.length).sort((a, b) => startOf(a, cols) - startOf(b, cols))[0];
    if (!first || !figures.includes(first) || !covers(first)) return undefined;
    if (figures.filter(covers).length < Math.min(3, parts.length)) return undefined;
    at = lines.map((l) => l.y);
  }
  if (head) at.unshift(head.y);
  if (at.length < 2) return undefined;
  const on = (l: Line) => (head && heads(l) ? 0 : at.findIndex((y) => level(y, l.y, l.h)));
  const place = (p: Part): number[] | undefined => {
    if (p.lines.length === 1 && !p.figures) {
      if (head && heads(p.lines[0]!)) return [0];
      return placeOne(p.lines[0]!, at, startOf(p, cols) > names);
    }
    const rows = p.lines.map(on);
    if (p !== label && !figures.includes(p)) {
      // Lines that keep a spacing of their own, or stand in the middle of the rows, are one text beside them all.
      if (rows.filter((k) => k < 0).length * 3 > rows.length) return undefined;
      const [first, last] = [rows[0]!, rows[rows.length - 1]!];
      if (first > 0 && first === at.length - 1 - last) return undefined;
    }
    // The rest of a name that wrapped belongs to the row it began in.
    let last = 0;
    return rows.map((k) => {
      if (k >= 0) last = k;
      return last;
    });
  };
  const fits = parts.every((p) => p === label || p.lines.length < 2 || p.lines.every((l) => on(l) >= 0));
  return { at, place, fits };
}

/** What stands in one row of a list: a line, or lines set close together. */
interface Item {
  from: number;
  to: number;
  /** The first of its lines, the last, and the middle between them. */
  top: number;
  foot: number;
  y: number;
  h: number;
}

/** Lines set this many times as far apart as the closest of their text begin something new. */
const APART = 1.25;
/** Lines this many letters apart are rows of their own beside a list: the lines of a text stand closer. */
const OPEN = 1.8;
/** So many rows side by side are rows and not texts of as many lines. */
const LISTED = 3;

const pitches = (lines: Line[]): number[] =>
  lines.slice(1).map((l, i) => (lines[i]!.y - l.y) / Math.max(l.h, lines[i]!.h));

/** Whether a line begins something new by the space over it, beside a text whose lines stand `close` together. */
function setApart(lines: Line[], open: boolean, close = Number.POSITIVE_INFINITY): boolean[] {
  const gaps = pitches(lines);
  const far = Math.min(close, ...gaps) * APART;
  return [true, ...gaps.map((g) => g >= far || (open && g >= OPEN))];
}

/** Whether the lines of a part are a list's, most of them ended before the room did, and not those of a text. */
function isList(p: Part, room: number): boolean {
  const { lines } = p;
  if (lines.length < LISTED) return false;
  const ended = lines.filter((l, i) => i > 0 && !wraps(lines[i - 1]!, l, room)).length;
  return ended * 2 >= lines.length - 1 || (lines.length > LISTED && lines.every((l) => !/\s/.test(textOf(l.runs))));
}

/**
 * The rows a list may show by itself: a line each where none goes on with the one above, or as many lines as stand
 * close together where the rows are set further apart. None for a text, whose lines all go on with one another.
 */
function itemsOf(p: Part, room: number, open: boolean): Item[][] {
  const { lines } = p;
  if (lines.some((l) => opensItem(textOf(l.runs)))) return [];
  const itemised = (begins: boolean[]): Item[] => {
    const items: Item[] = [];
    for (const [i, l] of lines.entries()) {
      if (begins[i]) items.push({ from: i, to: i, top: l.y, foot: l.y, y: l.y, h: l.h });
      else {
        const item = items[items.length - 1]!;
        item.to = i;
        item.foot = l.y;
        item.y = (item.top + l.y) / 2;
      }
    }
    return items;
  };
  const out: Item[][] = [];
  const apart = setApart(lines, open);
  if (lines.every((l, i) => apart[i] || !wraps(lines[i - 1]!, l, room))) out.push(itemised(lines.map(() => true)));
  // The widest step from one spacing to the next parts the space within the rows from the space between them.
  const gaps = pitches(lines);
  const steps = [...gaps].sort((x, y) => x - y);
  const ratio = (i: number) => steps[i]! / steps[i - 1]!;
  const step = steps.reduce((best, _, i) => (i > 1 && ratio(i) > ratio(best) ? i : best), 1);
  if (steps.length > 1 && ratio(step) >= APART) out.push(itemised([true, ...gaps.map((g) => g >= steps[step]!)]));
  return out;
}

/** The lines of a part gathered round the rows of a list, each group level with its row or centred on it; undefined where they do not fit. */
function gathered(lines: Line[], items: Item[]): number[] | undefined {
  const near = (y: number, at: number, h: number) => Math.abs(y - at) <= Math.max(1.5, h * 0.3);
  const centred: number[] = [];
  for (const [k, a] of items.entries()) {
    const from = centred.length;
    let to = from;
    while (to < lines.length && !near((lines[from]!.y + lines[to]!.y) / 2, a.y, a.h)) to++;
    if (to >= lines.length) break;
    while (centred.length <= to) centred.push(k);
  }
  if (centred.length === lines.length && centred[centred.length - 1] === items.length - 1) return centred;
  // A row may have nothing in this column: each line belongs to the row it stands in, halfway to the next.
  const inside = lines.map((l) => items.findIndex((a, k) => !items[k + 1] || l.y > (a.foot + items[k + 1]!.top) / 2));
  const fit = items.every((a, k) => {
    const own = lines.filter((_, i) => inside[i] === k);
    return !own.length || near((own[0]!.y + own[own.length - 1]!.y) / 2, a.y, a.h) || near(own[0]!.y, a.top, a.h);
  });
  // All of them in one row are a name in the middle of the rows, and theirs all.
  if (fit && new Set(inside).size > 1) return inside;
  // Set from the top: each row begins on the first line of its own and goes on to the next one's.
  const at = lines.map((l) => items.findIndex((a) => near(l.y, a.top, a.h)));
  if (at[0] !== 0 || !items.every((_, k) => at.includes(k))) return undefined;
  let k = 0;
  return at.map((row) => {
    if (row >= 0) k = row;
    return k;
  });
}

/** Whether a name of a few lines stands in the middle of the rows, the name of them all. */
function inTheMiddle(lines: Line[], items: Item[]): boolean {
  const [first, last] = [lines[0]!, lines[lines.length - 1]!];
  const middle = (items[0]!.top + items[items.length - 1]!.foot) / 2;
  return lines.length < items.length && Math.abs((first.y + last.y) / 2 - middle) <= first.h * 0.5;
}

/**
 * The rows that lists of words show, set side by side in one row of the rulings: "1 / 2 / 3" beside "지원 요청 / 의료 지원 /
 * 이 방향으로 진행". One list gives the rows; every other must stand in as many groups, each level with its row or centred
 * on it, and none cut in the middle of a line that wrapped.
 */
function rowsByLists(parts: Part[], cols: Columns[], room: (p: Part) => number): Rows | undefined {
  const lists = parts.filter((p) => p.lines.length > 1).sort((a, b) => b.lines.length - a.lines.length);
  const open = lists.some((p) => isList(p, room(p)));
  const longest = lists[0]?.lines.length ?? 0;
  const shown = lists.flatMap((anchor) => itemsOf(anchor, room(anchor), open).map((items) => ({ anchor, items })));
  const byRows = [...shown.filter((s) => s.items.length >= LISTED), ...shown.filter((s) => s.items.length === 2)];
  for (const { anchor, items } of byRows) {
    // Two rows are a heading and what stands under it: only where the whole row of the rulings is parted so.
    const parted = items.length < LISTED;
    if (parted && (lists.length < LISTED || !setApart(anchor.lines, false)[items[1]!.from])) continue;
    const close = Math.min(...pitches(anchor.lines));
    const groups = new Map<Part, number[]>();
    for (const p of lists) {
      const rows =
        p === anchor ? items.flatMap((a, k) => Array<number>(a.to - a.from + 1).fill(k)) : gathered(p.lines, items);
      const apart = setApart(p.lines, open && !parted, close);
      const cut = (i: number) => i > 0 && rows![i] !== rows![i - 1];
      if (rows && p.lines.every((l, i) => !cut(i) || apart[i] || (!parted && !wraps(p.lines[i - 1]!, l, room(p)))))
        groups.set(p, rows);
    }
    // As many items in the cell beside a name cut over as many lines ("업그 / 레이드 / 사항") are not its rows.
    const coded = anchor.lines.every((l) => isFigure(textOf(l.runs)) || /^[A-Z\d]{1,5}$/.test(textOf(l.runs)));
    // Every list fits (of four or more, all but one: a chart, a note beside them; of figures, all but the name in the
    // middle of the rows), and one beside the anchor fills every row; lists of as many lines must be lists, not texts.
    const left = lists.filter((p) => !groups.has(p));
    const spare = !parted && (lists.length >= 4 || (coded && left.every((p) => inTheMiddle(p.lines, items))));
    if (groups.size < 2 || left.length > (spare ? 1 : 0)) continue;
    const full = lists.filter(
      (p) =>
        p !== anchor &&
        new Set(groups.get(p)).size >= items.length - (items.length > 4 ? 1 : 0) &&
        (coded || p.lines.length > items.length || !p.lines.every((l) => opensItem(textOf(l.runs)))),
    );
    // Marks here and there under their heads: no column fills the rows, all of them together do.
    const marks =
      lists.length > LISTED &&
      groups.size === lists.length &&
      new Set(lists.flatMap((p) => (p === anchor ? [] : groups.get(p)!))).size === items.length;
    if ((!full.length && !marks) || (parted && full.length < lists.length - 1)) continue;
    if (
      longest === items.length &&
      !marks &&
      !full.some((p) => itemsOf(p, room(p), open).some((x) => x.length === items.length))
    )
      continue;
    const names = startOf(anchor, cols);
    const at = items.map((a) => a.y);
    return {
      at: items.map((a) => a.foot),
      fits: groups.size === lists.length,
      place: (p) =>
        groups.get(p) ?? (p.lines.length === 1 ? placeOne(p.lines[0]!, at, startOf(p, cols) > names) : undefined),
    };
  }
  return undefined;
}

/** The table with its crowded cells cut into the rows and columns their figures stand in; the same one where none is. */
export function withoutCrowding(table: PdfTable): PdfTable {
  if (!table.rows.some((row) => row.length)) return table;
  // The columns of the rulings, by the edges of the cells.
  const edges = [...new Set(table.rows.flat().flatMap((c) => [c.left, c.right]))].sort((a, b) => a - b);
  const colOf = (x: number) => edges.indexOf(x);
  const held: Held[][] = table.rows.map((row) =>
    row.map((cell) => ({ cell, col: colOf(cell.left), lines: linesOf(cell.runs) })),
  );
  const isOne = (h: Held) => h.cell.right === edges[h.col + 1];
  const cols = edges.slice(0, -1).map((left, c) => {
    const own = held.flat().filter((h) => h.col === c && isOne(h));
    return columnsOf(
      own.flatMap((h) => h.lines),
      left,
      edges[c + 1]!,
    );
  });
  /** The columns under a cell: its own, or, for one that spans several of the rulings', all of them. */
  const columnsUnderCell = (h: Held): Columns => {
    if (isOne(h)) return cols[h.col]!;
    const to = colOf(h.cell.right);
    const walls = cols.slice(h.col, to).flatMap((c, k) => (k > 0 ? [edges[h.col + k]!, ...c.walls] : c.walls));
    return { walls, named: true };
  };
  const parts = held.map((row) => row.flatMap((h) => partsOf(h, columnsUnderCell(h), !isOne(h))));
  // The room a line of a column had before it wrapped: its width less what its longest line stays clear of the
  // rulings, which for text is no more than a letter on either side.
  const clear = new Map<string, number>();
  const keyOf = (p: Part) => `${p.held.col}:${p.from}:${p.span}:${p.held.cell.colSpan}`;
  const sidesOf = (p: Part) => {
    const { walls } = columnsUnderCell(p.held);
    return [walls[p.from - 1] ?? p.held.cell.left, walls[p.from + p.span - 1] ?? p.held.cell.right] as const;
  };
  for (const p of parts.flat()) {
    const [left, right] = sidesOf(p);
    for (const l of p.lines) {
      const pad = Math.max(0, Math.min(l.runs[0]!.x - left, right - endOf(l.runs), l.h));
      clear.set(keyOf(p), Math.min(clear.get(keyOf(p)) ?? Number.POSITIVE_INFINITY, pad));
    }
  }
  const room = (p: Part) => {
    const [left, right] = sidesOf(p);
    return right - left - 2 * (clear.get(keyOf(p)) ?? 0);
  };

  // A cell that stands beside several rows of the rulings gives each the lines that are level with it.
  const share = (p: Part, r: number): Part => {
    if (p.held.cell.rowSpan === 1) return p;
    const band = held[r]!.find((h) => h.cell.rowSpan === 1)?.cell;
    if (band?.top === undefined || band.bottom === undefined) return { ...p, lines: [] };
    const lines = p.lines.filter((l) => l.y + l.h * 0.35 <= band.top! && l.y + l.h * 0.35 > band.bottom!);
    return { ...p, lines, figures: figuresOnly(lines) };
  };
  const over = (r: number) =>
    parts.flatMap((row, i) => (i < r ? row.filter((p) => i + p.held.cell.rowSpan > r) : i === r ? row : []));
  const shares = parts.map((_, r) => over(r).map((p) => ({ p, own: share(p, r) })));
  const cuts = shares.map((row) => {
    // A line or two in the middle of several rows of the rulings says nothing of where theirs stand.
    const own = row
      .filter(({ p }) => p.held.cell.rowSpan === 1 || p.lines.length > p.held.cell.rowSpan)
      .map((x) => x.own)
      .filter((p) => p.lines.length);
    const figures = rowsByFigures(own, cols, room);
    if (figures?.fits) return figures;
    const lists = rowsByLists(own, cols, room);
    if (!figures || !lists || lists.fits) return lists ?? figures;
    // Neither holds every line: the one that leaves fewer beside the rows.
    const beside = (rows: Rows) =>
      own.reduce((n, p) => n + (p.lines.length > 1 && !rows.place(p) ? p.lines.length : 0), 0);
    return beside(lists) < beside(figures) ? lists : figures;
  });
  if (cols.every((c) => !c.walls.length) && cuts.every((c) => !c)) return table;

  const rowsIn = (r: number) => cuts[r]?.at.length ?? 1;
  const rows: PdfTable['rows'] = table.rows.flatMap((_, r) => Array.from({ length: rowsIn(r) }, () => []));
  const startRow = table.rows.map((_, r) => Array.from({ length: r }, (_, i) => rowsIn(i)).reduce((n, k) => n + k, 0));
  parts.forEach((row, r) => {
    for (const p of row) {
      const { cell } = p.held;
      const w = columnsUnderCell(p.held).walls;
      const left = p.from === 0 ? cell.left : w[p.from - 1]!;
      const right = p.from + p.span > w.length ? cell.right : w[p.from + p.span - 1]!;
      const colSpan = p.span;
      const span = Array.from({ length: cell.rowSpan }, (_, k) => rowsIn(r + k));
      const total = span.reduce((n, k) => n + k, 0);
      // A picture of the cell stands in its first part.
      const { pictures, ...bare } = cell;
      const base = { ...bare, left, right, colSpan };
      const whole = {
        ...base,
        ...(pictures && p.from === 0 ? { pictures } : {}),
        rowSpan: total,
        runs: p.lines.flatMap((l) => l.runs),
      };
      const placed = total > 1 ? placesOf(p, r, cell.rowSpan) : undefined;
      // A row reaches from under the line before it to under its own.
      const at = cell.rowSpan === 1 ? (cuts[r]?.at ?? []) : [];
      const bounds = at.map((y, k) => ({
        top: k === 0 ? cell.top : at[k - 1]! - 2,
        bottom: k === at.length - 1 ? cell.bottom : y - 2,
      }));
      if (!placed) {
        rows[startRow[r]!]!.push(whole);
        continue;
      }
      for (let k = 0; k < total; k++)
        rows[startRow[r]! + k]!.push({
          ...base,
          ...(k === 0 && whole.pictures ? { pictures: whole.pictures } : {}),
          rowSpan: 1,
          ...bounds[k],
          runs: p.lines.flatMap((l, i) => (placed[i] === k ? l.runs : [])),
        });
    }
  });
  for (const row of rows) row.sort((a, b) => a.left - b.left);
  return { ...table, rows };

  /** The row of each line of a part, counted from the first the part stands in; undefined where it stands beside them all. */
  function placesOf(p: Part, r: number, spanned: number): number[] | undefined {
    if (spanned === 1) return cuts[r]?.place(p);
    // Beside rows that are one line each, two lines are a name that wrapped ("Market / cap").
    if (p.lines.length < 2 || !Array.from({ length: spanned }, (_, k) => cuts[r + k]).some(Boolean)) return undefined;
    // Two or three words beside many rows are the name of them all.
    const total = Array.from({ length: spanned }, (_, k) => rowsIn(r + k)).reduce((n, k) => n + k, 0);
    if (figuresFrom(p) === undefined) {
      if (p.lines.length < total * 0.75) return undefined;
      if (p.lines.some((l, i) => i > 0 && wraps(p.lines[i - 1]!, l, room(p)))) return undefined;
    }
    const places = new Map<Line, number>();
    let before = 0;
    for (let k = 0; k < spanned; k++) {
      const own = shares[r + k]!.find((x) => x.p === p)!.own;
      const cut = cuts[r + k];
      const at = cut?.place(own) ?? (own.lines.length === 1 || !cut ? own.lines.map(() => 0) : undefined);
      if (!at) return undefined;
      for (const [i, l] of own.lines.entries()) places.set(l, before + at[i]!);
      before += rowsIn(r + k);
    }
    const placed = p.lines.map((l) => places.get(l));
    return placed.every((k) => k !== undefined) ? (placed as number[]) : undefined;
  }
}
