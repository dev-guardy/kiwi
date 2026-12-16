/**
 * Storing the quality flags of passages (parse/quality.ts says what each flag means) and the page numbers a file
 * prints, per version, when the file is read (ingest/parse-task.ts). The claims check reads the flags
 * (compile/trust.ts), and a source's page shows them (api/views.ts).
 */
import type { Tx } from '../db.ts';
import type { PassageQuality } from '../parse/quality.ts';

/** Replace the flags of a version's passages, in the transaction that stores its draft. */
export async function storeQuality(tx: Tx, versionId: string, flags: Map<number, PassageQuality>): Promise<void> {
  await tx`delete from passage_quality where version_id = ${versionId}`;
  if (!flags.size) return;
  const rows = [...flags].map(([ordinal, q]) => ({
    ordinal,
    flags: q.flags,
    detail: q.pages ? { pages: q.pages } : {},
  }));
  await tx`
    insert into passage_quality (version_id, ordinal, flags, detail)
    select ${versionId}, x.ordinal, x.flags, x.detail
    from jsonb_to_recordset(${tx.json(rows as never)}) as x(ordinal int, flags text[], detail jsonb)`;
}

/**
 * Keep the page numbers the file prints or declares (ParsedFile.pageLabels) with the version,
 * and give the passages already stored in it the label of the page they start on (passages
 * stored later get theirs from the database: migration 029).
 */
export async function storePageLabels(
  tx: Tx,
  versionId: string,
  labels: Array<string | null> | undefined,
): Promise<void> {
  const json = labels?.some((l) => l) ? labels : null;
  await tx`
    update document_versions
       set page_labels = case when ${tx.json(json as never)}::jsonb = 'null'::jsonb then null
                              else array(select x from jsonb_array_elements_text(${tx.json(json as never)}::jsonb) with ordinality as t(x, i) order by i) end
     where id = ${versionId}`;
  await tx`update version_segments vs set page_label = v.page_labels[vs.page_start] from document_versions v where v.id = vs.version_id and vs.version_id = ${versionId}`;
}
