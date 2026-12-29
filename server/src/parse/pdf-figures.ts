/**
 * Finding the pictures on a PDF page.
 *
 * A PDF has no "figure" objects. What looks like one picture may be a photograph
 * cut into forty strips, or a flowchart made of two hundred little paths. So
 * figures are found by where things are painted, not by what object painted them:
 * the regions covered by images, and the regions where drawing clusters that is
 * not the ruling of a table. Each region is then cut out of a rendering of the page.
 */
import { least, most } from './extent.ts';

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

/** So many slanted steps in one path make a plotted line of it. */
const SLANTS_LEAST = 6;

/** What two boxes share, or nothing. A line has no height, and is shared as any other box is. */
const shared = (a: Box, b: Box): Box | undefined => {
  const box = {
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
    x2: Math.min(a.x2, b.x2),
    y2: Math.min(a.y2, b.y2),
  };
  return box.x2 >= box.x1 && box.y2 >= box.y1 ? box : undefined;
};
const EVERYWHERE: Box = { x1: -Infinity, y1: -Infinity, x2: Infinity, y2: Infinity };
const NOWHERE: Box = { x1: Infinity, y1: Infinity, x2: Infinity, y2: Infinity };

/**
 * Where images and paths are painted on a page, as far as they show: a chart's line is drawn over all the years its
 * data has and cut to its frame, and taken at its whole length it would reach across the text beside the chart.
 * `start`: where the page's own space is drawn from, for a page turned on its side (parse/pdf.ts, `upright`).
 */
