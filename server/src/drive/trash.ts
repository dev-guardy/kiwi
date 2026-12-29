/**
 * The trash.
 *
 * Putting a source in the trash takes out, at once, everything that was made from it: the pages
 * written from it alone, every revision of another page that was shown its text, its passages in
 * the search index, its place in the feed. That is the removal there has always been
 * (ingest/remove.ts), and it is what makes the trash safe to rely on: nothing a reader finds still
 * rests on a source that is in it.
 *
 * What the trash keeps is what the source was (its name, where it lay, who could read it) and its
 * files, so that it can be taken out again. Taking it out hands the files in again where they lay:
 * the source is read and written up anew. Its pages are made again, not brought back, so what
 * people had edited on them by hand is not there; the removal promises that no sentence of a
 * removed source stays in any history, and the trash does not weaken that.
 *
 * A source stays in the trash for `drive.trashDays` days (30 unless set), then its files are
 * dropped for good, by the patrol (`expireTrash`).
 */
import { isKept } from '../auth/acl.ts';
import { sql } from '../db.ts';
import { takeOutEdition } from '../ingest/placement.ts';
import { dropStored, removeDocument } from '../ingest/remove.ts';
import { registerUpload } from '../ingest/upload.ts';
import { getSetting } from '../settings.ts';
import { getFile } from '../storage.ts';
import { randomId } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { type Actor, ensurePath, newBatch, record } from './store.ts';

export const TRASH_DAYS_KEY = 'drive.trashDays';
export const TRASH_DAYS = 30;
/** How long a source stays in the trash: 1 to 365 days. */
export async function trashDays(): Promise<number> {
  const n = Number(await getSetting<number>(TRASH_DAYS_KEY, TRASH_DAYS));
  return Number.isFinite(n) ? Math.min(365, Math.max(1, Math.round(n))) : TRASH_DAYS;
}

export interface Trashed {
  id: string;
  title: string;
  /** Pages written from it alone, withdrawn with it. */
  pages: number;
  /** Pages across sources that are written again without it. */
  rewritten: number;
}

/**
 * Put a source in the trash. Undefined when there is no such source. Who may is the caller's to check (api/views.ts,
 * mayRemove). `by`: the person; null with `actor`, an agent's change (drive/weed.ts), recorded with its reason.
 */
export async function trashSource(
  documentId: string,
  by: string | null,
  o: { actor?: Actor; reason?: string } = {},
): Promise<Trashed | undefined> {
  const id = randomId('trs');
  const actor: Actor = o.actor ?? { type: 'person', id: by };
  const removed = await removeDocument(documentId, by ?? actor.id ?? actor.type, async (tx) => {
    const [d] = await tx<
      {
        collection_id: string;
        title: string;
        doc_type: string;
        issuer: string | null;
        folder_id: string | null;
        filed_by: string;
        audience_id: string;
        level: number;
        security: string[];
      }[]
    >`select collection_id, title, doc_type, issuer, folder_id, filed_by, audience_id, level, security from documents where id = ${documentId}`;
    if (!d) return;
    // The names down to where it lay: enough to make the folders again should they be gone when it is taken back out.
    const path = d.folder_id
      ? (
          await tx<{ name: string }[]>`
            with recursive up as (
              select id, parent_id, name, 1 as lv from folders where id = ${d.folder_id}
              union all select f.id, f.parent_id, f.name, up.lv + 1 from folders f join up on f.id = up.parent_id
            ) select name from up order by lv desc`
        ).map((r) => r.name)
      : [];
    await tx`
      insert into trashed_sources (id, collection_id, document_id, title, doc_type, issuer, folder_id, folder_path, filed_by, audience_id, level, trashed_by, security)
      values (${id}, ${d.collection_id}, ${documentId}, ${d.title}, ${d.doc_type}, ${d.issuer}, ${d.folder_id}, ${path}, ${d.filed_by},
              ${d.audience_id}, ${d.level}, ${by}, ${d.security})`;
    // Its files in the order they came. The same bytes linked twice are one file.
    await tx`
      insert into trashed_files (trash_id, seq, filename, format, bytes, sha256, storage_key, uploaded_by, uploaded_at)
      select ${id}, (row_number() over (order by v.created_at, v.id))::int, v.filename, v.format, v.bytes, v.sha256, v.storage_key, v.uploaded_by, v.created_at
      from (select distinct on (storage_key) * from document_versions where document_id = ${documentId} order by storage_key, created_at, id) v`;
    await record(tx, newBatch(), { id: d.collection_id, audience_id: d.audience_id, level: d.level }, actor, [
      {
        kind: 'trashed',
        document: documentId,
        title: d.title,
        from: d.folder_id,
        before: { trash_id: id },
        readers: { audience: d.audience_id, level: d.level },
        ...(o.reason ? { reason: o.reason } : {}),
      },
    ]);
  });
  if (!removed) return undefined;
  await sql`update trashed_sources set pages = ${removed.articles}, rewritten = ${removed.rewritten} where id = ${id}`;
  return { id, title: removed.title, pages: removed.articles, rewritten: removed.rewritten };
}

