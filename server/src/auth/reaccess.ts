/**
 * Changing who may read a collection after things have been written from it.
 *
 * Permission is never a property of a page by itself: it is derived from the
 * documents the page was written from. So when a collection gets new readers, the
 * documents change first and everything derived follows in the same transaction:
 * every revision (its own evidence decides), every article (its current revision
 * decides), the change feed. The search index is brought in line before returning,
 * so nothing that became closed can still be found once the call is over.
 *
 * Pages keep their address and history. A concept page is written once per class of
 * reader, so its variants are planned again afterwards; a page whose words do not
 * change is not written again (see the access shortcut in the write task).
 */

import { type Tx, withLock } from '../db.ts';
import { forgetSearchResults } from '../search/cache.ts';
import { indexArticle, indexDocument, refreshIndices } from '../search/indexer.ts';
import { rederiveSocial } from '../social/threads.ts';
import { enqueueWrite } from '../tasks/schedule.ts';
import { log } from '../util/log.ts';
import { derivePermission, ensureAudience, withReaders } from './acl.ts';

export interface AccessChange {
  /** Principals: "all", "members", "group:<id>", "user:<id>". At least one. */
  principals: string[];
  /** 0 to 9. */
  level: number;
}

interface Touched {
  documents: string[];
  articles: string[];
  conceptTopics: string[];
}

async function inPool<T>(items: T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]!);
    }),
  );
}

/** Pages given their new key and readers in one statement. */
const PAGES_PER_STATEMENT = 2000;

/**
 * Bring revisions, articles and feed entries derived from the given documents in line
 * with what those documents now require. Call inside the transaction that changed (or
 * removed) the documents. Returns the articles touched.
 */
