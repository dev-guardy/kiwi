/** Format-independent result of reading a file. */
export interface Line {
  text: string;
  page?: number;
  /** Structural hints when the format provides them. */
  heading?: number;
  /** The line names a part of the file (a sheet's tab), not what the file says: never its title (ingest/cover.ts). */
  part?: boolean;
  table?: boolean;
  /** PDF only: the visual line reached the right margin, so the next line may continue it. */
  full?: boolean;
  /** PDF only: the visual line ended with a space character. */
  trailingSpace?: boolean;
  /** The words stand apart from the lines around them, as the words a picture drew in a box do: never the rest of the line above. */
  apart?: boolean;
  /**
   * PDF only: how many times larger than the document's body text the line is printed, given when
   * 1.2 or more, or 0.9 or less (small print). A cover's headline is told from the header
   * boilerplate around it by the larger sizes (ingest/cover.ts), and a heading from the text below
   * it where the file marks none (segment/segmenter.ts, printedHeadings), which may be small print.
   */
  scale?: number;
  /**
   * PDF only, for a line printed larger than the body: how many of its own letters would still fit before the right
   * margin. A heading that wrapped left less room than the word its next line opens with (segment/segmenter.ts).
   */
  room?: number;
  /** This line stands for a picture at this place in the reading order. `text` is its caption, or empty. */
  figure?: Figure /** This text stands in for the picture with this hash until the picture has been read; then the reading replaces it. */;
  fallbackFor?: string;
  /** What is wrong with how this line was read, as passage flags (parse/quality.ts): table_flattened, value_missing. */
  quality?: Array<'table_flattened' | 'value_missing'>;
}

/** A picture found in the file, kept as bytes in `ParsedFile.media` under its hash. */
export interface Figure {
  /** sha256 of the stored bytes, hex. The identity of the picture everywhere. */
  hash: string;
  mime: string;
  width: number;
  height: number;
  /** Words the file itself attaches to the picture: alternative text, a caption beside it. */
  caption?: string;
  /**
   * PDF: the words drawn inside a chart or diagram (its axes, its legend, its labels), as the page's text gives them,
   * where a caption beside the picture names it: the caption is its name, and these words are kept with it.
   */
  words?: string;
  /** The picture is a whole page that has no text of its own: it is to be read, not shown. */
  scan?: boolean;
  /** A slide drawn whole because its arrangement carries meaning: read like a page, and shown. */
  slide?: boolean;
  /** The exact text of that slide as the file gives it, for the reader of the picture to go by. */
  extracted?: string[];
  /** Filled in after parsing, when a vision model has looked at the picture. */
  reading?: { kind: string; description: string; text: string };
}

export interface ParsedFile {
  format: string;
  pageCount?: number;
  /**
   * The page numbers the file prints or declares, by page (index 0 is page 1), null where
   * none is known: a PDF's own page labels ("iv", "16"), else the number printed in the
   * header or footer band when neighbouring pages agree. Never guessed.
   */
  pageLabels?: Array<string | null>;
  lines: Line[];
  /** Title found in file metadata or layout, if any. */
  titleHint?: string;
  warnings: string[];
  /** Bytes of every figure in `lines`, by hash. */
  media?: Map<string, StoredImage>;
  /** Slides (page numbers) whose text is a layout that could not be looked at: its order says nothing about what belongs together. */
  loose?: number[];
  /** What was lost or worked around while reading, counted: the extraction status is made from these. */
  stats?: ParseStats;
}

