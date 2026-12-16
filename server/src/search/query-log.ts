/**
 * What is kept of a search, and for how long.
 *
 * Every search run from the site or by an assistant leaves one row in `search_log`: the words as
 * typed (`q`) and in normal form (`q_norm`), the signed-in reader's id (none for a guest), the
 * tab, how many results there were, the best score, the time taken and where it came from
 * (`via`: web, agent, request). The rows are read for three things only, all within weeks:
 *
 *   - words searched again and again with no page about them become page candidates
 *     (compile/patrol.ts, 14 days; compile/discover.ts, 30 days, counting distinct readers);
 *   - a result opened from a search teaches the ranking which page answers those words
 *     (popularity.ts, when the click arrives);
 *   - a reader who asks for a page on a search that found nothing (`via = 'request'`) adds
 *     one to the demand for it, the same way a repeated search does. It never writes a page:
 *     a page is written only from sources, and only when the sources cover the subject.
 *
 * So the reader's id is cleared after READER_DAYS and the row deleted after KEEP_DAYS. Words
 * that identify a person or an account (an e-mail address, a phone number, a resident
 * registration number, a long run of digits such as a card or account number) are never stored:
 * the row keeps the words with those parts replaced and an empty normal form, so it counts as a
 * search but never becomes a page candidate or a ranking signal.
 */
import { sql } from '../db.ts';
import { normName } from '../util/text.ts';

/** Rows older than this are deleted (popularity.ts, daily upkeep). Nothing reads them after 30 days. */
export const KEEP_DAYS = 90;
/** The reader's id is cleared after this (same upkeep): the longest window that counts distinct readers (discover.ts). */
export const READER_DAYS = 30;

const IDENTIFYING: RegExp[] = [
  /[^\s@]+@[^\s@]+\.[^\s@]+/g,
  // Resident registration number: six digits, a dash or not, seven digits.
  /\b\d{6}\s*-?\s*[1-8]\d{6}\b/g,
  // Phone numbers, Korean and international.
  /(?:\+\d{1,3}[\s.-]?)?\b0?1[016789][\s.-]?\d{3,4}[\s.-]?\d{4}\b/g,
  /\b0\d{1,2}[\s.-]\d{3,4}[\s.-]\d{4}\b/g,
  // Twelve digits or more, spaced or dashed: cards, accounts.
  /\b\d(?:[\s-]?\d){11,}\b/g,
];

/** The words of a query as they may be stored, and whether anything had to be taken out. */
export function storableQuery(q: string): { q: string; withheld: boolean } {
  let out = q;
  for (const re of IDENTIFYING) out = out.replace(re, '[…]');
  return { q: out, withheld: out !== q };
}

export interface LoggedSearch {
  userId: string | null;
  q: string;
  vertical: string;
  results: number;
  topScore: number | null;
  tookMs: number;
  via: string;
}

/** Writes one search and returns its id, for the clicks that follow it. */
export async function logSearch(s: LoggedSearch): Promise<string | null> {
  const kept = storableQuery(s.q);
  const [row] = await sql<{ id: string }[]>`
    insert into search_log (user_id, q, q_norm, vertical, n_results, top_score, took_ms, via)
    values (${s.userId}, ${kept.q}, ${kept.withheld ? '' : normName(s.q)}, ${s.vertical}, ${s.results}, ${s.topScore}, ${s.tookMs}, ${s.via})
    returning id::text as id`;
  return row?.id ?? null;
}

/**
 * A reader asks for a page on a search that found no page. Counted once per reader, words and
 * day; nothing else happens until the demand and the sources are there (see above).
 */
export async function requestPage(userId: string, q: string): Promise<'recorded' | 'withheld'> {
  const kept = storableQuery(q);
  if (kept.withheld || !normName(q)) return 'withheld';
  await sql`
    insert into search_log (user_id, q, q_norm, vertical, n_results, took_ms, via)
    select ${userId}, ${kept.q}, ${normName(q)}, 'all', 0, 0, 'request'
    where not exists (select 1 from search_log where via = 'request' and user_id = ${userId} and q_norm = ${normName(q)} and at > now() - interval '1 day')`;
  return 'recorded';
}