export function collectPainted(ops: OpList, OPS: Record<string, number>, start: Matrix = [1, 0, 0, 1, 0, 0]): Painted {
  const out: Painted = { images: [], paths: [] };
  let ctm: Matrix = start;
  // What is painted shows inside this. A path given as the next cut takes effect once it is drawn (or passed over).
  let clip: Box = EVERYWHERE;
  let cutting = false;
  const stack: Array<{ ctm: Matrix; clip: Box }> = [];
  const restore = () => {
    const was = stack.pop();
    if (was) ({ ctm, clip } = was);
  };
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
    if (fn === OPS.save) stack.push({ ctm, clip });
    else if (fn === OPS.restore) restore();
    else if (fn === OPS.clip || fn === OPS.eoClip) cutting = true;
    else if (fn === OPS.transform && args) ctm = mul(ctm, Array.from(args as number[]).slice(0, 6) as Matrix);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push({ ctm, clip });
      const m = args?.[0] as ArrayLike<number> | null | undefined;
      if (m && m.length >= 6) ctm = mul(ctm, Array.from(m).slice(0, 6) as Matrix);
    } else if (fn === OPS.paintFormXObjectEnd) restore();
    else if (imageOps.has(fn)) {
      // An image fills the unit square of its own space.
      const pts = [at(ctm, 0, 0), at(ctm, 1, 0), at(ctm, 0, 1), at(ctm, 1, 1)];
      const whole = {
        x1: Math.min(...pts.map((p) => p[0])),
        y1: Math.min(...pts.map((p) => p[1])),
        x2: Math.max(...pts.map((p) => p[0])),
        y2: Math.max(...pts.map((p) => p[1])),
      };
      const cut = shared(clip, whole);
      // A picture cut by a hair is the picture: it keeps its extent, and with it what it is known by.
      const shown = cut && area(cut) >= area(whole) * 0.9 ? whole : cut;
      if (shown) out.images.push(shown);
    } else if (fn === OPS.constructPath && args) {
      const painted = painting.has(args[0] as number);
      if (!painted && !cutting) continue;
      let whole: Box | undefined;
      for (const data of (args[1] as Array<ArrayLike<number> | null> | undefined) ?? []) {
        if (!data) continue;
        let x1 = Infinity;
        let y1 = Infinity;
        let x2 = -Infinity;
        let y2 = -Infinity;
        let shaped = false;
        let slants = 0;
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
            const [dx, dy] = last ? [Math.abs(p[0] - last[0]), Math.abs(p[1] - last[1])] : [0, 0];
            if (dx > 1.5 && dy > 1.5) shaped = true;
            else if (dx > 0.05 && dy > 0.05) slants++;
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
        if (!(x2 >= x1 && y2 >= y1)) continue;
        // Ten years of daily prices are a line of steps too short to be seen as slanted one by one.
        if (slants >= SLANTS_LEAST && x2 - x1 >= 12 && y2 - y1 >= 6) shaped = true;
        whole = whole
          ? {
              x1: Math.min(whole.x1, x1),
              y1: Math.min(whole.y1, y1),
              x2: Math.max(whole.x2, x2),
              y2: Math.max(whole.y2, y2),
            }
          : { x1, y1, x2, y2 };
        const shown = painted ? shared(clip, { x1, y1, x2, y2 }) : undefined;
        if (shown) out.paths.push({ ...shown, shaped });
      }
      if (cutting) {
        clip = (whole && shared(clip, whole)) ?? NOWHERE;
        cutting = false;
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
  type Group = Box & { at: number; parts: Array<[number, T]> };
  let groups: Group[] = [];
  for (const [at, b] of boxes.entries()) {
    let grown: Group = { x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2, at, parts: [[at, b]] };
    // A group that takes one in is larger, and may reach another.
    for (let reached = true; reached; ) {
      reached = false;
      for (const g of groups) {
        if (!near(g, grown, gap)) continue;
        const [more, few] = g.parts.length >= grown.parts.length ? [g, grown] : [grown, g];
        for (const part of few.parts) more.parts.push(part);
        const held = g.x1 <= grown.x1 && g.y1 <= grown.y1 && g.x2 >= grown.x2 && g.y2 >= grown.y2;
        grown = {
          x1: Math.min(g.x1, grown.x1),
          y1: Math.min(g.y1, grown.y1),
          x2: Math.max(g.x2, grown.x2),
          y2: Math.max(g.y2, grown.y2),
          at: Math.min(g.at, grown.at),
          parts: more.parts,
        };
        g.at = -1;
        // The groups stood apart before: one that did not grow reaches no other.
        reached = !held;
        break;
      }
      groups = groups.filter((g) => g.at >= 0);
    }
    groups.push(grown);
  }
  return groups
    .sort((a, b) => a.at - b.at)
    .map(({ x1, y1, x2, y2, parts }) => ({
      x1,
      y1,
      x2,
      y2,
      parts: parts.sort((a, b) => a[0] - b[0]).map(([, part]) => part),
    }));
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
  /** The caption that names it, where the page says which of its captions does (namedCharts), and its row's top: where it is read. */
  name?: { text: string; runs: Run[]; top: number };
}

/** A run of text as the page places it: its baseline's start, its width, its height. */
interface Run {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
}
/** Words that stand together on one line: a caption, a figure of an axis, a line of a column of text. */
interface Chunk extends Box {
  text: string;
  h: number;
  runs: Run[];
}

/** The page's text in chunks: runs of one line with no gap between them wider than a letter and a half. */
export function chunksOf(runs: readonly Run[]): Chunk[] {
  const rows: Run[][] = [];
  for (const r of [...runs].filter((r) => r.str.trim()).sort((a, b) => b.y - a.y || a.x - b.x)) {
    const row = rows.at(-1);
    if (row && Math.abs(row[0]!.y - r.y) <= Math.max(1.5, Math.min(row[0]!.h, r.h) * 0.35)) row.push(r);
    else rows.push([r]);
  }
  const out: Chunk[] = [];
  for (const row of rows) {
    let cur: Chunk | undefined;
    row.sort((a, b) => a.x - b.x);
    for (const [i, r] of row.entries()) {
      const gap = cur ? r.x - cur.x2 : 0;
      // Two names set side by side may stand closer than words of two columns do.
      const another =
        !!cur &&
        gap > r.h * 0.6 &&
        FIGURE_CAPTION.test(cur.text) &&
        FIGURE_CAPTION.test(
          `${row
            .slice(i, i + 6)
            .map((x) => x.str)
            .join('')} `,
        );
      if (cur && !another && gap <= Math.max(cur.h, r.h) * 1.5) {
        cur.text += (gap > r.h * 0.18 && !/\s$/.test(cur.text) && !/^\s/.test(r.str) ? ' ' : '') + r.str;
        cur.x2 = Math.max(cur.x2, r.x + r.w);
        cur.h = Math.max(cur.h, r.h);
        cur.y1 = Math.min(cur.y1, r.y - r.h * 0.25);
        cur.y2 = Math.max(cur.y2, r.y + r.h * 0.85);
        cur.runs.push(r);
      } else {
        cur = { text: r.str, h: r.h, runs: [r], x1: r.x, x2: r.x + r.w, y1: r.y - r.h * 0.25, y2: r.y + r.h * 0.85 };
        out.push(cur);
      }
    }
  }
  for (const c of out) c.text = c.text.replace(/\s+/g, ' ').trim();
  return out;
}

/** A line of a column of text is at least this wide, in letters' heights, and holds this many letters. */
const PROSE_WIDE = 14;
const PROSE_LETTERS = 24;
/** So many such lines one under another are text, whatever is drawn round them; a label in a diagram has one or two. */
const PROSE_LINES = 3;

/** Paragraphs of the page's own text, each with its lines: what is no word of a drawing, though a box is drawn round both. */
export function proseOf(chunks: readonly Chunk[]): Array<Box & { lines: Chunk[] }> {
  const wide = (c: Chunk) => {
    const letters = (c.text.match(/\p{L}/gu) ?? []).length;
    return (
      c.x2 - c.x1 >= PROSE_WIDE * c.h &&
      letters >= PROSE_LETTERS &&
      (c.text.match(/\p{N}/gu) ?? []).length < letters * 0.5 &&
      c.text.split(' ').length >= 4
    );
  };
  const below = (a: Chunk, b: Chunk) =>
    a.y1 - b.y1 > a.h * 0.6 &&
    a.y1 - b.y1 <= a.h * 2.6 &&
    Math.abs(a.x1 - b.x1) <= a.h * 2.5 &&
    Math.abs(a.h - b.h) <= a.h * 0.25;
  const out: Array<Box & { lines: Chunk[] }> = [];
  const used = new Set<Chunk>();
  const sorted = [...chunks].sort((a, b) => b.y1 - a.y1 || a.x1 - b.x1);
  for (const c of sorted) {
    if (used.has(c) || !wide(c)) continue;
    const lines = [c];
    for (let next = c; ; ) {
      // The next line of the paragraph, or its last one, which may be short.
      const found = sorted.find((d) => !used.has(d) && !lines.includes(d) && below(next, d));
      if (!found) break;
      lines.push(found);
      if (!wide(found)) break;
      next = found;
    }
    if (lines.filter(wide).length < PROSE_LINES) continue;
    for (const l of lines) used.add(l);
    out.push({
      lines,
      x1: Math.min(...lines.map((l) => l.x1)),
      x2: Math.max(...lines.map((l) => l.x2)),
      y1: Math.min(...lines.map((l) => l.y1)),
      y2: Math.max(...lines.map((l) => l.y2)),
    });
  }
  return out;
}

/** The note of where a chart's figures are from, under it: "Source: …", "자료: …". */
const SOURCE_NOTE = /^(?:sources?|notes?|자료\s?출처|자료|출처|주)\s?\d*\s?[:：)]/i;
type Drawn = Box & { shaped: boolean };
const flat = (p: Box) => p.x2 - p.x1 < 2.5 || p.y2 - p.y1 < 2.5;

