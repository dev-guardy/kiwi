/**
 * Tables in a PDF, recovered from their ruling lines.
 *
 * A PDF has no table objects: a table is text placed at coordinates plus lines
 * drawn between the cells. Read as plain text, the cells of one row arrive on
 * different lines and nothing says which belong together, so a writer handed
 * that text has to guess the pairing, and guesses wrong. The rulings are the
 * only record of the structure, so the grid is rebuilt from them: where lines
 * cross gives the cells, where a line is missing between two cells they are one
 * merged cell.
 *
 * A table drawn without rulings is read from where its figures stand (pdf-aligned.ts).
 */
import { cellPicture } from './cell-pictures.ts';
import { least, most } from './extent.ts';
import { isPlotted } from './pdf-runs.ts';
import type { TableCell } from './table.ts';

/** A text run with its position in PDF page space (origin bottom-left, y up). */
export interface TextRun {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** The face it is printed in, by its name (pdf-outline.ts). */
  font?: string;
  /** A large mark set beside the text of its line (pdf-rows.ts). */
  hung?: boolean;
}

interface HLine {
  y: number;
  x1: number;
  x2: number;
}
interface VLine {
  x: number;
  y1: number;
  y2: number;
}

export interface Rulings {
  h: HLine[];
  v: VLine[];
}

export interface PdfTable {
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** Rows of cells, each with the text runs that fall inside it. */
  rows: PdfCell[][];
  /** No line is drawn round its cells: how wide one is is a guess. */
  unruled?: true;
}

export interface PdfCell {
  rowSpan: number;
  colSpan: number;
  left: number;
  right: number;
  /** How far the cell runs up and down the page, where that is known. */
  top?: number;
  bottom?: number;
  runs: TextRun[];
  /** The hashes of the pictures standing in the cell, cut out each by itself (pdf.ts). */
  pictures?: string[];
}

export type Matrix = [number, number, number, number, number, number];

const STRAIGHT = 0.8; // how far from axis-aligned a ruling may be, in points
const SNAP = 2; // lines closer than this are the same ruling
const MIN_LENGTH = 4;
const MIN_CELL = 4; // grid lines closer than this are a double rule, not a column

/** `m` applied first, then `ctm`. */
function mul(ctm: Matrix, m: Matrix): Matrix {
  return [
    m[0] * ctm[0] + m[1] * ctm[2],
    m[0] * ctm[1] + m[1] * ctm[3],
    m[2] * ctm[0] + m[3] * ctm[2],
    m[2] * ctm[1] + m[3] * ctm[3],
    m[4] * ctm[0] + m[5] * ctm[2] + ctm[4],
    m[4] * ctm[1] + m[5] * ctm[3] + ctm[5],
  ];
}
const at = (m: Matrix, x: number, y: number): [number, number] => [
  m[0] * x + m[2] * y + m[4],
  m[1] * x + m[3] * y + m[5],
];

interface OpList {
  fnArray: ArrayLike<number>;
  argsArray: ArrayLike<unknown>;
}

/**
 * Straight horizontal and vertical lines painted on a page.
 *
 * Producers draw rulings two ways: as stroked paths, and as filled rectangles a
 * fraction of a point thick. Both are collected. Paths that only set a clipping
 * region paint nothing and are skipped, as are filled areas (cell shading).
 */
