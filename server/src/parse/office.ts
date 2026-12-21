/**
 * Looking at a slide the way a reader does.
 *
 * The text of a slide can be taken out of the file exactly, but not what its
 * arrangement says: which box an item stands in, which column a figure belongs to,
 * what an arrow joins. A slide that is laid out rather than written (a matrix, a
 * staged diagram) reads as a flat list once only its text is left, and a writer
 * that pairs the items by their order pairs them wrongly.
 *
 * So such slides are also drawn: LibreOffice turns the deck into a PDF, the page of
 * the slide is rendered, and the vision model reads the picture with the exact text
 * beside it. That is optional (SOFFICE_PATH). Without it decks are read from their
 * text alone and the writer is told which slides carry no layout.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { config } from '../config.ts';
import { isSpeakerNote, words } from '../content/index.ts';
import { withoutSecrets } from '../util/env.ts';
import { errorMessage, log } from '../util/log.ts';
import { canvas, FigureSink, MAX_OPENED_PIXELS } from './figures.ts';
import { type Line, type ParsedFile, ParseFailure, type StoredImage } from './types.ts';

const require = createRequire(import.meta.url);
const pdfRoot = dirname(require.resolve('pdfjs-dist/package.json'));

let found: boolean | undefined;
/** Whether files can be converted here: a converter is named and the file is there. */
export const officeEnabled = (): boolean => (found ??= !!config.office.soffice && existsSync(config.office.soffice));

/** Every slide becomes a page, hidden ones too: the pages must answer to the slides the parser counts, one to one. */
const PDF_WITH_HIDDEN = 'pdf:impress_pdf_Export:{"ExportHiddenSlides":{"type":"boolean","value":"true"}}';

export type ConvertTarget = 'pdf' | 'docx' | 'xlsx' | 'pptx';

/** The export filter for each target: the formats this server reads natively. */
const FILTERS: Record<ConvertTarget, string> = {
  pdf: PDF_WITH_HIDDEN,
  docx: 'docx:MS Word 2007 XML',
  xlsx: 'xlsx:Calc MS Excel 2007 XML',
  pptx: 'pptx:Impress MS PowerPoint 2007 XML',
};

/**
 * Converter process groups running now. A conversion is its own process group, so that
 * stopping it stops everything it started (soffice is a launcher around soffice.bin;
 * the Docker wrapper is a client around a container). The thread that reads a file
 * reports them to its parent (parse/isolate.ts), which kills them if it has to stop
 * the thread.
 */
let spawnHook: ((pid: number, alive: boolean) => void) | undefined;
export const onConverterSpawn = (hook: typeof spawnHook) => {
  spawnHook = hook;
};

/** Grace between asking a converter to stop and killing it. */
const GRACE_MS = 3000;

function runConverter(cmd: string, args: string[], cwd: string, timeoutMs: number, ext: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const group = process.platform !== 'win32';
    // The wrapper script for Docker passes the time limit on to the container, which outlives a killed client.
    const child = spawn(cmd, args, {
      cwd,
      detached: group,
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
      env: { ...withoutSecrets(), SOFFICE_TIMEOUT_SECONDS: String(Math.ceil(timeoutMs / 1000)) },
    });
    const pid = child.pid;
    let stderr = '';
    child.stderr?.on('data', (d: Buffer) => {
      if (stderr.length < 4000) stderr += d.toString('utf-8');
    });
    if (pid) spawnHook?.(pid, true);
    let settled = false;
    let timedOut = false;
    const kill = (signal: NodeJS.Signals) => {
      if (!pid) return;
      try {
        if (group) process.kill(-pid, signal);
        else child.kill(signal);
      } catch {
        /* already gone */
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill('SIGTERM');
      setTimeout(() => kill('SIGKILL'), GRACE_MS).unref();
    }, timeoutMs);
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (pid) spawnHook?.(pid, false);
      if (err) reject(err);
      else resolve();
    };
    child.once('error', (e) => {
      const code = (e as NodeJS.ErrnoException).code;
      finish(
        code === 'ENOENT' || code === 'EACCES'
          ? new ParseFailure('unsupported', 'converter_missing', words.parse.converterMissing(ext))
          : new ParseFailure('failed', 'conversion_failed', words.parse.conversionFailed(ext)),
      );
    });
    child.once('close', (code, signal) => {
      if (timedOut) {
        kill('SIGKILL');
        finish(
          new ParseFailure(
            'failed',
            'conversion_timeout',
            words.parse.conversionTimedOut(ext, Math.round(timeoutMs / 1000)),
          ),
        );
      } else if (code !== 0) {
        // Whatever it left running goes with it.
        kill('SIGKILL');
        log.warn('conversion failed', { ext, code, signal, stderr: stderr.trim().slice(-300) });
        finish(new ParseFailure('failed', 'conversion_failed', words.parse.conversionFailed(ext)));
      } else finish();
    });
  });
}

