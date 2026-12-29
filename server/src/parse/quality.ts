/**
 * How far each passage of a version can be trusted as read.
 *
 * A file that parsed is not a file that was understood. Where the reading can tell it
 * went wrong in a place, the passages from that place carry a flag, stored per version
 * and passage (passage_quality, migration 029) and read by the writers and the claims
 * check: a number resting only on a passage whose numbers are not trustworthy is not
 * published as a fact.
 *
 *   numbers or table structure not trustworthy (NUMBERS_UNTRUSTED)
 *     table_flattened  rows of a table read as plain lines of numbers: the column headers,
 *                      units, signs and positions that give the numbers meaning may be lost
 *     table_broken     the page's tables could not be read as tables; their text is plain lines
 *     value_missing    spreadsheet cells whose formula has no stored value: they read as empty
 *     ocr_low_quality  read from a picture with many characters the reader could not make out
 *   text order uncertain
 *     order_uncertain  text and numbers without labels stood side by side and were read across: one table, or a column beside a table, the parser could not tell (parse/pdf.ts readingBlocks)
 *   not interpreted
 *     figure_unread    a picture, chart or scanned page no model has read
 *   informational
 *     from_picture     transcribed by the vision model from a picture of the page
 *     from_recording   what was said in a recording, as a transcription service heard it: names and numbers may be misheard
 *     from_conversation messages people wrote one another (parse/chat.ts): what one of them says is theirs, and no rule
 *
 * The names are an interface (compile/ and the claims check read them): add, never rename.
 */
import type { Extraction, Line } from './types.ts';

export const PASSAGE_FLAGS = [
  'table_flattened',
  'table_broken',
  'value_missing',
  'ocr_low_quality',
  'order_uncertain',
  'figure_unread',
  'from_picture',
  'from_recording',
  'from_conversation',
] as const;
export type PassageFlag = (typeof PASSAGE_FLAGS)[number];

export const NUMBERS_UNTRUSTED: ReadonlySet<PassageFlag> = new Set([
  'table_flattened',
  'table_broken',
  'value_missing',
  'ocr_low_quality',
]);

/** A number as tables print them: 1,234 · -12.5 · (3.4) · △1.2 · 45% · 2026E · +3.0%p. */
const NUMBER = /^[-+−–△▲▼(]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:%p?|[AEFPQ]|배|x)?\)?$/i;

/** Whether a word is a number as tables print them. */
export const isNumberWord = (w: string): boolean => NUMBER.test(w);

/**
 * Whether a line that is not part of a table is a table row all the same: three or more
 * numbers, and numbers at least half of its words. Such a line has lost the table that
 * said what its numbers are ("91.9 88.4 102.2", "매출액 1,128 1,346 1,503").
 */
export function numbersWithoutTable(text: string): boolean {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length < 3) return false;
  const numbers = words.filter((w) => NUMBER.test(w)).length;
  return numbers >= 3 && numbers / words.length >= 0.5;
}

/**
 * Runs of at least `min` numbers in a row inside running text: a table row that was joined
 * with the sentences around it ("… as reported. 91.9 88.4 102.2 97.0 The figures …"). For
 * passages already stored, where the line the row stood on is no longer known.
 */
export function numberRuns(text: string, min = 4): string[] {
  const runs: string[] = [];
  let run: string[] = [];
  const close = () => {
    if (run.length >= min) runs.push(run.join(' '));
    run = [];
  };
  for (const w of text.split(/\s+/)) {
    if (w && NUMBER.test(w)) run.push(w);
    else close();
  }
  close();
  return runs;
}

/** What `passageFlags` needs of a segment draft. */
export interface PassageLike {
  ordinal: number;
  text: string;
  page_start?: number;
  page_end?: number;
  media?: { hash: string };
}

export interface PassageQuality {
  flags: PassageFlag[];
  /** The pages, slides or sheets the flags came from, when they came from places. */
  pages?: number[];
}

const squeeze = (s: string) => s.replace(/\s+/g, '');

