/**
 * Moving sources to another collection.
 *
 * A collection decides who may read its sources, so this is a change of readers, made the way a
 * collection's readers are changed (auth/reaccess.ts): in one transaction under the same lock, the
 * source takes the collection's readers, and every revision, page, proposal and line of the feed
 * derived from it takes them too; the search index follows before anyone is told it is done, and
 * pages across sources that drew on it are written again for their classes of reader. Only an
 * administrator does it.
 *
 * Its folder in the collection it leaves means nothing in the other: it goes into the folder asked
 * for (a person's placement), or waits there to be filed (drive/librarian.ts). A source whose bytes
 * the other collection already holds is left where it is: one file is one source in a collection.
 */
import { withReaders } from '../auth/acl.ts';
import { rederive } from '../auth/reaccess.ts';
import { withLock } from '../db.ts';
import { forgetSearchResults } from '../search/cache.ts';
import { indexArticle, indexDocument, refreshIndices } from '../search/indexer.ts';
import { enqueueWrite } from '../tasks/schedule.ts';
import { errorMessage, log } from '../util/log.ts';
import { queueFiling } from './librarian.ts';
import { DriveRefusal, newBatch, record } from './store.ts';

export interface Moved {
  moved: number;
  /** Pages and revisions given the new readers. */
  articles: number;
  /** Sources left where they were, and why: already there, or the other collection holds the same file. */
  skipped: Array<{ id: string; title: string; why: 'same' | 'duplicate' }>;
}

export async function moveToCollection(
  by: string,
  documentIds: string[],
  to: string,
  folder: string | null,
): Promise<Moved> {
  const done = await withLock('access-change', async (tx) => {
    const [col] = await tx<{ id: string; audience_id: string; level: number }[]>`
      select id, audience_id, level from collections where id = ${to} and kind = 'shared' for update`;
    // Nothing is moved into a space, or out of one: what is in it was put there for its members (spaces/store.ts).
    if (!col) throw new DriveRefusal('missing');
    if (folder && !(await tx`select 1 from folders where id = ${folder} and collection_id = ${to}`).length)
      throw new DriveRefusal('missing');
    const docs = await tx<
      {
        id: string;
        title: string;
        collection_id: string;
        folder_id: string | null;
        audience_id: string;
        level: number;
      }[]
    >`select id, title, collection_id, folder_id, audience_id, level from documents where id = any(${documentIds}) and space_id is null order by title, id for update`;
    const moved: string[] = [];
    const skipped: Moved['skipped'] = [];
    const batch = newBatch();
    for (const d of docs) {
      if (d.collection_id === to) {
        skipped.push({ id: d.id, title: d.title, why: 'same' });
        continue;
      }
      const [clash] = await tx`
        select 1 from document_versions v
        where v.collection_id = ${to} and v.intake->>'same_as' is null
          and v.sha256 in (select sha256 from document_versions where document_id = ${d.id}) limit 1`;
      if (clash) {
        skipped.push({ id: d.id, title: d.title, why: 'duplicate' });
        continue;
      }
      const audience = await withReaders(d.audience_id, col.audience_id, tx);
      await tx`
        update documents set collection_id = ${to}, audience_id = ${audience}, level = ${col.level},
          folder_id = ${folder}, filed_by = ${folder ? 'person' : 'none'}, filed_at = ${folder ? new Date() : null}, updated_at = now()
        where id = ${d.id}`;
      await tx`update document_versions set collection_id = ${to}, folder_id = null where document_id = ${d.id}`;
      await record(
        tx,
        batch,
        { id: d.collection_id, audience_id: d.audience_id, level: d.level },
        { type: 'person', id: by },
        [
          {
            kind: 'moved_out',
            document: d.id,
            title: d.title,
            from: d.folder_id,
            readers: { audience: d.audience_id, level: d.level },
          },
        ],
      );
      await record(tx, batch, col, { type: 'person', id: by }, [
        {
          kind: 'moved_in',
          document: d.id,
          title: d.title,
          to: folder,
          readers: { audience, level: col.level },
        },
      ]);
      await tx`update events set required_audiences = ${[audience]}, level = ${col.level} where subject_type = 'document' and subject_id = ${d.id}`;
      moved.push(d.id);
    }
    if (moved.length === 0) return { moved, skipped, articles: [] as string[], concepts: [] as string[] };
    const articles = await rederive(tx, moved);
    // A page across sources exists once per class of reader; who can read which of its sources has changed.
    const concepts = (
      await tx<{ id: string }[]>`
        update topics t set dirty = true, updated_at = now(), dirty_reasons = dirty_reasons || ${tx.json([{ type: 'access', collection_id: to }] as never)}
        where t.kind in ('concept', 'synthesis') and t.status = 'active'
          and exists (select 1 from topic_evidence te where te.topic_id = t.id and te.document_id = any(${moved}))
        returning t.id`
    ).map((t) => t.id);
    return { moved, skipped, articles, concepts };
  });

  // What became closed must stop being found now, not when a queue gets to it.
  try {
    for (const id of done.moved) await indexDocument(id, { refresh: false });
    for (const id of done.articles) await indexArticle(id, { refresh: false });
    await refreshIndices();
  } catch (e) {
    log.warn('a move between collections not carried into the search index', { error: errorMessage(e) });
  }
  forgetSearchResults();
  for (const id of done.concepts) await enqueueWrite(id);
  if (done.moved.length && !folder) await queueFiling(to).catch(() => undefined);
  log.info('sources moved to another collection', { to, moved: done.moved.length, articles: done.articles.length, by });
  return { moved: done.moved.length, articles: done.articles.length, skipped: done.skipped };
}
