/**
 * The extraction status of a file: how well it was read, why, and the counts behind it.
 * Stored with the version (document_versions.extraction) and returned by the API, so
 * that a scanned PDF nobody could read, a deck of pictures or a table that lost its
 * cells never passes for a document that was read in full.
 *
 *   ok           everything in the file was read
 *   partial      read, with something left out or read less well: `reason` names the largest loss
 *   needs_ocr    the file is mostly pictures of text that no vision model has read
 *   encrypted    password-protected
 *   unsupported  accepted, but this server cannot read it now (no converter installed)
 *   failed       damaged, or stopped by a time or memory limit
 *
 * Some counts are notes rather than losses and leave the status as it is:
 * pages_order_uncertain (text in columns side by side, read in an order that may not be
 * the author's), furniture_removed (running headers and footers taken out of the text and
 * kept in `removed`), tables_by_layout (tables printed without rulings that a layout model
 * found, `layout` naming it), pages_without_layout (pages the layout service did not read,
 * read as without it), slides_with_pictures_only, convertedTo, and the passage counts
 * (passages_flagged, passages_<flag>: parse/quality.ts). `at` says where: the pages,
 * slides or sheets of each kind of loss or note that has places.
 */
import { words } from '../content/index.ts';
import { errorMessage } from '../util/log.ts';
import { type Extraction, MAX_PLACES, type ParsedFile, ParseFailure, UnsupportedFormat } from './types.ts';

/** What happened to the pictures once the file was read (ingest/figures.ts). */
export interface PicturesSeen {
  /** Scanned pages read into text, and those that were not (no vision model, a failure, the per-document limit). */
  scansRead: number;
  scansUnread: number;
  /** Other pictures left unread, and those whose reading failed. */
  unread: number;
  failed: number;
  /** Pages of the scans left unread, and of those read poorly (many characters marked illegible). */
  unreadAt?: number[];
  lowQualityAt?: number[];
}

/** Losses in the order they are named as the reason, the largest first. */
const LOSSES = [
  'pages_unread',
  'slides_image_only',
  'pages_not_read',
  'pages_low_quality',
  'little_text',
  'text_only',
  'seconds_unheard',
  'tables_lost',
  'rows_omitted',
  'columns_omitted',
  'sheets_skipped',
  'sheets_hidden',
  'formulas_uncomputed',
  'parts_skipped',
  'bytes_skipped',
  'slides_not_drawn',
  'figures_unread',
  'figures_lost',
  'remote_skipped',
] as const;

const DECK = /^(?:pptx?|odp|key)$/;

