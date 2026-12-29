/**
 * Pictures inside documents.
 *
 * Every parser hands the pictures it finds to a FigureSink. The sink decides what is
 * worth keeping, turns it into something a browser can show, and gives back a line
 * to put in the reading order where the picture was. Bytes are kept once per
 * distinct picture, under the hash of what is stored.
 */
import { createHash } from 'node:crypto';
import { words } from '../content/index.ts';
import type { Figure, Line, StoredImage } from './types.ts';

type Canvas = typeof import('@napi-rs/canvas');
let canvasModule: Promise<Canvas> | undefined;
export const canvas = (): Promise<Canvas> => (canvasModule ??= import('@napi-rs/canvas'));

export type ImageType = 'png' | 'jpeg' | 'gif' | 'webp' | 'bmp' | 'tiff' | 'avif' | 'heif' | 'emf' | 'wmf' | 'svg';

/** What the bytes are, whatever the file name says. */
export function sniffImage(b: Uint8Array): ImageType | undefined {
  if (b.length < 12) return undefined;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'gif';
  if (
    b[0] === 0x52 &&
    b[1] === 0x49 &&
    b[2] === 0x46 &&
    b[3] === 0x46 &&
    b[8] === 0x57 &&
    b[9] === 0x45 &&
    b[10] === 0x42 &&
    b[11] === 0x50
  )
    return 'webp';
  if (b[0] === 0x42 && b[1] === 0x4d) return 'bmp';
  if (
    (b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0x00) ||
    (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0x00 && b[3] === 0x2a)
  )
    return 'tiff';
  // AVIF and HEIF: a file type box, whose brands say how the picture in it is written.
  if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
    const end = Math.min(b.length, 256, b[2]! * 256 + b[3]!);
    const brands = Buffer.from(b.subarray(8, end)).toString('latin1');
    if (/avi[fs]/.test(brands)) return 'avif';
    if (/hei[cxms]|hev[cxms]|mif1|msf1/.test(brands)) return 'heif';
    return undefined;
  }
  // EMF: record type 1, and " EMF" at offset 40. WMF: placeable header, or a bare metafile header.
  if (
    b[0] === 0x01 &&
    b[1] === 0x00 &&
    b[2] === 0x00 &&
    b[3] === 0x00 &&
    b.length > 44 &&
    b[40] === 0x20 &&
    b[41] === 0x45 &&
    b[42] === 0x4d &&
    b[43] === 0x46
  )
    return 'emf';
  if (b[0] === 0xd7 && b[1] === 0xcd && b[2] === 0xc6 && b[3] === 0x9a) return 'wmf';
  if ((b[0] === 0x01 || b[0] === 0x02) && b[1] === 0x00 && b[2] === 0x09 && b[3] === 0x00) return 'wmf';
  const head = Buffer.from(b.subarray(0, 256)).toString('latin1');
  if (
    /<svg[\s>]/i.test(head) ||
    (/^\s*<\?xml/.test(head) && /<svg/i.test(Buffer.from(b.subarray(0, 2048)).toString('latin1')))
  )
    return 'svg';
  return undefined;
}

export const sha256Hex = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

/**
 * The most pixels a picture may have to be opened: 100 million, a page scanned at 1200 dpi. A picture is opened at its
 * full size, four bytes a pixel, outside the reading's heap limit, before it is made smaller; a file of a few kilobytes
 * can say it is 60,000 pixels square, which is 14 GB opened.
 */
export const MAX_OPENED_PIXELS = 100_000_000;

/**
 * How many pixels a picture says it has, read from its header without opening it; undefined where the header does not
 * say (a decoder then refuses it, as it refuses a broken file).
 */