/** `start`: where the page's own space is drawn from, for a page turned on its side (parse/pdf.ts, `upright`). */
export function collectRulings(ops: OpList, OPS: Record<string, number>, start: Matrix = [1, 0, 0, 1, 0, 0]): Rulings {
  const strokes = new Set([
    OPS.stroke,
    OPS.closeStroke,
    OPS.fillStroke,
    OPS.eoFillStroke,
    OPS.closeFillStroke,
    OPS.closeEOFillStroke,
  ]);
  const fills = new Set([OPS.fill, OPS.eoFill]);
  const out: Rulings = { h: [], v: [] };
  let ctm: Matrix = start;
  const stack: Matrix[] = [];

  const line = (x1: number, y1: number, x2: number, y2: number) => {
    if (Math.abs(y1 - y2) <= STRAIGHT && Math.abs(x1 - x2) >= MIN_LENGTH)
      out.h.push({ y: (y1 + y2) / 2, x1: Math.min(x1, x2), x2: Math.max(x1, x2) });
    else if (Math.abs(x1 - x2) <= STRAIGHT && Math.abs(y1 - y2) >= MIN_LENGTH)
      out.v.push({ x: (x1 + x2) / 2, y1: Math.min(y1, y2), y2: Math.max(y1, y2) });
  };

  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    const args = ops.argsArray[i] as unknown[] | null;
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() ?? ctm;
    else if (fn === OPS.transform && args) ctm = mul(ctm, Array.from(args as number[]).slice(0, 6) as Matrix);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm);
      const m = args?.[0] as ArrayLike<number> | null | undefined;
      if (m && m.length >= 6) ctm = mul(ctm, Array.from(m).slice(0, 6) as Matrix);
    } else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() ?? ctm;
    else if (fn === OPS.constructPath && args) {
      const paint = args[0] as number;
      const stroked = strokes.has(paint);
      if (!stroked && !fills.has(paint)) continue;
      for (const data of (args[1] as Array<ArrayLike<number> | null> | undefined) ?? []) {
        if (!data) continue;
        // Subpaths as point lists. Curves are followed only to keep the pen position right.
        const subpaths: Array<{ pts: Array<[number, number]>; closed: boolean; curved: boolean }> = [];
        let cur: (typeof subpaths)[number] | undefined;
        for (let k = 0; k < data.length; ) {
          const op = data[k++];
          if (op === 0) {
            cur = { pts: [at(ctm, data[k]!, data[k + 1]!)], closed: false, curved: false };
            subpaths.push(cur);
            k += 2;
          } else if (op === 1) {
            cur?.pts.push(at(ctm, data[k]!, data[k + 1]!));
            k += 2;
          } else if (op === 2) {
            if (cur) {
              cur.curved = true;
              cur.pts.push(at(ctm, data[k + 4]!, data[k + 5]!));
            }
            k += 6;
          } else if (op === 3) {
            if (cur) {
              cur.curved = true;
              cur.pts.push(at(ctm, data[k + 2]!, data[k + 3]!));
            }
            k += 4;
          } else if (op === 4) {
            if (cur) cur.closed = true;
          } else break; // unknown operator: the rest of this path cannot be read
        }
        for (const sp of subpaths) {
          if (sp.curved || sp.pts.length < 2) continue;
          if (stroked) {
            for (let k = 1; k < sp.pts.length; k++)
              line(sp.pts[k - 1]![0], sp.pts[k - 1]![1], sp.pts[k]![0], sp.pts[k]![1]);
            if (sp.closed)
              line(sp.pts[sp.pts.length - 1]![0], sp.pts[sp.pts.length - 1]![1], sp.pts[0]![0], sp.pts[0]![1]);
          } else {
            // A filled sliver is a ruling drawn as a rectangle.
            const [x1, x2] = [least(sp.pts, (p) => p[0]), most(sp.pts, (p) => p[0])];
            const [y1, y2] = [least(sp.pts, (p) => p[1]), most(sp.pts, (p) => p[1])];
            if (y2 - y1 <= SNAP && x2 - x1 >= MIN_LENGTH) out.h.push({ y: (y1 + y2) / 2, x1, x2 });
            else if (x2 - x1 <= SNAP && y2 - y1 >= MIN_LENGTH) out.v.push({ x: (x1 + x2) / 2, y1, y2 });
          }
        }
      }
    }
  }
  return out;
}

