/**
 * The ways retrieval-augmented generation cuts and arranges a text beyond chunks of a fixed size, as far
 * as each can be said without an index or a model. Pure. baseline.ts builds an index for each and
 * searches it; docs/COMPARISON.md says which published method each one follows and where it departs.
 *
 *   semantic chunking   a text cut where consecutive sentences stop being about the same thing: the
 *                       distance between their embeddings is among the largest of the document
 *   parent-document     small chunks are searched; the larger chunk each is part of is what is read
 *                       ("small-to-big")
 *   sentence window     single sentences are searched; each is read with the sentences around it
 *   RAPTOR              the chunks of a document clustered by meaning, each cluster summed up by a
 *                       model, the summaries clustered and summed up again; chunks and summaries are
 *                       searched together
 */
import { estimateTokens } from '../../util/text.ts';
import { chunkSpans, type Span } from './chunks.ts';
import { rng } from './stats.ts';

/** A sentence shorter than this says too little to search by on its own: it goes with what follows it (a heading with its first line). */
const LEAST_SENTENCE = 24;

/**
 * The sentences of a text as stretches of it. A line is a sentence, or several where it holds several:
 * cut after a full stop, a question mark or an exclamation mark that a space follows (never the stop of
 * a number or a date: "3. 5."). A row of a table is one. What is too short to stand alone is joined to
 * what follows it, within the same run of lines.
 */
export function sentenceSpans(text: string, least = LEAST_SENTENCE): Span[] {
  const raw: Span[] = [];
  let at = 0;
  for (const line of text.split('\n')) {
    const end = at + line.length;
    if (line.trim()) {
      if (line.trimStart().startsWith('|')) raw.push({ start: at, end });
      else {
        let from = at;
        for (const m of line.matchAll(/(?<!\d)[.!?。](?=\s+\S)/g)) {
          const stop = at + m.index! + m[0].length;
          if (text.slice(from, stop).trim()) raw.push({ start: from, end: stop });
          from = stop;
        }
        if (text.slice(from, end).trim()) raw.push({ start: from, end });
      }
    }
    at = end + 1;
  }
  const long = (s: Span) => text.slice(s.start, s.end).trim().length >= least;
  const out: Span[] = [];
  // A stretch too short to stand alone, waiting for what follows it.
  let open: Span | undefined;
  for (const s of raw) {
    // Across an empty line nothing is joined: what stood before it stands alone, however short.
    if (open && text.slice(open.end, s.start).includes('\n\n')) {
      out.push(open);
      open = undefined;
    }
    const cur: Span = open ? { start: open.start, end: s.end } : s;
    if (long(cur)) out.push(cur);
    open = long(cur) ? undefined : cur;
  }
  if (open) out.push(open);
  return out.map((s) => {
    // Without the spacing at either end.
    const body = text.slice(s.start, s.end);
    const lead = body.length - body.trimStart().length;
    return { start: s.start + lead, end: s.start + body.trimEnd().length };
  });
}

const dot = (a: ArrayLike<number>, b: ArrayLike<number>): number => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
};
const unit = (v: ArrayLike<number>): Float32Array => {
  const n = Math.sqrt(dot(v, v)) || 1;
  return Float32Array.from(v as ArrayLike<number>, (x) => x / n);
};

/** How far apart two neighbours must be, among the distances of one document, for the text to be cut between them: the 95th percentile, as the published splitters set it. */
export const BREAK_PERCENTILE = 95;

/**
 * Where a text is cut by meaning (semantic chunking, as LlamaIndex's SemanticSplitterNodeParser and
 * LangChain's SemanticChunker do it): each sentence is taken with its neighbours on either side (the mean
 * of the three embeddings), the distance between consecutive ones is measured, and the text is cut where
 * that distance is above the `percentile` of the document's own distances. A chunk longer than `most`
 * tokens is cut again at the largest distance inside it; one shorter than `least` joins the neighbour it
 * is nearer to. `vectors` are the sentences' embeddings, in order.
 */