export async function rederive(tx: Tx, documentIds: string[]): Promise<string[]> {
  if (documentIds.length === 0) return [];
  await reproposals(tx, documentIds);
  // What the community said resting on them follows them too (social/threads.ts).
  await rederiveSocial(tx, documentIds);
  const articleIds = (
    await tx<
      { article_id: string }[]
    >`select distinct article_id from revisions where evidence_document_ids && ${documentIds}`
  ).map((r) => r.article_id);
  if (articleIds.length === 0) return [];

  // Each revision answers for its own sources. A source that no longer exists leaves nothing to
  // derive from; a revision with no source left is closed to everyone.
  await tx`
    update revisions r set required_audiences = p.auds, level = p.level
    from (
      select r.id,
             coalesce(array_agg(distinct readers_of(d.audience_id) order by readers_of(d.audience_id)) filter (where d.id is not null), '{}') as auds,
             coalesce(max(d.level), 0) as level
      from revisions r
      left join lateral unnest(r.evidence_document_ids) as e(document_id) on true
      left join documents d on d.id = e.document_id
      where r.article_id = any(${articleIds})
      group by r.id
    ) p
    where p.id = r.id and (r.required_audiences <> p.auds or r.level <> p.level)`;

  const arts = await tx<
    { id: string; topic_id: string; variant_key: string; status: string; docs: string[] | null; updated_at: Date }[]
  >`
    select a.id, a.topic_id, a.variant_key, a.status, r.evidence_document_ids as docs, a.updated_at
    from articles a left join revisions r on r.id = a.current_revision_id
    where a.topic_id in (select topic_id from articles where id = any(${articleIds}))`;
  const allDocs = [...new Set(arts.flatMap((a) => a.docs ?? []))];
  const perm = new Map(
    (allDocs.length
      ? await tx<
          { id: string; audience_id: string; level: number }[]
        >`select id, audience_id, level from documents where id = any(${allDocs})`
      : []
    ).map((d) => [d.id, d]),
  );

  // The key of a variant is its permission, and a topic holds one page per key. When two
  // variants come to the same permission, the one written from more documents stays.
  const byTopic = new Map<string, Array<(typeof arts)[number]>>();
  for (const a of arts) {
    const group = byTopic.get(a.topic_id);
    if (group) group.push(a);
    else byTopic.set(a.topic_id, [a]);
  }
  const plan: Array<{ id: string; key: string; required: string[]; level: number; retire: boolean }> = [];
  for (const group of byTopic.values()) {
    const taken = new Map<string, string>();
    const ranked = [...group].sort(
      (x, y) =>
        Number(x.status === 'retired') - Number(y.status === 'retired') ||
        (y.docs?.length ?? 0) - (x.docs?.length ?? 0) ||
        y.updated_at.getTime() - x.updated_at.getTime(),
    );
    for (const a of ranked) {
      const sources = (a.docs ?? []).map((id) => perm.get(id)).filter((d): d is NonNullable<typeof d> => !!d);
      const p = derivePermission(sources);
      const key = `${p.variant_key}@${p.level}`;
      const gone = sources.length === 0;
      if (gone || taken.has(key))
        plan.push({
          id: a.id,
          key: `${key}~${a.id}`,
          required: gone ? [] : p.required_audiences,
          level: p.level,
          retire: true,
        });
      else {
        taken.set(key, a.id);
        plan.push({ id: a.id, key, required: p.required_audiences, level: p.level, retire: false });
      }
    }
  }
  // Keys move in two steps so that no two pages of a topic hold the same key in between.
  await tx`update articles set variant_key = 'moving:' || id where id = any(${plan.map((p) => p.id)})`;
  // A few statements, not one per page: a collection of two thousand documents has thirty thousand pages.
  for (let i = 0; i < plan.length; i += PAGES_PER_STATEMENT) {
    await tx`
      update articles a set variant_key = p.key, required_audiences = p.required, level = p.level,
                            status = case when p.retire then 'retired' else a.status end
      from jsonb_to_recordset(${tx.json(plan.slice(i, i + PAGES_PER_STATEMENT) as never)}) as p(id text, key text, required text[], level int, retire boolean)
      where a.id = p.id`;
  }
  await tx`
    update events e set required_audiences = a.required_audiences, level = a.level
    from articles a where e.subject_type = 'article' and e.subject_id = a.id and a.id = any(${plan.map((p) => p.id)})`;
  return plan.map((p) => p.id);
}

/**
 * Proposals written from these documents (compile/proposals.ts) answer for their sources the way
 * revisions do: who may see one in a page's history follows the documents. One still waiting was
 * written for readers that may no longer be the page's: it is set aside and its reasons go back to
 * the topic, so the writer proposes again for the readers there are now (the patrol picks the topic up).
 */
async function reproposals(tx: Tx, documentIds: string[]): Promise<void> {
  await tx`
    update proposals x set required_audiences = p.auds, level = p.level
    from (
      select x.id,
             coalesce(array_agg(distinct readers_of(d.audience_id) order by readers_of(d.audience_id)) filter (where d.id is not null), '{}') as auds,
             coalesce(max(d.level), 0) as level
      from proposals x
      left join lateral unnest(x.evidence_document_ids) as e(document_id) on true
      left join documents d on d.id = e.document_id
      where x.evidence_document_ids && ${documentIds}
      group by x.id
    ) p
    where p.id = x.id and (x.required_audiences <> p.auds or x.level <> p.level)`;
  const waiting = await tx<{ topic_id: string; reasons: Array<Record<string, unknown>> }[]>`
    update proposals set status = 'outdated', decided_at = now()
    where status = 'pending' and evidence_document_ids && ${documentIds}
    returning topic_id, reasons`;
  for (const w of waiting) {
    // Who sent the pass is not carried over: the next one is sent by whoever sends it.
    const reasons = [...w.reasons.filter((r) => r.type !== 'ordered' && r.type !== 'patrol'), { type: 'access' }];
    await tx`update topics set dirty = true, updated_at = now(), dirty_reasons = dirty_reasons || ${tx.json(reasons as never)} where id = ${w.topic_id}`;
  }
}