export function pixelsOf(b: Uint8Array, type: ImageType): number | undefined {
  const at = (o: number, n: number, little: boolean) => {
    let v = 0;
    for (let i = 0; i < n; i++) v += b[o + (little ? i : n - 1 - i)]! * 256 ** i;
    return v;
  };
  if (b.length < 30) return undefined;
  if (type === 'png') return at(16, 4, false) * at(20, 4, false);
  if (type === 'gif') return at(6, 2, true) * at(8, 2, true);
  if (type === 'bmp') return at(18, 4, true) * Math.abs(at(22, 4, true) | 0);
  if (type === 'webp') {
    const chunk = String.fromCharCode(b[12]!, b[13]!, b[14]!, b[15]!);
    if (chunk === 'VP8X') return (1 + at(24, 3, true)) * (1 + at(27, 3, true));
    if (chunk === 'VP8L') return (1 + (at(21, 2, true) & 0x3fff)) * (1 + ((at(22, 3, true) >> 6) & 0x3fff));
    if (chunk === 'VP8 ') return (at(26, 2, true) & 0x3fff) * (at(28, 2, true) & 0x3fff);
    return undefined;
  }
  if (type === 'avif' || type === 'heif') {
    // The size of each picture in the file, a tile of a large one among them, is in a box of its own; the largest is the picture's.
    const head = Buffer.from(b.subarray(0, 1 << 16));
    let most: number | undefined;
    for (let o = head.indexOf('ispe'); o >= 0 && o + 16 <= head.length; o = head.indexOf('ispe', o + 4))
      most = Math.max(most ?? 0, at(o + 8, 4, false) * at(o + 12, 4, false));
    return most;
  }
  if (type === 'jpeg') {
    // The frame header (SOF0 to SOF15, but DHT, JPG and DAC, which share the range) gives the height, then the width.
    for (let o = 2; o + 9 < b.length; ) {
      if (b[o] !== 0xff) return undefined;
      const marker = b[o + 1]!;
      if (marker === 0xff) {
        o++;
        continue;
      }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
        return at(o + 5, 2, false) * at(o + 7, 2, false);
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        o += 2;
        continue;
      }
      o += 2 + at(o + 2, 2, false);
    }
  }
  return undefined;
}

/**
 * How a photograph says it was held, 1 to 8 (Exif): 1 is upright. Whoever only looks at its pixels sees one that was
 * not on its side, so it is kept turned upright.
 */
export function heldAs(b: Uint8Array): number {
  const head = Buffer.from(b.subarray(0, 1 << 16));
  const start = head.indexOf('Exif\0\0');
  if (start < 0 || b[0] !== 0xff || b[1] !== 0xd8) return 1;
  const tiff = start + 6;
  const little = head[tiff] === 0x49;
  const u16 = (o: number) => (o + 2 > head.length ? 0 : little ? head.readUInt16LE(o) : head.readUInt16BE(o));
  const u32 = (o: number) => (o + 4 > head.length ? 0 : little ? head.readUInt32LE(o) : head.readUInt32BE(o));
  const ifd = tiff + u32(tiff + 4);
  for (let i = 0, n = Math.min(u16(ifd), 200); i < n; i++)
    if (u16(ifd + 2 + i * 12) === 0x0112) {
      const v = u16(ifd + 10 + i * 12);
      return v >= 1 && v <= 8 ? v : 1;
    }
  return 1;
}

/** Longest side kept. Enough to read small print in a scanned table; more only costs storage and model input. */
const MAX_SIDE = 2000;
/** Smaller than this on either side is an icon, a bullet or a rule, not a figure. */
const MIN_SIDE = 64;
const MIN_AREA = 12_000;

/** A pixel this far from the picture's commonest colour, in any channel, is something drawn, not its ground. */
const INK_STEP = 24;
/**
 * A figure with less of its area drawn than this shows nothing: a white box, an empty frame, a page
 * number alone. Read by the vision model, such a picture came back as "a blank image", and a page
 * written from it said so ("[3]의 그림에는 …"): ten of 624 figures of a set of Korean reports.
 */
const BLANK_INK = 0.002;
/** The most pixels looked at to tell; a larger picture is reduced first, averaging, so a thin line still counts. */
const BLANK_PIXELS = 4_000_000;

