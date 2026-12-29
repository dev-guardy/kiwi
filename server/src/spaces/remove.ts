/**
 * The end of a space that was taken away (spaces/store.ts, removeSpace): once it has been kept as long as the trash
 * keeps things, or its owner asked for it to go at once, its sources go one after another as a source taken out of the
 * wiki does (ingest/remove.ts), with every page, case and index entry written from them, then its trash, and the space.
 */
import { spaceAudience } from '../auth/acl.ts';
import { sql } from '../db.ts';
import { purgeTrashed, trashDays } from '../drive/trash.ts';
import { removeDocument, removeUpload } from '../ingest/remove.ts';
import { log } from '../util/log.ts';

const SYSTEM = { type: 'system' as const, id: null };

/** Take a space and all in it out for good. Safe to begin again where it was broken off. */
export async function endSpace(id: string): Promise<void> {
  const [c] = await sql<{ name: string }[]>`
    select name from collections where id = ${id} and kind = 'space' and removed_at is not null`;
  if (!c) return;
  const by = 'space';
  for (const d of await sql<{ id: string }[]>`select id from documents where collection_id = ${id} order by id`)
    await removeDocument(d.id, by);
  for (const v of await sql<
    { id: string }[]
  >`select id from document_versions where collection_id = ${id} and document_id is null order by id`)
    await removeUpload(v.id, by);
  for (const t of await sql<{ id: string }[]>`select id from trashed_sources where collection_id = ${id} order by id`)
    await purgeTrashed(t.id, SYSTEM);
  await sql.begin(async (tx) => {
    // Pages across its sources have lost all they rested on.
    await tx`delete from topics where space_id = ${id}`;
    await tx`delete from collections where id = ${id} and removed_at is not null`;
    await tx`delete from audiences where id = ${spaceAudience(id)}`;
  });
  log.info('a space was removed for good', { space: id });
}

/** The patrol's share: spaces taken away longer ago than the trash keeps things. */
export async function endOldSpaces(limit = 3): Promise<number> {
  const days = await trashDays();
  const due = await sql<{ id: string }[]>`
    select id from collections where kind = 'space' and removed_at < now() - make_interval(days => ${days}) order by removed_at limit ${limit}`;
  for (const s of due) await endSpace(s.id);
  return due.length;
}
