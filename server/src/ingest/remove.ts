/**
 * Taking a document out, with everything that was made from it.
 *
 * What goes: the document and its editions, their segments and pictures, the pages
 * written about it alone, and every revision of any other page that was shown its
 * text. A page that drew on other documents too stays, loses those revisions, shows
 * the last revision written without the document if there is one, and is written again
 * from what is left. Nothing derived from the removed text is kept in a
 * history, because a history whose sources are gone can no longer be checked or
 * guarded: it would be readable by whoever may read the sources that remain.
 *
 * The search index is cleared before this returns. Files in storage go last, and only
 * when no other edition or segment still uses the same bytes, and no source in the trash
 * (drive/trash.ts) is kept by them.
 */
import { unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { countedLink, relink } from '../compile/links.ts';
import { config } from '../config.ts';
import { sql, type Tx, withLock } from '../db.ts';
import { forgetSearchResults } from '../search/cache.ts';
import { indexArticle, indexDocument } from '../search/indexer.ts';
import { forgetSource, indexThread } from '../social/threads.ts';
import { THUMB_WIDTHS, thumbKey } from '../storage.ts';
import { enqueueWrite } from '../tasks/schedule.ts';
import { errorMessage, log } from '../util/log.ts';
import { normName } from '../util/text.ts';

export interface Removal {
  title: string;
  versions: number;
  articles: number;
  /** Pages that drew on other documents too and are being written again. */
  rewritten: number;
}

/** Unlink stored bytes. The caller has made sure nothing points at them any more. */
export async function dropStored(keys: string[]): Promise<void> {
  for (const key of keys) {
    await unlink(resolve(config.dataDir, key)).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') log.warn('stored file not removed', { key, error: errorMessage(e) });
    });
  }
}

/**
 * What the wiki called things by when only the removed document said so. A concept no other source tells of goes, with
 * its name and the sentence said of it: "Deposit: 2,500, returned within 60 days" stayed behind a contract that was gone,
 * was read to the model whenever a concept was looked for, and drew the passages of the next edition to itself. One that
 * other sources tell of too keeps its passages, and goes by a name they use; the sentence is left out, since it may be
 * the removed document's (the words around the name stand in for it, compile/resolve.ts).
 *
 * Not one a person left instructions on or whose pages have a history left. `named` are those the document gave a name.
 */
async function forgetNames(tx: Tx, touched: string[], named: string[]): Promise<string[]> {
  // Those left by earlier removals too; a new one may be waiting for its passages.
  const gone = await tx<{ id: string }[]>`
    delete from topics t where t.kind in ('concept', 'synthesis') and t.status = 'active'
      and (t.id = any(${[...touched, ...named]}) or t.created_at < now() - interval '1 day')
      and not exists (select 1 from topic_evidence e where e.topic_id = t.id)
      and not exists (select 1 from topic_names n where n.topic_id = t.id)
      and not exists (select 1 from pins p where p.topic_id = t.id)
      and not exists (select 1 from articles a join revisions r on r.article_id = a.id where a.topic_id = t.id)
    returning t.id`;
  // One that had become part of a page now gone.
  await tx`
    delete from topics t where t.status = 'merged' and t.merged_into is not null
      and not exists (select 1 from topics x where x.id = t.merged_into)
      and not exists (select 1 from articles a join revisions r on r.article_id = a.id where a.topic_id = t.id)`;
  await tx`
    update topics t set descriptor = '', updated_at = now()
    where t.id = any(${named}) and t.kind = 'concept'
      and not exists (select 1 from topic_names n where n.topic_id = t.id and n.norm = t.name_norm)`;
  const lent = await tx<{ id: string; name: string; norm: string }[]>`
    select t.id, n.name, n.norm from topics t
    join lateral (select min(x.name) as name, x.norm from topic_names x where x.topic_id = t.id group by x.norm order by count(*) desc, length(x.norm) desc, x.norm limit 1) n on true
    where t.id = any(${named}) and t.kind = 'concept' and t.status = 'active'
      and not exists (select 1 from topic_names x where x.topic_id = t.id and x.norm = t.name_norm)`;
  for (const l of lent)
    await tx`
      update topics t set name = ${l.name}, name_norm = ${l.norm}, updated_at = now()
      where t.id = ${l.id} and not exists (
        select 1 from topics o where o.kind = 'concept' and o.status = 'active' and o.name_norm = ${l.norm} and o.space_id is not distinct from t.space_id)`;
  return gone.map((r) => r.id);
}

/**
 * `before` runs inside the removal, once the document is locked and before anything of it is deleted:
 * for whoever must keep a record of what it was (the trash keeps its files).
 */