/** The bin of 16 levels a channel a pixel's colour falls in. */
const binOf = (p: Uint8Array | Uint8ClampedArray, o: number) =>
  ((p[o]! >> 4) << 8) | ((p[o + 1]! >> 4) << 4) | (p[o + 2]! >> 4);

/**
 * Whether pixels (RGBA, alpha already laid on a ground) show nothing: all but a sliver of them of one
 * colour. Colour and not lightness: black on dark blue differs by little light and is still drawn. Pure.
 */
export function blankPixels(rgba: Uint8Array | Uint8ClampedArray): boolean {
  const n = rgba.length >> 2;
  if (n === 0) return true;
  const bins = new Uint32Array(4096);
  for (let o = 0; o < rgba.length; o += 4) bins[binOf(rgba, o)]!++;
  let ground = 0;
  for (let b = 1; b < bins.length; b++) if (bins[b]! > bins[ground]!) ground = b;
  // The ground's colour is the mean of its bin, not the bin's middle: eight levels off would move the step.
  let r = 0;
  let g = 0;
  let b = 0;
  for (let o = 0; o < rgba.length; o += 4)
    if (binOf(rgba, o) === ground) {
      r += rgba[o]!;
      g += rgba[o + 1]!;
      b += rgba[o + 2]!;
    }
  const k = bins[ground]!;
  r /= k;
  g /= k;
  b /= k;
  let ink = 0;
  for (let o = 0; o < rgba.length; o += 4)
    if (Math.max(Math.abs(rgba[o]! - r), Math.abs(rgba[o + 1]! - g), Math.abs(rgba[o + 2]! - b)) > INK_STEP) ink++;
  return ink < n * BLANK_INK;
}

/** Whether a picture shows nothing (blankPixels), drawn on white as a page shows it. */
export async function isBlank(
  image: import('@napi-rs/canvas').Image | import('@napi-rs/canvas').Canvas,
  width: number,
  height: number,
): Promise<boolean> {
  const { createCanvas } = await canvas();
  const scale = Math.min(1, Math.sqrt(BLANK_PIXELS / Math.max(1, width * height)));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const c = createCanvas(w, h);
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.fillStyle = '#fff';
  g.fillRect(0, 0, w, h);
  g.drawImage(image, 0, 0, w, h);
  return blankPixels(g.getImageData(0, 0, w, h).data);
}

export interface AddOptions {
  caption?: string;
  page?: number;
  scan?: boolean;
  /** Keep the picture whatever its size (a page rendered on purpose). */
  force?: boolean;
  /**
   * A picture in a table's cell (cell-pictures.ts): a tick or a flag is the cell's content however small, so only
   * a speck is too small.
   */
  cell?: boolean;
}

/** The least side of a picture in a table's cell, in pixels: a 16-pixel icon is a cell's content, a 6-pixel dot is not. */
const CELL_MIN_SIDE = 12;

export class FigureSink {
  readonly media = new Map<string, StoredImage>();
  readonly skipped = { vector: 0, small: 0, blank: 0, unreadable: 0 };

