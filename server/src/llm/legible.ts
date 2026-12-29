/**
 * A picture drawn at a size the vision model can read its letters at.
 *
 * A vision model sees a picture in tiles of a fixed number of pixels (Qwen3-VL: 32 by 32 to a token), whatever the
 * size of what is printed in it. A screenshot of a post sets its text 13 pixels high, so a tile holds two or three
 * Korean letters, and an 8B model then reads names wrong: at 702 by 757 pixels it read the name of an agency with one
 * syllable dropped and once as another body's name altogether; drawn twice as large the same model read every one of
 * them right.
 *
 * How much larger is told by the letters themselves where the picture holds lines of text. Lines are found as runs of
 * rows with ink between blank rows, in narrow strips down the picture so that columns set side by side do not run
 * together, and the picture is drawn so that a line is READ_LETTER pixels high. Drawn by its shorter side instead, a
 * screenshot of a wide window (2,000 by 947, its text 14 pixels high) came out 1.45 times as large, and the same model
 * wrote its Korean out in Latin letters ("ilda bo ni" for 읽다 보니); with its lines 28 pixels high it read them as
 * written. A picture with no lines to measure, as a photograph has none, is drawn until its shorter side is READ_SIDE
 * pixels. Three times at the most either way: past that nothing is gained.
 *
 * A figure kept without loss (a PNG, a GIF) is drawn larger still, FINE_LETTER to a line, and the edges that drawing it
 * larger smooths are sharpened again. Of 149 rows of tables set in letters 11 to 13 pixels high the model then read 140
 * to 148 wholly right, and 119 to 145 before. A JPEG is not: what sharpening brings out there is the noise its
 * compression left around each letter (89 of 117 rows right as it was, 77 so).
 *
 * The blank margin around what a picture draws is cut away first: it costs pixels and says nothing. A picture that
 * would then be too large for the model's window beside the transcript is read in bands, whatever its proportions,
 * each cut where a row of the picture is blank, between two lines of text; one so wide that a band would hold only a
 * few lines is drawn smaller instead.
 */

/** The shorter side a picture with no lines of text to measure is drawn to, at least, for reading. */
export const READ_SIDE = 1400;
/** The height a line of text is drawn to for reading, in pixels: about one of the model's tiles to a letter. */
export const READ_LETTER = 28;
/** Drawn larger by this much at the most. */
export const READ_MAX_SCALE = 3;
/** The same for a figure kept without loss, and how much its edges are sharpened after (none: 0). */
export const FINE_LETTER = 40;
export const FINE_MAX_SCALE = 4;
const FINE_EDGES = 0.9;
/** A row or column drawn on along this share of its length is a rule of a table, not a line of its text. */
const RULE_INK = 0.6;
/** Lines of text this many rows high count as printed (a small letter in a narrow strip is not as high as its line). */
const PRINTED_MIN = 3;
/** Pixels in one picture shown to the model, at the most: about 3,900 tokens of Qwen3-VL, a quarter of its window. */
export const READ_MAX_PIXELS = 4_000_000;
/** A picture with no lines measured is read in bands only when it is this many times taller than wide. */
const TALL = 1.6;
/** Bands are read only when they draw letters this much larger than the whole picture would be drawn. */
const BAND_GAIN = 1.15;
/** A band holds this many lines of text at the least (a line and the space under it: twice its letters' height). */
const BAND_LINES = 8;
/** How far from an even cut a band may end, as a share of a band's height, to end on a blank row. */
const CUT_SLACK = 0.2;
/** Strips a picture is measured in, down its width. */
const STRIPS = 6;
/** Runs of ink this many rows high are counted as lines of text; shorter is a rule or noise, taller a picture. */
const LINE_MIN = 4;
const LINE_MAX = 160;
/** Lines of text found, at the least, for their height to be trusted. */
const LINES_MIN = 6;
/** A strip with fewer blank rows than this share is a picture's (a photograph's texture), not lines of text. */
const BLANK_MIN = 0.25;
/** A margin is cut away only when that leaves less than this share of the picture. */
const TRIM_BELOW = 0.85;
/** A row or column with less drawn on it than this share of its length is blank, for finding the margin. */
const EDGE_INK = 0.005;
/** A run along the edge this thin (a share of the side), set off by a blank this wide, is a frame, not what is drawn. */
const EDGE_THIN = 0.015;
const EDGE_GAP = 0.03;
/** A frame touches the edge: it starts within this many rows or columns of it. */
const EDGE_TOUCH = 2;

