import { KeptFresh } from './kept-fresh.ts';

/**
 * Answers worked out for a set of read rights and kept (util/kept-fresh.ts), forgotten together when who may read what
 * changes, or what there is to read (api/read-rights.ts, api/drive.ts). Every one of them is keyed by the reader's
 * scope (search/acl-filter.ts, viewerScope).
 */
const all: Array<{ clear(): void }> = [];

/** How many times as long as it took an answer is kept: a hundredth of the time, at most, goes into working it out again. */
const WORTH = 100;

export function keptByScope<T>(freshMs: number, staleMs: number, max = 500): KeptFresh<T> {
  const kept = new KeptFresh<T>(freshMs, staleMs, max, WORTH);
  all.push(kept);
  return kept;
}

export function forgetKept(): void {
  for (const kept of all) kept.clear();
}
