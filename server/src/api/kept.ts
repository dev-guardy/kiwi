/**
 * What is written from a source that is not shown (auth/acl.ts, keptAudience), as it is served.
 *
 * The source itself, its passages, pictures and name are kept back by the read rule wherever they are read. What a page,
 * a post, a thread or a comment holds of them is in its text: the marks that cite a passage, and the places where one is
 * shown whole. Those are taken out as the text goes to a reader, and not when it is written, so that they are there
 * again once the source is shown.
 *
 * They are taken out for everybody. Whoever brought the source in and an administrator may open it in the drive; what
 * is written from it reads the same to them as to all others, so that what they see is what is shown.
 */
import { SHOWN } from '../auth/acl.ts';
import { citedIds } from '../compile/markup.ts';
import { type Unshown, withoutUnshown } from '../compile/unshown.ts';
import { sql } from '../db.ts';

/**
 * SQL fragment: a revision (by its alias) none of whose sources stopped being shown after it was written. One written
 * before may name such a source in its words: it is left out of the page's history while the source is not shown, and
 * the page as it stands is put in other words (compile/unnamed.ts).
 */
export const sayable = (revision: string) =>
  sql`not exists (select 1 from documents kd where kd.id = any(${sql(revision)}.evidence_document_ids) and kd.kept_since > ${sql(revision)}.created_at)`;

/** Of these sources, those worked from and not shown. */
export async function keptDocuments(ids: ReadonlyArray<string | null>): Promise<Set<string>> {
  const asked = [...new Set(ids.filter((id): id is string => !!id))];
  if (asked.length === 0) return new Set();
  const rows = await sql<{ id: string }[]>`select d.id from documents d where d.id = any(${asked}) and not ${SHOWN}`;
  return new Set(rows.map((r) => r.id));
}

/** Of these passages, those of such sources. */
export async function keptPassages(ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await sql<{ id: string }[]>`
    select s.id from segments s join documents d on d.id = s.document_id where s.id = any(${[...new Set(ids)]}) and not ${SHOWN}`;
  return new Set(rows.map((r) => r.id));
}

/** The marks in these texts that are not served: of passages of such sources, and of what their editions changed. */
export async function unshownIn(
  texts: ReadonlyArray<string | null | undefined>,
  amendments: ReadonlyArray<{ id: string; document_id: string }> = [],
): Promise<Required<Unshown>> {
  const [passages, documents] = await Promise.all([
    keptPassages(texts.flatMap((t) => citedIds(t ?? ''))),
    keptDocuments(amendments.map((m) => m.document_id)),
  ]);
  return { passages, editions: new Set(amendments.filter((m) => documents.has(m.document_id)).map((m) => m.id)) };
}

/** These texts as they are served. */
export async function served<T extends string | null | undefined>(texts: readonly T[]): Promise<T[]> {
  const unshown = await unshownIn(texts);
  return texts.map((t) => (t ? (withoutUnshown(t, unshown) as T) : t));
}