/** Joins pieces of the same ruling: same level, touching or overlapping. */
function mergeLines<T>(
  lines: T[],
  level: (l: T) => number,
  from: (l: T) => number,
  to: (l: T) => number,
  make: (level: number, from: number, to: number) => T,
): T[] {
  const sorted = [...lines].sort((a, b) => level(a) - level(b));
  const groups: T[][] = [];
  for (const l of sorted) {
    const g = groups[groups.length - 1];
    if (g && level(l) - level(g[g.length - 1]!) <= SNAP) g.push(l);
    else groups.push([l]);
  }
  const out: T[] = [];
  for (const g of groups) {
    const lv = g.reduce((s, l) => s + level(l), 0) / g.length;
    const spans = g.map((l) => [from(l), to(l)] as [number, number]).sort((a, b) => a[0] - b[0]);
    let cur = spans[0]!;
    for (const s of spans.slice(1)) {
      if (s[0] <= cur[1] + SNAP) cur = [cur[0], Math.max(cur[1], s[1])];
      else {
        out.push(make(lv, cur[0], cur[1]));
        cur = s;
      }
    }
    out.push(make(lv, cur[0], cur[1]));
  }
  return out;
}

/** Distinct levels, with levels closer than a cell's minimum size folded together. */
function levels(values: number[]): number[] {
  const out: number[] = [];
  for (const v of [...values].sort((a, b) => a - b)) {
    if (out.length === 0 || v - out[out.length - 1]! >= MIN_CELL) out.push(v);
  }
  return out;
}

/** Share of [a, b] covered by the given spans. */
function coverage(spans: Array<[number, number]>, a: number, b: number): number {
  if (b - a <= 0) return 0;
  let covered = 0;
  let reach = a;
  for (const [s, e] of [...spans].sort((x, y) => x[0] - y[0])) {
    const from = Math.max(s, reach);
    const to = Math.min(e, b);
    if (to > from) {
      covered += to - from;
      reach = to;
    }
  }
  return covered / (b - a);
}

/**
 * The tables on one page. `runs` are the page's text runs; each is given to the
 * cell that contains it, and `taken` receives the runs that ended up in a table.
 */
