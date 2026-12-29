/**
 * What happens to the pictures of a file between parsing and segmenting: they are
 * stored, looked at by the vision model, and scanned pages are replaced by their text.
 *
 * A picture is read once. The reading is kept with the picture under the hash of its
 * bytes, so the next edition of a document, or another document with the same
 * figure, costs nothing.
 */

import { report } from '../agents/activity.ts';
import { config } from '../config.ts';
import { prompts, words } from '../content/index.ts';
import { sql } from '../db.ts';
import {
  type FigureReading,
  looksDecorative,
  readFigure,
  readPage,
  readSlide,
  visionEnabled,
  wordsInPicture,
} from '../llm/vision.ts';
import { PICTURE_DIGITS, picturesIn } from '../parse/cell-pictures.ts';
import type { Figure, Line, ParsedFile } from '../parse/types.ts';
import { mediaKeyFor, putFile } from '../storage.ts';
import { mapLimit } from '../util/concurrency.ts';
import { errorMessage, log } from '../util/log.ts';
import { normForHash } from '../util/text.ts';
import { fixedReading, fixesFor, type ReadingFix } from './reading-fixes.ts';

/** Raise when the instructions for reading a drawn slide change in a way that should redo the readings kept. */
const SLIDE_READING = 3;
/**
 * The same for a figure. 2: covers, stamps, watermarks and a heading set as a picture are decoration. 3: drawn large
 * enough for its letters to be read, and a table read with fewer rows than it prints copied once more (llm/legible.ts,
 * llm/vision.ts). Readings kept from before are made again at the next reading of their file, or in place, a few at a
 * time (ingest/reread-figures.ts).
 */
export const FIGURE_READING = 3;
/**
 * The same for a page that is a picture (a scan, a screenshot, a photographed notice). 2: drawn large enough for its
 * letters to be read, a tall one in bands (llm/legible.ts); a screenshot read at its own size had names wrong. 3: drawn
 * by the height of its lines of text, its blank margin cut away, a large one in bands whatever its proportions; a
 * screenshot copied for what it shows, without the screen's buttons, counts and side boxes; a raised note number kept
 * apart in brackets.
 */
const PAGE_READING = 3;

interface PageReading {
  kind: 'page';
  v?: number;
  lines: string[];
  figures: string[];
}

export interface FigureStats {
  pictures: number;
  read: number;
  cached: number;
  scans: number;
  slides: number;
  decoration: number;
  /** Pictures of words the file gives as text, kept as that text (wordsOnly). */
  asText: number;
  failed: number;
  /** Scanned pages turned into text, and those left as pictures (no vision model, a failure, the per-document limit). */
  scansRead: number;
  scansUnread: number;
  /** Other pictures without a reading that did not fail: no vision model, or beyond the per-document limit. */
  unread: number;
  /** The pages of the scans left unread, and of those read with many characters the model marked as illegible. */
  unreadAt: number[];
  lowQualityAt: number[];
}

/**
 * Whether a page reading is poor: the reader writes □ for each character it cannot make
 * out (content/*.ts, vision.page), and a page with many of them is a page read in part.
 */
export function readPoorly(lines: string[]): boolean {
  let marks = 0;
  let total = 0;
  for (const ch of lines.join('')) {
    if (/\s/.test(ch)) continue;
    total++;
    if (ch === '□') marks++;
  }
  return marks >= 3 && marks / Math.max(1, total) >= 0.02;
}

/** Two letters side by side, each pair once for each place it stands: what two spellings of the same words share. */
const pairsOf = (s: string): string[] => Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2));

/**
 * Whether a picture is only words the file gives as text: read as a document, and what it was read to say is among
 * the words the file attaches to it (those drawn inside it, its alternative text) and the text `beside` it. A title
 * drawn in a box, a banner drawn around its own words: the words stay, as text, and the frame goes. A picture a
 * caption of its own names is a figure the file means to show, whatever is written in it, and stays one.
 */