/** How much larger a picture is to be drawn for its letters to be read, before the model's window is counted. Pure. */
export function wantedScale(width: number, height: number, letter?: number, fine = false): number {
  const up = letter ? (fine ? FINE_LETTER : READ_LETTER) / letter : READ_SIDE / Math.max(1, Math.min(width, height));
  return Math.min(fine ? FINE_MAX_SCALE : READ_MAX_SCALE, Math.max(1, up));
}

/** The scale at which the whole picture fills the model's window. */
const fitting = (width: number, height: number) => Math.sqrt(READ_MAX_PIXELS / Math.max(1, width * height));

/** How much larger (above 1) or smaller a picture of this size is drawn when it is read whole. Pure. */
export function readingScale(width: number, height: number, letter?: number, fine = false): number {
  return Math.min(wantedScale(width, height, letter, fine), fitting(width, height));
}

/**
 * Where a picture is cut into bands, as rows of the picture (none: it is read whole), and the scale each band is drawn
 * at. `ink` says how much is drawn on each row: a band ends on the emptiest row near an even cut. `letter`: the height
 * of its lines of text, when they were measured. Pure.
 */
export function bandsOf(
  width: number,
  height: number,
  ink: readonly number[],
  letter?: number,
): { cuts: number[]; scale: number } {
  const whole = readingScale(width, height, letter);
  let scale = wantedScale(width, height, letter);
  if (scale <= whole * BAND_GAIN || (!letter && height < width * TALL)) return { cuts: [], scale: whole };
  // A band holds enough lines to be read as text: a picture too wide for that at the scale wanted is drawn smaller.
  if (letter) scale = Math.min(scale, Math.sqrt(READ_MAX_PIXELS / (width * 2 * letter * BAND_LINES)));
  if (scale <= whole * BAND_GAIN) return { cuts: [], scale: whole };
  const cuts = cutsInto(Math.ceil((width * height * scale * scale) / READ_MAX_PIXELS), height, ink);
  const edges = [0, ...cuts, height];
  const tallest = Math.max(...edges.slice(1).map((end, i) => end - edges[i]!));
  // The band that came out tallest still fits the model's window.
  return { cuts, scale: Math.min(scale, Math.sqrt(READ_MAX_PIXELS / (width * tallest))) };
}

/** The rows a picture is cut at into `n` bands: the emptiest near each even cut. Pure. */
function cutsInto(n: number, height: number, ink: readonly number[]): number[] {
  const step = height / n;
  const slack = Math.floor(step * CUT_SLACK);
  const cuts: number[] = [];
  for (let k = 1; k < n; k++) {
    const aim = Math.round(step * k);
    let best = aim;
    for (let y = Math.max(1, aim - slack); y <= Math.min(height - 1, aim + slack); y++)
      if (
        (ink[y] ?? 0) < (ink[best] ?? 0) ||
        ((ink[y] ?? 0) === (ink[best] ?? 0) && Math.abs(y - aim) < Math.abs(best - aim))
      )
        best = y;
    cuts.push(best);
  }
  return cuts;
}

/**
 * The height of a picture's lines of text, in its own pixels, from how much is drawn on each row of each strip down
 * it: the middle height of the runs of drawn rows between blank ones. None when too few lines are found to trust, as
 * in a photograph, whose strips have hardly a blank row. Pure.
 */
export function letterHeight(strips: readonly (readonly number[])[]): number | undefined {
  const runs: number[] = [];
  for (const rows of strips) {
    if (rows.length === 0 || rows.filter((n) => n === 0).length < rows.length * BLANK_MIN) continue;
    let run = 0;
    for (const n of [...rows, 0]) {
      if (n > 0) run++;
      else {
        if (run >= LINE_MIN && run <= LINE_MAX) runs.push(run);
        run = 0;
      }
    }
  }
  if (runs.length < LINES_MIN) return undefined;
  runs.sort((a, b) => a - b);
  return runs[Math.floor(runs.length / 2)];
}

/**
 * How many lines of text stand one under another in a picture, from how much is drawn on each row of each strip down
 * it with the rules of a table left out: the most runs of drawn rows any strip has. A table read with fewer rows than
 * this lost one, or sets some of its cells in several lines. Pure.
 */
export function printedLines(strips: readonly (readonly number[])[]): number {
  let most = 0;
  for (const rows of strips) {
    if (rows.length === 0 || rows.filter((n) => n === 0).length < rows.length * BLANK_MIN) continue;
    let lines = 0;
    let run = 0;
    for (const n of [...rows, 0]) {
      if (n > 0) run++;
      else {
        if (run >= PRINTED_MIN && run <= LINE_MAX) lines++;
        run = 0;
      }
    }
    most = Math.max(most, lines);
  }
  return most;
}

