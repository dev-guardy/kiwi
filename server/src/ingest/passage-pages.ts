/**
 * The pages of a laid-out file's passages, where its reading did not note them: an HWP or HWPX file read before its
 * reading gave each paragraph the page it starts on (parse/hwp.ts). Each passage is found by its words in the pages as
 * the reader lays the file out (view/pages.ts, the same engine): its first words give the page it starts on, its last
 * the page it ends on. Nothing else about the passage changes, and no model is asked.
 *
 * Passages are taken in their order, each looked for from the page the one before started on, so that words a file
 * repeats (a heading in its table of contents, a clause quoted again) are placed where the passage stands. A picture,
 * whose words are what it was read to show and are on no page, stands where the text before it ends. So does a passage
 * whose words are found nowhere as they were read (the rest of a long table, its header repeated, a form's blanks): it
 * runs from where the passage before it ends to where the one after it starts.
 */
import { sql } from '../db.ts';
import { PAGED, pageTexts, squash } from '../view/pages.ts';

/** How much of a passage's start or end is looked for, longest first, until one is found. */
const HEADS = [60, 40, 24, 14];

/** The first page at or after `from` (0-based) holding one of the heads of `text`, or -1. Pure. */
export function pageHolding(pages: readonly string[], text: string, from: number, tail = false): number {
  const words = squash(text);
  if (words.length < 4) return -1;
  for (const n of HEADS) {
    if (n > words.length && n !== HEADS[HEADS.length - 1]) continue;
    const part = tail ? words.slice(-n) : words.slice(0, n);
    for (let i = Math.max(0, from); i < pages.length; i++) if (pages[i]!.includes(part)) return i;
  }
  return -1;
}

type Pages = { start: number; end: number };

/** Each passage without pages, put from where the one before it ends to where the one after it starts. Pure. */
export function between(pages: ReadonlyArray<Pages | undefined>): Array<Pages | undefined> {
  return pages.map((p, i) => {
    if (p) return p;
    const before = pages
      .slice(0, i)
      .reverse()
      .find((x) => x);
    const after = pages.slice(i + 1).find((x) => x);
    if (!before && !after) return undefined;
    const start = before?.end ?? after!.start;
    return { start, end: Math.max(start, after?.start ?? start) };
  });
}

/**
 * Pages for the passages of one version that have none, 1-based, by their words (above). Says how many were placed
 * and how many could not be. A version of a file that is not laid out (a PDF has its pages from its reading) is left.
 */
export async function placePassages(versionId: string): Promise<{ placed: number; unplaced: number }> {
  const [v] = await sql<{ id: string; storage_key: string; format: string }[]>`
    select id, storage_key, format from document_versions where id = ${versionId}`;
  if (!v || !PAGED.has(v.format)) return { placed: 0, unplaced: 0 };
  const rows = await sql<
    { segment_id: string; kind: string; text: string; page_start: number | null; page_end: number | null }[]
  >`
    select vs.segment_id, s.kind, s.text, vs.page_start, vs.page_end from version_segments vs join segments s on s.id = vs.segment_id
    where vs.version_id = ${versionId} order by vs.ordinal`;
  if (!rows.some((r) => r.page_start === null)) return { placed: 0, unplaced: 0 };
  const pages = (await pageTexts(v)).map(squash);
  // 1-based, as kept; a passage with a page already keeps it, and says where the next is looked for.
  const place = new Map<string, Pages>();
  let at = 0;
  let ended = 0;
  for (const r of rows) {
    if (r.page_start !== null) {
      at = r.page_start - 1;
      ended = (r.page_end ?? r.page_start) - 1;
      continue;
    }
    if (r.kind === 'figure') {
      place.set(r.segment_id, { start: ended + 1, end: ended + 1 });
      continue;
    }
    // From where the passage before started; failing that, anywhere (a passage the reading took out of order).
    let start = pageHolding(pages, r.text, at);
    if (start < 0) start = pageHolding(pages, r.text, 0);
    if (start < 0) continue;
    const last = pageHolding(pages, r.text, start, true);
    const end = last < 0 ? start : last;
    place.set(r.segment_id, { start: start + 1, end: end + 1 });
    at = start;
    ended = end;
  }
  // What was not found by its words stands between its neighbours.
  const known = rows.map((r) =>
    r.page_start !== null ? { start: r.page_start, end: r.page_end ?? r.page_start } : place.get(r.segment_id),
  );
  const filled = between(known);
  let unplaced = 0;
  rows.forEach((r, i) => {
    if (r.page_start !== null || place.has(r.segment_id)) return;
    if (filled[i]) place.set(r.segment_id, filled[i]);
    else unplaced++;
  });
  const found = [...place].map(([segment_id, p]) => ({ segment_id, ...p }));
  if (found.length) {
    await sql`
      update version_segments vs set page_start = f.start, page_end = f.end
      from jsonb_to_recordset(${sql.json(found as never)}) as f(segment_id text, start int, "end" int)
      where vs.version_id = ${versionId} and vs.segment_id = f.segment_id and vs.page_start is null`;
  }
  return { placed: found.length, unplaced };
}