export function wordsOnly(figure: Figure, reading: FigureReading, beside = ''): boolean {
  if (reading.kind !== 'document' || figure.words) return false;
  const read = pairsOf(normForHash(reading.text));
  if (read.length < 3) return false;
  const given = new Set(pairsOf(normForHash(`${figure.caption ?? ''}\n${beside}`)));
  return read.filter((p) => given.has(p)).length >= 0.9 * read.length;
}

/** The text of the lines before and after line `i`, pictures left out: what a reader sees around a picture. */
const textAround = (lines: Line[], i: number, before: number, after: number): { before: string[]; after: string[] } => {
  const text = (from: number, to: number) =>
    lines
      .slice(Math.max(0, from), to)
      .filter((l) => !l.figure && l.text.trim())
      .map((l) => l.text);
  return { before: text(i - before, i), after: text(i + 1, i + 1 + after) };
};

/** Store the pictures the reading's table cells name. */
async function keepCellPictures(lines: Line[], media: NonNullable<ParsedFile['media']>): Promise<void> {
  const named = new Set(lines.flatMap((l) => (l.table || l.text.includes('{{') ? picturesIn(l.text) : [])));
  if (named.size === 0) return;
  for (const [hash, m] of media) {
    if (!named.has(hash.slice(0, PICTURE_DIGITS))) continue;
    const key = mediaKeyFor(hash, m.mime);
    await putFile(key, m.data);
    await sql`insert into media (id, mime, bytes, width, height, storage_key) values (${hash}, ${m.mime}, ${m.data.byteLength}, ${m.width}, ${m.height}, ${key}) on conflict do nothing`;
  }
}

/**
 * `ctx.keptOnly`: use only the readings already kept, store nothing and ask no model (reading a
 * stored original again to recompute what was lost, cli quality backfill).
 */
