import { config } from '../config.ts';
import { sql } from '../db.ts';
import { embed, embeddingsEnabled } from '../llm/client.ts';
import { sha256 } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { TtlCache } from '../util/ttl-cache.ts';

function toBytes(v: number[]): Buffer {
  const f = new Float32Array(v);
  return Buffer.from(f.buffer, f.byteOffset, f.byteLength);
}
function fromBytes(b: Buffer): number[] {
  const copy = new Uint8Array(b); // align
  return Array.from(new Float32Array(copy.buffer, 0, copy.byteLength / 4));
}

/**
 * Vectors for texts, in input order. Results are cached by content, so a text is
 * sent to the embedding model once in its lifetime. Returns undefined when no
 * embedding endpoint is configured: the system then runs on keyword search alone.
 *
 * What was answered is kept even where the rest is not, so that the next time asks for the rest alone. `partly`: a text
 * whose vector did not come has none, for the index: a passage without one is still found by its words, and is given its
 * vector when the model answers again (search/rebuild.ts, fillVectors).
 */
export async function vectorsFor(
  texts: string[],
  { partly = false }: { partly?: boolean } = {},
): Promise<Array<number[] | undefined>> {
  if (!embeddingsEnabled() || texts.length === 0) return texts.map(() => undefined);
  const model = config.embedding.model;
  const hashes = texts.map((t) => sha256(`${model}\n${t.slice(0, config.embedding.maxChars)}`));
  const out = new Array<number[] | undefined>(texts.length);
  const cached = new Map<string, number[]>();
  for (let i = 0; i < hashes.length; i += 500) {
    const rows = await sql<
      { hash: string; vec: Buffer }[]
    >`select hash, vec from embedding_cache where hash = any(${hashes.slice(i, i + 500)})`;
    for (const r of rows) cached.set(r.hash, fromBytes(r.vec));
  }
  const missing: number[] = [];
  hashes.forEach((h, i) => {
    const hit = cached.get(h);
    if (hit) out[i] = hit;
    else missing.push(i);
  });
  if (missing.length) {
    // Identical texts in one batch are embedded once.
    const unique = [...new Set(missing.map((i) => hashes[i]!))];
    const firstIndex = new Map(unique.map((h) => [h, missing.find((i) => hashes[i] === h)!]));
    const byHash = new Map<string, number[]>();
    let failed: unknown;
    const ask = async (group: string[]) => {
      if (partly && Date.now() < awayUntil) return;
      try {
        const vecs = await embed(group.map((h) => texts[firstIndex.get(h)!]!));
        const rows = group.map((h, k) => ({ hash: h, model, vec: toBytes(vecs[k]!) }));
        await sql`insert into embedding_cache ${sql(rows, 'hash', 'model', 'vec')} on conflict (hash) do nothing`;
        group.forEach((h, k) => {
          byHash.set(h, vecs[k]!);
        });
      } catch (e) {
        failed ??= e;
        if (partly) awayUntil = Date.now() + AWAY_MS;
      }
    };
    const groups = Array.from({ length: Math.ceil(unique.length / config.embedding.batch) }, (_, i) =>
      unique.slice(i * config.embedding.batch, (i + 1) * config.embedding.batch),
    );
    await Promise.all(groups.map(ask));
    if (failed && !partly) throw failed;
    if (byHash.size < unique.length)
      log.warn('indexed without some vectors: the embedding model did not answer', {
        texts: unique.length - byHash.size,
        ...(failed ? { error: errorMessage(failed).slice(0, 200) } : {}),
      });
    for (const i of missing) out[i] = byHash.get(hashes[i]!);
  }
  return out;
}

/** Where the model did not answer, a run over many units goes on without it for this long before it is asked again. */
const AWAY_MS = 30_000;
let awayUntil = 0;

/** Vectors of what people search for: kept in this process for an hour, never stored. */
const asked = new TtlCache<number[]>(60 * 60_000, 2000);

/**
 * Vectors of queries, in input order. A query is asked again within minutes (another page, another filter) or not at
 * all: stored with the passages' vectors, every search ever typed would stay in the database.
 */
export async function queryVectors(texts: string[]): Promise<Array<number[] | undefined>> {
  if (!embeddingsEnabled() || texts.length === 0) return texts.map(() => undefined);
  const keyed = texts.map((t) => t.slice(0, config.embedding.maxChars));
  const missing = [...new Set(keyed.filter((t) => !asked.get(t)))];
  if (missing.length) {
    const vectors = await embed(missing, true);
    missing.forEach((t, i) => {
      asked.set(t, vectors[i]!);
    });
  }
  return keyed.map((t) => asked.get(t));
}
