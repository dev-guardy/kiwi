/**
 * The dates of a source, kept apart (docs/GLOSSARY.md, "Dates kept apart").
 *
 *   issued       when the source says it was published (title block, profile, or a person)
 *   effective    when a rule in it takes effect
 *   as_of        the date its figures or facts describe
 *   collected    when this installation received an edition (document_versions.created_at)
 *   source_changed  when an edition with different content arrived: the arrival of each
 *                edition after the source's first (an edition is a different file by
 *                construction: the same bytes are taken in twice only when a web page goes
 *                back to content it had, which is then a change again; a rendition of the
 *                same content, status 'alternate', does not count)
 *   page_updated when the text of a page titled after the source last changed: the newest
 *                revision of those pages not written by the system's own bookkeeping
 *
 * Reading a source again (parse, profile, segmentation) moves none of the last three: they
 * are arrival times and revision times, and reading again neither takes in a file nor writes
 * a revision. A source taken in today that is from 2019 is as of 2019.
 *
 * The content date of a source — what a page written from it is "as of" — is the first of: a
 * date a person set (as_of, else effective, else issued), the as_of its profile read, the
 * issued or effective date of its current edition (title block or profile).
 */
import { sql, type Tx } from '../db.ts';
import { identityDate, sourceIdentities } from './identity.ts';

export interface ContentDate {
  date: string;
  basis: 'as_of' | 'effective' | 'issued';
  by: 'source' | 'person';
}

/** The content date of each source that has one (see above). */
export async function contentDates(
  documentIds: string[],
  tx: Tx | typeof sql = sql,
): Promise<Map<string, ContentDate>> {
  const out = new Map<string, ContentDate>();
  for (const [id, i] of await sourceIdentities(documentIds, tx)) {
    // A person's date stands over any the source gives; among the source's own, as_of says best what the content describes.
    const set = (['as_of', 'effective', 'issued'] as const).find((k) => i[k].by === 'person');
    if (set) {
      out.set(id, { date: i[set].value!, basis: set, by: 'person' });
      continue;
    }
    const d = identityDate(i);
    if (d) out.set(id, { ...d, by: 'source' });
  }
  return out;
}

export interface EditionTimes {
  version_id: string;
  version_seq: number | null;
  status: string;
  filename: string;
  issued: string | null;
  effective: string | null;
  as_of: string | null;
  collected_at: Date;
  /** This edition's arrival changed the source's content: it is not the first edition taken in. */
  changed_source: boolean;
  /** When it was last read (parsed); reading again moves this, and nothing else here. */
  read_at: Date | null;
}

export interface SourceTimes {
  issued: string | null;
  effective: string | null;
  as_of: string | null;
  content_date: ContentDate | null;
  /** When its first edition was received. */
  collected_at: Date | null;
  /** When an edition with different content last arrived; null while it has one edition. */
  source_changed_at: Date | null;
  /** When the text of a page titled after it last changed; null before one is written. */
  page_updated_at: Date | null;
  editions: EditionTimes[];
}

export async function sourceTimes(documentId: string, tx: Tx | typeof sql = sql): Promise<SourceTimes | undefined> {
  const identity = (await sourceIdentities([documentId], tx)).get(documentId);
  if (!identity) return undefined;
  const editions = await tx<Array<Omit<EditionTimes, 'changed_source'>>>`
    select v.id as version_id, v.version_seq, v.status, v.filename, v.issued_date::text as issued, v.effective_date::text as effective,
           p.profile->'dates'->'as_of'->>'value' as as_of, v.created_at as collected_at, v.parsed_at as read_at
    from document_versions v left join document_profiles p on p.version_id = v.id
    where v.document_id = ${documentId} and v.status in ('linked', 'alternate')
    order by v.created_at`;
  const firstArrival = editions.find((e) => e.status === 'linked')?.version_id;
  const marked = editions.map((e) => ({
    ...e,
    changed_source: e.status === 'linked' && e.version_id !== firstArrival,
  }));
  const changes = marked.filter((e) => e.changed_source).map((e) => e.collected_at.getTime());
  const [pages] = await tx<{ at: Date | null }[]>`
    select max(r.created_at) as at
    from topics t join articles a on a.topic_id = t.id join revisions r on r.article_id = a.id
    where t.document_id = ${documentId} and a.status <> 'retired' and r.author_type <> 'system'`;
  return {
    issued: identity.issued.value,
    effective: identity.effective.value,
    as_of: identity.as_of.value,
    content_date: (await contentDates([documentId], tx)).get(documentId) ?? null,
    collected_at: marked[0]?.collected_at ?? null,
    source_changed_at: changes.length ? new Date(Math.max(...changes)) : null,
    page_updated_at: pages?.at ?? null,
    editions: marked.sort((a, b) => (a.version_seq ?? 0) - (b.version_seq ?? 0)),
  };
}