export function findTables(
  rulings: Rulings,
  runs: TextRun[],
  taken: Set<TextRun>,
  page?: { width: number; height: number },
  charts?: Array<{ x1: number; y1: number; x2: number; y2: number }>,
): PdfTable[] {
  const h = mergeLines(
    rulings.h,
    (l) => l.y,
    (l) => l.x1,
    (l) => l.x2,
    (y, x1, x2): HLine => ({ y, x1, x2 }),
  );
  const v = mergeLines(
    rulings.v,
    (l) => l.x,
    (l) => l.y1,
    (l) => l.y2,
    (x, y1, y2): VLine => ({ x, y1, y2 }),
  );
  if (h.length < 2 || v.length < 1) return [];

  // Lines that cross belong to the same table.
  const parent = Array.from({ length: h.length + v.length }, (_, i) => i);
  const find = (i: number): number => {
    if (parent[i] === i) return i;
    const found = find(parent[i]!);
    parent[i] = found;
    return found;
  };
  h.forEach((hl, i) => {
    v.forEach((vl, j) => {
      if (vl.x >= hl.x1 - SNAP && vl.x <= hl.x2 + SNAP && hl.y >= vl.y1 - SNAP && hl.y <= vl.y2 + SNAP)
        parent[find(i)] = find(h.length + j);
    });
  });
  const groups = new Map<number, { h: HLine[]; v: VLine[] }>();
  h.forEach((l, i) => {
    const g = groups.get(find(i)) ?? { h: [], v: [] };
    g.h.push(l);
    groups.set(find(i), g);
  });
  v.forEach((l, j) => {
    const g = groups.get(find(h.length + j)) ?? { h: [], v: [] };
    g.v.push(l);
    groups.set(find(h.length + j), g);
  });

  const tables: PdfTable[] = [];
  /** The runs each table took, as they were on the page. */
  const original = new Map<PdfTable, TextRun[]>();
  for (const g of groups.values()) {
    if (g.h.length < 2 || g.v.length < 1) continue;
    // Many tables are drawn without their left and right borders: the ends of the
    // horizontal rulings close the outer columns. The same holds top and bottom.
    const xs = levels([...g.v.map((l) => l.x), least(g.h, (l) => l.x1), most(g.h, (l) => l.x2)]);
    const ys = levels([...g.h.map((l) => l.y), least(g.v, (l) => l.y1), most(g.v, (l) => l.y2)]).reverse(); // top first
    const nx = xs.length - 1;
    const ny = ys.length - 1;
    // One column is a frame around text, not a table.
    if (nx < 2 || ny < 1) continue;

    const vAt = (x: number) =>
      g.v.filter((l) => Math.abs(l.x - x) <= SNAP + 1).map((l) => [l.y1, l.y2] as [number, number]);
    const hAt = (y: number) =>
      g.h.filter((l) => Math.abs(l.y - y) <= SNAP + 1).map((l) => [l.x1, l.x2] as [number, number]);
    // wallRight[r][c]: a ruling separates cell (r, c) from (r, c + 1). wallBelow likewise.
    const cell = Array.from({ length: nx * ny }, (_, i) => i);
    const root = (i: number): number => {
      if (cell[i] === i) return i;
      const found = root(cell[i]!);
      cell[i] = found;
      return found;
    };
    for (let r = 0; r < ny; r++) {
      for (let c = 0; c < nx; c++) {
        if (c + 1 < nx && coverage(vAt(xs[c + 1]!), ys[r + 1]!, ys[r]!) < 0.5)
          cell[root(r * nx + c)] = root(r * nx + c + 1);
        if (r + 1 < ny && coverage(hAt(ys[r + 1]!), xs[c]!, xs[c + 1]!) < 0.5)
          cell[root(r * nx + c)] = root((r + 1) * nx + c);
      }
    }
    // Each merged region as a rectangle on the grid.
    const boxes = new Map<number, { r0: number; r1: number; c0: number; c1: number; runs: TextRun[] }>();
    for (let r = 0; r < ny; r++) {
      for (let c = 0; c < nx; c++) {
        const id = root(r * nx + c);
        const b = boxes.get(id);
        if (b) {
          b.r0 = Math.min(b.r0, r);
          b.r1 = Math.max(b.r1, r);
          b.c0 = Math.min(b.c0, c);
          b.c1 = Math.max(b.c1, c);
        } else {
          boxes.set(id, { r0: r, r1: r, c0: c, c1: c, runs: [] });
        }
      }
    }
    // A diagram (boxes joined by connector lines) also crosses lines, but its
    // "cells" are not rectangles: a region that does not fill its own bounding
    // box wraps around others. Such a drawing is left as ordinary text.
    const size = new Map<number, number>();
    for (let i = 0; i < nx * ny; i++) size.set(root(i), (size.get(root(i)) ?? 0) + 1);
    let regular = 0;
    for (const [id, b] of boxes) if ((b.r1 - b.r0 + 1) * (b.c1 - b.c0 + 1) === size.get(id)) regular += size.get(id)!;
    if (regular / (nx * ny) < 0.85) continue;

    const [left, right, top, bottom] = [xs[0]!, xs[nx]!, ys[0]!, ys[ny]!];
    const inside: TextRun[] = [];
    for (const run of runs) {
      if (taken.has(run) || !run.str.trim()) continue;
      const cx = run.x + run.w / 2;
      const cy = run.y + run.h * 0.35;
      if (cx < left - 1 || cx > right + 1 || cy > top + 1 || cy < bottom - 1) continue;
      let r = 0;
      while (r + 1 < ny && cy <= ys[r + 1]!) r++;
      // The walls of this row the run is printed across: the text of two cells written as one run ("2026-Q1 2,003").
      const walls: number[] = [];
      // Only a ruling drawn at the height of the run: a cell's wall that stops short of it is not one the run crosses.
      const drawnAt = (x: number) => vAt(x).some(([y1, y2]) => y1 - SNAP <= cy && cy <= y2 + SNAP);
      for (let c = 0; c + 1 < nx; c++) {
        const x = xs[c + 1]!;
        if (x > run.x + 1 && x < run.x + run.w - 1 && root(r * nx + c) !== root(r * nx + c + 1) && drawnAt(x))
          walls.push(x);
      }
      for (const piece of walls.length ? cutAtWalls(run, walls) : [run]) {
        const px = piece.x + piece.w / 2;
        let c = 0;
        while (c + 1 < nx && px >= xs[c + 1]!) c++;
        boxes.get(root(r * nx + c))!.runs.push(piece);
      }
      inside.push(run);
    }
    // Rulings with no text between them are decoration (a signature box, a divider).
    if (inside.length === 0) continue;
    // A chart or a drawing is not a table: its lines are left to the picture they belong to (pdf-figures.ts).
    const drawn = notATable(g, { left, right, top, bottom, nx, ny }, inside, page);
    if (drawn) {
      // A chart's grid, or a plot's line, is where a picture is: the page's pictures are cut from there (pdf.ts).
      if ((drawn === 'axis' || drawn === 'drawing') && charts)
        charts.push({ x1: left, y1: bottom, x2: right, y2: top });
      continue;
    }
    // A chart in a cell of its own (two charts side by side in one frame, a price chart beside the table of its
    // ratings): the cell is a picture, and where nothing else is written in the frame, that is all there is.
    const cells = [...boxes.values()].filter((b) => b.runs.length);
    const plotted = charts
      ? cells.filter((b) =>
          isPlotted(
            b.runs,
            cells.filter((o) => o !== b).map((o) => o.runs),
          ),
        )
      : [];
    const cut = new Set(plotted.flatMap((b) => b.runs));
    for (const b of plotted) {
      charts!.push({ x1: xs[b.c0]!, y1: ys[b.r1 + 1]!, x2: xs[b.c1 + 1]!, y2: ys[b.r0]! });
      b.runs = [];
    }
    if (plotted.length && ![...boxes.values()].some((b) => b.runs.length)) continue;
    for (const run of inside) if (!cut.has(run)) taken.add(run);

    const rows: PdfTable['rows'] = Array.from({ length: ny }, () => []);
    for (const b of [...boxes.values()].sort((a, z) => a.r0 - z.r0 || a.c0 - z.c0)) {
      rows[b.r0]!.push({
        rowSpan: b.r1 - b.r0 + 1,
        colSpan: b.c1 - b.c0 + 1,
        left: xs[b.c0]!,
        right: xs[b.c1 + 1]!,
        top: ys[b.r0]!,
        bottom: ys[b.r1 + 1]!,
        runs: b.runs,
      });
    }
    tables.push({ left, right, top, bottom, rows });
    original.set(tables[tables.length - 1]!, inside);
  }
  // Many small boxes with a word or two each are a diagram (blocks joined by arrows), not tables: their
  // words go back to the text, and the area they cover is a picture.
  const filled = (t: PdfTable) => t.rows.flat().filter((c) => c.runs.some((r) => r.str.trim())).length;
  const boxes = tables.filter((t) => filled(t) <= 2 && (original.get(t)?.length ?? 0) <= 6);
  if (boxes.length >= 4) {
    for (const t of boxes) for (const run of original.get(t) ?? []) taken.delete(run);
    charts?.push({
      x1: Math.min(...boxes.map((t) => t.left)),
      y1: Math.min(...boxes.map((t) => t.bottom)),
      x2: Math.max(...boxes.map((t) => t.right)),
      y2: Math.max(...boxes.map((t) => t.top)),
    });
    return tables.filter((t) => !boxes.includes(t)).sort((a, b) => b.top - a.top);
  }
  return tables.sort((a, b) => b.top - a.top);
}

