/**
 * Which passages were read too poorly to take numbers from (parse/quality.ts): a table read as
 * lines of bare numbers, a table the reader could not find the cells of, spreadsheet formulas
 * with no stored value, text a vision model could barely make out.
 *
 * Reading such a passage does not fail; what fails is putting its numbers back together. A writer
 * shown "91.9 88.4 102.2" under a heading of years will assign each number to a year and publish
 * the guess as a figure of the source. So the planner never makes such passages the only basis
 * of a page of their own (plan.ts), and the writer is told, passage by passage, that it may say
 * what the table is about but must not restate its numbers (write/evidence.ts). Refusing a published
 * number that rests on such a passage alone is the verifier's part.
 */
import { sql } from '../db.ts';
import { NUMBERS_UNTRUSTED, type PassageFlag } from '../parse/quality.ts';

/**
 * Of these segments, those flagged in any version they appear in. Before the flags were recorded
 * (migration 029) there is no table to read, and nothing is flagged.
 */
export const untrustedNumbers = (segmentIds: string[]): Promise<Set<string>> => flagged(segmentIds, NUMBERS_UNTRUSTED);

/** Of these segments, those a machine wrote down from a recording: a name or a number in them may be misheard, and the writer is told so. */
export const heardOnly = (segmentIds: string[]): Promise<Set<string>> =>
  flagged(segmentIds, new Set(['from_recording']));

/** Of these segments, those that are messages people wrote one another: a page tells what they came to, and not each of them. */
export const messagesOnly = (segmentIds: string[]): Promise<Set<string>> =>
  flagged(segmentIds, new Set(['from_conversation']));

async function flagged(segmentIds: string[], flags: ReadonlySet<PassageFlag>): Promise<Set<string>> {
  if (segmentIds.length === 0) return new Set();
  const [table] = await sql<{ here: boolean }[]>`select to_regclass('public.passage_quality') is not null as here`;
  if (!table?.here) return new Set();
  const rows = await sql<{ id: string }[]>`
    select distinct vs.segment_id as id
    from version_segments vs join passage_quality q on q.version_id = vs.version_id and q.ordinal = vs.ordinal
    where vs.segment_id = any(${segmentIds}) and q.flags && ${[...flags]}::text[]`;
  return new Set(rows.map((r) => r.id));
}

/**
 * Whether a planned page would rest on untrustworthy numbers alone: every passage of it that is
 * not a picture is flagged. Pictures are left out of the count; they say nothing of the table.
 */
export function restsOnUntrusted(passages: Array<{ id: string; figure: boolean }>, untrusted: Set<string>): boolean {
  const text = passages.filter((p) => !p.figure);
  return text.length > 0 && text.every((p) => untrusted.has(p.id));
}
