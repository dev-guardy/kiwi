/**
 * The case a passage tells, for whoever answers from the passage.
 *
 * A year's enquiries bound in one book have the day of the book: an answer given in 2018 was cited as one of 2020, when
 * the book came out, and by the office that printed it and not the one that gave it. The case itself says whose it was
 * and when, but in its last line, which a passage of it, or a section of the wiki's page on it, seldom holds.
 */
import { SHOWN } from '../auth/acl.ts';
import { sql } from '../db.ts';

/** Who raised a case and who dealt with it, each with the day where the source gives one. */
export interface CaseAround {
  kind: string;
  title: string;
  raised_by: string | null;
  raised_on: string | null;
  handled_by: string | null;
  outcome_on: string | null;
}

/**
 * The case each of these passages stands in, of sources that tell several: one that tells a single case has that case's
 * day for its own. A passage two cases share is of neither, and a register's row says all this itself. Whoever may read
 * the passage may read of its case: both are of one source (`segments` are those the reader is given).
 *
 * `toTell` leaves out the sources whose text is not shown (auth/acl.ts, SHOWN): who asked, and when, is told to nobody.
 * What is written from such a source is written all the same, and needs the year its cases are of.
 */
export async function casesAround(
  segments: readonly string[],
  { toTell = false }: { toTell?: boolean } = {},
): Promise<Map<string, CaseAround & { id: string }>> {
  if (segments.length === 0) return new Map();
  const rows = await sql<Array<CaseAround & { id: string; segment_id: string }>>`
    select vs.segment_id, r.id, r.kind, r.title, r.raised_by, r.raised_on, r.handled_by, r.outcome_on
    from version_segments vs
    join records r on r.version_id = vs.version_id and vs.ordinal = any(r.passages) and not r.listed
    join documents d on d.id = r.document_id and d.current_version_id = vs.version_id
    where vs.segment_id = any(${[...new Set(segments)]}) and ${toTell ? SHOWN : sql`true`}
      and exists (select 1 from records o where o.document_id = r.document_id and o.id <> r.id)`;
  const out = new Map<string, CaseAround & { id: string }>();
  const shared = new Set<string>();
  for (const { segment_id, ...r } of rows) {
    if (out.has(segment_id)) shared.add(segment_id);
    out.set(segment_id, r);
  }
  for (const id of shared) out.delete(id);
  return out;
}