/** One conversion at a time in a process: the converter is a whole office suite starting up. */
let queue: Promise<unknown> = Promise.resolve();

export interface ConvertOptions {
  /** The converter to run; by default SOFFICE_PATH. */
  soffice?: string;
  timeoutSeconds?: number;
}

/**
 * Convert a file with LibreOffice. The file is untrusted: it is opened with a throwaway
 * profile, under a fixed name (nothing of the uploaded name reaches a command line), in
 * a process group of its own that is killed when the time limit runs out.
 */
export function officeConvert(
  data: Uint8Array,
  fromExt: string,
  to: ConvertTarget,
  opts: ConvertOptions = {},
): Promise<Uint8Array> {
  const soffice = opts.soffice ?? config.office.soffice;
  if (!soffice || !existsSync(soffice))
    return Promise.reject(new ParseFailure('unsupported', 'converter_missing', words.parse.converterMissing(fromExt)));
  const timeoutMs = (opts.timeoutSeconds ?? config.office.timeoutSeconds) * 1000;
  const run = async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kiwi-office-'));
    try {
      const name = `in.${fromExt}`;
      await writeFile(join(dir, name), data);
      await runConverter(
        soffice,
        [
          '--headless',
          '--norestore',
          '--nolockcheck',
          '--nodefault',
          `-env:UserInstallation=file://${join(dir, 'profile')}`,
          '--convert-to',
          FILTERS[to],
          '--outdir',
          'out',
          name,
        ],
        dir,
        timeoutMs,
        fromExt,
      );
      // The converter says it succeeded when it could not open the file; the result is what tells.
      const out = join(dir, 'out', `in.${to}`);
      const size = (await stat(out).catch(() => undefined))?.size ?? 0;
      if (size === 0) throw new ParseFailure('failed', 'conversion_failed', words.parse.conversionFailed(fromExt));
      if (size > config.parse.maxUnpackedBytes)
        throw new ParseFailure('failed', 'conversion_too_large', words.parse.zipBomb);
      return new Uint8Array(await readFile(out));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}

/** Turn a deck into a PDF, one page per slide. */
export function officeToPdf(data: Uint8Array, ext: string): Promise<Uint8Array> {
  return officeConvert(data, ext, 'pdf');
}

/** Draw the given pages (1-based) of a PDF. Returns the page count with the pictures. */
export async function renderPdfPages(
  pdf: Uint8Array,
  pages: number[],
  maxSide = 1600,
): Promise<{ count: number; images: Map<number, StoredImage> }> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(pdf),
    cMapUrl: `${join(pdfRoot, 'cmaps')}/`,
    cMapPacked: true,
    standardFontDataUrl: `${join(pdfRoot, 'standard_fonts')}/`,
    useSystemFonts: false,
    disableFontFace: true,
    // No picture in the file is opened larger than any picture may be (figures.ts).
    maxImageSize: MAX_OPENED_PIXELS,
    verbosity: 0,
  }).promise;
  const images = new Map<number, StoredImage>();
  const { createCanvas } = await canvas();
  for (const p of pages) {
    if (p < 1 || p > doc.numPages) continue;
    const page = await doc.getPage(p);
    const base = page.getViewport({ scale: 1 });
    const view = page.getViewport({ scale: maxSide / Math.max(base.width, base.height) });
    const sheet = createCanvas(Math.ceil(view.width), Math.ceil(view.height));
    const g = sheet.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, sheet.width, sheet.height);
    await page.render({ canvas: sheet as never, canvasContext: g as never, viewport: view }).promise;
    images.set(p, {
      data: new Uint8Array(sheet.toBuffer('image/jpeg', 88)),
      mime: 'image/jpeg',
      width: sheet.width,
      height: sheet.height,
    });
  }
  return { count: doc.numPages, images };
}