export function extractionOf(
  parsed: ParsedFile,
  seen: PicturesSeen | undefined,
  body: { segments: number; tokens: number },
): Extraction {
  const s = parsed.stats ?? {};
  const counts: Record<string, number> = {};
  const put = (k: string, v: number | undefined) => {
    if (v) counts[k] = v;
  };
  const pages = parsed.pageCount ?? 0;
  const deck = DECK.test(parsed.format);
  const unit = deck
    ? 'slide'
    : parsed.format === 'xlsx'
      ? 'sheet'
      : parsed.lines.some((l) => l.page)
        ? 'page'
        : undefined;
  const at: Record<string, number[]> = {};
  const place = (k: string, list: Iterable<number> | undefined) => {
    const xs = [...new Set(list ?? [])]
      .filter((n) => n > 0)
      .sort((a, b) => a - b)
      .slice(0, MAX_PLACES);
    if (xs.length) at[k] = xs;
  };
  for (const [k, list] of Object.entries(s.at ?? {})) place(k, list);
  const scannedAt = new Set(parsed.lines.filter((l) => l.figure?.scan && !l.figure.slide).map((l) => l.page ?? 0));
  const scanned = scannedAt.size;
  // A slide whose only content is pictures: its words are in the pictures.
  const bySlide = new Map<number, { text: number; pictures: number }>();
  if (deck) {
    for (const l of parsed.lines) {
      if (l.page === undefined || l.heading) continue;
      const e = bySlide.get(l.page) ?? { text: 0, pictures: 0 };
      if (l.figure) e.pictures++;
      else if (!l.fallbackFor && l.text.trim()) e.text++;
      bySlide.set(l.page, e);
    }
  }
  const imageOnlyAt = [...bySlide].filter(([, e]) => e.pictures > 0 && e.text === 0).map(([n]) => n);
  const imageOnly = imageOnlyAt.length;
  const picturesLeft = (seen?.unread ?? 0) + (seen?.failed ?? 0);
  place('pages_scanned', scannedAt);
  place('pages_unread', seen ? seen.unreadAt : scannedAt);
  place('pages_low_quality', seen?.lowQualityAt);
  place('slides_with_pictures_only', imageOnlyAt);
  if (picturesLeft) place('slides_image_only', imageOnlyAt);
  put('pages', pages);
  put('segments', body.segments);
  put('tokens', body.tokens);
  put('pages_scanned', scanned);
  put('pages_garbled', s.pagesGarbled);
  put('pages_unread', seen ? seen.scansUnread : scanned);
  put('pages_not_read', s.pagesNotRead);
  put('pages_low_quality', seen?.lowQualityAt?.length);
  put('pages_order_uncertain', s.pagesOrderUncertain);
  put('furniture_removed', s.furnitureRemoved);
  put('tables_by_layout', s.tablesByLayout);
  put('pages_without_layout', s.pagesWithoutLayout);
  put('slides_image_only', imageOnly && picturesLeft ? imageOnly : 0);
  put('slides_with_pictures_only', imageOnly);
  put('tables_lost', s.tablesLost);
  put('figures_lost', s.figuresLost);
  put('figures_unread', picturesLeft);
  put('slides_not_drawn', s.slidesNotDrawn);
  put('rows_omitted', s.rowsOmitted);
  put('columns_omitted', s.columnsOmitted);
  put('sheets_skipped', s.sheetsSkipped);
  put('sheets_hidden', s.sheetsHidden);
  put('formulas_uncomputed', s.formulasUncomputed);
  put('parts_skipped', s.partsSkipped);
  put('bytes_skipped', s.bytesSkipped);
  put('remote_skipped', s.remoteSkipped);
  put('text_only', s.textOnly ? 1 : 0);
  put('seconds_unheard', s.secondsUnheard);
  // Pages that are there but hold almost nothing: a few words a page is not a document read.
  if (unit !== 'slide' && unit !== 'sheet' && pages >= 2 && body.tokens / pages < 10 && !counts.pages_unread)
    counts.little_text = 1;

  const unreadShare = pages ? (counts.pages_unread ?? 0) / pages : counts.pages_unread ? 1 : 0;
  // Mostly pictures of text, unread: the file needs a reader of pictures before it says anything.
  const where = {
    ...(unit ? { unit } : {}),
    ...(Object.keys(at).length ? { at } : {}),
    ...(s.furniture?.length ? { removed: { furniture: s.furniture } } : {}),
    ...(s.layout ? { layout: s.layout } : {}),
  } as Pick<Extraction, 'unit' | 'at' | 'removed' | 'layout'>;
  if (counts.pages_unread && (unreadShare >= 0.5 || body.tokens < 100))
    return { status: 'needs_ocr', reason: 'scans_unread', counts, ...where };
  if (counts.slides_image_only && body.tokens < 30 * Math.max(1, bySlide.size))
    return { status: 'needs_ocr', reason: 'slides_image_only', counts, ...where };
  const reason = LOSSES.find((k) => counts[k]);
  return reason ? { status: 'partial', reason, counts, ...where } : { status: 'ok', counts, ...where };
}

const ENCRYPTED = () => [
  words.parse.hwpEncrypted,
  words.parse.pptEncrypted,
  words.parse.zipEncrypted,
  words.parse.officeEncrypted,
  words.parse.pdfEncrypted,
];

/** The status of a file that could not be read. */
export function failureOf(e: unknown): Extraction {
  if (e instanceof ParseFailure) return { status: e.status, reason: e.reason, counts: {} };
  if (e instanceof UnsupportedFormat)
    return { status: e.reason === 'encrypted' ? 'encrypted' : 'unsupported', reason: e.reason, counts: {} };
  const m = errorMessage(e);
  if (ENCRYPTED().includes(m)) return { status: 'encrypted', reason: 'password', counts: {} };
  if (m === words.parse.zipBomb) return { status: 'failed', reason: 'too_large', counts: {} };
  if (m === words.parse.noBody) return { status: 'failed', reason: 'no_text', counts: {} };
  return { status: 'failed', reason: 'error', counts: {} };
}