/**
 * The flags of each passage, by ordinal (passages without a flag are left out):
 *   - from places the reading recorded (extraction.at): order_uncertain, table_broken,
 *     ocr_low_quality, from_picture, for every passage on such a page;
 *   - from lines the parser flagged (table_flattened, value_missing), for the passage
 *     their text ended up in;
 *   - from pictures no model read (figure_unread), for the passage standing for the picture.
 * `lines` are the lines after the pictures were read (ingest/figures.ts).
 */
export function passageFlags(
  lines: Line[],
  passages: PassageLike[],
  extraction: Pick<Extraction, 'unit' | 'at'>,
): Map<number, PassageQuality> {
  const out = new Map<number, { flags: Set<PassageFlag>; pages: Set<number> }>();
  const flag = (p: PassageLike, f: PassageFlag, page?: number) => {
    const e = out.get(p.ordinal) ?? { flags: new Set(), pages: new Set() };
    e.flags.add(f);
    if (page) e.pages.add(page);
    out.set(p.ordinal, e);
  };
  const at = extraction.at ?? {};
  const span = (p: PassageLike): [number, number] | undefined =>
    p.page_start ? [p.page_start, p.page_end ?? p.page_start] : undefined;

  // Places: pages (and for a deck, slides) the reading recorded something about.
  const read = new Set(at.pages_scanned ?? []);
  for (const n of at.pages_unread ?? []) read.delete(n);
  const byPlace: Array<[PassageFlag, number[]]> = [
    ['order_uncertain', at.pages_order_uncertain ?? []],
    ['table_broken', extraction.unit === 'page' ? (at.tables_lost ?? []) : []],
    ['ocr_low_quality', at.pages_low_quality ?? []],
    ['from_picture', [...read]],
  ];
  for (const [f, places] of byPlace) {
    if (!places.length) continue;
    const set = new Set(places);
    for (const p of passages) {
      const s = span(p);
      if (!s) continue;
      for (let n = s[0]; n <= s[1]; n++) if (set.has(n)) flag(p, f, n);
    }
  }

  // Lines: found in the passage their text went into, on their page when they have one.
  const onPage = new Map<number, PassageLike[]>();
  for (const p of passages) {
    const s = span(p);
    if (!s) continue;
    for (let n = s[0]; n <= s[1] && n - s[0] < 500; n++) onPage.set(n, [...(onPage.get(n) ?? []), p]);
  }
  const texts = new Map(passages.map((p) => [p.ordinal, squeeze(p.text)]));
  for (const l of lines) {
    if (!l.quality?.length) continue;
    const needle = squeeze(l.text);
    if (needle.length < 4) continue;
    const among = (l.page && onPage.get(l.page)) || passages;
    const hit = among.find((p) => texts.get(p.ordinal)!.includes(needle));
    if (hit) for (const f of l.quality) flag(hit, f, l.page);
  }

  // Pictures: a figure line with no reading after the pictures were looked at.
  const unread = new Set(lines.filter((l) => l.figure && !l.figure.reading).map((l) => l.figure!.hash));
  if (unread.size)
    for (const p of passages) if (p.media && unread.has(p.media.hash)) flag(p, 'figure_unread', p.page_start);

  return new Map(
    [...out].map(([k, e]) => [
      k,
      {
        flags: PASSAGE_FLAGS.filter((f) => e.flags.has(f)),
        ...(e.pages.size ? { pages: [...e.pages].sort((a, b) => a - b) } : {}),
      },
    ]),
  );
}

/** The per-version counts of flagged passages, for document_versions.extraction.counts. */
export function passageCounts(flags: Map<number, PassageQuality>): Record<string, number> {
  const counts: Record<string, number> = {};
  if (!flags.size) return counts;
  counts.passages_flagged = flags.size;
  for (const q of flags.values()) for (const f of q.flags) counts[`passages_${f}`] = (counts[`passages_${f}`] ?? 0) + 1;
  return counts;
}
