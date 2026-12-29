/**
 * Photographs as phones keep them (HEIC, HEIF, HIF). Nothing here decodes them: libheif's own program, `heif-convert`, is
 * run beside the server as LibreOffice is (parse/office.ts), on a file of a fixed name in a folder of its own, with a
 * limit of time. It turns the picture upright where the phone only noted how it was held.
 */
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '../config.ts';
import { words } from '../content/index.ts';
import { MAX_OPENED_PIXELS, pixelsOf } from './figures.ts';
import { runConverter } from './office.ts';
import { ParseFailure } from './types.ts';

let found: boolean | undefined;
/** Whether such photographs can be opened here: the program is named and is there. */
export const heifEnabled = (): boolean =>
  (found ??= !!config.parse.heifConvert && existsSync(config.parse.heifConvert));

const SECONDS = 60;

export async function heifToJpeg(data: Uint8Array, program = config.parse.heifConvert): Promise<Uint8Array> {
  if (!program || !existsSync(program))
    throw new ParseFailure('unsupported', 'converter_missing', words.parse.photoConverterMissing);
  if ((pixelsOf(data, 'heif') ?? 0) > MAX_OPENED_PIXELS)
    throw new ParseFailure('failed', 'conversion_too_large', words.parse.imageUnreadable);
  const dir = await mkdtemp(join(tmpdir(), 'kiwi-photo-'));
  try {
    await writeFile(join(dir, 'in.heic'), data);
    await runConverter(program, ['-q', '92', 'in.heic', 'out.jpg'], dir, SECONDS * 1000, 'heic');
    // A photograph taken for depth holds two pictures, numbered: the first is the one the phone shows.
    const made = (await readdir(dir)).filter((f) => /^out(?:-\d+)?\.jpg$/.test(f)).sort();
    if (!made[0]) throw new ParseFailure('failed', 'conversion_failed', words.parse.conversionFailed('heic'));
    return new Uint8Array(await readFile(join(dir, made[0])));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
