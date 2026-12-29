/**
 * Who reads a source: its security groups, and whether it is shown at all.
 *
 * An administrator marks a source with one or more groups (A, B, C…); members of any of them may read it.
 * A source with no group is read by its collection's readers. This is the reading rule KiWi has always had,
 * a source's audience, given per source: everything written from a source follows from it (auth/acl.ts, a
 * page needs every audience of the sources it was written from), the search index carries it on every entry,
 * and an assistant asking through the MCP endpoint asks as a named user (api/app.ts, X-KiWi-User), so it finds
 * only what that user may read.
 *
 * A source may also be worked from without being shown (setShown): pages, posts, people and answers are made of it as
 * of any other, for the same readers, and none of them names it, quotes it or leads to it (api/kept.ts). Its audience
 * is then one of its own (auth/acl.ts, keptAudience). What was written while it was shown may name it, and is put in
 * other words (compile/unnamed.ts).
 *
 * Changing either is a change of readers, made the way a collection's are (auth/reaccess.ts):
 * under the same lock, with everything derived from it brought in line in the same transaction, and the
 * index following before the change is reported done. It is recorded with the other changes of who reads
 * what (auth/audit.ts), marked as the actor's own when it gives or takes their own right to read the source.
 */
import { isKept, type Viewer } from '../auth/acl.ts';
import { type AccessAction, readsWith, recordAccessChange } from '../auth/audit.ts';
import { audienceFor, knownGroups } from '../auth/groups.ts';
import { rederive } from '../auth/reaccess.ts';
import { sql, type Tx, withLock } from '../db.ts';
import { forgetSearchResults } from '../search/cache.ts';
import { indexArticle, indexDocument, refreshIndices } from '../search/indexer.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND, enqueueWrite } from '../tasks/schedule.ts';
import { errorMessage, log } from '../util/log.ts';
import { newBatch, record } from './store.ts';

/** The colours a group is told apart by in the drive: names of the palette in web/src/styles.css (`--group-*`). */
export const GROUP_COLORS = ['pine', 'blue', 'violet', 'rose', 'amber', 'teal', 'brown', 'slate'] as const;
export type GroupColor = (typeof GROUP_COLORS)[number];
export const groupColor = (v: unknown): GroupColor =>
  GROUP_COLORS.includes(v as GroupColor) ? (v as GroupColor) : 'slate';

export interface Secured {
  changed: number;
  articles: number;
}

interface Read {
  id: string;
  title: string;
  collection_id: string;
  security: string[];
  audience_id: string;
  level: number;
  /** Whoever handed its first file in. */
  brought_by: string | null;
}

/** Mark sources with security groups (none: their collection's readers again). */
export const setSecurity = (actor: Viewer, documentIds: string[], security: string[]): Promise<Secured> =>
  changeReaders(actor, documentIds, {
    to: (d) => ({ security, kept: isKept(d.audience_id) }),
    said: async (tx, d, to) => {
      const named = async (ids: string[]) => (await knownGroups(ids, tx)).map((g) => g.name);
      return {
        action: 'document.secured',
        before: { groups: await named(d.security) },
        after: { groups: await named(to.security) },
      };
    },
  });

/** Show sources, or work from them without showing them. */
export const setShown = (actor: Viewer, documentIds: string[], shown: boolean): Promise<Secured> =>
  changeReaders(actor, documentIds, {
    to: (d) => ({ security: d.security, kept: !shown }),
    said: () => ({ action: shown ? 'document.shown' : 'document.kept_back' }),
    shown,
  });

/**
 * The same for files by their editions, as they were handed in again to be worked from and not shown: the sources they
 * are of, and those that are none yet.
 */
export async function keepBackEditions(actor: Viewer, versionIds: string[]): Promise<void> {
  const rows = await sql<{ id: string; document_id: string | null }[]>`
    select id, document_id from document_versions where id = any(${versionIds})`;
  const waiting = rows.flatMap((r) => (r.document_id ? [] : [r.id]));
  if (waiting.length) await sql`update document_versions set original_open = false where id = any(${waiting})`;
  const sources = [...new Set(rows.flatMap((r) => (r.document_id ? [r.document_id] : [])))];
  if (sources.length) await setShown(actor, sources, false);
}

