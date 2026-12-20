/**
 * Finding the pictures on a PDF page.
 *
 * A PDF has no "figure" objects. What looks like one picture may be a photograph
 * cut into forty strips, or a flowchart made of two hundred little paths. So
 * figures are found by where things are painted, not by what object painted them:
 * the regions covered by images, and the regions where drawing clusters that is
 * not the ruling of a table. Each region is then cut out of a rendering of the page.
 */
type Matrix = [number, number, number, number, number, number];

interface OpList {
  fnArray: ArrayLike<number>;
  argsArray: ArrayLike<unknown>;
}

/** A rectangle in page space: points, origin at the bottom left. */
export interface Box {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface Painted {
  images: Box[];
  /** Bounding boxes of drawn paths, with whether the path has a curve or a slanted stroke. */
  paths: Array<Box & { shaped: boolean }>;
}

const mul = (ctm: Matrix, m: Matrix): Matrix => [
  m[0] * ctm[0] + m[1] * ctm[2],
  m[0] * ctm[1] + m[1] * ctm[3],
  m[2] * ctm[0] + m[3] * ctm[2],
  m[2] * ctm[1] + m[3] * ctm[3],
  m[4] * ctm[0] + m[5] * ctm[2] + ctm[4],
  m[4] * ctm[1] + m[5] * ctm[3] + ctm[5],
];
const at = (m: Matrix, x: number, y: number): [number, number] => [
  m[0] * x + m[2] * y + m[4],
  m[1] * x + m[3] * y + m[5],
];

/** Where images and paths are painted on a page. */
/** `start`: where the page's own space is drawn from, for a page turned on its side (parse/pdf.ts, `upright`). */
export function collectPainted(ops: OpList, OPS: Record<string, number>, start: Matrix = [1, 0, 0, 1, 0, 0]): Painted {
  const out: Painted = { images: [], paths: [] };
  let ctm: Matrix = start;
  const stack: Matrix[] = [];
  const imageOps = new Set(
    [OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageXObjectRepeat].filter((n) => n !== undefined),
  );
  const painting = new Set(
    [
      OPS.stroke,
      OPS.closeStroke,
      OPS.fill,
      OPS.eoFill,
      OPS.fillStroke,
      OPS.eoFillStroke,
      OPS.closeFillStroke,
      OPS.closeEOFillStroke,
    ].filter((n) => n !== undefined),
  );
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i]!;
    const args = ops.argsArray[i] as unknown[] | null;
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() ?? ctm;
    else if (fn === OPS.transform && args) ctm = mul(ctm, Array.from(args as number[]).slice(0, 6) as Matrix);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm);
      const m = args?.[0] as ArrayLike<number> | null | undefined;
      if (m && m.length >= 6) ctm = mul(ctm, Array.from(m).slice(0, 6) as Matrix);
    } else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() ?? ctm;
    else if (imageOps.has(fn)) {
      // An image fills the unit square of its own space.
      const pts = [at(ctm, 0, 0), at(ctm, 1, 0), at(ctm, 0, 1), at(ctm, 1, 1)];
      out.images.push({
        x1: Math.min(...pts.map((p) => p[0])),
        y1: Math.min(...pts.map((p) => p[1])),
        x2: Math.max(...pts.map((p) => p[0])),
        y2: Math.max(...pts.map((p) => p[1])),
      });
    } else if (fn === OPS.constructPath && args) {
      if (!painting.has(args[0] as number)) continue;
      for (const data of (args[1] as Array<ArrayLike<number> | null> | undefined) ?? []) {
        if (!data) continue;
        let x1 = Infinity;
        let y1 = Infinity;
        let x2 = -Infinity;
        let y2 = -Infinity;
        let shaped = false;
        let last: [number, number] | undefined;
        const see = (x: number, y: number): [number, number] => {
          const p = at(ctm, x, y);
          x1 = Math.min(x1, p[0]);
          y1 = Math.min(y1, p[1]);
          x2 = Math.max(x2, p[0]);
          y2 = Math.max(y2, p[1]);
          return p;
        };
        for (let k = 0; k < data.length; ) {
          const op = data[k++];
          if (op === 0) {
            last = see(data[k]!, data[k + 1]!);
            k += 2;
          } else if (op === 1) {
            const p = see(data[k]!, data[k + 1]!);
            // A stroke that is neither level nor upright: an arrow head, a connector, a chart line.
            if (last && Math.abs(p[0] - last[0]) > 1.5 && Math.abs(p[1] - last[1]) > 1.5) shaped = true;
            last = p;
            k += 2;
          } else if (op === 2) {
            see(data[k]!, data[k + 1]!);
            see(data[k + 2]!, data[k + 3]!);
            last = see(data[k + 4]!, data[k + 5]!);
            shaped = true;
            k += 6;
          } else if (op === 3) {
            see(data[k]!, data[k + 1]!);
            last = see(data[k + 2]!, data[k + 3]!);
            shaped = true;
            k += 4;
          } else if (op === 4) {
            /* close */
          } else break;
        }
        if (x2 >= x1 && y2 >= y1) out.paths.push({ x1, y1, x2, y2, shaped });
      }
    }
  }
  return out;
}