/** Columns of a bar chart: boxes on one line, of one width, of several heights (or lying on their side). */
function bars(parts: readonly Drawn[]): boolean {
  const boxes = parts.filter((p) => !p.shaped && !flat(p));
  const standing = (foot: (p: Box) => number, thick: (p: Box) => number, long: (p: Box) => number) => {
    // A map of heat is thousands of boxes: each is compared with those near it only, and once where many stand alike.
    const near = new Map<string, Box[]>();
    const at = (f: number, t: number) => `${f}:${t}`;
    for (const b of boxes) {
      const key = at(Math.floor(foot(b)), Math.floor(thick(b)));
      const same = near.get(key);
      if (same) same.push(b);
      else near.set(key, [b]);
    }
    const seen = new Set<string>();
    return boxes.some((b) => {
      const key = at(foot(b), thick(b));
      if (seen.has(key)) return false;
      seen.add(key);
      const [f, t] = [Math.floor(foot(b)), Math.floor(thick(b))];
      let like = 0;
      const lengths = new Set<number>();
      for (const df of [-1, 0, 1])
        for (const dt of [-1, 0, 1])
          for (const o of near.get(at(f + df, t + dt)) ?? [])
            if (Math.abs(foot(o) - foot(b)) < 1 && Math.abs(thick(o) - thick(b)) < 1) {
              like++;
              lengths.add(Math.round(long(o)));
            }
      return like >= 4 && lengths.size >= 3;
    });
  };
  return (
    standing(
      (p) => p.y1,
      (p) => p.x2 - p.x1,
      (p) => p.y2,
    ) ||
    standing(
      (p) => p.x1,
      (p) => p.y2 - p.y1,
      (p) => p.x2,
    )
  );
}