export async function removeDocument(
  documentId: string,
  by: string,
  before?: (tx: Tx) => Promise<void>,
): Promise<Removal | undefined> {
  const done = await withLock('access-change', async (tx) => {
    const [doc] = await tx<
      { id: string; title: string; collection_id: string }[]
    >`select id, title, collection_id from documents where id = ${documentId} for update`;
    if (!doc) return undefined;
    await before?.(tx);
    const versions = await tx<
      { id: string; sha256: string; filename: string; storage_key: string }[]
    >`select id, sha256, filename, storage_key from document_versions where document_id = ${documentId}`;
    const mediaIds = (
      await tx<
        { media_id: string }[]
      >`select distinct media_id from segments where document_id = ${documentId} and media_id is not null`
    ).map((r) => r.media_id);

    // Pages of this document alone go with it. Other pages lose the revisions that saw it.
    const own = (
      await tx<
        { id: string }[]
      >`select a.id from articles a join topics t on t.id = a.topic_id where t.document_id = ${documentId}`
    ).map((r) => r.id);
    const ownTopics = (await tx<{ id: string }[]>`select id from topics where document_id = ${documentId}`).map(
      (r) => r.id,
    );
    const shared = (
      await tx<{ article_id: string }[]>`
        -- Written as containment: that is the form the index on a revision's documents answers.
        select distinct r.article_id from revisions r where r.evidence_document_ids @> ${[documentId]}::text[] and not (r.article_id = any(${own}))`
    ).map((r) => r.article_id);
    const sharedTopics = (
      await tx<{ id: string }[]>`
        select distinct t.id from topics t
        where t.document_id is distinct from ${documentId}
          and (t.id in (select topic_id from articles where id = any(${shared}))
               or exists (select 1 from topic_evidence te join segments s on s.id = te.segment_id where te.topic_id = t.id and s.document_id = ${documentId}))`
    ).map((r) => r.id);
    const named = (
      await tx<{ topic_id: string }[]>`select distinct topic_id from topic_names where document_id = ${documentId}`
    ).map((r) => r.topic_id);
    const linkedTo = (
      await tx<
        { to_topic_id: string }[]
      >`select distinct to_topic_id from links where from_article_id = any(${own}) and to_topic_id is not null`
    ).map((r) => r.to_topic_id);

    await tx`delete from revisions where article_id = any(${shared}) and ${documentId} = any(evidence_document_ids)`;
    // Proposals that were shown its text go the same way, decided or not (compile/proposals.ts).
    await tx`delete from proposals where evidence_document_ids @> ${[documentId]}::text[]`;
    // So do the editors' decisions about candidates it was part of: their reasons may quote it (compile/editorial.ts).
    await tx`delete from editorial_decisions where documents @> ${[documentId]}::text[]`;
    // A page that lost its current revision falls back to the last one written without this document,
    // and stays readable while it is brought up to date. With none left it is not shown until written again.
    const orphaned = await tx<{ id: string; rev: string | null; title: string | null; summary: string | null }[]>`
      select a.id, f.id as rev, f.title, f.summary
      from articles a left join lateral (select r.id, r.title, r.summary from revisions r where r.article_id = a.id order by r.seq desc limit 1) f on true
      where a.id = any(${shared}) and not exists (select 1 from revisions r where r.id = a.current_revision_id)`;
    for (const o of orphaned) {
      if (o.rev) {
        await tx`
          update articles set current_revision_id = ${o.rev}, title = ${o.title ?? ''}, title_norm = ${normName(o.title ?? '')}, summary = ${o.summary ?? ''}, updated_at = now()
          where id = ${o.id}`;
      } else
        await tx`update articles set current_revision_id = null, summary = '', status = 'retired', updated_at = now() where id = ${o.id}`;
    }
    await tx`
      delete from events e
      where (e.subject_type = 'document' and e.subject_id = ${documentId})
         or (e.subject_type = 'article' and (e.subject_id = any(${own}) or (e.subject_id = any(${shared}) and e.data->'document_ids' ? ${documentId})))`;
    await tx`
      -- Work that is waiting for this document, and failures there is nothing left to look into.
      delete from tasks where status in ('queued', 'failed')
        and ((kind in ('parse', 'link') and key = any(${versions.map((v) => v.id)}))
          or (kind in ('plan', 'index_document') and key = any(${[documentId, ...versions.map((v) => v.id)]}))
          or (kind = 'write' and key = any(${ownTopics})))`;
    for (const v of versions) {
      await tx`
        insert into removed_files (collection_id, sha256, filename, removed_by) values (${doc.collection_id}, ${v.sha256}, ${v.filename}, ${by})
        on conflict (collection_id, sha256) do update set removed_at = now(), removed_by = excluded.removed_by`;
    }
    // The lines left out of a page are kept with the task that wrote it, some of them the document's own words.
    await tx`
      update tasks set result = jsonb_set(result, '{variants}', (select jsonb_agg(v #- '{claims,held_lines}') from jsonb_array_elements(result->'variants') v))
      where kind = 'write' and key = any(${[...ownTopics, ...sharedTopics]}) and jsonb_typeof(result->'variants') = 'array' and jsonb_array_length(result->'variants') > 0`;
    // What the community said resting on it, and what people said under its pages (social/threads.ts).
    const social = await forgetSource(tx, documentId, ownTopics);
    await tx`delete from documents where id = ${documentId}`; // editions, segments, topics, pages and citations go with it
    const forgotten = await forgetNames(tx, sharedTopics, named);

    await tx`
      update topics set dirty = true, updated_at = now(), dirty_reasons = dirty_reasons || ${tx.json([{ type: 'source_removed' }] as never)}
      where id = any(${sharedTopics})`;
    if (linkedTo.length) {
      await tx`
        update articles a set inlinks = (select count(distinct l.from_article_id)::int from links l join articles f on f.id = l.from_article_id
                                         where l.to_topic_id = a.topic_id and l.from_article_id <> a.id and ${countedLink('f', 'a')})
        where a.topic_id = any(${linkedTo})`;
    }
    // Bytes nobody points at any more.
    const fileKeys = [...new Set(versions.map((v) => v.storage_key))];
    const stillUsed = new Set(
      (fileKeys.length
        ? await tx<
            { storage_key: string }[]
          >`select storage_key from document_versions where storage_key = any(${fileKeys})
            union select storage_key from trashed_files where storage_key = any(${fileKeys})`
        : []
      ).map((r) => r.storage_key),
    );
    const freeMedia = mediaIds.length
      ? await tx<{ id: string; storage_key: string }[]>`
          delete from media m where m.id = any(${mediaIds}) and not exists (select 1 from segments s where s.media_id = m.id) returning id, storage_key`
      : [];
    return {
      title: doc.title,
      versions: versions.length,
      own,
      ownTopics,
      social,
      shared,
      sharedTopics: sharedTopics.filter((id) => !forgotten.includes(id)),
      forgotten,
      keys: [
        ...fileKeys.filter((k) => !stillUsed.has(k)),
        ...freeMedia.flatMap((m) => [m.storage_key, ...THUMB_WIDTHS.map((w) => thumbKey(m.id, w))]),
      ],
    };
  });
  if (!done) return undefined;

  // The document is gone: this clears its passages. Search reads what it finds against the database, so an entry the
  // index could not drop now finds nothing to show, and the next reindex drops it.
  const unindexed = (e: unknown) =>
    log.warn('a removal not carried into the search index', { document: documentId, error: errorMessage(e) });
  await indexDocument(documentId).catch(unindexed);
  for (const id of [...done.own, ...done.shared]) await indexArticle(id).catch(unindexed);
  for (const id of [...done.social.gone, ...done.social.touched]) await indexThread(id, false);
  forgetSearchResults();
  for (const id of done.sharedTopics) await enqueueWrite(id);
  // Links that pointed at the pages that went: to another page of the same name, or nowhere.
  await relink({ topicIds: [...done.ownTopics, ...done.forgotten], articleIds: done.shared }).catch((e) =>
    log.warn('links not brought up to date after a removal', { document: documentId, error: errorMessage(e) }),
  );
  await dropStored(done.keys);
  log.info('document removed', {
    document: documentId,
    by,
    versions: done.versions,
    articles: done.own.length,
    rewritten: done.shared.length,
  });
  return { title: done.title, versions: done.versions, articles: done.own.length, rewritten: done.shared.length };
}

/** Take back a file that never became a document: it failed, or is still waiting. */
export async function removeUpload(versionId: string, by: string): Promise<boolean> {
  const [v] = await sql<
    {
      id: string;
      collection_id: string;
      sha256: string;
      filename: string;
      storage_key: string;
      document_id: string | null;
      status: string;
    }[]
  >`
    select id, collection_id, sha256, filename, storage_key, document_id, status from document_versions where id = ${versionId}`;
  if (!v || v.document_id) return false;
  await sql.begin(async (tx) => {
    await tx`delete from tasks where status = 'queued' and kind in ('parse', 'link') and key = ${versionId}`;
    await tx`
      insert into removed_files (collection_id, sha256, filename, removed_by) values (${v.collection_id}, ${v.sha256}, ${v.filename}, ${by})
      on conflict (collection_id, sha256) do update set removed_at = now(), removed_by = excluded.removed_by`;
    await tx`delete from document_versions where id = ${versionId} and document_id is null`;
  });
  const [used] = await sql`
    select 1 from document_versions where storage_key = ${v.storage_key}
    union all select 1 from trashed_files where storage_key = ${v.storage_key} limit 1`;
  if (!used) await dropStored([v.storage_key]);
  return true;
}
