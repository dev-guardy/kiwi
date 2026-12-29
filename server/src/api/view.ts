/**
 * An original file as a reader is shown it (`GET /api/versions/:id/view`): as it was printed.
 *
 * A PDF is shown as it is. A file LibreOffice can print (Word, PowerPoint, Excel, their OpenDocument kin, HWP 3.0)
 * is printed to PDF once, the first time it is asked for, and kept beside its original (`views/<key>.pdf`), so the
 * reader's page is drawn by the same viewer whatever the file was. HWP 5 and HWPX, which LibreOffice cannot open,
 * are drawn page by page by the HWP engine as the reader comes to each page (view/pages.ts). A picture is a picture, and
 * a recording is played.
 * Anything else (text, web pages, mail) has no printed form here: the reader is shown its text, laid out as a
 * document (web: pages/source/reader.tsx).
 *
 * Also here, the files pdf.js needs to draw Korean and the standard fonts (its character maps), served from the
 * server's own copy of pdf.js so that nothing is fetched from outside a closed network.
 */
import { createReadStream, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join } from 'node:path';
import { Readable } from 'node:stream';
import type { Context } from 'hono';
import { officeEnabled, officeToPdf } from '../parse/office.ts';
import { getFile, putFile, storedSize } from '../storage.ts';
import { errorMessage, log } from '../util/log.ts';
import { TtlCache } from '../util/ttl-cache.ts';
import { PAGED } from '../view/pages.ts';

/** Formats LibreOffice prints to PDF for a reader to see as printed. */
const PRINTABLE = new Set(['docx', 'doc', 'odt', 'rtf', 'pptx', 'ppt', 'odp', 'xlsx', 'xls', 'ods', 'hwp3']);

/** How a reader is shown a file of this format: as printed (a PDF), as pages drawn here, as a picture, played, or as its text. */
export type ViewKind = 'pdf' | 'pages' | 'image' | 'recording' | 'text';
export function viewOf(format: string): ViewKind {
  if (format === 'pdf') return 'pdf';
  if (format === 'image') return 'image';
  if (format === 'audio' || format === 'video') return 'recording';
  if (PAGED.has(format)) return 'pages';
  if (PRINTABLE.has(format) && officeEnabled()) return 'pdf';
  return 'text';
}

/** What a browser is told a recording is, by its name's ending. A player goes by the bytes where the ending is another. */
const PLAYED: Record<string, string> = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  m4b: 'audio/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  flac: 'audio/flac',
  amr: 'audio/amr',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  '3gp': 'video/3gpp',
};
export const playedAs = (v: { filename: string; format: string }): string =>
  PLAYED[v.filename.toLowerCase().split('.').pop() ?? ''] ?? (v.format === 'audio' ? 'audio/mpeg' : 'video/mp4');

/** One printing a file at a time: a second reader asking while it is printed waits for the same result. */
const printing = new Map<string, Promise<string>>();
/**
 * Files that could not be printed lately. A file LibreOffice gives up on can take its whole time limit to fail, and is
 * not tried again for each reader who opens it: they are shown its text for an hour, and then it is tried once more.
 */
const unprintable = new TtlCache<true>(60 * 60_000, 1000);

/** Where the file is stored as a PDF: itself, or printed once and kept. Undefined when it has no printed form here. */
export async function printedForm(v: { storage_key: string; format: string }): Promise<string | undefined> {
  if (v.format === 'pdf') return v.storage_key;
  if (viewOf(v.format) !== 'pdf') return undefined;
  const key = `views/${v.storage_key}.pdf`;
  if ((await storedSize(key)) !== undefined) return key;
  if (unprintable.get(key)) return undefined;
  const running = printing.get(key);
  if (running) return running.catch(() => undefined);
  const job = (async () => {
    // LibreOffice is told what the file is by the format it was found to be, not by the name it came with: a name is
    // the uploader's to choose, and would choose which of LibreOffice's readers opens the bytes.
    const ext = v.format === 'hwp3' ? 'hwp' : v.format;
    const pdf = await officeToPdf(new Uint8Array(await getFile(v.storage_key)), ext);
    await putFile(key, pdf);
    return key;
  })();
  printing.set(key, job);
  try {
    return await job;
  } catch (e) {
    unprintable.set(key, true);
    log.warn('a file could not be printed for viewing', { format: v.format, error: errorMessage(e) });
    return undefined;
  } finally {
    printing.delete(key);
  }
}

/** pdf.js's own files that a browser asks for as a file needs them, as the server's copy has them. */
const PDFJS_KINDS = new Set(['cmaps', 'standard_fonts', 'wasm', 'iccs']);
/** By extension. The decoders are compiled as they arrive only under their own type, and a script runs only under one. */
const PDFJS_TYPES: Record<string, string> = {
  '.pfb': 'font/ttf',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.js': 'text/javascript',
};

const pdfjsRoot = (() => {
  try {
    return dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  } catch {
    return null;
  }
})();

export function pdfjsAsset(c: Context) {
  const kind = c.req.param('kind');
  const name = c.req.param('name') ?? '';
  if (!pdfjsRoot || !kind || !PDFJS_KINDS.has(kind) || !/^[\w.-]+$/.test(name) || name.startsWith('.'))
    return c.notFound();
  const path = join(pdfjsRoot, kind, name);
  if (!existsSync(path)) return c.notFound();
  return c.body(Readable.toWeb(createReadStream(path)) as ReadableStream, 200, {
    'content-type': PDFJS_TYPES[extname(name)] ?? 'application/octet-stream',
    // The same version's files never change.
    'cache-control': 'public, max-age=31536000, immutable',
  });
}