interface Caption extends Box {
  lines: Chunk[];
}
const named = (c: Caption, top: number): NonNullable<FigureRegion['name']> => ({
  text: c.lines.map((l) => l.text).join(' '),
  runs: c.lines.flatMap((l) => l.runs),
  top,
});

/** The names the page gives its pictures, each with all its lines. */
function captionsOf(chunks: readonly Chunk[], inProse: ReadonlySet<Chunk>): Caption[] {
  const names = chunks.filter(
    (c) => FIGURE_CAPTION.test(c.text) && !inProse.has(c) && !/(?<![.·…])[.·…]{4,}\s*\d*$/.test(c.text),
  );
  return names.map((c) => {
    const lines = [c];
    // Its other lines: straight under its first, as large, before anything else.
    for (let last = c; lines.length < 4; ) {
      const next = chunks.find(
        (d) =>
          !lines.includes(d) &&
          !names.includes(d) &&
          Math.abs(d.x1 - c.x1) <= 3 &&
          Math.abs(d.h - c.h) <= 0.6 &&
          last.y1 - d.y1 > 0 &&
          last.y1 - d.y1 <= c.h * 1.7 &&
          !SOURCE_NOTE.test(d.text) &&
          /\p{L}{2}/u.test(d.text),
      );
      if (!next) break;
      lines.push(next);
      last = next;
    }
    return {
      lines,
      x1: c.x1,
      x2: Math.max(...lines.map((l) => l.x2)),
      y1: Math.min(...lines.map((l) => l.y1)),
      y2: c.y2,
    };
  });
}

/** How far over or under a picture its name stands, at the most. */
const NAME_GAP = 40;

/**
 * The names of pictures that share their line with something else, each given to the picture over or under it: read as
 * one line ("Figure 26. … Figure 27. …"), both names would go to the first picture and the second have none, and a name
 * beside the next column's text would be a line of that text.
 */