/**
 * One file of a source, by itself: the source goes on with the others. A source's only file takes the source with it.
 * A file kept beside an edition as the same text in another format goes from there without a trace in what is written.
 */
export async function trashFile(versionId: string, by: string): Promise<Trashed | undefined> {
  const [v] = await sql<{ document_id: string | null; status: string; others: number }[]>`
    select v.document_id, v.status,
           (select count(*)::int from document_versions x where x.document_id = v.document_id and x.id <> v.id) as others
    from document_versions v where v.id = ${versionId}`;
  if (!v?.document_id) return undefined;
  if (!v.others) return trashSource(v.document_id, by);
  if (v.status === 'linked') {
    const alone = await takeOutEdition(versionId, by);
    return alone ? trashSource(alone, by) : undefined;
  }
  const id = randomId('trs');
  const title = await sql.begin(async (tx) => {
    const [kept] = await tx<{ title: string }[]>`
      insert into trashed_sources (id, collection_id, document_id, title, doc_type, issuer, folder_id, folder_path, filed_by, audience_id, level, trashed_by, security)
      select ${id}, d.collection_id, d.id, d.title, d.doc_type, d.issuer, d.folder_id, '{}', d.filed_by, d.audience_id, d.level, ${by}, d.security
      from documents d where d.id = ${v.document_id} returning title`;
    if (!kept) return undefined;
    await tx`
      insert into trashed_files (trash_id, seq, filename, format, bytes, sha256, storage_key, uploaded_by, uploaded_at)
      select ${id}, 1, filename, format, bytes, sha256, storage_key, uploaded_by, created_at from document_versions where id = ${versionId}`;
    await tx`
      insert into removed_files (collection_id, sha256, filename, removed_by)
      select collection_id, sha256, filename, ${by} from document_versions where id = ${versionId}
      on conflict (collection_id, sha256) do update set removed_at = now(), removed_by = excluded.removed_by`;
    await tx`delete from tasks where status = 'queued' and kind in ('parse', 'link') and key = ${versionId}`;
    await tx`delete from document_versions where id = ${versionId}`;
    return kept.title;
  });
  return title === undefined ? undefined : { id, title, pages: 0, rewritten: 0 };
}

interface TrashedRow {
  id: string;
  collection_id: string;
  document_id: string;
  title: string;
  folder_id: string | null;
  folder_path: string[];
  filed_by: 'none' | 'agent' | 'person';
  audience_id: string;
  level: number;
  security: string[];
}

export interface Restored {
  title: string;
  /** Files handed in again, and files that were there again already (someone uploaded the same bytes meanwhile). */
  files: number;
  already: number;
  /** Files whose bytes could not be read back. */
  lost: number;
  folder_id: string | null;
}

/**
 * Take a source back out of the trash: its files are handed in again where it lay, and it is read
 * and written up anew. The folders down to there are made again if they are gone. It leaves the
 * trash unless none of its files could be read back.
 */
export async function restoreSource(trashId: string, by: string): Promise<Restored | undefined> {
  const [t] = await sql<TrashedRow[]>`
    select id, collection_id, document_id, title, folder_id, folder_path, filed_by, audience_id, level, security from trashed_sources where id = ${trashId}`;
  if (!t) return undefined;
  const files = await sql<{ filename: string; storage_key: string }[]>`
    select filename, storage_key from trashed_files where trash_id = ${trashId} order by seq`;
  const whose = t.filed_by === 'person' ? 'person' : 'agent';
  const folder =
    t.folder_id ?? (t.folder_path.length ? await ensurePath(by, t.collection_id, null, t.folder_path, whose) : null);
  let again = 0;
  let already = 0;
  let lost = 0;
  for (const f of files) {
    try {
      const r = await registerUpload({
        collectionId: t.collection_id,
        filename: f.filename,
        data: new Uint8Array(await getFile(f.storage_key)),
        userId: by,
        folderId: folder,
        // One that waited to be filed waits again; one that lay somewhere lies there again, as whose it was.
        ...(t.filed_by === 'none' ? {} : { filedBy: whose }),
        // Read by the same groups as before it went.
        ...(t.security.length ? { security: t.security } : {}),
        ...(isKept(t.audience_id) ? { keptBack: true } : {}),
        // Taken back by a person: theirs to keep, not the agents' to weed again (drive/weed.ts).
        restoredFrom: trashId,
      });
      if (r.duplicate) already++;
      else again++;
    } catch (e) {
      lost++;
      log.warn('a file could not be taken back out of the trash', {
        trash: trashId,
        file: f.filename,
        error: errorMessage(e),
      });
    }
  }
  if (files.length > 0 && lost === files.length)
    return { title: t.title, files: 0, already: 0, lost, folder_id: folder };
  await sql.begin(async (tx) => {
    await tx`delete from trashed_sources where id = ${trashId}`;
    await record(
      tx,
      newBatch(),
      { id: t.collection_id, audience_id: t.audience_id, level: t.level },
      { type: 'person', id: by },
      [
        {
          kind: 'restored',
          document: t.document_id,
          title: t.title,
          to: folder,
          readers: { audience: t.audience_id, level: t.level },
        },
      ],
    );
  });
  return { title: t.title, files: again, already, lost, folder_id: folder };
}

