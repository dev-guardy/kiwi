/**
 * Reading a file again from its stored original, without uploading it again: after a
 * failure (a converter that was not installed, a time limit, a vision model that was
 * down) or after a reading that left something out. The original bytes and the intake
 * record are not touched; the version's reading (its status, extraction and segments) is
 * replaced when the new reading is done, as `cli reparse` and the administrator's
 * POST /api/admin/versions/reparse do.
 */
import { sql } from '../db.ts';
import type { ExtractionStatus } from '../parse/types.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND } from '../tasks/schedule.ts';

/** What is read again when nothing narrower is asked for: every reading that is not whole, except a password-protected file, which reads the same however often it is read. */
export const RETRY_BY_DEFAULT: ExtractionStatus[] = ['failed', 'unsupported', 'needs_ocr', 'partial'];

/** Queue the given versions to be read again. Ids that name no version are returned apart. */
export async function retryExtraction(ids: string[]): Promise<{ queued: string[]; missing: string[] }> {
  const wanted = [...new Set(ids)];
  const found = new Set(
    (await sql<{ id: string }[]>`select id from document_versions where id = any(${wanted})`).map((r) => r.id),
  );
  for (const id of wanted) if (found.has(id)) await enqueue('parse', id, { versionId: id }, { priority: BAND.parse });
  return { queued: wanted.filter((id) => found.has(id)), missing: wanted.filter((id) => !found.has(id)) };
}

/**
 * The versions whose reading has one of these statuses, oldest first. A version that
 * failed before extraction statuses were recorded counts as failed. Versions already
 * waiting to be read or being read are left out.
 */
export async function versionsToRetry(
  filter: { statuses?: ExtractionStatus[]; collectionId?: string; limit?: number } = {},
): Promise<string[]> {
  const statuses = filter.statuses?.length ? filter.statuses : RETRY_BY_DEFAULT;
  const rows = await sql<{ id: string }[]>`
    select v.id from document_versions v
    where (v.extraction->>'status' = any(${statuses})
           or (v.extraction is null and v.status = 'failed' and 'failed' = any(${statuses})))
      and (${filter.collectionId ?? null}::text is null or v.collection_id = ${filter.collectionId ?? null})
      and not exists (select 1 from tasks t where t.kind = 'parse' and t.key = v.id and t.status in ('queued', 'running'))
    order by v.created_at
    limit ${Math.max(1, Math.min(10_000, filter.limit ?? 10_000))}`;
  return rows.map((r) => r.id);
}