function namesBeside(regions: FigureRegion[], chunks: readonly Chunk[]): void {
  const captions = captionsOf(chunks, new Set(proseOf(chunks).flatMap((p) => p.lines)));
  const given = new Set(regions.flatMap((r) => r.name?.runs ?? []));
  const beside = captions.filter(
    (c) =>
      !c.lines.some((l) => l.runs.some((r) => given.has(r))) &&
      // Beside another name, or beside a line of the next column, which reads on from it.
      (captions.some((o) => o !== c && Math.abs(o.y2 - c.y2) <= 14 && (o.x1 > c.x2 || o.x2 < c.x1)) ||
        chunks.some(
          (o) => !c.lines.includes(o) && Math.abs(o.y1 - c.lines[0]!.y1) <= 2.5 && (o.x1 > c.x2 || o.x2 < c.x1),
        )),
  );
  const pairs = beside.flatMap((c) =>
    regions
      .filter((r) => !r.name && c.x1 < r.x2 && c.x2 > r.x1)
      .map((r) => ({ c, r, gap: Math.min(Math.abs(c.y1 - r.y2), Math.abs(r.y1 - c.y2)) + Math.abs(c.x1 - r.x1) / 100 }))
      .filter((p) => p.gap <= NAME_GAP),
  );
  const done = new Set<Caption>();
  for (const { c, r } of pairs.sort((a, b) => a.gap - b.gap)) {
    if (r.name || done.has(c)) continue;
    r.name = named(c, r.y2);
    done.add(c);
  }
  // One name under two pictures, in the middle: it is the name of both.
  for (const c of captions) {
    if (done.has(c) || c.lines.some((l) => l.runs.some((r) => given.has(r)))) continue;
    const pair = regions.filter(
      (r) =>
        !r.name &&
        c.x1 < r.x2 + 6 &&
        c.x2 > r.x1 - 6 &&
        Math.min(Math.abs(c.y1 - r.y2), Math.abs(r.y1 - c.y2)) <= NAME_GAP,
    );
    const [a, b] = pair;
    const middle = (c.x1 + c.x2) / 2;
    if (pair.length !== 2 || Math.abs(a!.y1 - b!.y1) > 14) continue;
    if (middle < Math.min(a!.x2, b!.x2) - 20 || middle > Math.max(a!.x1, b!.x1) + 20) continue;
    for (const r of pair) r.name = named(c, r.y2);
  }
}

/** Whether figures in a column are the steps of a scale: 70, 60, 50, 40. */
function scaled(chunks: readonly Chunk[], within: (c: Chunk) => boolean): boolean {
  const figures = chunks
    .filter((c) => within(c) && /^[-–−△]?[\d,.]+%?$/.test(c.text))
    .map((c) => ({ c, v: Number(c.text.replace(/[,%]/g, '').replace(/^[–−△]/, '-')) }))
    .filter((f) => Number.isFinite(f.v));
  return figures.some((f) => {
    const column = figures
      .filter((o) => Math.abs(o.c.x2 - f.c.x2) <= 2.5)
      .sort((a, b) => b.c.y1 - a.c.y1)
      .map((o) => o.v);
    const step = column.length >= 4 ? column[0]! - column[1]! : 0;
    return step > 0 && column.slice(1).every((v, i) => Math.abs(column[i]! - v - step) <= step * 0.02);
  });
}

/** How far from what is drawn the figures of an axis stand. */
const AXIS_GAP = 16;
/** So many figures in a column or a row beside a drawing are an axis of it. */
const AXIS_LEAST = 3;