export function semanticSpans(
  text: string,
  sentences: Span[],
  vectors: ArrayLike<number>[],
  opts: { most: number; least: number; percentile?: number },
): Span[] {
  if (sentences.length === 0) return [];
  if (sentences.length !== vectors.length)
    throw new Error(`${sentences.length} sentences and ${vectors.length} vectors`);
  const us = vectors.map(unit);
  const grouped = us.map((_, i) => {
    const near = [us[i - 1], us[i]!, us[i + 1]].filter((v): v is Float32Array => !!v);
    const sum = new Float32Array(us[i]!.length);
    for (const v of near) for (let k = 0; k < sum.length; k++) sum[k] = sum[k]! + v[k]!;
    return unit(sum);
  });
  // gap[i]: how far sentence i+1 stands from sentence i.
  const gap = grouped.slice(0, -1).map((g, i) => 1 - dot(g, grouped[i + 1]!));
  const sorted = [...gap].sort((a, b) => a - b);
  const threshold = sorted.length
    ? sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * (opts.percentile ?? BREAK_PERCENTILE)) / 100))]!
    : Infinity;
  // A chunk as the sentences from `from` to `to`, both included.
  let groups: Array<{ from: number; to: number }> = [];
  let from = 0;
  gap.forEach((g, i) => {
    if (g > threshold) {
      groups.push({ from, to: i });
      from = i + 1;
    }
  });
  groups.push({ from, to: sentences.length - 1 });
  const tokens = (g: { from: number; to: number }) =>
    estimateTokens(text.slice(sentences[g.from]!.start, sentences[g.to]!.end));
  // Too long: cut again where its sentences stand furthest apart, until every piece fits (a single sentence over the size stays whole).
  const fitted: typeof groups = [];
  const cut = (g: { from: number; to: number }): void => {
    if (g.from === g.to || tokens(g) <= opts.most) {
      fitted.push(g);
      return;
    }
    let at = g.from;
    for (let i = g.from; i < g.to; i++) if (gap[i]! > gap[at]!) at = i;
    cut({ from: g.from, to: at });
    cut({ from: at + 1, to: g.to });
  };
  groups.forEach(cut);
  // Too short: joined to the neighbour it stands nearer to, where the two together still fit.
  groups = fitted;
  for (let merged = true; merged; ) {
    merged = false;
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i]!;
      if (tokens(g) >= opts.least || groups.length === 1) continue;
      const before = i > 0 ? gap[g.from - 1]! : Infinity;
      const after = i < groups.length - 1 ? gap[g.to]! : Infinity;
      const j = before <= after ? i - 1 : i + 1;
      const joined = { from: Math.min(g.from, groups[j]!.from), to: Math.max(g.to, groups[j]!.to) };
      if (tokens(joined) > opts.most) continue;
      groups.splice(Math.min(i, j), 2, joined);
      merged = true;
      break;
    }
  }
  return groups.map((g) => ({ start: sentences[g.from]!.start, end: sentences[g.to]!.end }));
}

/** A small chunk and the larger one it is part of, by its place among the larger ones. */
export interface Child extends Span {
  parent: number;
}

/** Each of `parents` cut into chunks of at most `size` tokens that do not overlap (parent-document retrieval: the children are searched, the parent is read). */
export function childSpans(text: string, parents: Span[], size: number): Child[] {
  return parents.flatMap((p, parent) =>
    chunkSpans(text.slice(p.start, p.end), size, 0).map((c) => ({
      start: p.start + c.start,
      end: p.start + c.end,
      parent,
    })),
  );
}

/** Sentences read on either side of the one that was found (sentence-window retrieval, LlamaIndex's default). */
export const WINDOW_EACH_SIDE = 3;

/** The stretch from `each` sentences before sentence `i` to `each` after it. */
export const windowOf = (sentences: Span[], i: number, each = WINDOW_EACH_SIDE): Span => ({
  start: sentences[Math.max(0, i - each)]!.start,
  end: sentences[Math.min(sentences.length - 1, i + each)]!.end,
});