/**
 * Why lines that cross like a table's are a chart or a drawing, or undefined when they are a table:
 *   outside  lines reach far beyond the page: the path of a plot, not a ruling;
 *   drawing  many more lines than the grid has: the segments of a plotted line, the boxes of a diagram;
 *   open     fewer than two lines across most of the width: boxes and connectors, a timeline;
 *   axis     most of the text is numbers sitting on the lines rather than between them: tick labels
 *            on a chart's grid.
 * Each was measured on the 45 real PDFs; a table drawn with its borders cell by cell still has its
 * lines joined level by level (mergeLines), and passes.
 */
function notATable(
  g: { h: HLine[]; v: VLine[] },
  box: { left: number; right: number; top: number; bottom: number; nx: number; ny: number },
  inside: TextRun[],
  page?: { width: number; height: number },
): string | undefined {
  if (page) {
    const off = (v: number, size: number) => v < -20 || v > size + 20;
    if (
      g.h.some((l) => off(l.y, page.height) || off(l.x1, page.width) || off(l.x2, page.width)) ||
      g.v.some((l) => off(l.x, page.width) || off(l.y1, page.height) || off(l.y2, page.height))
    )
      return 'outside';
  }
  if (g.h.length + g.v.length > 4 * (box.nx + box.ny + 2)) return 'drawing';
  const width = box.right - box.left;
  if (g.h.filter((l) => l.x2 - l.x1 >= width * 0.6).length < 2) return 'open';
  const numbers = inside.filter((r) => /^[-+−(]?[\d][\d,.]*%?\)?$/.test(r.str.trim()));
  const onLine = numbers.filter((r) =>
    g.h.some((l) => Math.abs(l.y - (r.y + r.h * 0.35)) <= 2.5 && r.x >= l.x1 - 2 && r.x + r.w <= l.x2 + 2),
  );
  if (onLine.length >= 3 && onLine.length >= inside.length * 0.5) return 'axis';
  return undefined;
}

