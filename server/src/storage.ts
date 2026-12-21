import { createReadStream } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { config } from './config.ts';

/** Original files are stored content-addressed and never modified. */
export function storageKeyFor(sha: string, format: string): string {
  return `files/${sha.slice(0, 2)}/${sha}.${format}`;
}

/** Pictures taken out of documents, by the hash of their bytes. */
export function mediaKeyFor(sha: string, mime: string): string {
  const ext = mime === 'image/jpeg' ? 'jpg' : (mime.split('/')[1] ?? 'bin');
  return `media/${sha.slice(0, 2)}/${sha}.${ext}`;
}

export async function putFile(key: string, data: Uint8Array): Promise<void> {
  const path = resolve(config.dataDir, key);
  await mkdir(dirname(path), { recursive: true });
  // Written only where nothing is: a key names its content, so a file already there is the same.
  await writeFile(path, data, { flag: 'wx' }).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'EEXIST') throw e;
  });
}

export async function getFile(key: string): Promise<Buffer> {
  return readFile(resolve(config.dataDir, key));
}

/** A stored file read piece by piece, for passing large files on without holding them in memory. */
export function fileStream(key: string): AsyncIterable<Buffer> {
  return createReadStream(resolve(config.dataDir, key));
}

/** The size of a stored file, or undefined when it is not there. */
export async function storedSize(key: string): Promise<number | undefined> {
  try {
    return (await stat(resolve(config.dataDir, key))).size;
  } catch {
    return undefined;
  }
}

/** Widths a picture is served at besides its own: a result tile, and a column of text. */
export const THUMB_WIDTHS = [320, 480, 760];
/** A picture stored larger than this is sent re-encoded at the width asked for, however near that width it is. */
export const THUMB_BYTES = 120_000;
export const thumbKey = (mediaId: string, width: number) => `thumbs/${mediaId.slice(0, 2)}/${mediaId}-${width}.webp`;

/**
 * A smaller copy of a stored picture, made on first use and kept beside the others.
 * Derived data: it can be deleted at any time and comes back when asked for.
 */
export async function thumbnail(mediaId: string, storageKey: string, width: number): Promise<Uint8Array> {
  const key = thumbKey(mediaId, width);
  try {
    return new Uint8Array(await getFile(key));
  } catch {
    const { createCanvas, loadImage } = await import('@napi-rs/canvas');
    const image = await loadImage(await getFile(storageKey));
    // Kept under the width asked for, drawn no wider than the picture is.
    const drawn = Math.min(width, image.width);
    const height = Math.max(1, Math.round((image.height * drawn) / image.width));
    const cv = createCanvas(drawn, height);
    const ctx = cv.getContext('2d');
    // Scans and line drawings with a transparent ground would turn black.
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, drawn, height);
    ctx.drawImage(image, 0, 0, drawn, height);
    const out = new Uint8Array(await cv.encode('webp', 82));
    await putFile(key, out);
    return out;
  }
}