const area = (b: Box) => Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
const near = (a: Box, b: Box, gap: number) =>
  a.x1 <= b.x2 + gap && b.x1 <= a.x2 + gap && a.y1 <= b.y2 + gap && b.y1 <= a.y2 + gap;
const inside = (a: Box, b: Box, slack = 2) =>
  a.x1 >= b.x1 - slack && a.x2 <= b.x2 + slack && a.y1 >= b.y1 - slack && a.y2 <= b.y2 + slack;

/** Join boxes that touch or nearly touch into the regions they form together. */
export function mergeBoxes<T extends Box>(boxes: T[], gap: number): Array<Box & { parts: T[] }> {
  const groups: Array<Box & { parts: T[] }> = boxes.map((b) => ({
    x1: b.x1,
    y1: b.y1,
    x2: b.x2,
    y2: b.y2,
    parts: [b],
  }));
  for (let merged = true; merged; ) {
    merged = false;
    outer: for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        if (!near(groups[i]!, groups[j]!, gap)) continue;
        const a = groups[i]!;
        const b = groups[j]!;
        groups[i] = {
          x1: Math.min(a.x1, b.x1),
          y1: Math.min(a.y1, b.y1),
          x2: Math.max(a.x2, b.x2),
          y2: Math.max(a.y2, b.y2),
          parts: [...a.parts, ...b.parts],
        };
        groups.splice(j, 1);
        merged = true;
        break outer;
      }
    }
  }
  return groups;
}

/** A picture standing in a table's cell: the table, row and cell (as `rows[row][cell]`) it stands in, and where. */
export interface CellPictureRegion extends Box {
  table: number;
  row: number;
  cell: number;
}

/** The parts of a table a picture is placed by: cells with their extent, and whether they hold words. */
interface TableLike {
  rows: Array<
    Array<{ left: number; right: number; top?: number; bottom?: number; rowSpan: number; runs: Array<{ str: string }> }>
  >;
}

/** A picture as small as a row's photograph, a flag or an icon: a twentieth of the page or less. */
const CELL_PICTURE_SHARE = 0.05;
/** Smaller than this, in points, is a bullet or a rule's end, not a picture. */
const CELL_PICTURE_MIN = 12;

/**
 * The images painted in tables' cells that are their cells' own, and the images left over.
 *
 * A column of portraits beside names is painted as images a ruling apart: joined as a page's pictures
 * are (mergeBoxes), they would make one strip of faces cut off from the rows they belong to. A picture
 * is its cell's when the table has rows and columns, a cell of its rows holds words, and it is small
 * (CELL_PICTURE_SHARE of the page) or one of two or more such pictures in its column. A large picture
 * in a box drawn round it, or beside its own description, is a figure as before: it is read and cited
 * by itself. The pieces an image is painted in are one picture where they share a cell.
 */
