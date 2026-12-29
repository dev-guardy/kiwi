/**
 * The search index filled again from the database: after a change of its mapping or analyzer (`cli reindex`), and when
 * passages are to have vectors they did not have, since search by meaning was turned on or its model changed.
 */
import { report } from '../agents/activity.ts';
import { sql } from '../db.ts';
import { readModels } from '../llm/chosen.ts';
import { embeddingsEnabled } from '../llm/client.ts';
import { indexThread } from '../social/threads.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND } from '../tasks/schedule.ts';
import { mapLimit } from '../util/concurrency.ts';
import { errorMessage, log } from '../util/log.ts';
import { TtlCache } from '../util/ttl-cache.ts';
import { indexArticle, indexDocument, refreshIndices } from './indexer.ts';
import { os } from './os.ts';
import { dropIndices, ensureIndices, INDEX } from './schema.ts';

/** Several at once, each read from the database and written to the index: well inside the connection pool. */
const AT_ONCE = 8;

/** With nothing indexed and this many refused, it is the index that is away, not one text of the wiki. */
const HOPELESS = 25;

/** What was indexed, and what was not: one page the index refuses does not keep the rest of the wiki from being found. */
export interface Reindexed {
  documents: number;
  articles: number;
  threads: number;
  failed: Array<{ id: string; error: string }>;
}

export async function reindexAll(
  say: (what: 'documents' | 'articles' | 'threads', done: number, total: number) => void = () => {},
): Promise<Reindexed> {
  const documents = await sql<{ id: string }[]>`select id from documents`;
  const articles = await sql<{ id: string }[]>`select id from articles`;
  // What was asked and answered in the community stands in the same index as the pages.
  const threads = await sql<{ id: string }[]>`select id from community_threads where status <> 'closed'`;
  const failed: Reindexed['failed'] = [];
  let indexed = 0;
  const each = async (
    what: 'documents' | 'articles' | 'threads',
    list: Array<{ id: string }>,
    index: (id: string) => Promise<unknown>,
  ) => {
    let done = 0;
    await mapLimit(list, AT_ONCE, async ({ id }) => {
      try {
        await index(id);
        indexed++;
      } catch (e) {
        failed.push({ id, error: errorMessage(e) });
        log.warn('not indexed', { id, error: errorMessage(e).slice(0, 300) });
        if (!indexed && failed.length >= HOPELESS) throw e;
      }
      say(what, ++done, list.length);
    });
    return done;
  };
  const counts = {
    documents: await each('documents', documents, (id) => indexDocument(id, { refresh: false })),
    articles: await each('articles', articles, (id) => indexArticle(id, { refresh: false })),
    threads: await each('threads', threads, (id) => indexThread(id, false)),
  };
  await refreshIndices();
  return { ...counts, failed };
}

/** Sources and pages looked at in one round for passages without a vector. */
const FILLED_PER_ROUND = 60;

/**
 * The patrol's duty: passages indexed while the embedding model did not answer (search/vectors.ts, `partly`), given their
 * vectors now. Until then they are found by their words alone. Returns how many sources and pages were indexed again.
 */
export async function fillVectors(most = FILLED_PER_ROUND): Promise<number> {
  if (!embeddingsEnabled() || (await rebuilding())) return 0;
  const { aggregations } = await os<{ aggregations?: { of: { buckets: Array<{ key: string }> } } }>(
    'POST',
    `/${INDEX.passages}/_search`,
    {
      size: 0,
      query: { bool: { must_not: [{ exists: { field: 'embedding' } }] } },
      aggs: { of: { terms: { field: 'parent', size: most } } },
    },
  );
  const parents = (aggregations?.of.buckets ?? []).map((b) => b.key);
  await mapLimit(parents, AT_ONCE, async (id) => {
    await (id.startsWith('doc_') ? indexDocument(id, { refresh: false }) : indexArticle(id, { refresh: false }));
  });
  if (parents.length) await refreshIndices();
  return parents.length;
}

/** An index with nothing in it, in place of the one there is. */
export async function emptyIndex(): Promise<void> {
  await dropIndices();
  await ensureIndices();
}

/**
 * Have a worker do it, after the work people wait for. Texts whose vectors are kept are not sent to the model again.
 * `afresh`: begin with an empty index, when what it holds is no longer in the wiki.
 */
export async function queueReindex(by: string | null, o: { afresh?: boolean } = {}): Promise<void> {
  await enqueue('reindex', o.afresh ? 'afresh' : 'all', { ...o }, { priority: BAND.upkeep, orderedBy: by });
  filling.set('', true);
}

const filling = new TtlCache<boolean>(5000, 1);
/** Whether the index is being filled again, or waits for it. Asked by every search, so read every few seconds at most. */
export async function rebuilding(): Promise<boolean> {
  const kept = filling.get('');
  if (kept !== undefined) return kept;
  const [row] = await sql<{ busy: boolean }[]>`
    select exists (select 1 from tasks where kind = 'reindex' and status in ('queued', 'running')) as busy`;
  filling.set('', !!row?.busy);
  return !!row?.busy;
}

export async function reindexTask(payload: { afresh?: boolean }): Promise<unknown> {
  // It is asked for the moment a model is chosen, and this process reads what was chosen every few seconds: without
  // looking now, it filled the index with the model of before, or with no vectors at all.
  await readModels();
  if (payload.afresh) await emptyIndex();
  const { failed, ...counts } = await reindexAll((_, done, total) => {
    if (done % 20 === 0 || done === total) report('indexing', { subject: null, progress: { done, total } });
  });
  // The rest stands; the task is taken up again for what did not go in.
  if (failed.length) throw new Error(`${failed.length} not indexed (${failed[0]!.id}: ${failed[0]!.error})`);
  return counts;
}