/**
 * Give a collection new readers and bring everything derived from its documents in
 * line before returning: documents, every article written from them, and the search
 * index. Returns how much was touched.
 */
/**
 * `recorded` writes the record of who made the change (auth/audit.ts) inside the same
 * transaction, so the change never stands without it.
 */
export async function changeCollectionAccess(
  collectionId: string,
  change: AccessChange,
  recorded?: (tx: Tx) => Promise<void>,
): Promise<{ documents: number; articles: number; topics: number }> {
  const principals = [...new Set(change.principals.map((p) => p.trim()).filter(Boolean))].sort();
  if (principals.length === 0) throw new Error('an audience needs at least one principal');
  if (!Number.isInteger(change.level) || change.level < 0 || change.level > 9) throw new Error('level must be 0 to 9');

  // One access change at a time: two interleaved ones could leave pages derived from a mix.
  const touched = await withLock('access-change', async (tx): Promise<Touched> => {
    const [col] = await tx<{ name: string }[]>`select name from collections where id = ${collectionId} for update`;
    if (!col) throw new Error('collection not found');
    const audienceId = await ensureAudience(principals, col.name, tx);
    await tx`update collections set audience_id = ${audienceId}, level = ${change.level} where id = ${collectionId}`;
    await recorded?.(tx);
    // One that is not shown stays so, and is worked from for the new readers (acl.ts, withReaders).
    const as = new Map<string, string>();
    for (const { audience_id: was } of await tx<{ audience_id: string }[]>`
      select distinct audience_id from documents where collection_id = ${collectionId} and cardinality(security) = 0`)
      as.set(was, await withReaders(was, audienceId, tx));
    const documents: string[] = [];
    for (const [was, audience] of as) {
      const moved = (
        await tx<{ id: string }[]>`
          update documents set audience_id = ${audience}, level = ${change.level}, updated_at = now()
          where collection_id = ${collectionId} and audience_id = ${was} and (audience_id <> ${audience} or level <> ${change.level})
            -- A source marked with security groups is read by those groups, not by its collection (drive/security.ts).
            and cardinality(security) = 0
          returning id`
      ).map((d) => d.id);
      if (moved.length)
        await tx`update events set required_audiences = ${[audience]}, level = ${change.level} where subject_type = 'document' and subject_id = any(${moved})`;
      documents.push(...moved);
    }
    if (documents.length === 0) return { documents, articles: [], conceptTopics: [] };
    const articles = await rederive(tx, documents);

    // A concept page exists once per class of reader; who can read which sources has changed.
    const conceptTopics = (
      await tx<{ id: string }[]>`
        update topics t set dirty = true, updated_at = now(), dirty_reasons = dirty_reasons || ${tx.json([{ type: 'access', collection_id: collectionId }] as never)}
        where t.kind = 'concept' and t.status = 'active'
          and exists (select 1 from topic_evidence te join segments s on s.id = te.segment_id where te.topic_id = t.id and s.document_id = any(${documents}))
        returning t.id`
    ).map((t) => t.id);
    return { documents, articles, conceptTopics };
  });

  // The index follows before anyone is told the change is done. What became closed must stop
  // being found now, not when a queue gets to it.
  await inPool(touched.documents, 4, async (id) => {
    await indexDocument(id, { refresh: false });
  });
  await inPool(touched.articles, 4, (id) => indexArticle(id, { refresh: false }));
  await refreshIndices();
  forgetSearchResults();
  for (const id of touched.conceptTopics) await enqueueWrite(id);
  log.info('collection access changed', {
    collection: collectionId,
    documents: touched.documents.length,
    articles: touched.articles.length,
    topics: touched.conceptTopics.length,
  });
  return {
    documents: touched.documents.length,
    articles: touched.articles.length,
    topics: touched.conceptTopics.length,
  };
}