/** The lines of text one under another in a picture (`printedLines`); 0 where it cannot be opened or none are found. */
export async function linesIn(image: Picture): Promise<number> {
  const { loadImage } = await import('@napi-rs/canvas');
  try {
    return printedLines((await inkOf(await loadImage(Buffer.from(image.data)))).unruled);
  } catch {
    return 0;
  }
}

/** A part of a picture, in its pixels. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Where what is drawn along one side of a picture starts, from `drawn` (how much is drawn on each row or column, in
 * order from that side): past a thin run touching the very edge that a wide blank stands between it and the rest, as
 * a window's frame or a scroll bar stands. A last line of text has a margin under it, and stays. -1 when nothing is
 * drawn. Pure.
 */
function firstDrawn(drawn: readonly number[], least: number): number {
  const at = (from: number) => {
    for (let i = from; i < drawn.length; i++) if (drawn[i]! > least) return i;
    return -1;
  };
  const thin = Math.max(2, Math.round(drawn.length * EDGE_THIN));
  const gap = Math.max(4, Math.round(drawn.length * EDGE_GAP));
  const start = at(0);
  if (start < 0 || start > EDGE_TOUCH) return start;
  let end = start;
  while (end < drawn.length && drawn[end]! > least) end++;
  const next = at(end);
  return end - start > thin || next < 0 || next - end < gap ? start : next;
}

/**
 * What a picture draws, less the blank margin around it, with a little of the margin kept. `rows` and `cols` say how
 * much is drawn on each row and each column (`cols` measured across `across` columns standing for the picture's
 * width); a row or column with hardly anything drawn on it is blank. The whole picture when the margin is narrow or
 * nothing is drawn. Pure.
 */
export function contentBox(
  rows: readonly number[],
  cols: readonly number[],
  width: number,
  height: number,
  across = cols.length,
): Box {
  const whole = { x: 0, y: 0, w: width, h: height };
  const top = firstDrawn(rows, cols.length * EDGE_INK);
  const left = firstDrawn(cols, rows.length * EDGE_INK);
  if (top < 0 || left < 0) return whole;
  const bottom = rows.length - firstDrawn([...rows].reverse(), cols.length * EDGE_INK);
  const right = cols.length - firstDrawn([...cols].reverse(), rows.length * EDGE_INK);
  const pad = Math.round(Math.max(8, 0.01 * Math.max(width, height)));
  const per = width / Math.max(1, across);
  const x = Math.max(0, Math.floor(left * per) - pad);
  const y = Math.max(0, top - pad);
  const w = Math.min(width, Math.ceil(right * per) + pad) - x;
  const h = Math.min(height, bottom + pad) - y;
  return w * h < width * height * TRIM_BELOW ? { x, y, w, h } : whole;
}

type Picture = { mime: string; data: Uint8Array };

/**
 * The picture as the model is shown it: one picture, or the bands of a large one in reading order. A picture already
 * the size it would be drawn at, with no margin to cut, is passed as it is; one this process cannot open is too.
 * `halves`: in two bands whatever its size, for a table whose rows run together when it is read whole.
 */
export async function legible(image: Picture, opts: { bands: boolean; halves?: boolean }): Promise<Picture[]> {
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  let img: Awaited<ReturnType<typeof loadImage>>;
  try {
    img = await loadImage(Buffer.from(image.data));
  } catch {
    return [image];
  }
  const { width, height } = img;
  if (!width || !height) return [image];
  const ink = await inkOf(img);
  const box = contentBox(ink.rows, ink.cols, width, height);
  const letter = letterHeight(ink.strips.map((s) => s.slice(box.y, box.y + box.h)));
  const photo = image.mime === 'image/jpeg';
  const drawn = ink.rows.slice(box.y, box.y + box.h);
  const { scale, cuts } = opts.halves
    ? { cuts: cutsInto(2, box.h, drawn), scale: readingScale(box.w, box.h, letter, !photo) }
    : opts.bands
      ? bandsOf(box.w, box.h, drawn, letter)
      : { cuts: [], scale: readingScale(box.w, box.h, letter, !photo) };
  const trimmed = box.w !== width || box.h !== height;
  if (cuts.length === 0 && !trimmed && Math.abs(scale - 1) < 0.05) return [image];
  const edges = [0, ...cuts, box.h];
  return edges.slice(1).map((end, i) => {
    const top = edges[i]!;
    const w = Math.max(1, Math.round(box.w * scale));
    const h = Math.max(1, Math.round((end - top) * scale));
    const c = createCanvas(w, h);
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    // A transparent picture is read on white, as it is shown.
    g.fillStyle = '#fff';
    g.fillRect(0, 0, w, h);
    g.drawImage(img, box.x, box.y + top, box.w, end - top, 0, 0, w, h);
    if (!photo && !opts.bands && scale > 1.2) {
      const page = g.getImageData(0, 0, w, h);
      sharpen(page.data, w, h, Math.max(1, Math.round(scale * 0.6)), FINE_EDGES);
      g.putImageData(page, 0, 0);
    }
    // A photograph stays a JPEG; a screenshot or a scan keeps its sharp edges as a PNG.
    return photo
      ? { mime: 'image/jpeg', data: new Uint8Array(c.toBuffer('image/jpeg', 92)) }
      : { mime: 'image/png', data: new Uint8Array(c.toBuffer('image/png')) };
  });
}

