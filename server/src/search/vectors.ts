import { config } from '../config.ts';
import { sql } from '../db.ts';
import { embed, embeddingsEnabled } from '../llm/client.ts';
import { sha256 } from '../util/ids.ts';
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
 */
export async function vectorsFor(texts: string[]): Promise<Array<number[] | undefined>> {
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
    const vecs = await embed(unique.map((h) => texts[firstIndex.get(h)!]!));
    const rows = unique.map((h, k) => ({ hash: h, model, vec: toBytes(vecs[k]!) }));
    for (let i = 0; i < rows.length; i += 200) {
      await sql`insert into embedding_cache ${sql(rows.slice(i, i + 200), 'hash', 'model', 'vec')} on conflict (hash) do nothing`;
    }
    const byHash = new Map(unique.map((h, k) => [h, vecs[k]!]));
    for (const i of missing) out[i] = byHash.get(hashes[i]!);
  }
  return out;
}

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
    const vectors = await embed(missing);
    missing.forEach((t, i) => {
      asked.set(t, vectors[i]!);
    });
  }
  return keyed.map((t) => asked.get(t));
}