/** A drawing with the axes that stand beside it: columns and rows of figures close to an edge of it, and the unit over them. */
function withAxes(g: Box, chunks: readonly Chunk[]): Box {
  let box: Box = { x1: g.x1, y1: g.y1, x2: g.x2, y2: g.y2 };
  const grow = (c: Box) => {
    box = {
      x1: Math.min(box.x1, c.x1),
      y1: Math.min(box.y1, c.y1),
      x2: Math.max(box.x2, c.x2),
      y2: Math.max(box.y2, c.y2),
    };
  };
  const figures = chunks.filter(
    (c) => /\p{N}/u.test(c.text) && (c.text.match(/\p{L}/gu) ?? []).length <= 3 && c.text.length <= 14,
  );
  const mid = (c: Box) => (c.y1 + c.y2) / 2;
  const sides = figures.filter(
    (c) =>
      mid(c) > g.y1 - 8 &&
      mid(c) < g.y2 + 8 &&
      ((c.x2 <= g.x1 + 6 && g.x1 - c.x2 <= AXIS_GAP) || (c.x1 >= g.x2 - 6 && c.x1 - g.x2 <= AXIS_GAP)),
  );
  for (const c of sides) {
    const column = sides.filter((o) => Math.abs(o.x2 - c.x2) <= 2.5 || Math.abs(o.x1 - c.x1) <= 2.5);
    if (column.length < AXIS_LEAST) continue;
    grow(c);
    // Its unit, over the topmost figure: "(원)", "(%)".
    const top = Math.max(...column.map((o) => o.y2));
    for (const u of chunks)
      if (
        /^[(（[].{1,12}[)）\]]$/.test(u.text) &&
        u.y1 >= top - 2 &&
        u.y1 - top <= AXIS_GAP &&
        u.x1 < c.x2 + 12 &&
        u.x2 > c.x1 - 12
      )
        grow(u);
  }
  // Along the foot, one line of them; run together they are one chunk ("19 20 21 22 23").
  for (const c of chunks) {
    if (!(c.y2 <= g.y1 + 6 && g.y1 - c.y2 <= AXIS_GAP && c.x2 > g.x1 - 8 && c.x1 < g.x2 + 8)) continue;
    const line = figures.filter((o) => Math.abs(o.y1 - c.y1) <= 2 && o.x2 > g.x1 - 12 && o.x1 < g.x2 + 12);
    const run = c.text.split(' ');
    const together = run.length >= AXIS_LEAST && run.every((w) => /^[\p{N}./'’~-]{1,7}[년월일QEFH]?$/u.test(w));
    if (together || (line.includes(c) && line.length >= AXIS_LEAST)) grow(c);
  }
  return box;
}

/**
 * The charts a page names, each in the place its caption gives it.
 *
 * A report sets its charts in rows of two or three, each under its own name ("Figure 8. …", "그림 3. …") and over the
 * note of its source, a finger's breadth apart. Joined by nearness alone, four of them make one picture, and it goes
 * by the name of the fifth. Where the names stand over the charts, what is drawn under a name as far as the next name,
 * to the right and below, is that name's.
 */
export function namedCharts(
  chunks: readonly Chunk[],
  paths: readonly Drawn[],
  page: { width: number; height: number },
  tables: readonly Box[] = [],
  images: readonly Box[] = [],
): FigureRegion[] {
  const prose = proseOf(chunks);
  const inProse = new Set(prose.flatMap((p) => p.lines));
  const captions = captionsOf(chunks, inProse);
  if (!captions.length) return [];
  const behind = (p: Box) => captions.some((c) => inside(c, p, 1) && p.y2 - p.y1 < (c.y2 - c.y1) * 3);
  const drawn = paths.filter((p) => !(flat(p) && !p.shaped) && !behind(p));
  // Over its chart or under it, by what is nearest to it; the page's captions stand one way.
  let over = 0;
  for (const c of captions) {
    const beside = [...drawn, ...images].filter((p) => p.x1 < c.x2 && p.x2 > c.x1);
    const down = least(beside, (p) => (p.y2 <= c.y1 + 4 ? c.y1 - p.y2 : Number.POSITIVE_INFINITY));
    const up = least(beside, (p) => (p.y1 >= c.y2 - 4 ? p.y1 - c.y2 : Number.POSITIVE_INFINITY));
    if (down < up) over++;
    else if (up < down) over--;
  }
  if (over <= 0) return [];
  const out: FigureRegion[] = [];
  const rowOf = (c: Box) => captions.filter((o) => Math.abs(o.y2 - c.y2) <= 14);
  const topOf = (c: Box) => Math.max(...rowOf(c).map((o) => o.y2));
  // Row by row, each from left to right.
  for (const c of [...captions].sort((a, b) => topOf(b) - topOf(a) || a.x1 - b.x1)) {
    const row = rowOf(c);
    const right = Math.min(page.width, ...row.filter((o) => o.x1 > c.x1 + 20).map((o) => o.x1 - 3));
    const cell = { x1: c.x1 - 6, x2: right, y1: 0, y2: c.y1 };
    const across = (b: Box) => b.x1 < cell.x2 && b.x2 > cell.x1;
    // As far down as the next name, the table or the text under it, and the note of its source once something is drawn above it.
    cell.y1 = Math.max(
      0,
      ...captions.filter((o) => o.y2 < c.y1 && across(o)).map((o) => o.y2 + 1),
      ...prose.filter((p) => p.y2 < c.y1 && across(p)).map((p) => p.y2 + 1),
      ...tables.filter((t) => t.y2 < c.y1 && across(t)).map((t) => t.y2 + 1),
    );
    const at = (p: Box) => {
      const x = (p.x1 + p.x2) / 2;
      const y = (p.y1 + p.y2) / 2;
      return x > cell.x1 && x < cell.x2 && y > cell.y1 && y < cell.y2;
    };
    for (const s of chunks)
      if (SOURCE_NOTE.test(s.text) && at(s) && drawn.some((p) => at(p) && p.y1 > s.y1))
        cell.y1 = Math.max(cell.y1, s.y2 + 0.5);
    const parts = paths.filter((p) => at(p) && !behind(p) && !(flat(p) && p.x2 - p.x1 > (cell.x2 - cell.x1) * 0.9));
    const shaped = parts.filter((p) => p.shaped && !flat(p)).length;
    const solid = parts.filter((p) => !flat(p)).length;
    if (!(shaped >= 1 && parts.length >= 3) && !bars(parts) && !(solid >= 2 && scaled(chunks, at))) continue;
    // Its axes, its legend and the marks on it stand a little outside what is drawn.
    const words = chunks.filter((d) => at(d) && !inProse.has(d));
    const all = [...parts, ...words];
    const box = {
      x1: Math.max(
        cell.x1,
        least(all, (b) => b.x1),
      ),
      x2: Math.min(
        cell.x2,
        most(all, (b) => b.x2),
      ),
      y1: Math.max(
        cell.y1,
        least(all, (b) => b.y1),
      ),
      y2: Math.min(
        cell.y2,
        most(all, (b) => b.y2),
      ),
    };
    if (box.x2 - box.x1 < 60 || box.y2 - box.y1 < 40) continue;
    out.push({
      ...box,
      kind: 'drawing',
      name: named(c, topOf(c)),
    });
  }
  return out;
}

/**
 * The regions of a page worth cutting out as figures.
 *
 * `chars` is the amount of real text on the page and `tables` where its ruled tables
 * are: a page that is one big image with no text is a scan, and paths that only rule
 * a table are not a drawing. `text` is the page's text, by which charts under names of their own are told
 * apart (namedCharts) and a frame drawn round paragraphs is told from a drawing.
 */
export function figureRegions(
  painted: Painted,
  page: { width: number; height: number },
  chars: number,
  tables: Box[],
  text: readonly Run[] = [],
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
  const chunks = chunksOf(text);
  const charts = namedCharts(chunks, loose, page, tables, out);
  out.push(...charts);
  // A box with paragraphs in it, or a strip of colour behind their lines, is the page's and not a drawing's: what is
  // drawn beside them in the same box is a drawing by itself.
  const paragraphs = proseOf(chunks);
  const rest = loose.filter(
    (p) =>
      !charts.some((n) => inside(p, n, 4)) &&
      !paragraphs.some((t) => inside(t, p, 2) || (!p.shaped && area(shared(p, t) ?? NOWHERE) > area(p) * 0.6)),
  );
  for (const g of mergeBoxes(rest, 10)) {
    const shaped = g.parts.filter((p) => p.shaped).length;
    if (g.x2 - g.x1 < 90 || g.y2 - g.y1 < 60) continue;
    if (shaped < 4 || g.parts.length < 8) continue;
    if (area(g) >= pageArea * 0.85) continue;
    out.push({ ...withAxes(g, chunks), kind: 'drawing' });
  }
  namesBeside(out, chunks);
  return out;
}

/** A line that names a figure: "그림 3. 처리 절차", "<그림 2>", "[사진 1]", "Figure 4". Not one that points to it: "[그림 3]을 참조". */
export const FIGURE_CAPTION =
  /^[<〈[［(（]?\s*(?:그림|사진|도표|도|삽화|차트|Figure|Fig\.?|Chart|Exhibit)\s*\d+(?:\s*[-–.]\s*\d+)?(?:\s*[>〉\]］)）](?!\s?(?:을|를|은|는|이|가|의|에|에서|과|와|으로|로|참조|참고)[\s.)）])|[.:\s](?!\s*(?:참조|참고)))/i;
