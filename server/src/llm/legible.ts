/**
 * A picture drawn at a size the vision model can read its letters at.
 *
 * A vision model sees a picture in tiles of a fixed number of pixels (Qwen3-VL: 32 by 32 to a token), whatever the
 * size of what is printed in it. A screenshot of a post sets its text 13 pixels high, so a tile holds two or three
 * Korean letters, and an 8B model then reads names wrong: at 702 by 757 pixels it read the name of an
 * agency with one syllable dropped and once as another body's name altogether, 결심 as "검사"; drawn twice as large the same model read
 * every one of them right. So a picture is drawn larger until its shorter side is READ_SIDE pixels (three times at
 * the most: past that nothing is gained), and smaller where it would not fit the model's window beside the transcript.
 * A picture much taller than it is wide (a long screenshot, a scrolled page) is not shrunk to fit: it is read in
 * bands, each cut where a row of the picture is blank, between two lines of text, and each band drawn at full size.
 */

/** The shorter side a picture is drawn to, at least, for reading. */
export const READ_SIDE = 1400;
/** Drawn larger by this much at the most. */
export const READ_MAX_SCALE = 3;
/** Pixels in one picture shown to the model, at the most: about 3,900 tokens of Qwen3-VL, a quarter of its window. */
export const READ_MAX_PIXELS = 4_000_000;
/** A picture this many times taller than wide is read in bands rather than drawn smaller. */
const TALL = 1.6;
/** How far from an even cut a band may end, as a share of a band's height, to end on a blank row. */
const CUT_SLACK = 0.2;

/** Whether a picture is too tall to read whole at a legible size, and is read in bands. Pure. */
export function readInBands(width: number, height: number): boolean {
  const up = Math.min(READ_MAX_SCALE, Math.max(1, READ_SIDE / Math.max(1, Math.min(width, height))));
  return height >= width * TALL && width * height * up * up > READ_MAX_PIXELS;
}

/** How much larger (above 1) or smaller a picture of this size is drawn for reading. Pure. */
export function readingScale(width: number, height: number): number {
  const up = Math.min(READ_MAX_SCALE, Math.max(1, READ_SIDE / Math.max(1, Math.min(width, height))));
  return Math.min(up, Math.sqrt(READ_MAX_PIXELS / Math.max(1, width * height)));
}

/**
 * Where a tall picture is cut into bands, as rows of the picture (none: it is read whole), and the scale each band is
 * drawn at. `ink` says how much is drawn on each row: a band ends on the emptiest row near an even cut. Pure.
 */
export function bandsOf(width: number, height: number, ink: readonly number[]): { cuts: number[]; scale: number } {
  if (!readInBands(width, height)) return { cuts: [], scale: readingScale(width, height) };
  const up = Math.min(READ_MAX_SCALE, Math.max(1, READ_SIDE / Math.max(1, Math.min(width, height))));
  const n = Math.ceil((width * height * up * up) / READ_MAX_PIXELS);
  // Bands a little shorter than an even share, so that one ending a little late still fits.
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
  const edges = [0, ...cuts, height];
  const tallest = Math.max(...edges.slice(1).map((end, i) => end - edges[i]!));
  // The band that came out tallest still fits the model's window.
  return { cuts, scale: Math.min(up, Math.sqrt(READ_MAX_PIXELS / (width * tallest))) };
}

type Picture = { mime: string; data: Uint8Array };

/**
 * The picture as the model is shown it: one picture, or the bands of a tall one in reading order. A picture already
 * the size it would be drawn at is passed as it is; one this process cannot open is too.
 */
export async function legible(image: Picture, opts: { bands: boolean }): Promise<Picture[]> {
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  let img: Awaited<ReturnType<typeof loadImage>>;
  try {
    img = await loadImage(Buffer.from(image.data));
  } catch {
    return [image];
  }
  const { width, height } = img;
  if (!width || !height) return [image];
  const plan = opts.bands && readInBands(width, height) ? bandsOf(width, height, await inkByRow(img)) : null;
  const scale = plan ? plan.scale : readingScale(width, height);
  const cuts = plan?.cuts ?? [];
  if (cuts.length === 0 && Math.abs(scale - 1) < 0.05) return [image];
  const photo = image.mime === 'image/jpeg';
  const edges = [0, ...cuts, height];
  return edges.slice(1).map((end, i) => {
    const top = edges[i]!;
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round((end - top) * scale));
    const c = createCanvas(w, h);
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    // A transparent picture is read on white, as it is shown.
    g.fillStyle = '#fff';
    g.fillRect(0, 0, w, h);
    g.drawImage(img, 0, top, width, end - top, 0, 0, w, h);
    // A photograph stays a JPEG; a screenshot or a scan keeps its sharp edges as a PNG.
    return photo
      ? { mime: 'image/jpeg', data: new Uint8Array(c.toBuffer('image/jpeg', 92)) }
      : { mime: 'image/png', data: new Uint8Array(c.toBuffer('image/png')) };
  });
}

/** How much differs from the page's own colour on each row of a picture: a blank row between lines is near 0. */
async function inkByRow(img: import('@napi-rs/canvas').Image): Promise<number[]> {
  const { createCanvas } = await import('@napi-rs/canvas');
  const { width, height } = img;
  // Read across at most 400 pixels: enough to tell a blank row, and a tall picture is read quickly.
  const w = Math.min(width, 400);
  const c = createCanvas(w, height);
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, w, height);
  g.drawImage(img, 0, 0, width, height, 0, 0, w, height);
  const px = g.getImageData(0, 0, w, height).data;
  const lum = (o: number) => (px[o]! * 299 + px[o + 1]! * 587 + px[o + 2]! * 114) / 1000;
  // The page's colour: the commonest brightness, in steps of 8.
  const counts = new Array<number>(33).fill(0);
  for (let o = 0; o < px.length; o += 4 * 7) counts[Math.round(lum(o) / 8)]!++;
  const ground = counts.indexOf(Math.max(...counts)) * 8;
  const ink: number[] = [];
  for (let y = 0; y < height; y++) {
    let n = 0;
    for (let x = 0; x < w; x++) if (Math.abs(lum((y * w + x) * 4) - ground) > 40) n++;
    ink.push(n);
  }
  return ink;
}
