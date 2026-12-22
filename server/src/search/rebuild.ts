/**
 * The search index filled again from the database: after a change of its mapping or analyzer (`cli reindex`), and when
 * passages are to have vectors they did not have, since search by meaning was turned on or its model changed.
 */
import { report } from '../agents/activity.ts';
import { sql } from '../db.ts';
import { readModels } from '../llm/chosen.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND } from '../tasks/schedule.ts';
import { mapLimit } from '../util/concurrency.ts';
import { TtlCache } from '../util/ttl-cache.ts';
import { indexArticle, indexDocument, refreshIndices } from './indexer.ts';
import { dropIndices, ensureIndices } from './schema.ts';

/** Several at once, each read from the database and written to the index: well inside the connection pool. */
const AT_ONCE = 8;

export async function reindexAll(
  say: (what: 'documents' | 'articles', done: number, total: number) => void = () => {},
): Promise<{ documents: number; articles: number }> {
  const documents = await sql<{ id: string }[]>`select id from documents`;
  const articles = await sql<{ id: string }[]>`select id from articles`;
  let done = 0;
  await mapLimit(documents, AT_ONCE, async (d) => {
    await indexDocument(d.id, { refresh: false });
    say('documents', ++done, documents.length);
  });
  done = 0;
  await mapLimit(articles, AT_ONCE, async (a) => {
    await indexArticle(a.id, { refresh: false });
    say('articles', ++done, articles.length);
  });
  await refreshIndices();
  return { documents: documents.length, articles: articles.length };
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
  return reindexAll((_, done, total) => {
    if (done % 20 === 0 || done === total) report('indexing', { subject: null, progress: { done, total } });
  });
}