export async function readFigures(
  parsed: ParsedFile,
  ctx: { title: string; taskId: string; keptOnly?: boolean },
): Promise<{ lines: Line[]; warnings: string[]; stats: FigureStats }> {
  const stats: FigureStats = {
    pictures: 0,
    read: 0,
    cached: 0,
    scans: 0,
    slides: 0,
    decoration: 0,
    asText: 0,
    failed: 0,
    scansRead: 0,
    scansUnread: 0,
    unread: 0,
    unreadAt: [],
    lowQualityAt: [],
  };
  const warnings: string[] = [];
  const media = parsed.media ?? new Map();
  // Pictures in table cells are shown, not read: the row they stand in says what they are (parse/cell-pictures.ts).
  if (!ctx.keptOnly) await keepCellPictures(parsed.lines, media);
  const used = [...new Set(parsed.lines.flatMap((l) => (l.figure ? [l.figure.hash] : [])))].filter((h) => media.has(h));
  if (used.length === 0)
    return { lines: parsed.lines.filter((l) => !l.figure).map(({ fallbackFor: _f, ...l }) => l), warnings, stats };
  stats.pictures = used.length;

  for (const hash of ctx.keptOnly ? [] : used) {
    const m = media.get(hash)!;
    const key = mediaKeyFor(hash, m.mime);
    await putFile(key, m.data);
    await sql`insert into media (id, mime, bytes, width, height, storage_key) values (${hash}, ${m.mime}, ${m.data.byteLength}, ${m.width}, ${m.height}, ${key}) on conflict do nothing`;
  }
  const known = new Map(
    (
      await sql<
        { id: string; reading: FigureReading | PageReading | null }[]
      >`select id, reading from media where id = any(${used})`
    ).map((r) => [
      r.id,
      r.reading && 'text' in r.reading ? { ...r.reading, text: wordsInPicture(r.reading.text) } : r.reading,
    ]),
  );

  // What still has to be looked at, most useful first: scanned pages carry the text of the document.
  const scanOf = new Map(parsed.lines.flatMap((l) => (l.figure?.scan ? [[l.figure.hash, true] as const] : [])));
  // Slides drawn whole, with the text the file gives for them.
  const slideOf = new Map(
    parsed.lines.flatMap((l) => (l.figure?.slide ? [[l.figure.hash, l.figure.extracted ?? []] as const] : [])),
  );
  // Words a person showed were misread, confirmed by a second look at the picture (social/reading.ts): a reading made
  // again is held to them where it makes the same mistake.
  const fixesOf = new Map(
    [...known].flatMap(([hash, r]) => {
      const kept = (r as { fixes?: ReadingFix[] } | null)?.fixes;
      return kept?.length ? [[hash, kept] as const] : [];
    }),
  );
  // A reading made with older instructions for its kind is made again (and when nothing is to be read, it is what the passages were made of).
  for (const [hash, r] of known) {
    const v = (r as { v?: number } | null)?.v ?? 1;
    if (ctx.keptOnly || !r) continue;
    if (slideOf.has(hash) ? v !== SLIDE_READING : r.kind === 'page' ? v < PAGE_READING : v < FIGURE_READING)
      known.set(hash, null);
  }
  const todo = used.filter((h) => !known.get(h)).sort((a, b) => Number(scanOf.has(b)) - Number(scanOf.has(a)));
  stats.cached = used.length - todo.length;
  if (todo.length && (ctx.keptOnly || !visionEnabled())) {
    if ([...scanOf.keys()].some((h) => !slideOf.has(h))) warnings.push(words.parse.scansUnread);
  } else if (todo.length) {
    const batch = todo.slice(0, config.vision.maxPerDocument);
    if (batch.length < todo.length) warnings.push(words.parse.picturesUnread(todo.length - batch.length));
    const at = new Map(parsed.lines.flatMap((l, i) => (l.figure ? [[l.figure.hash, i] as const] : [])).reverse());
    let looked = 0;
    report('looking', { progress: { done: 0, total: batch.length } });
    await mapLimit(batch, config.vision.concurrency, async (hash) => {
      const m = media.get(hash)!;
      try {
        let reading: FigureReading | PageReading;
        const slide = slideOf.get(hash);
        if (slide)
          reading = {
            kind: 'page',
            v: SLIDE_READING,
            ...(await readSlide({ mime: m.mime, data: m.data }, slide, ctx.taskId)),
          };
        else if (scanOf.has(hash))
          reading = { kind: 'page', v: PAGE_READING, ...(await readPage({ mime: m.mime, data: m.data }, ctx.taskId)) };
        else {
          const i = at.get(hash) ?? 0;
          const around = textAround(parsed.lines, i, 4, 2);
          const near = [...around.before, prompts.vision.figure.here, ...around.after].join('\n');
          const figure = parsed.lines[i]?.figure;
          // The words the page draws inside the picture go with its caption: the reader of a chart takes its figures from them.
          const caption = [figure?.caption, figure?.words].filter(Boolean).join('\n') || undefined;
          const read = await readFigure(
            { mime: m.mime, data: m.data },
            { title: ctx.title, caption, near },
            ctx.taskId,
          );
          // A cover, a seal or a heading set as a picture, read as a photo or a document: a second look says so.
          const decorative = await looksDecorative(read, { title: ctx.title, near }, ctx.taskId);
          reading = {
            ...read,
            ...(decorative ? { kind: 'decoration' as const } : {}),
            v: FIGURE_READING,
            checked: true,
          };
        }
        const kept = fixesOf.get(hash);
        if (kept) {
          const texts =
            'lines' in reading ? [...reading.lines, ...reading.figures] : [reading.text, reading.description];
          reading = fixedReading(reading, fixesFor(texts, kept));
          // The fixes stay with the reading even where this one read the place right.
          (reading as { fixes?: ReadingFix[] }).fixes = kept;
        }
        await sql`update media set reading = ${sql.json(reading as never)}, read_model = ${config.vision.model ?? null} where id = ${hash}`;
        known.set(hash, reading);
        stats.read++;
      } catch (e) {
        stats.failed++;
        log.warn('figure not read', { hash: hash.slice(0, 12), error: errorMessage(e).slice(0, 200) });
      }
      report('looking', { progress: { done: ++looked, total: batch.length } });
    });
    report('reading', { progress: null });
    if (stats.failed) warnings.push(words.parse.picturesFailed(stats.failed));
  }

  const pageOf = (hash: string): PageReading | undefined => {
    const r = known.get(hash);
    return r && r.kind === 'page' && (r as PageReading).lines.length > 0 ? (r as PageReading) : undefined;
  };
  const lines: Line[] = [];
  for (const [i, l] of parsed.lines.entries()) {
    if (!l.figure) {
      // Text that stood in for a drawn slide gives way to the reading of the drawing.
      const { fallbackFor, ...own } = l;
      if (!fallbackFor || !pageOf(fallbackFor)) lines.push(own);
      continue;
    }
    const reading = known.get(l.figure.hash);
    if (l.figure.slide) {
      const { slide: _slide, extracted, ...figure } = l.figure;
      const page = pageOf(l.figure.hash);
      if (page) {
        stats.slides++;
        for (const t of page.lines)
          lines.push({ text: t, page: l.page, ...(t.startsWith('| ') ? { table: true } : {}) });
        // Whatever the reading left out is still said by the file: nothing of a slide is lost to a model's omission.
        const said = normForHash(page.lines.join(' '));
        for (const t of extracted ?? []) {
          // One line of the file may hold several items the reading set apart; a bare number is a page number.
          const pieces = t
            .split(/[·•∙◦▪,，:：]|\s{2,}/)
            .map((x) => normForHash(x))
            .filter((x) => x.length >= 2 && /\p{L}/u.test(x));
          if (pieces.some((x) => !said.includes(x))) lines.push({ text: t, page: l.page });
        }
      }
      lines.push({
        ...l,
        figure: {
          ...figure,
          scan: false,
          ...(page ? { reading: { kind: 'diagram', description: page.figures.join(' '), text: '' } } : {}),
        },
      });
      continue;
    }
    if (l.figure.scan) {
      stats.scans++;
      const page = reading && reading.kind === 'page' ? (reading as PageReading) : undefined;
      const place = l.page ?? 0;
      if (page) {
        stats.scansRead++;
        if (readPoorly(page.lines) && place && !stats.lowQualityAt.includes(place)) stats.lowQualityAt.push(place);
      } else {
        stats.scansUnread++;
        if (place && !stats.unreadAt.includes(place)) stats.unreadAt.push(place);
      }
      for (const t of page?.lines ?? [])
        lines.push({ text: t, page: l.page, ...(t.startsWith('| ') ? { table: true } : {}) });
      // A picture uploaded by itself stays visible beside its text. A scanned page of a longer file does not: the file is its picture.
      const alone = parsed.format === 'image';
      if (alone || !page) {
        const description = page?.figures.join(' ') ?? '';
        lines.push({
          ...l,
          figure: {
            ...l.figure,
            scan: false,
            ...(page ? { reading: { kind: 'document', description, text: '' } } : {}),
          },
        });
      } else for (const f of page.figures) lines.push({ text: words.segment.pictureOnPage(f), page: l.page });
      continue;
    }
    const r = reading && reading.kind !== 'page' ? (reading as FigureReading) : undefined;
    if (!r) stats.unread++;
    if (r?.kind === 'decoration') {
      stats.decoration++;
      continue;
    }
    const around = textAround(parsed.lines, i, 4, 3);
    if (r && wordsOnly(l.figure, r, [...around.before, ...around.after].join('\n'))) {
      stats.asText++;
      // Words that stood in a box of their own: the line above, however far it reached, does not run on into them.
      if (l.figure.caption)
        lines.push({ text: l.figure.caption, ...(l.page !== undefined ? { page: l.page } : {}), apart: true });
      continue;
    }
    lines.push(r ? { ...l, figure: { ...l.figure, reading: r } } : l);
  }
  stats.unread = Math.max(0, stats.unread - stats.failed);
  if (stats.lowQualityAt.length) warnings.push(words.parse.ocrLowQuality(stats.lowQualityAt));
  return { lines, warnings, stats };
}