const SENTENCE_END = /(?:[.다요음함됨임]|니다|[.!?])\s*$/;

/**
 * Whether the lines of one slide read as a layout and not as writing: many short
 * items, few sentences, no table that already carries the arrangement.
 */
export function laidOut(lines: Line[]): boolean {
  const text = lines.filter((l) => !l.heading && !l.figure && !isSpeakerNote(l.text) && l.text.trim());
  if (text.some((l) => l.table)) return false;
  if (text.length < 8) return false;
  const bare = text.map((l) => l.text.replace(/^\s*(?:[-·•∙◦▪■□○●※*]|\d{1,2}[.)])\s*/, '').trim());
  const short = bare.filter((t) => t.length <= 26 && !SENTENCE_END.test(t)).length;
  return short / bare.length >= 0.7;
}

/** The same judgement for the text of a segment, where the lines are all there is. */
export function looseSlideText(text: string): boolean {
  return laidOut(
    text
      .split('\n')
      .slice(1)
      .map((t) => ({ text: t, ...(t.startsWith('| ') ? { table: true } : {}) })),
  );
}

/**
 * Add a drawing of every laid-out slide of a deck. The drawing goes in as a page to
 * be read (`scan`) that also stays visible (`slide`); the slide's own text lines stay
 * as the fallback until a reading exists (`fallbackFor`).
 */
export async function withSlideLooks(parsed: ParsedFile, data: Uint8Array, ext: string): Promise<ParsedFile> {
  const byPage = new Map<number, Line[]>();
  for (const l of parsed.lines) if (l.page !== undefined) byPage.set(l.page, [...(byPage.get(l.page) ?? []), l]);
  const wanted = [...byPage].filter(([, ls]) => laidOut(ls)).map(([p]) => p);
  if (wanted.length === 0) return parsed;
  if (!officeEnabled()) return { ...parsed, loose: wanted };
  const pages = wanted.slice(0, config.office.maxSlides);
  try {
    const pdf = await officeToPdf(data, ext);
    const { count, images } = await renderPdfPages(pdf, pages);
    // The pages must answer to the slides one to one; when they do not, no drawing can be trusted to be of its slide.
    if (parsed.pageCount !== undefined && count !== parsed.pageCount) {
      return { ...parsed, loose: wanted, warnings: [...parsed.warnings, words.parse.slideCountMismatch] };
    }
    const sink = new FigureSink();
    const media = new Map(parsed.media ?? []);
    const looks = new Map<number, Line>();
    for (const [page, image] of images) {
      const look = sink.keep(image, { page, scan: true });
      look.figure = {
        ...look.figure!,
        slide: true,
        extracted: byPage
          .get(page)!
          .filter((x) => !x.heading && !x.figure)
          .map((x) => x.text),
      };
      media.set(look.figure.hash, image);
      looks.set(page, look);
    }
    const lines: Line[] = [];
    const placed = new Set<number>();
    for (const l of parsed.lines) {
      const look = l.page !== undefined ? looks.get(l.page) : undefined;
      if (!look) {
        lines.push(l);
        continue;
      }
      // The heading stays first; the drawing follows it, then the text the reading will replace.
      if (l.heading && !placed.has(l.page!)) {
        placed.add(l.page!);
        lines.push(l, look);
        continue;
      }
      if (!placed.has(l.page!)) {
        placed.add(l.page!);
        lines.push(look);
      }
      // Pictures placed on the slide are in the drawing too, but stay: they are read closer up by themselves.
      lines.push(l.figure || l.heading ? l : { ...l, fallbackFor: look.figure!.hash });
    }
    const loose = wanted.filter((p) => !images.has(p));
    return { ...parsed, lines, media, ...(loose.length ? { loose } : {}) };
  } catch (e) {
    log.warn('slides not drawn', { error: errorMessage(e).slice(0, 300) });
    return {
      ...parsed,
      loose: wanted,
      warnings: [...parsed.warnings, words.parse.slidesNotDrawn],
      stats: { ...parsed.stats, slidesNotDrawn: wanted.length },
    };
  }
}
