/**
 * Results kept for a short while: the same search by the same reader is answered from here. Whatever changes who
 * may read what forgets them all at once (forgetSearchResults).
 */
import { TtlCache } from '../util/ttl-cache.ts';
import type { SearchResponse, Suggestion } from './results.ts';

/**
 * Ranked results are kept for two minutes per reader, query and narrowing, and every page of
 * results is cut from the same list: the second page continues the first even when the
 * reranker would answer a little differently a second time. A list made without a model server
 * that was late or being left alone (no vector for the query, no order from the cross-encoder), or
 * from an index still being filled, is not kept: whoever asks again a moment later gets the whole
 * search, not two minutes of half of it.
 */
export const resultCache = new TtlCache<Omit<SearchResponse, 'search_id' | 'took_ms'>>(120_000, 500);
export const suggestCache = new TtlCache<Suggestion[]>(30_000, 2000);

/**
 * Drop what was remembered. Called when who may read something has changed or something
 * was removed: a remembered result may list what its reader may no longer see.
 */
export function forgetSearchResults(): void {
  resultCache.clear();
  suggestCache.clear();
}
