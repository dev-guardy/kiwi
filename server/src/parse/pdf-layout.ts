/**
 * Tables a layout model found on a PDF page (parse/layout.ts), filled with the page's own text.
 *
 * The model says where a table is, how many rows and columns it has and where each cell is drawn. The text is what
 * pdf.js read from the page, each run of it put in the cell that holds it, so that every figure is the PDF's own and
 * none is read twice. A run the model drew no cell around is placed by the row and the column it stands in. One that
 * stands in the table's box but in no row or column of it (a note under the table, a title over it) is no cell: it
 * stays with the text around the table, and nothing on the page is lost to the table.
 *
 * Where the rulings drawn on the page made a table already (parse/pdf-table.ts), or a chart's lines made a drawing, the
 * model's table there is not used: the rulings say where the cells are exactly.
 */
import type { LayoutBox, LayoutCell, PageLayout } from './layout.ts';
import type { PdfTable, TextRun } from './pdf-table.ts';

/** How much of the smaller of two boxes the larger must cover for them to be the same thing on the page. */
const SAME = 0.5;
/** How far outside a box a run's middle may stand and still be in it, in points: a glyph's edge on a cell's line. */
const PAD = 1.5;

/** A box as `pdf-table.ts` and `pdf-figures.ts` give theirs. */
export interface Area {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

const area = (b: Area) => Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
const overlap = (a: Area, b: Area) =>
  Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
const same = (a: Area, b: Area) => overlap(a, b) >= SAME * Math.min(area(a), area(b));

/** Where a run's text stands: across, its middle; up, a third of its height above its baseline, among its letters. */
const anchor = (r: TextRun) => ({ x: r.x + r.w / 2, y: r.y + r.h * 0.35 });
const holds = (b: Area, p: { x: number; y: number }, pad: number) =>
  p.x >= b.x1 - pad && p.x <= b.x2 + pad && p.y >= b.y1 - pad && p.y <= b.y2 + pad;

/**
 * A page's layout moved into the space of the page as read: the page's own origin (its crop box need not start at
 * zero). A layout measured on a page of another size is not this page's, and is not used.
 */
export function onPage(layout: PageLayout, viewBox: number[]): PageLayout | undefined {
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = viewBox;
  if (Math.abs(layout.width - (x1 - x0)) > 1 || Math.abs(layout.height - (y1 - y0)) > 1) return undefined;
  if (x0 === 0 && y0 === 0) return layout;
  const move = (b: LayoutBox): LayoutBox => ({ x1: b.x1 + x0, y1: b.y1 + y0, x2: b.x2 + x0, y2: b.y2 + y0 });
  return {
    ...layout,
    tables: layout.tables.map((t) => ({
      ...t,
      box: move(t.box),
      cells: t.cells.map((c) => ({ ...c, box: move(c.box) })),
    })),
    pictures: (layout.pictures ?? []).map(move),
  };
}

/** How much text a picture may hold for its words to be taken as its own: as much as stands whole as its caption (parse/pdf.ts). */
export const PICTURE_WORDS = 300;

/**
 * The pictures of a page's layout that nothing else found (a chart drawn as plain paths, with no grid to give it away),
 * as drawings: what the page's own figures and tables do not cover, and whose words are few enough to stand whole as
 * the picture's caption (its title, its axes, its legend). A box holding more text than that is text, and stays so.
 * `edges`: the page's header band ends at `above` and its footer band at `below`, in PDF space.
 */
export function layoutDrawings(
  page: PageLayout,
  runs: TextRun[],
  taken: Set<TextRun>,
  besides: Area[],
  edges?: { below: number; above: number },
): Area[] {
  const out: Area[] = [];
  for (const box of page.pictures ?? []) {
    if (besides.some((b) => same(box, b)) || out.some((b) => same(box, b))) continue;
    // Wholly in the band of the page's running header or footer (`edges`): a logo by the page number, which is not a
    // figure of the text and leaves the page number to the furniture it is.
    if (edges && (box.y2 <= edges.below || box.y1 >= edges.above)) continue;
    // A label astride the picture's edge (the last year of its axis) is the picture's: the box is grown to hold it whole.
    // Left out, it would stand alone on its line, and a year alone reads as a page number. A line under the picture
    // (its caption) has its middle below it and is not taken.
    let grown: Area = box;
    for (const r of runs) {
      if (taken.has(r) || !r.str.trim() || !(r.x < box.x2 && r.x + r.w > box.x1 && r.y < box.y2 && r.y + r.h > box.y1))
        continue;
      const p = anchor(r);
      if ((p.y >= box.y1 && p.y <= box.y2) || (p.x >= box.x1 && p.x <= box.x2))
        grown = {
          x1: Math.min(grown.x1, r.x),
          x2: Math.max(grown.x2, r.x + r.w),
          y1: Math.min(grown.y1, r.y),
          y2: Math.max(grown.y2, r.y + r.h),
        };
    }
    // As a drawing takes its words (parse/pdf.ts): those wholly inside it, half a glyph round it.
    const words = runs
      .filter(
        (r) =>
          !taken.has(r) &&
          r.x >= grown.x1 - 8 &&
          r.x + r.w <= grown.x2 + 8 &&
          r.y >= grown.y1 - 8 &&
          r.y <= grown.y2 + 8,
      )
      .map((r) => r.str.trim())
      .filter(Boolean)
      .join(' ');
    if (words.length > PICTURE_WORDS) continue;
    out.push(grown);
  }
  return out;
}

/**
 * The tables of a page's layout, as tables of the page's text runs. `taken` holds the runs already in a table, and is
 * given those put in these; `besides` are the tables and drawings found otherwise, whose places these do not take.
 */
export function layoutTables(page: PageLayout, runs: TextRun[], taken: Set<TextRun>, besides: Area[]): PdfTable[] {
  const out: PdfTable[] = [];
  for (const t of page.tables) {
    if (t.rows < 2 || t.cols < 2 || t.cells.length < 2 || besides.some((b) => same(t.box, b))) continue;
    // Each place of the grid and the cell drawn over it. Where the model drew two over one place, the first keeps it,
    // and the second's text goes to it: a cell is shown at the place where it starts.
    const owner: Array<Array<LayoutCell | undefined>> = Array.from({ length: t.rows }, () =>
      Array.from({ length: t.cols }, () => undefined),
    );
    for (const c of t.cells) {
      for (let r = c.row; r < Math.min(t.rows, c.row + c.rowSpan); r++)
        for (let k = c.col; k < Math.min(t.cols, c.col + c.colSpan); k++) owner[r]![k] ??= c;
    }
    const shownAs = (c: LayoutCell) => (c.row < t.rows && c.col < t.cols ? owner[c.row]![c.col] : undefined);
    // How far each row runs up and down and each column across, from the cells of that row or column alone: where a
    // run stands that no drawn cell holds.
    const band = (
      n: number,
      at: (c: LayoutCell) => number,
      span: (c: LayoutCell) => number,
      extent: (c: LayoutCell) => [number, number],
    ) =>
      Array.from({ length: n }, (_, i) => {
        const own = t.cells.filter((c) => at(c) === i && span(c) === 1);
        return own.length
          ? ([Math.min(...own.map((c) => extent(c)[0])), Math.max(...own.map((c) => extent(c)[1]))] as [number, number])
          : undefined;
      });
    const rowBand = band(
      t.rows,
      (c) => c.row,
      (c) => c.rowSpan,
      (c) => [c.box.y1, c.box.y2],
    );
    const colBand = band(
      t.cols,
      (c) => c.col,
      (c) => c.colSpan,
      (c) => [c.box.x1, c.box.x2],
    );
    const within = (b: [number, number] | undefined, v: number) => !!b && v >= b[0] - PAD && v <= b[1] + PAD;

    const filled = new Map<LayoutCell | string, TextRun[]>();
    for (const run of runs) {
      if (taken.has(run) || !run.str.trim()) continue;
      const p = anchor(run);
      if (!holds(t.box, p, 2)) continue;
      // The smallest drawn cell that holds it: a span is the larger of two boxes over the same place.
      const drawn = t.cells.filter((c) => holds(c.box, p, PAD)).sort((a, b) => area(a.box) - area(b.box));
      let into: LayoutCell | string | undefined = drawn.map(shownAs).find(Boolean);
      if (!into) {
        const r = rowBand.findIndex((b) => within(b, p.y));
        const k = colBand.findIndex((b) => within(b, p.x));
        if (r >= 0 && k >= 0) into = owner[r]![k] ?? `${r},${k}`;
      }
      // In the table's box but in no row and column of it: a note under the table or a title over it, which is text.
      if (!into) continue;
      const list = filled.get(into);
      if (list) list.push(run);
      else filled.set(into, [run]);
    }
    // Fewer than two cells with text is not a table, and the text stays as it was read.
    if (filled.size < 2) continue;
    const rows: PdfTable['rows'] = [];
    for (let r = 0; r < t.rows; r++) {
      const row: PdfTable['rows'][number] = [];
      for (let k = 0; k < t.cols; k++) {
        const cell = owner[r]![k];
        if (cell) {
          // A cell spanning from a place above or to the left is shown where it starts.
          if (cell.row === r && cell.col === k)
            row.push({
              rowSpan: Math.min(cell.rowSpan, t.rows - r),
              colSpan: Math.min(cell.colSpan, t.cols - k),
              left: cell.box.x1,
              right: cell.box.x2,
              top: cell.box.y2,
              bottom: cell.box.y1,
              runs: filled.get(cell) ?? [],
            });
          continue;
        }
        row.push({
          rowSpan: 1,
          colSpan: 1,
          left: colBand[k]?.[0] ?? t.box.x1,
          right: colBand[k]?.[1] ?? t.box.x2,
          top: rowBand[r]?.[1],
          bottom: rowBand[r]?.[0],
          runs: filled.get(`${r},${k}`) ?? [],
        });
      }
      rows.push(row);
    }
    for (const list of filled.values()) for (const run of list) taken.add(run);
    // The table stands from its first row's top to its last row's bottom: the box drawn round it may take in its title
    // above or a note below, which are read before and after it.
    const tops = rowBand.filter(Boolean) as Array<[number, number]>;
    out.push({
      left: t.box.x1,
      right: t.box.x2,
      top: tops.length ? Math.max(...tops[0]!) : t.box.y2,
      bottom: tops.length ? Math.min(...tops[tops.length - 1]!) : t.box.y1,
      rows,
    });
  }
  return out;
}
