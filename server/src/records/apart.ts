/**
 * Sources that each tell one case, and not the same one.
 *
 * Papers on one form share their heading, their boxes and most of their words, and to whoever compares two of them they
 * look like editions of one source. Which case each tells settles it.
 */
import { sql } from '../db.ts';
import { casesTold, type Telling } from './same.ts';

/** Which of `others` tell one case each, and another than the one `documentId` tells. */
export async function tellOtherCases(documentId: string, others: readonly string[]): Promise<Set<string>> {
  if (!others.length) return new Set();
  const rows = await sql<Telling[]>`
    select r.id, r.document_id, r.title, r.asked, r.raised_norm, r.raised_on, 1 as among, false as listed
    from records r join record_readings g on g.version_id = r.version_id and g.found = 1
    where r.document_id = any(${[documentId, ...others]}) and not r.listed`;
  const own = rows.find((r) => r.document_id === documentId);
  if (!own) return new Set();
  return new Set(rows.filter((r) => r !== own && casesTold([own, r]).length === 2).map((r) => r.document_id));
}