/** How wide a character is printed, roughly, in ems: CJK and full-width forms are square, the rest narrower. */
export const advance = (ch: string): number =>
  /\s/.test(ch)
    ? 0.3
    : /[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/.test(ch)
      ? 1
      : /[A-Z0-9%@#&MW]/.test(ch)
        ? 0.6
        : 0.5;

/**
 * A run printed across rulings between cells, cut at the spaces where the rulings fall: the
 * text of two cells written as one run ("2026-Q1 2,003"). Where the characters fall is
 * estimated from their kinds (CJK wide, Latin narrow), so a ruling is matched only to a
 * space within about a character of it; a run with any ruling that falls inside a word
 * (text that overflows its cell) is left whole.
 */
export function cutAtWalls(run: TextRun, walls: number[]): TextRun[] {
  const chars = [...run.str];
  const total = chars.reduce((n, ch) => n + advance(ch), 0);
  if (total <= 0) return [run];
  const scale = run.w / total;
  const at: number[] = [];
  let x = run.x;
  for (const ch of chars) {
    at.push(x);
    x += advance(ch) * scale;
  }
  at.push(x);
  // The gaps between words, as [first space, last space] character indices.
  const gaps: Array<[number, number]> = [];
  for (let i = 0; i < chars.length; i++) {
    if (!/\s/.test(chars[i]!)) continue;
    const g = gaps[gaps.length - 1];
    if (g && g[1] === i - 1) g[1] = i;
    else gaps.push([i, i]);
  }
  const tolerance = (run.w / chars.length) * 1.2;
  const cuts: Array<[number, number]> = [];
  for (const wall of walls) {
    const g = gaps.find(
      ([a, b]) => a > 0 && b < chars.length - 1 && at[a]! - tolerance <= wall && wall <= at[b + 1]! + tolerance,
    );
    if (!g) return [run];
    if (!cuts.includes(g)) cuts.push(g);
  }
  cuts.sort((a, b) => a[0] - b[0]);
  const pieces: TextRun[] = [];
  let from = 0;
  for (const [a, b] of [...cuts, [chars.length, chars.length] as [number, number]]) {
    const str = chars.slice(from, a).join('');
    if (str.trim()) pieces.push({ ...run, str, x: at[from]!, w: at[a]! - at[from]! });
    from = b + 1;
  }
  return pieces;
}

export type CellText = (runs: TextRun[], left: number, right: number) => string;

/** The table as rows of cells with their text, ready for `expandCells`. */
export function tableCells(table: PdfTable, text: CellText): TableCell[][] {
  return table.rows.map((row) =>
    row.map((c) => ({
      rowSpan: c.rowSpan,
      colSpan: c.colSpan,
      // A picture stands above the words of its cell, as a photograph above a caption.
      paras: [...(c.pictures ?? []).map(cellPicture), text(c.runs, c.left, c.right)].filter(Boolean),
    })),
  );
}
