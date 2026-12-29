import { setTimeout as sleep } from 'node:timers/promises';
import { config } from '../config.ts';
import { errorMessage } from '../util/log.ts';

/** Minimal OpenSearch client over fetch. */

export class SearchError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }

  /** The search engine is away or its index is being made: a matter of moments, not a fault of the request. */
  get passing(): boolean {
    return this.status >= 500 || this.status === 429 || this.message.includes('index_not_found_exception');
  }
}

/** How long a search is waited for. An index being built or merged takes what it takes; a reader does not wait for more than this. */
const SEARCH_WAIT_MS = 15_000;

/** Waits before the same is asked again of an engine whose queue is full; the last refusal is the caller's. */
const FULL_WAITS_MS = [40, 80, 160, 320];

/**
 * Asks the search engine. One whose queue is full turns a request away before anything is done of it: twenty readers
 * asking at once are enough for the analyzer, which has one thread and room for sixteen. So it is asked again a moment
 * later, each at a time of their own.
 */
export async function os<T = unknown>(method: string, path: string, body?: unknown, ndjson = false): Promise<T> {
  for (const wait of FULL_WAITS_MS)
    try {
      return await once<T>(method, path, body, ndjson);
    } catch (e) {
      if (!(e instanceof SearchError) || e.status !== 429) throw e;
      await sleep(wait * (0.5 + Math.random()));
    }
  return once<T>(method, path, body, ndjson);
}
async function once<T>(method: string, path: string, body: unknown, ndjson: boolean): Promise<T> {
  const res = await fetch(`${config.opensearchUrl}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': ndjson ? 'application/x-ndjson' : 'application/json' },
    body: body === undefined ? undefined : ndjson ? (body as string) : JSON.stringify(body),
    signal: /\/_m?search(?:\?|$)/.test(path) ? AbortSignal.timeout(SEARCH_WAIT_MS) : undefined,
  }).catch((e: unknown) => {
    // Not reached, or not answered in time.
    throw new SearchError(503, `${method} ${path} → ${errorMessage(e)}`);
  });
  const text = await res.text();
  if (!res.ok) throw new SearchError(res.status, `${method} ${path} → ${res.status} ${text.slice(0, 600)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

export interface BulkOp {
  index: string;
  id: string;
  doc?: Record<string, unknown>; // omit to delete
}

/** Entries per request. A passage with its vector is about 10 kB as JSON, so a request stays near 2 MB. */
const BULK_CHUNK = 200;

/** Write and delete index entries. They become searchable at the index's next refresh. */
export async function bulk(ops: BulkOp[]): Promise<void> {
  for (let i = 0; i < ops.length; i += BULK_CHUNK) {
    const lines: string[] = [];
    for (const op of ops.slice(i, i + BULK_CHUNK)) {
      if (op.doc) {
        lines.push(JSON.stringify({ index: { _index: op.index, _id: op.id } }));
        lines.push(JSON.stringify(op.doc));
      } else lines.push(JSON.stringify({ delete: { _index: op.index, _id: op.id } }));
    }
    const res = await os<{ errors: boolean; items: Array<Record<string, { status: number; error?: unknown }>> }>(
      'POST',
      '/_bulk',
      `${lines.join('\n')}\n`,
      true,
    );
    if (res.errors) {
      const bad = res.items.map((it) => Object.values(it)[0]!).find((r) => r.status >= 300 && r.status !== 404);
      if (bad) throw new SearchError(bad.status, `bulk item failed: ${JSON.stringify(bad.error).slice(0, 500)}`);
    }
  }
}
