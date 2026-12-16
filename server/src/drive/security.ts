/**
 * Security groups on sources.
 *
 * An administrator marks a source with one or more groups (A, B, C…); members of any of them may read it.
 * A source with no group is read by its collection's readers. This is the reading rule KiWi has always had,
 * a source's audience, given per source: everything written from a source follows from it (auth/acl.ts, a
 * page needs every audience of the sources it was written from), the search index carries it on every entry,
 * and an assistant asking through the MCP endpoint asks as a named user (api/app.ts, X-KiWi-User), so it finds
 * only what that user may read.
 *
 * Changing a source's groups is a change of readers, made the way a collection's are (auth/reaccess.ts):
 * under the same lock, with everything derived from it brought in line in the same transaction, and the
 * index following before the change is reported done. It is recorded with the other changes of who reads
 * what (auth/audit.ts), marked as the actor's own when it gives or takes their own right to read the source.
 */
import { ensureAudience, type Viewer } from '../auth/acl.ts';
import { readsWith, recordAccessChange } from '../auth/audit.ts';
import { rederive } from '../auth/reaccess.ts';
import { sql, type Tx, withLock } from '../db.ts';
import { forgetSearchResults } from '../search/cache.ts';
import { indexArticle, indexDocument, refreshIndices } from '../search/indexer.ts';
import { enqueueWrite } from '../tasks/schedule.ts';
import { errorMessage, log } from '../util/log.ts';
import { newBatch, record } from './store.ts';

/** The colours a group is told apart by in the drive: names of the palette in web/src/styles.css (`--group-*`). */
export const GROUP_COLORS = ['pine', 'blue', 'violet', 'rose', 'amber', 'teal', 'brown', 'slate'] as const;
export type GroupColor = (typeof GROUP_COLORS)[number];
export const groupColor = (v: unknown): GroupColor =>
  GROUP_COLORS.includes(v as GroupColor) ? (v as GroupColor) : 'slate';

/** Groups that exist, by id, in the order given, without repeats. */
export async function knownGroups(
  ids: string[],
  db: Tx | typeof sql = sql,
): Promise<Array<{ id: string; name: string }>> {
  if (ids.length === 0) return [];
  const rows = await db<
    { id: string; name: string }[]
  >`select id, name from groups where id = any(${ids}) order by name, id`;
  return rows;
}

/** Who reads a source with these groups: members of any of them; with none, its collection's readers. */
export async function audienceFor(
  tx: Tx | typeof sql,
  collectionId: string,
  security: string[],
): Promise<{ audience: string; level: number; security: string[] }> {
  const [col] = await tx<
    { audience_id: string; level: number }[]
  >`select audience_id, level from collections where id = ${collectionId}`;
  if (!col) throw new Error('collection not found');
  const groups = await knownGroups(security, tx);
  if (groups.length === 0) return { audience: col.audience_id, level: col.level, security: [] };
  const audience = await ensureAudience(
    groups.map((g) => `group:${g.id}`),
    groups.map((g) => g.name).join(' · '),
    tx,
  );
  return { audience, level: col.level, security: groups.map((g) => g.id) };
}

export interface Secured {
  changed: number;
  articles: number;
}

/** Mark sources with security groups (none: their collection's readers again). */
export async function setSecurity(actor: Viewer, documentIds: string[], security: string[]): Promise<Secured> {
  const by = actor.userId;
  const done = await withLock('access-change', async (tx) => {
    const docs = await tx<
      { id: string; title: string; collection_id: string; security: string[]; audience_id: string; level: number }[]
    >`select id, title, collection_id, security, audience_id, level from documents where id = any(${documentIds}) order by id for update`;
    const changed: string[] = [];
    const batch = newBatch();
    const principalsOf = async (audience: string) =>
      (await tx<{ principals: string[] }[]>`select principals from audiences where id = ${audience}`)[0]?.principals ??
      [];
    const named = async (ids: string[]) => (await knownGroups(ids, tx)).map((g) => g.name);
    for (const d of docs) {
      const to = await audienceFor(tx, d.collection_id, security);
      if (to.audience === d.audience_id && to.security.join() === d.security.join()) continue;
      const before = { principals: await principalsOf(d.audience_id), level: d.level };
      const after = { principals: await principalsOf(to.audience), level: to.level };
      await recordAccessChange(tx, actor, {
        action: 'document.secured',
        subject: { type: 'document', id: d.id, name: d.title },
        own: readsWith(actor, before) !== readsWith(actor, after),
        before: { groups: await named(d.security) },
        after: { groups: await named(to.security) },
      });
      await tx`
        update documents set security = ${to.security}, audience_id = ${to.audience}, level = ${to.level}, updated_at = now()
        where id = ${d.id}`;
      await tx`update events set required_audiences = ${[to.audience]}, level = ${to.level} where subject_type = 'document' and subject_id = ${d.id}`;
      // Said to those who could read it before and to those who may now: the line goes to the narrower of the two.
      await record(
        tx,
        batch,
        { id: d.collection_id, audience_id: to.audience, level: to.level },
        { type: 'person', id: by },
        [
          {
            kind: 'secured',
            document: d.id,
            title: d.title,
            before: { security: d.security },
            readers: { audience: to.audience, level: to.level },
          },
        ],
      );
      changed.push(d.id);
    }
    if (changed.length === 0) return { changed, articles: [] as string[], topics: [] as string[] };
    const articles = await rederive(tx, changed);
    const topics = (
      await tx<{ id: string }[]>`
        update topics t set dirty = true, updated_at = now(), dirty_reasons = dirty_reasons || ${tx.json([{ type: 'access' }] as never)}
        where t.kind in ('concept', 'synthesis') and t.status = 'active'
          and exists (select 1 from topic_evidence te where te.topic_id = t.id and te.document_id = any(${changed}))
        returning t.id`
    ).map((t) => t.id);
    return { changed, articles, topics };
  });
  try {
    for (const id of done.changed) await indexDocument(id, { refresh: false });
    for (const id of done.articles) await indexArticle(id, { refresh: false });
    await refreshIndices();
  } catch (e) {
    log.warn('a change of security groups not carried into the search index', { error: errorMessage(e) });
  }
  forgetSearchResults();
  for (const id of done.topics) await enqueueWrite(id);
  log.info('security groups set', { sources: done.changed.length, articles: done.articles.length, by });
  return { changed: done.changed.length, articles: done.articles.length };
}