/**
 * The edges of a picture (`px`, four bytes to a pixel) made sharp again in place: each pixel moved away from the mean
 * brightness of those within `reach` of it, by `much` of the difference. Pure but for `px`.
 */
export function sharpen(px: Uint8ClampedArray, w: number, h: number, reach: number, much: number): void {
  const lum = new Float32Array(w * h);
  for (let i = 0; i < lum.length; i++) lum[i] = (px[i * 4]! * 299 + px[i * 4 + 1]! * 587 + px[i * 4 + 2]! * 114) / 1000;
  const mean = boxMean(boxMean(lum, w, h, reach, 1, w), h, w, reach, w, 1);
  for (let i = 0; i < lum.length; i++) {
    const add = much * (lum[i]! - mean[i]!);
    for (let c = 0; c < 3; c++) px[i * 4 + c] = px[i * 4 + c]! + add;
  }
}

/** The mean of each value and those within `reach` of it along one side: `step` apart in lines `next` apart. */
function boxMean(v: Float32Array, along: number, lines: number, reach: number, step: number, next: number) {
  const out = new Float32Array(v.length);
  const at = (i: number) => Math.max(0, Math.min(along - 1, i));
  for (let l = 0; l < lines; l++) {
    const from = l * next;
    let sum = 0;
    for (let k = -reach; k <= reach; k++) sum += v[from + at(k) * step]!;
    for (let i = 0; i < along; i++) {
      out[from + i * step] = sum / (2 * reach + 1);
      sum += v[from + at(i + reach + 1) * step]! - v[from + at(i - reach) * step]!;
    }
  }
  return out;
}

/**
 * How much differs from the picture's own colour: on each row, on each row of each of STRIPS strips down it (`strips`,
 * and `unruled` with a table's rules left out), and in each column. A blank row between lines is near 0. Rows are
 * counted at the picture's own height, where a line's height is told; across, at most 800 columns stand for its width,
 * enough to tell where columns of text stand.
 */
async function inkOf(
  img: import('@napi-rs/canvas').Image,
): Promise<{ rows: number[]; strips: number[][]; unruled: number[][]; cols: number[] }> {
  const { createCanvas } = await import('@napi-rs/canvas');
  const { width, height } = img;
  const w = Math.min(width, 800);
  const c = createCanvas(w, height);
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, w, height);
  g.drawImage(img, 0, 0, width, height, 0, 0, w, height);
  const px = g.getImageData(0, 0, w, height).data;
  const lum = (o: number) => (px[o]! * 299 + px[o + 1]! * 587 + px[o + 2]! * 114) / 1000;
  // The picture's own colour: the commonest brightness, in steps of 8.
  const counts = new Array<number>(33).fill(0);
  for (let o = 0; o < px.length; o += 4 * 7) counts[Math.round(lum(o) / 8)]!++;
  const ground = counts.indexOf(Math.max(...counts)) * 8;
  const rows = new Array<number>(height).fill(0);
  const cols = new Array<number>(w).fill(0);
  const strips = Array.from({ length: STRIPS }, () => new Array<number>(height).fill(0));
  const drawn = (x: number, y: number) => Math.abs(lum((y * w + x) * 4) - ground) > 40;
  const strip = (x: number) => Math.min(STRIPS - 1, Math.floor((x * STRIPS) / w));
  for (let y = 0; y < height; y++)
    for (let x = 0; x < w; x++)
      if (drawn(x, y)) {
        rows[y]!++;
        cols[x]!++;
        strips[strip(x)]![y]!++;
      }
  const unruled = Array.from({ length: STRIPS }, () => new Array<number>(height).fill(0));
  for (let y = 0; y < height; y++) {
    if (rows[y]! > w * RULE_INK) continue;
    for (let x = 0; x < w; x++) if (cols[x]! <= height * RULE_INK && drawn(x, y)) unruled[strip(x)]![y]!++;
  }
  return { rows, strips, unruled, cols };
}