  /**
   * Take a picture. Returns the line that stands for it, or undefined when it is not
   * kept: too small to be content, blank, a vector format nothing here can draw, or broken.
   * A page given whole (`scan`, `force`) is kept blank or not: its reader says what is on it.
   */
  async add(data: Uint8Array, opts: AddOptions = {}): Promise<Line | undefined> {
    const type = sniffImage(data);
    if (!type) {
      this.skipped.unreadable++;
      return undefined;
    }
    if (type === 'emf' || type === 'wmf' || type === 'tiff' || type === 'heif') {
      // Windows metafiles, TIFF and HEIF need a converter this process does not have.
      if (type === 'tiff' || type === 'heif') this.skipped.unreadable++;
      else this.skipped.vector++;
      return undefined;
    }
    if ((pixelsOf(data, type) ?? 0) > MAX_OPENED_PIXELS) {
      this.skipped.unreadable++;
      return undefined;
    }
    let stored: StoredImage;
    try {
      const { loadImage, createCanvas } = await canvas();
      const img = await loadImage(Buffer.from(data));
      const w = img.width;
      const h = img.height;
      if (!w || !h) throw new Error('no size');
      const small = opts.cell ? Math.min(w, h) < CELL_MIN_SIDE : Math.min(w, h) < MIN_SIDE || w * h < MIN_AREA;
      if (!opts.force && small) {
        this.skipped.small++;
        return undefined;
      }
      if (!opts.force && !opts.scan && (await isBlank(img, w, h))) {
        this.skipped.blank++;
        return undefined;
      }
      const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
      const photo = type === 'jpeg' || type === 'avif';
      const asIs = type === 'png' || type === 'gif' || type === 'webp' || (type === 'jpeg' && heldAs(data) === 1);
      if (scale === 1 && asIs) {
        stored = { data, mime: `image/${type}`, width: w, height: h };
      } else {
        const cw = Math.max(1, Math.round(w * scale));
        const ch = Math.max(1, Math.round(h * scale));
        const c = createCanvas(cw, ch);
        const g = c.getContext('2d');
        // Photographs stay JPEG; everything else may have sharp edges or transparency.
        if (photo) {
          g.fillStyle = '#fff';
          g.fillRect(0, 0, cw, ch);
        }
        g.drawImage(img, 0, 0, cw, ch);
        stored = photo
          ? { data: new Uint8Array(c.toBuffer('image/jpeg', 86)), mime: 'image/jpeg', width: cw, height: ch }
          : { data: new Uint8Array(c.toBuffer('image/png')), mime: 'image/png', width: cw, height: ch };
      }
    } catch {
      this.skipped.unreadable++;
      return undefined;
    }
    return this.keep(stored, opts);
  }

  /** Take pixels drawn by the caller (a rendered page or a crop of one). */
  keep(stored: StoredImage, opts: AddOptions = {}): Line {
    const hash = sha256Hex(stored.data);
    if (!this.media.has(hash)) this.media.set(hash, stored);
    const caption = opts.caption?.replace(/\s+/g, ' ').trim();
    const figure: Figure = {
      hash,
      mime: stored.mime,
      width: stored.width,
      height: stored.height,
      ...(caption ? { caption } : {}),
      ...(opts.scan ? { scan: true } : {}),
    };
    return { text: caption ?? '', ...(opts.page !== undefined ? { page: opts.page } : {}), figure };
  }

  warnings(): string[] {
    const out: string[] = [];
    if (this.skipped.vector) out.push(words.parse.picturesVector(this.skipped.vector));
    if (this.skipped.unreadable) out.push(words.parse.picturesUnreadable(this.skipped.unreadable));
    return out;
  }
}

/**
 * Drop pictures that are furniture: the same picture on many pages is a logo, a
 * letterhead or a slide background, not something a page says.
 */
export function dropRepeatedFigures(lines: Line[], pageCount?: number): Line[] {
  const pagesOf = new Map<string, Set<number>>();
  const timesOf = new Map<string, number>();
  for (const l of lines) {
    if (!l.figure || l.figure.scan) continue;
    timesOf.set(l.figure.hash, (timesOf.get(l.figure.hash) ?? 0) + 1);
    if (l.page !== undefined) pagesOf.set(l.figure.hash, (pagesOf.get(l.figure.hash) ?? new Set()).add(l.page));
  }
  const pages = pageCount ?? Math.max(0, ...lines.map((l) => l.page ?? 0));
  const furniture = new Set<string>();
  for (const [hash, n] of timesOf) {
    const on = pagesOf.get(hash)?.size ?? 0;
    if (on >= 3 && on >= pages * 0.3) furniture.add(hash);
    else if (on === 0 && n >= 4) furniture.add(hash);
  }
  return furniture.size ? lines.filter((l) => !l.figure || !furniture.has(l.figure.hash)) : lines;
}