/** Drop a source in the trash for good: its record, and its files where nothing else is kept by the same bytes. */
export async function purgeTrashed(trashId: string, actor: Actor): Promise<boolean> {
  const keys = (
    await sql<{ storage_key: string }[]>`select storage_key from trashed_files where trash_id = ${trashId}`
  ).map((r) => r.storage_key);
  const gone = await sql.begin(async (tx) => {
    const [t] = await tx<TrashedRow[]>`
      delete from trashed_sources where id = ${trashId}
      returning id, collection_id, document_id, title, folder_id, folder_path, filed_by, audience_id, level, security`;
    if (!t) return false;
    await record(tx, newBatch(), { id: t.collection_id, audience_id: t.audience_id, level: t.level }, actor, [
      { kind: 'purged', document: t.document_id, title: t.title, readers: { audience: t.audience_id, level: t.level } },
    ]);
    return true;
  });
  if (!gone) return false;
  const used = new Set(
    (keys.length
      ? await sql<{ storage_key: string }[]>`
          select storage_key from document_versions where storage_key = any(${keys})
          union select storage_key from trashed_files where storage_key = any(${keys})`
      : []
    ).map((r) => r.storage_key),
  );
  await dropStored(keys.filter((k) => !used.has(k)));
  return true;
}

/** The patrol's share: sources that have been in the trash for its days are dropped for good. */
export async function expireTrash(limit = 50): Promise<number> {
  const days = await trashDays();
  const due = await sql<{ id: string }[]>`
    select id from trashed_sources where trashed_at < now() - make_interval(days => ${days}) order by trashed_at limit ${limit}`;
  let n = 0;
  for (const t of due) if (await purgeTrashed(t.id, { type: 'system', id: null })) n++;
  return n;
}

/** The sources lying in a folder or anywhere below it. */
export async function sourcesUnder(collectionId: string, folderId: string): Promise<string[]> {
  const rows = await sql<{ id: string }[]>`
    with recursive down as (
      select id from folders where id = ${folderId} and collection_id = ${collectionId}
      union all select f.id from folders f join down d on f.parent_id = d.id
    ) select d.id from documents d join down on down.id = d.folder_id order by d.id`;
  return rows.map((r) => r.id);
}

/**
 * Take a folder away once nothing lies in it or below it (its sources were trashed or moved first).
 * Its empty folders go with it. False while a source is still there.
 */
export async function removeEmptyFolder(collectionId: string, folderId: string, by: string): Promise<boolean> {
  if ((await sourcesUnder(collectionId, folderId)).length > 0) return false;
  return sql.begin(async (tx) => {
    const [col] = await tx<{ id: string; audience_id: string; level: number }[]>`
      select id, audience_id, level from collections where id = ${collectionId}`;
    const rows = await tx<
      { id: string; name: string; about: string; parent_id: string | null; made_by: string; lv: number }[]
    >`
      with recursive down as (
        select id, name, about, parent_id, made_by, 1 as lv from folders where id = ${folderId} and collection_id = ${collectionId}
        union all select f.id, f.name, f.about, f.parent_id, f.made_by, d.lv + 1 from folders f join down d on f.parent_id = d.id
      ) select id, name, about, parent_id, made_by, lv from down order by lv desc, id`;
    if (!col || rows.length === 0) return false;
    await tx`delete from folders where id = ${folderId}`;
    // Deepest first, so that taking the batch back makes a parent again before its children.
    await record(
      tx,
      newBatch(),
      col,
      { type: 'person', id: by },
      rows.map((f) => ({
        kind: 'folder_removed' as const,
        folder: f.id,
        title: f.name,
        from: f.parent_id,
        before: { name: f.name, about: f.about, parent_id: f.parent_id, made_by: f.made_by },
      })),
    );
    return true;
  });
}