async function changeReaders(
  actor: Viewer,
  documentIds: string[],
  o: {
    to: (d: Read) => { security: string[]; kept: boolean };
    said: (
      tx: Tx,
      d: Read,
      to: { security: string[] },
    ) =>
      | Promise<{ action: AccessAction; before: Record<string, unknown>; after: Record<string, unknown> }>
      | { action: AccessAction };
    /** Whether the sources are shown is what changes, and to what. */
    shown?: boolean;
  },
): Promise<Secured> {
  const by = actor.userId;
  const done = await withLock('access-change', async (tx) => {
    const docs = await tx<Read[]>`
      select d.id, d.title, d.collection_id, d.security, d.audience_id, d.level,
             (select v.uploaded_by from document_versions v where v.document_id = d.id order by v.created_at limit 1) as brought_by
      from documents d where d.id = any(${documentIds}) and d.space_id is null order by d.id for update`;
    const changed: string[] = [];
    const batch = newBatch();
    const principalsOf = async (audience: string) =>
      (await tx<{ principals: string[] }[]>`select principals from audiences where id = ${audience}`)[0]?.principals ??
      [];
    for (const d of docs) {
      const want = o.to(d);
      const to = await audienceFor(
        tx,
        d.collection_id,
        want.security,
        want.kept ? { by: d.brought_by ?? by } : undefined,
      );
      if (to.audience === d.audience_id && to.security.join() === d.security.join()) continue;
      const before = { principals: await principalsOf(d.audience_id), level: d.level };
      const after = { principals: await principalsOf(to.audience), level: to.level };
      await recordAccessChange(tx, actor, {
        ...(await o.said(tx, d, to)),
        subject: { type: 'document', id: d.id, name: d.title },
        own: readsWith(actor, before) !== readsWith(actor, after),
      });
      await tx`
        update documents set security = ${to.security}, audience_id = ${to.audience}, level = ${to.level}, updated_at = now()
               ${o.shown === undefined ? sql`` : sql`, kept_since = ${o.shown ? null : sql`now()`}`}
        where id = ${d.id}`;
      // Read again, an edition says of its source what was last decided, not what it was handed in as.
      if (o.shown !== undefined)
        await tx`update document_versions set original_open = ${o.shown} where document_id = ${d.id}`;
      await tx`update events set required_audiences = ${[to.audience]}, level = ${to.level} where subject_type = 'document' and subject_id = ${d.id}`;
      // Said to those who could read it before and to those who may now: the line goes to the narrower of the two.
      await record(
        tx,
        batch,
        { id: d.collection_id, audience_id: to.audience, level: to.level },
        { type: 'person', id: by },
        [
          {
            kind: o.shown === undefined ? 'secured' : o.shown ? 'shown' : 'kept_back',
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
        where t.status = 'active' and t.kind in ('concept', 'synthesis') and ${o.shown === undefined}
          and exists (select 1 from topic_evidence te where te.topic_id = t.id and te.document_id = any(${changed}))
        returning t.id`
    ).map((t) => t.id);
    if (o.shown === false)
      await enqueue('unname', `from:${batch}`, { documents: changed }, { priority: BAND.correct }, tx);
    return { changed, articles, topics };
  });
  try {
    for (const id of done.changed) await indexDocument(id, { refresh: false });
    for (const id of done.articles) await indexArticle(id, { refresh: false });
    await refreshIndices();
  } catch (e) {
    log.warn('a change of who reads a source not carried into the search index', { error: errorMessage(e) });
  }
  forgetSearchResults();
  for (const id of done.topics) await enqueueWrite(id);
  log.info('who reads sources changed', { sources: done.changed.length, articles: done.articles.length, by });
  return { changed: done.changed.length, articles: done.articles.length };
}