/** Stretches that overlap or touch, joined: each keeps the place of the first of them. `key` says which text a stretch is of. */
export function joinedSpans<T extends Span>(spans: T[], key: (s: T) => string): T[] {
  const out: T[] = [];
  for (const s of spans) {
    const at = out.findIndex((o) => key(o) === key(s) && o.start <= s.end && s.start <= o.end);
    if (at === -1) out.push({ ...s });
    else {
      // Joined to the first it meets; what the join now reaches is joined in turn.
      let cur = { ...out[at]!, start: Math.min(out[at]!.start, s.start), end: Math.max(out[at]!.end, s.end) };
      out[at] = cur;
      for (let j = out.length - 1; j > at; j--) {
        const o = out[j]!;
        if (key(o) === key(cur) && o.start <= cur.end && cur.start <= o.end) {
          cur = { ...cur, start: Math.min(cur.start, o.start), end: Math.max(cur.end, o.end) };
          out[at] = cur;
          out.splice(j, 1);
        }
      }
    }
  }
  return out;
}

/**
 * Vectors in `k` clusters by direction (k-means on unit vectors, seeded: the same vectors and seed give the
 * same clusters). Returns the cluster of each vector. RAPTOR clusters with a Gaussian mixture over a
 * reduced space and lets a chunk belong to several clusters; here each belongs to the nearest centre, which
 * needs no further library and gives clusters of the same kind (docs/COMPARISON.md says so).
 */
export function kmeans(vectors: ArrayLike<number>[], k: number, seed: string, rounds = 25): number[] {
  const n = vectors.length;
  if (n === 0) return [];
  const want = Math.max(1, Math.min(k, n));
  const us = vectors.map(unit);
  const random = rng(seed);
  // The first centre by lot; each next one far from those chosen (k-means++).
  const centres: Float32Array[] = [Float32Array.from(us[Math.floor(random() * n)]!)];
  const nearest = new Float64Array(n).fill(Infinity);
  while (centres.length < want) {
    const last = centres[centres.length - 1]!;
    let total = 0;
    for (let i = 0; i < n; i++) {
      const d = Math.max(0, 1 - dot(us[i]!, last));
      if (d < nearest[i]!) nearest[i] = d;
      total += nearest[i]! * nearest[i]!;
    }
    let draw = random() * total;
    let pick = n - 1;
    for (let i = 0; i < n; i++) {
      draw -= nearest[i]! * nearest[i]!;
      if (draw <= 0) {
        pick = i;
        break;
      }
    }
    centres.push(Float32Array.from(us[pick]!));
  }
  const of = new Array<number>(n).fill(0);
  for (let round = 0; round < rounds; round++) {
    let moved = 0;
    for (let i = 0; i < n; i++) {
      let best = 0;
      let bestDot = -Infinity;
      for (let c = 0; c < centres.length; c++) {
        const d = dot(us[i]!, centres[c]!);
        if (d > bestDot) [best, bestDot] = [c, d];
      }
      if (of[i] !== best) moved++;
      of[i] = best;
    }
    if (round > 0 && moved === 0) break;
    const sums = centres.map((c) => new Float32Array(c.length));
    const counts = new Array<number>(centres.length).fill(0);
    for (let i = 0; i < n; i++) {
      counts[of[i]!]!++;
      const s = sums[of[i]!]!;
      const v = us[i]!;
      for (let d = 0; d < s.length; d++) s[d] = s[d]! + v[d]!;
    }
    // A centre nothing chose stays where it was.
    for (const [c, s] of sums.entries()) if (counts[c]! > 0) centres[c] = unit(s);
  }
  return of;
}

/** About how many chunks one summary sums up. */
export const CLUSTER_OF = 8;

/** The members of each cluster, in the order of their first member; none is empty. */
export function clustersOf(of: number[]): number[][] {
  const by = new Map<number, number[]>();
  of.forEach((c, i) => {
    by.set(c, [...(by.get(c) ?? []), i]);
  });
  return [...by.values()];
}