/** Counts behind a file's extraction status. Absent means none. */
export interface ParseStats {
  /** Pages whose extracted text was garbage (a font without a character map) and that are read from their picture instead. */
  pagesGarbled?: number;
  /** Pages beyond the page limit, not read. */
  pagesNotRead?: number;
  /** Pages on which ruled tables could not be read as tables. */
  tablesLost?: number;
  /** Pictures that could not be taken out of the file or kept. */
  figuresLost?: number;
  /** Spreadsheets: rows, columns and sheets left out by the limits, hidden sheets, formulas without a stored value. */
  rowsOmitted?: number;
  columnsOmitted?: number;
  sheetsSkipped?: number;
  sheetsHidden?: number;
  formulasUncomputed?: number;
  /** Bytes of the file that were not read: parts left out by a limit. */
  bytesSkipped?: number;
  /** Parts of the file left out by a limit: chapters of a book beyond the chapter limit. */
  partsSkipped?: number;
  /** Pictures, frames and other content the file only points to elsewhere: never fetched. */
  remoteSkipped?: number;
  /** Text was taken without its structure: paragraphs and table cells are not kept apart. */
  textOnly?: boolean;
  /** Slides could not be drawn, so laid-out slides were read from their text alone. */
  slidesNotDrawn?: number;
  /** Read after LibreOffice converted it to this format. */
  convertedTo?: string;
  /** Pages (PDF) whose text stood side by side in columns, read in an order that may not be the author's. */
  pagesOrderUncertain?: number;
  /** PDF: the layout service and its models, where one was asked where the tables are (parse/layout.ts). */
  layout?: string;
  /** PDF: tables printed without rulings that the layout model found, filled with the page's own text. */
  tablesByLayout?: number;
  /** PDF: pages the layout service was asked for and did not read: read as without it. */
  pagesWithoutLayout?: number;
  /** Running headers and footers taken out of the text (PDF): how many lines, and the distinct ones (at most 20, digits as #). */
  furnitureRemoved?: number;
  furniture?: string[];
  /**
   * Where the losses above are: for a count's snake_case name (pages_garbled, tables_lost,
   * rows_omitted, ...), the pages, slides or sheets it happened on, 1-based.
   */
  at?: Record<string, number[]>;
}

/** Most places listed for one kind of loss; a longer list is cut (the count is still whole). */
export const MAX_PLACES = 200;

/** Note that a loss happened at a page, slide or sheet. */
export function markAt(stats: ParseStats, key: string, place: number | undefined): void {
  if (!place) return;
  stats.at ??= {};
  stats.at[key] ??= [];
  const list = stats.at[key];
  if (list.length < MAX_PLACES && list[list.length - 1] !== place && !list.includes(place)) list.push(place);
}

/** How well a file was read. Stored with the version (`document_versions.extraction`) and returned by the API. */
export type ExtractionStatus = 'ok' | 'partial' | 'needs_ocr' | 'encrypted' | 'unsupported' | 'failed';

export interface Extraction {
  status: ExtractionStatus;
  /** A short machine reason: the largest loss for `partial`, the cause otherwise. Absent when `ok`. */
  reason?: string;
  /** The counts behind the status, snake_case, only those that are not zero. */
  counts: Record<string, number>;
  /** What the numbers in `at` count: the file's pages, slides or sheets. Absent for files without numbered places. */
  unit?: 'page' | 'slide' | 'sheet';
  /** For some counts, where in the file: the pages, slides or sheets, 1-based, ascending, at most MAX_PLACES each. */
  at?: Record<string, number[]>;
  /** What was taken out of the text on purpose and kept here: running headers and footers (at most 20, as first seen). */
  removed?: { furniture: string[] };
  /** PDF: the layout service and its models that said where the tables are, where one was asked (parse/layout.ts). */
  layout?: string;
  /**
   * How the passage flags (passage_quality) were found: when the file was read ('parse'); later,
   * by reading the stored original again ('reparse', cli quality backfill); or from the stored
   * passages alone, because the original could not be read again ('stored': only flattened
   * table rows in a PDF and unread pictures). Absent: no flags were looked for.
   */
  quality?: 'parse' | 'reparse' | 'stored';
}

/**
 * A file that was accepted but could not be read, with its extraction status: password
 * protection, a converter that is not installed, a time or memory limit, damage.
 */
export class ParseFailure extends Error {
  constructor(
    public readonly status: Extract<ExtractionStatus, 'encrypted' | 'unsupported' | 'failed' | 'needs_ocr'>,
    public readonly reason: string,
    message: string,
  ) {
    super(message);
  }
}

export interface StoredImage {
  data: Uint8Array;
  mime: string;
  width: number;
  height: number;
}

/**
 * A file this server does not read. `reason` names why, so that the person uploading it is
 * told in their own language; the message is in the content language, for what is kept.
 */
export class UnsupportedFormat extends Error {
  constructor(
    public readonly reason: 'format' | 'legacyOffice' | 'encrypted' | 'archive' | 'image' | 'notText' | 'tooLarge',
    message: string,
  ) {
    super(message);
  }
}