export function picturesInCells(
  images: Box[],
  tables: TableLike[],
  page: { width: number; height: number },
): { cells: CellPictureRegion[]; rest: Box[] } {
  const pageArea = page.width * page.height;
  const groups = new Map<string, CellPictureRegion & { parts: Box[] }>();
  const rest: Box[] = [];
  for (const image of images) {
    const cx = (image.x1 + image.x2) / 2;
    const cy = (image.y1 + image.y2) / 2;
    const found = tables
      .flatMap((t, table) => t.rows.flatMap((row, r) => row.map((c, cell) => ({ c, table, row: r, cell }))))
      .find(
        ({ c }) =>
          c.top !== undefined &&
          c.bottom !== undefined &&
          cx >= c.left &&
          cx <= c.right &&
          cy <= c.top &&
          cy >= c.bottom,
      );
    if (!found) {
      rest.push(image);
      continue;
    }
    const key = `${found.table}:${found.row}:${found.cell}`;
    const g = groups.get(key);
    groups.set(
      key,
      g
        ? {
            ...g,
            x1: Math.min(g.x1, image.x1),
            y1: Math.min(g.y1, image.y1),
            x2: Math.max(g.x2, image.x2),
            y2: Math.max(g.y2, image.y2),
            parts: [...g.parts, image],
          }
        : { table: found.table, row: found.row, cell: found.cell, ...image, parts: [image] },
    );
  }
  const worded = (t: TableLike, row: number, cell: number) => {
    const own = t.rows[row]![cell]!;
    // The rows the picture's cell covers, and any other cell of them with words in it.
    for (let r = row; r < Math.min(t.rows.length, row + Math.max(1, own.rowSpan)); r++)
      if (t.rows[r]!.some((c, k) => !(r === row && k === cell) && c.runs.some((x) => x.str.trim()))) return true;
    return false;
  };
  const candidates = [...groups.values()].map((g) => {
    const t = tables[g.table]!;
    const c = t.rows[g.row]![g.cell]!;
    // Kept within its cell: an image may run a little under the ruling round it.
    const box = {
      x1: Math.max(g.x1, c.left),
      x2: Math.min(g.x2, c.right),
      y1: Math.max(g.y1, c.bottom!),
      y2: Math.min(g.y2, c.top!),
    };
    const gridded = t.rows.length >= 2 && t.rows.some((r) => r.length >= 2);
    const sized = box.x2 - box.x1 >= CELL_PICTURE_MIN && box.y2 - box.y1 >= CELL_PICTURE_MIN;
    return { g, box, left: c.left, fits: gridded && sized && worded(t, g.row, g.cell) };
  });
  const cells: CellPictureRegion[] = [];
  for (const k of candidates) {
    const column = candidates.filter((o) => o.fits && o.g.table === k.g.table && Math.abs(o.left - k.left) < 2).length;
    if (k.fits && (area(k.box) <= pageArea * CELL_PICTURE_SHARE || column >= 2))
      cells.push({ table: k.g.table, row: k.g.row, cell: k.g.cell, ...k.box });
    else rest.push(...k.g.parts);
  }
  return { cells, rest };
}

export interface FigureRegion extends Box {
  /** `scan`: the page is a picture of a page. `image`: painted images. `drawing`: clustered paths. */
  kind: 'scan' | 'image' | 'drawing';
}

/**
 * The regions of a page worth cutting out as figures.
 *
 * `chars` is the amount of real text on the page and `tables` where its ruled tables
 * are: a page that is one big image with no text is a scan, and paths that only rule
 * a table are not a drawing.
 */
export function figureRegions(
  painted: Painted,
  page: { width: number; height: number },
  chars: number,
  tables: Box[],
): FigureRegion[] {
  const pageArea = page.width * page.height;
  const onPage = (b: Box): Box => ({
    x1: Math.max(0, b.x1),
    y1: Math.max(0, b.y1),
    x2: Math.min(page.width, b.x2),
    y2: Math.min(page.height, b.y2),
  });
  const out: FigureRegion[] = [];

  const images = mergeBoxes(
    painted.images.map(onPage).filter((b) => area(b) > 16),
    3,
  );
  const covering = images.filter((b) => area(b) >= pageArea * 0.6);
  if (covering.length) {
    // Text under a page-sized image is a scan that already carries its text, or a background: either way the text is the content.
    if (chars < 60) return [{ ...covering[0]!, kind: 'scan' }];
  }
  for (const b of images) {
    if (area(b) >= pageArea * 0.6) continue;
    if (b.x2 - b.x1 < 48 || b.y2 - b.y1 < 36) continue;
    out.push({ x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2, kind: 'image' });
  }

  // Drawings: paths outside tables, grouped. Kept only when the group has shape to it
  // (curves, slanted strokes); rectangles and rules alone are forms and frames.
  const loose = painted.paths
    .map((p) => ({ ...onPage(p), shaped: p.shaped }))
    .filter(
      (p) =>
        area({ ...p, x2: p.x2 + 1, y2: p.y2 + 1 }) < pageArea * 0.5 &&
        !tables.some((t) => inside(p, t, 4)) &&
        !out.some((r) => inside(p, r, 4)),
    );
  for (const g of mergeBoxes(loose, 10)) {
    const shaped = g.parts.filter((p) => p.shaped).length;
    if (g.x2 - g.x1 < 90 || g.y2 - g.y1 < 60) continue;
    if (shaped < 4 || g.parts.length < 8) continue;
    if (area(g) >= pageArea * 0.85) continue;
    out.push({ x1: g.x1, y1: g.y1, x2: g.x2, y2: g.y2, kind: 'drawing' });
  }
  return out;
}

/** A line that names a figure: "그림 3. 처리 절차", "<그림 2>", "[사진 1]", "Figure 4". */
export const FIGURE_CAPTION =
  /^[<〈[［(（]?\s*(?:그림|사진|도표|도|삽화|Figure|Fig\.?)\s*\d+(?:\s*[-–.]\s*\d+)?\s*[>〉\]］)）]?[.:\s]/i;
