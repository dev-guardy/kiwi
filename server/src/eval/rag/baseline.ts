/**
 * Retrieval-augmented generation over the same documents, in the ways it is usually done, to compare
 * KiWi with.
 *
 * Every way is given what is not the thing being compared: the text KiWi's parser extracted (tables
 * as rows, pictures as what the vision model read in them), the same embedding model, the same analyzer
 * for words, the same cross-encoder, the same answering model for whatever it has a model write. Of a
 * document that was amended each has every edition, as a folder of files has, each named with its date.
 * What they lack is what KiWi adds: passages cut where the document's structure cuts them, their
 * headings and places, which edition is in force, and the pages written from them.
 *
 *   dense        nearest chunks by the embedding of the chunk's text alone, as a first pipeline does it
 *   hybrid       BM25 and embeddings (the chunk under its document's title) fused by reciprocal rank,
 *                the head reordered by the cross-encoder: plain RAG done well
 *   selfquery    hybrid, searched as well within the documents the question names (by who issued them, their
 *                date, their title), as a self-querying retriever filters by metadata
 *
 * and, each with that same fusion and cross-encoder, one thing changed (techniques.ts):
 *
 *   semantic     the text cut where its meaning turns, not every so many tokens
 *   parent       small chunks searched, the larger chunk around each read (small-to-big)
 *   window       single sentences searched, each read with the sentences around it
 *   contextual   every chunk indexed under a line a model wrote to situate it in its document
 *   hyde         the question searched by a passage a model imagined as its answer
 *   fusion       the question searched in several wordings a model wrote, the lists fused
 *   raptor       summaries of clusters of chunks, and summaries of those, searched beside the chunks
 *
 * One index holds them all, each as a `view` of the documents, built for a run and kept or dropped
 * after it. What a model wrote for it is kept on disk (kept.ts), so the index of the same documents is
 * the same index the next time.
 */
import { z } from 'zod';
import { config } from '../../config.ts';
import { callsAtOnce, chat, chatJson, embeddingsEnabled, modelFor, rerank, rerankEnabled } from '../../llm/client.ts';
import { lexicalFit } from '../../search/clauses.ts';
import { namedFirst } from '../../search/given.ts';
import { type BulkOp, bulk, os, SearchError } from '../../search/os.ts';
import type { NamedSource } from '../../search/plan.ts';
import { indexParts } from '../../search/schema.ts';
import { vectorsFor } from '../../search/vectors.ts';
import { mapLimit } from '../../util/concurrency.ts';
import { sha256 } from '../../util/ids.ts';
import { estimateTokens } from '../../util/text.ts';
import { chunkSpans, type Span } from './chunks.ts';
import { corpusHash, editionTitle, pagesOf, type SourceText } from './corpus.ts';
import { Kept } from './kept.ts';
import {
  CLUSTER_OF,
  childSpans,
  clustersOf,
  joinedSpans,
  kmeans,
  semanticSpans,
  sentenceSpans,
  windowOf,
} from './techniques.ts';
import type { Item } from './types.ts';

/**
 * The index of one set of documents: named after what it was built from, so that the same documents are found
 * built the next time, and two readers' libraries (a benchmark asked of two hundred documents and of six
 * hundred) stand side by side and can be measured at once. A process works on one.
 */
const CHUNK_INDEXES = `${config.indexPrefix}_eval_chunks`;
let CHUNK_INDEX = CHUNK_INDEXES;
const indexFor = (docs: SourceText[]): string => `${CHUNK_INDEXES}_${corpusHash(docs).slice(0, 12)}`;

/** The ways the documents stand in the index. */
export const VIEWS = ['fixed', 'semantic', 'child', 'sentence', 'contextual', 'summary'] as const;
export type View = (typeof VIEWS)[number];

/** The arms that search this index, and the views each needs. */
export const TECHNIQUES = {
  'rag-dense': ['fixed'],
  'rag-hybrid': ['fixed'],
  'rag-planned': ['fixed'],
  'rag-selfquery': ['fixed'],
  'rag-semantic': ['semantic'],
  'rag-parent': ['child'],
  'rag-window': ['sentence'],
  'rag-contextual': ['contextual'],
  'rag-hyde': ['fixed'],
  'rag-fusion': ['fixed'],
  'rag-raptor': ['fixed', 'summary'],
} as const satisfies Record<string, readonly View[]>;
export type Technique = keyof typeof TECHNIQUES;

/** Changes when what is indexed for the same documents changes: an index built before is then built again. */
const BUILD = '4';

/** Candidates each retriever brings, the constant of reciprocal rank fusion, and how many the cross-encoder reads: as KiWi's own search has them (search/queries.ts, search/query.ts). */
const POOL = 60;
const RRF_K = 60;
const RERANK_HEAD = 40;
/** The small chunks of parent-document retrieval: a quarter of the chunk that is read. */
const CHILD_DIVISOR = 4;
/** Documents cut, embedded and indexed at once while an index is built. */
const DOCUMENTS_AT_ONCE = 4;
/** Model calls at once while an index is built: as many as the deployment lets through at once (LLM_CONCURRENCY). */
const BUILDING_AT_ONCE = Math.max(4, callsAtOnce());
/** How much of a long document a model is shown to situate one chunk of it: its opening, and what stands around the chunk. */
const SITUATE_HEAD_TOKENS = 3000;
const SITUATE_AROUND_TOKENS = 9000;
/** Other wordings of a question that multi-query retrieval searches by. */
const WORDINGS = 3;

export const BUILD_PURPOSE = 'eval.rag.build';
export const QUERY_PURPOSE = 'eval.rag.query';

interface ChunkSrc {
  view: View;
  document_id: string;
  version_id: string;
  title: string;
  n: number;
  /** The stretch of the edition's text that is searched. Absent for a summary, which is of no one stretch. */
  start?: number;
  end?: number;
  /** The stretch that is read, where it is more than what is searched: the parent of a small chunk, the window of a sentence. */
  read_start?: number;
  read_end?: number;
  /** For a summary: how many levels above the chunks it stands, and how many chunks it sums up. */
  level?: number;
  sums?: number;
  pages: string;
  text: string;
  /** Words to find it by that are not its own: the line that situates a chunk in its document. */
  extra?: string;
  /** Who issued the document and the date it bears, where known: what a search narrowed to the documents a question names goes by. */
  issuer?: string;
  issued?: string;
}

const titled = (title: string, text: string) => `${title}\n${text}`;

const situating = new Kept('situating');
const summaries = new Kept('summaries');
const imagined = new Kept('imagined');
const wordings = new Kept('wordings');

const SITUATE_SYSTEM = `You situate a chunk of a document within the whole document, to improve search retrieval of the chunk.`;
const SITUATE_VERSION = '1';
/** The published prompt of contextual retrieval, with the document's name and the language asked for. */
const situateUser = (title: string, document: string, chunk: string) =>
  `Document: ${title}\n<document>\n${document}\n</document>\nHere is the chunk we want to situate within the whole document\n<chunk>\n${chunk}\n</chunk>\n` +
  `Please give a short succinct context to situate this chunk within the overall document for the purposes of improving search retrieval of the chunk. ` +
  `Answer only with the succinct context and nothing else, in the language of the document.`;

const SUMMARY_SYSTEM = `You sum up passages of one document for a search index. Write a summary of the passages below that keeps as many of their key details as possible: names, figures with their units and periods, dates, conditions. Write in the language of the passages, in plain sentences, 150 to 250 words. Do not add what the passages do not say.`;
const SUMMARY_VERSION = '1';
/** What one summary is written from, at most: eight chunks of the usual size and some room. */
const SUMMARY_INPUT_TOKENS = 6000;

const SCRIPTS: Array<[string, RegExp]> = [
  ['Korean', /[\uac00-\ud7a3]/g],
  ['Japanese', /[\u3040-\u30ff]/g],
  ['Chinese', /[\u4e00-\u9fff]/g],
];

/**
 * The language a text is mostly written in, as far as its letters say, named for a model that is to write in it.
 * Told only "in the language of the question", the model answered Korean questions in English half the time, and
 * situated one chunk in twenty-five of a Korean report in English. Words in another language than the documents
 * find them worse, by words not at all: the baseline is not to lose to that. Nothing for a text in Latin letters,
 * whose language its letters do not say.
 */
export function languageOf(text: string): string | undefined {
  const sample = text.slice(0, 20_000);
  const latin = (sample.match(/[A-Za-z]/g) ?? []).length;
  // A Korean sentence may be half English terms ("Dock capex guidance는 … 핵심 변수로 본다") and is Korean all the same; a
  // text in Latin letters that names a company or two in another script is not. A tenth as many letters tells them apart.
  return SCRIPTS.find(([, letters]) => (sample.match(letters) ?? []).length * 10 >= Math.max(1, latin))?.[0];
}
/** Whether a text is written in the language named: it has letters of that language's script. */
const speaks = (text: string, language: string | undefined): boolean =>
  !language || !!text.match(SCRIPTS.find(([name]) => name === language)![1]);

const imagineSystem = (q: string) =>
  `Write a short passage, as it would stand in one of an organisation's documents (a report, a regulation, a table with its caption), that answers the question. Write it in ${languageOf(q) ?? 'the language of the question'}, in under 120 words. It is used only to search with: write it even when you are unsure of the facts.`;
const IMAGINE_VERSION = '2';

const wordingsSystem = (q: string) =>
  `You write search queries. For the question, write ${WORDINGS} other queries that would find documents answering it: other words for the same thing, one more specific, one more general. Write them in ${languageOf(q) ?? 'the language of the question'}. Reply with JSON only: {"queries": ["...", "...", "..."]}`;
const WORDINGS_VERSION = '2';
const Wordings = z.object({ queries: z.array(z.string()).max(8) });

/** The longest opening of `text` within `tokens`. */
function opening(text: string, tokens: number): string {
  if (estimateTokens(text) <= tokens) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (estimateTokens(text.slice(0, mid)) <= tokens) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo);
}

/** A document as a model is shown it to situate one chunk: whole where it fits; otherwise its opening and what stands around the chunk. */
export function documentAround(
  text: string,
  chunk: Span,
  head = SITUATE_HEAD_TOKENS,
  around = SITUATE_AROUND_TOKENS,
): string {
  if (estimateTokens(text) <= head + around) return text;
  const start = opening(text, head);
  // About as much before the chunk as after it, in characters at the rate of the whole text.
  const perToken = text.length / estimateTokens(text);
  const reach = Math.max(0, Math.round(((around - estimateTokens(text.slice(chunk.start, chunk.end))) / 2) * perToken));
  const from = Math.max(start.length, chunk.start - reach);
  const to = Math.min(text.length, Math.max(from, chunk.end + reach));
  if (to <= from) return start;
  return `${start}${from > start.length ? '\n…\n' : ''}${text.slice(from, to)}${to < text.length ? '\n…' : ''}`;
}

/** The line that situates each chunk of a document in it (contextual retrieval), in the chunks' order. */
async function situate(d: SourceText, title: string, spans: Span[], model: string): Promise<string[]> {
  const language = languageOf(d.text);
  const of = sha256(d.text);
  return mapLimit(spans, BUILDING_AT_ONCE, async (s) => {
    const chunk = d.text.slice(s.start, s.end);
    const write =
      (also = '') =>
      async () => {
        const r = await chat({
          purpose: BUILD_PURPOSE,
          system: SITUATE_SYSTEM,
          user: `${situateUser(title, documentAround(d.text, s), chunk)}${also}`,
          maxTokens: 300,
          temperature: 0,
          model,
        });
        return r.text.replace(/\s+/g, ' ').trim();
      };
    const line = await situating.once([model, SITUATE_VERSION, title, of, chunk], write());
    // Written in another language than the document: asked once more, with the language named.
    return speaks(line, language)
      ? line
      : situating.once(
          [model, SITUATE_VERSION, `in ${language}`, title, of, chunk],
          write(` Write it in ${language}.`),
        );
  });
}

/** A summary above the chunks of a document (RAPTOR): what it says, how many levels up it stands, and how many chunks it sums up. */
export interface SummaryNode {
  level: number;
  text: string;
  sums: number;
}

/**
 * The summaries of a document, level by level: its chunks in clusters of about eight by meaning, each summed
 * up; those summaries in clusters, each summed up; until one summary stands for the document. A document of
 * one chunk has none. `write` sums up a cluster's texts; `embed` gives the vectors by which the next level is
 * clustered.
 */
export async function summaryTree(
  texts: string[],
  vectors: ArrayLike<number>[],
  seed: string,
  write: (members: string[]) => Promise<string>,
  embed: (texts: string[]) => Promise<ArrayLike<number>[]>,
): Promise<SummaryNode[]> {
  const out: SummaryNode[] = [];
  let level = 0;
  let nodes = texts.map((text, i) => ({ text, vector: vectors[i]!, sums: 1 }));
  while (nodes.length > 1) {
    level++;
    const below = nodes;
    const groups = clustersOf(
      kmeans(
        below.map((n) => n.vector),
        Math.ceil(below.length / CLUSTER_OF),
        `${seed}:${level}`,
      ),
    );
    const written = await mapLimit(groups, BUILDING_AT_ONCE, (members) => write(members.map((i) => below[i]!.text)));
    const vs = await embed(written);
    nodes = groups.map((members, g) => ({
      text: written[g]!,
      vector: vs[g]!,
      sums: members.reduce((n, i) => n + below[i]!.sums, 0),
    }));
    out.push(...nodes.map((n) => ({ level, text: n.text, sums: n.sums })));
  }
  return out;
}

const mapping = () => {
  const { text, vector } = indexParts;
  return {
    dynamic: 'strict',
    properties: {
      view: { type: 'keyword' },
      document_id: { type: 'keyword' },
      version_id: { type: 'keyword' },
      title: text({ code: true }),
      n: { type: 'integer' },
      start: { type: 'integer' },
      end: { type: 'integer' },
      read_start: { type: 'integer', index: false },
      read_end: { type: 'integer', index: false },
      level: { type: 'integer' },
      sums: { type: 'integer', index: false },
      pages: { type: 'keyword', index: false },
      text: text({ code: true, bigram: true }),
      extra: text({ code: true }),
      issuer: text(),
      issued: { type: 'date', format: 'strict_date_optional_time||yyyy-MM||yyyy' },
      // What the view searches by meaning; and, for the fixed chunks, the vector of the chunk's text alone.
      embedding: vector,
      embedding_plain: vector,
    },
  };
};

interface Meta {
  build: string;
  corpus: string;
  size: number;
  overlap: number;
  model: string;
  views: View[];
}

async function metaOf(): Promise<Meta | undefined> {
  const res = await os<Record<string, { mappings?: { _meta?: Meta } }>>('GET', `/${CHUNK_INDEX}/_mapping`).catch(
    (e) => {
      if (e instanceof SearchError && e.status === 404) return undefined;
      throw e;
    },
  );
  return res ? Object.values(res)[0]?.mappings?._meta : undefined;
}

async function countsOf(): Promise<Partial<Record<View, number>>> {
  const res = await os<{ aggregations?: { views: { buckets: Array<{ key: View; doc_count: number }> } } }>(
    'POST',
    `/${CHUNK_INDEX}/_search`,
    { size: 0, aggs: { views: { terms: { field: 'view', size: VIEWS.length } } } },
  );
  return Object.fromEntries((res.aggregations?.views.buckets ?? []).map((b) => [b.key, b.doc_count]));
}

type Entry = Omit<ChunkSrc, 'document_id' | 'version_id' | 'title'> & { id: string; embed: string; plain?: string };

/** The entries of one view for one edition. */
async function entriesFor(
  view: View,
  d: SourceText,
  title: string,
  size: number,
  overlap: number,
  model: string,
): Promise<Entry[]> {
  const pages = (s: Span) => pagesOf(d, s.start, s.end);
  const fixed = () => chunkSpans(d.text, size, overlap);
  const body = (s: Span) => d.text.slice(s.start, s.end);
  if (view === 'fixed')
    return fixed().map((s, n) => ({
      id: `${d.version_id}:${n}`,
      view,
      n,
      start: s.start,
      end: s.end,
      pages: pages(s),
      text: body(s),
      embed: titled(title, body(s)),
      plain: body(s),
    }));
  if (view === 'contextual') {
    const spans = fixed();
    const lines = await situate(d, title, spans, model);
    return spans.map((s, n) => ({
      id: `${d.version_id}:c${n}`,
      view,
      n,
      start: s.start,
      end: s.end,
      pages: pages(s),
      text: body(s),
      extra: lines[n]!,
      embed: `${title}\n${lines[n]!}\n${body(s)}`,
    }));
  }
  if (view === 'child') {
    // The parents do not overlap: a small chunk is part of one of them.
    const parents = chunkSpans(d.text, size, 0);
    return childSpans(d.text, parents, Math.max(32, Math.round(size / CHILD_DIVISOR))).map((c, n) => {
      const p = parents[c.parent]!;
      return {
        id: `${d.version_id}:k${n}`,
        view,
        n,
        start: c.start,
        end: c.end,
        read_start: p.start,
        read_end: p.end,
        pages: pages(p),
        text: body(c),
        embed: titled(title, body(c)),
      };
    });
  }
  if (view === 'sentence' || view === 'semantic') {
    const sentences = sentenceSpans(d.text);
    if (view === 'sentence') {
      return sentences.map((s, n) => {
        const w = windowOf(sentences, n);
        // A sentence is embedded as it stands: that it is small and says one thing is the point of searching by it.
        return {
          id: `${d.version_id}:s${n}`,
          view,
          n,
          start: s.start,
          end: s.end,
          read_start: w.start,
          read_end: w.end,
          pages: pages(w),
          text: body(s),
          embed: body(s),
        };
      });
    }
    const vectors = (await vectorsFor(sentences.map(body))) as number[][];
    return semanticSpans(d.text, sentences, vectors, { most: size, least: Math.round(size / 8) }).map((s, n) => ({
      id: `${d.version_id}:m${n}`,
      view,
      n,
      start: s.start,
      end: s.end,
      pages: pages(s),
      text: body(s),
      embed: titled(title, body(s)),
    }));
  }
  // Summaries above the fixed chunks, one tree for each edition, as RAPTOR builds one for each document.
  const texts = fixed().map(body);
  const vectors = (await vectorsFor(texts)) as number[][];
  const language = languageOf(d.text);
  const write = async (members: string[]) => {
    const sum =
      (also = '') =>
      async () => {
        const r = await chat({
          purpose: BUILD_PURPOSE,
          system: `${SUMMARY_SYSTEM}${also}`,
          user: `Document: ${title}\n\n${opening(members.join('\n\n'), SUMMARY_INPUT_TOKENS)}`,
          maxTokens: 900,
          temperature: 0,
          model,
        });
        return r.text.trim();
      };
    const summary = await summaries.once([model, SUMMARY_VERSION, title, ...members], sum());
    // Written in another language than the document: asked once more, with the language named.
    return speaks(summary, language)
      ? summary
      : summaries.once(
          [model, SUMMARY_VERSION, `in ${language}`, title, ...members],
          sum(` Write the summary in ${language}.`),
        );
  };
  const nodes = await summaryTree(
    texts,
    vectors,
    d.version_id,
    write,
    async (ts) => (await vectorsFor(ts)) as number[][],
  );
  return nodes.map((node, n) => ({
    id: `${d.version_id}:r${n}`,
    view,
    n,
    level: node.level,
    sums: node.sums,
    pages: '',
    text: node.text,
    embed: titled(title, node.text),
  }));
}

export interface BuildOptions {
  views?: readonly View[];
  /** The model that writes what a view needs written (the answering model, unless another is named). */
  model?: string;
  progress?: (done: number, of: number) => void;
}

/**
 * Cut every document, embed and index it, in each view asked for. Returns how many entries each view has.
 * An index already built from these documents with these settings is kept, and only the views it lacks are added.
 */
export async function buildChunks(
  docs: SourceText[],
  size: number,
  overlap: number,
  opts: BuildOptions = {},
): Promise<Partial<Record<View, number>>> {
  if (!embeddingsEnabled())
    throw new Error(
      'the comparison needs an embedding model (EMBEDDING_BASE_URL): plain RAG is retrieval by embedding',
    );
  const views = [...new Set(opts.views ?? (['fixed'] as View[]))];
  const model = opts.model ?? modelFor('write');
  CHUNK_INDEX = indexFor(docs);
  const wanted: Meta = { build: BUILD, corpus: corpusHash(docs), size, overlap, model, views };
  const have = await metaOf();
  const same =
    !!have &&
    have.build === wanted.build &&
    have.corpus === wanted.corpus &&
    have.size === size &&
    have.overlap === overlap &&
    have.model === model;
  const built = same ? have.views : [];
  const missing = views.filter((v) => !built.includes(v));
  if (!same) {
    await dropChunks();
    await os('PUT', `/${CHUNK_INDEX}`, {
      settings: indexParts.settings(true),
      mappings: { ...mapping(), _meta: { ...wanted, views: [] } },
    });
  }
  let done = 0;
  for (const view of missing) {
    // A few documents at once: a document of three chunks has one summary to wait for, and six hundred such waits in a row are most of an hour.
    await mapLimit(docs, DOCUMENTS_AT_ONCE, async (d) => {
      // An edition is a file of its own to a plain pipeline, told from the others by its name.
      const title = editionTitle(d, docs);
      const entries = await entriesFor(view, d, title, size, overlap, model);
      const [vectors, plain] = await Promise.all([
        vectorsFor(entries.map((e) => e.embed)),
        view === 'fixed' ? vectorsFor(entries.map((e) => e.plain!)) : Promise.resolve([]),
      ]);
      const ops: BulkOp[] = entries.map(({ id, embed: _embed, plain: _plain, ...src }, i) => ({
        index: CHUNK_INDEX,
        id,
        doc: {
          ...src,
          document_id: d.id,
          version_id: d.version_id,
          title,
          ...(d.issuer ? { issuer: d.issuer } : {}),
          ...(d.issued ? { issued: d.issued } : {}),
          embedding: vectors[i],
          ...(plain[i] ? { embedding_plain: plain[i] } : {}),
        },
      }));
      for (let i = 0; i < ops.length; i += 500) await bulk(ops.slice(i, i + 500));
      opts.progress?.(++done, missing.length * docs.length);
    });
    // Said once the view is whole: an index left half-built by a run that stopped is built again from there.
    built.push(view);
    await os('PUT', `/${CHUNK_INDEX}/_mapping`, { _meta: { ...wanted, views: [...built] } });
  }
  await Promise.all([situating.save(), summaries.save()]);
  await os('POST', `/${CHUNK_INDEX}/_refresh`);
  const counts = await countsOf();
  return Object.fromEntries(views.map((v) => [v, counts[v] ?? 0]));
}

/** Drop the index this process built or found; with `all`, every such index of this installation (what `--keep-chunks` left behind). */
export async function dropChunks(all = false): Promise<void> {
  await os('DELETE', `/${all ? `${CHUNK_INDEXES}*` : CHUNK_INDEX}`).catch((e) => {
    if (!(e instanceof SearchError && e.status === 404)) throw e;
  });
}

/** What was written at the time of asking (imagined passages, other wordings), kept for the next run. */
export const saveWritten = (): Promise<unknown> => Promise.all([imagined.save(), wordings.save()]);

interface Hit {
  _id: string;
  _source: ChunkSrc;
}

/** The stretch an entry is read as: itself, or the larger stretch around it. */
const readSpan = (s: ChunkSrc): Span | undefined =>
  s.start === undefined || s.end === undefined
    ? undefined
    : { start: s.read_start ?? s.start, end: s.read_end ?? s.end };

/** The editions' texts by edition, for the views whose entries are read as more than they hold (a parent, a window). */
export type Texts = Map<string, SourceText>;

function itemOf(h: Hit, texts?: Texts, span = readSpan(h._source)): Item {
  const s = h._source;
  if (!span)
    return {
      ref: `summary:${h._id}`,
      title: s.title,
      where: `summary of ${s.sums ?? '?'} chunks`,
      text: s.text,
      segment_ids: [],
    };
  const wider = span.start !== s.start || span.end !== s.end;
  const edition = wider ? texts?.get(s.version_id) : undefined;
  if (wider && !edition) throw new Error(`the text of edition ${s.version_id} is needed to read ${h._id}`);
  return {
    ref: `chunk:${h._id}`,
    title: s.title,
    // The line a model wrote to situate the chunk stands with where it is from: it is part of what this way of indexing knows.
    where: [edition ? pagesOf(edition, span.start, span.end) : s.pages, s.extra].filter(Boolean).join(' · '),
    text: edition ? edition.text.slice(span.start, span.end) : s.text,
    range: { version_id: s.version_id, start: span.start, end: span.end },
    segment_ids: [],
  };
}

const SOURCE = { excludes: ['embedding', 'embedding_plain'] };

async function queryVector(q: string): Promise<number[]> {
  const [v] = await vectorsFor([q]);
  if (!v) throw new Error('the embedding model gave no vector for the question');
  return v;
}

const inViews = (views: readonly View[]) => ({ terms: { view: [...views] } });

async function searches(bodies: unknown[]): Promise<Hit[][]> {
  const ndjson = `${bodies.map((body) => `${JSON.stringify({ index: CHUNK_INDEX })}\n${JSON.stringify(body)}`).join('\n')}\n`;
  const res = await os<{ responses: Array<{ hits?: { hits: Hit[] }; error?: unknown }> }>(
    'POST',
    '/_msearch',
    ndjson,
    true,
  );
  for (const r of res.responses)
    if (r.error) throw new Error(`the chunk index did not answer: ${JSON.stringify(r.error).slice(0, 300)}`);
  return res.responses.map((r) => r.hits?.hits ?? []);
}

/** The nearest fixed chunks by the embedding of their text alone, nearest first. */
export async function dense(q: string, k = POOL): Promise<Item[]> {
  const vector = await queryVector(q);
  const [hits] = await searches([
    { size: k, _source: SOURCE, query: { knn: { embedding_plain: { vector, k, filter: inViews(['fixed']) } } } },
  ]);
  return hits!.map((h) => itemOf(h));
}

/**
 * Far more of the documents than any arm reads for a question: the `k` best chunks by words and the `k`
 * nearest by meaning, each once, the best by either first. Not a way to answer: it is how a question meant
 * to have no answer is shown to have none, and how a question about what several documents say is shown
 * which documents say it (questions.ts), by reading well past where every arm stops.
 */
export async function wide(q: string, k: number): Promise<Item[]> {
  const vector = await queryVector(q);
  const fit = lexicalFit(q, ['text', 'title', 'text.bigram^0.2'], []);
  const lexical = {
    size: k,
    _source: SOURCE,
    query: {
      bool: {
        filter: [inViews(['fixed'])],
        must: [{ multi_match: { query: fit.q, fields: fit.fields, type: 'most_fields', operator: 'or' } }],
      },
    },
  };
  const semantic = {
    size: k,
    _source: SOURCE,
    query: { knn: { embedding: { vector, k, filter: inViews(['fixed']) } } },
  };
  const lists = await searches([lexical, semantic]);
  const byId = new Map<string, Hit>();
  for (let i = 0; i < Math.max(0, ...lists.map((l) => l.length)); i++) {
    for (const list of lists) if (list[i] && !byId.has(list[i]!._id)) byId.set(list[i]!._id, list[i]!);
  }
  return [...byId.values()].map((h) => itemOf(h));
}

/** The two searches every way makes of one query: by words and by meaning, within the views given (and within `only`, where the search is narrowed). */
function byWordsAndMeaning(
  q: string,
  vector: number[],
  views: readonly View[],
  without: string[] = [],
  only: unknown[] = [],
): unknown[] {
  const filter = [
    inViews(views),
    ...only,
    ...(without.length ? [{ bool: { must_not: [{ terms: { document_id: without } }] } }] : []),
  ];
  // A long question is asked of fewer fields, as the wiki's own search asks it (search/clauses.ts): OpenSearch takes no query of more than 1,024 clauses.
  const fit = lexicalFit(
    q,
    ['text', 'extra', 'title^1.5', 'text.bigram^0.2', 'text.code^1.5', 'extra.code', 'title.code^2'],
    [],
  );
  const lexical = {
    size: POOL,
    _source: SOURCE,
    query: {
      bool: {
        filter,
        must: [
          {
            multi_match: {
              query: fit.q,
              fields: fit.fields,
              type: 'most_fields',
              operator: 'or',
              minimum_should_match: '2<70%',
            },
          },
        ],
        should: [{ match_phrase: { text: { query: q, slop: 2, boost: 3 } } }],
      },
    },
  };
  const semantic = {
    size: POOL,
    _source: SOURCE,
    query: { knn: { embedding: { vector, k: POOL, filter: { bool: { filter } } } } },
  };
  return [lexical, semantic];
}

/** Lists fused by reciprocal rank: an entry's place in each list it is in counts, and ties stand in the same order every time. */
function fused(lists: Hit[][]): Hit[] {
  const byId = new Map<string, { hit: Hit; score: number }>();
  for (const list of lists) {
    list.forEach((hit, rank) => {
      const c = byId.get(hit._id) ?? { hit, score: 0 };
      c.score += 1 / (RRF_K + rank + 1);
      byId.set(hit._id, c);
    });
  }
  return [...byId.values()].sort((a, b) => b.score - a.score || (a.hit._id < b.hit._id ? -1 : 1)).map((c) => c.hit);
}

/**
 * The head of a list in the cross-encoder's order, the rest as it stood. A cross-encoder that does not answer in
 * time leaves the fused order, as it does in KiWi's search (the run counts how often and asks again), with the
 * wait an assistant's search gives it: no way of searching is to lose its ordering to a deadline KiWi does not have.
 */
/** The list with its head reordered by the cross-encoder, and what it made of each it read (`judged`). */
async function ordered<T>(
  q: string,
  list: T[],
  textOf: (x: T) => string,
): Promise<{ list: T[]; reranked: boolean; judged: Map<T, number> }> {
  if (!rerankEnabled() || list.length < 2) return { list, reranked: false, judged: new Map() };
  const head = list.slice(0, RERANK_HEAD);
  const scores = await rerank(q, head.map(textOf), config.rerank.assistantTimeoutMs).catch(() => undefined);
  if (!scores) return { list, reranked: false, judged: new Map() };
  const order = head.map((x, i) => ({ x, s: scores[i]! })).sort((a, b) => b.s - a.s);
  return {
    list: [...order.map((o) => o.x), ...list.slice(RERANK_HEAD)],
    reranked: true,
    judged: new Map(order.map((o) => [o.x, o.s])),
  };
}

/** A chunk as an item, with what the cross-encoder made of it where it was asked. */
const judgedItem = (h: Hit, judged: Map<Hit, number>): Item =>
  judged.has(h) ? { ...itemOf(h), relevance: judged.get(h)! } : itemOf(h);

const judgedAs = (h: Hit) => titled(h._source.title, [h._source.extra, h._source.text].filter(Boolean).join('\n'));

/**
 * The documents a question names (search/plan.ts, NamedSource) as conditions on the chunks, the strictest first: as
 * KiWi's own search narrows to a named source (search/queries.ts, namedFilters), over what a chunk carries of its
 * document: who issued it, its title with its file's name, its date.
 */
export function chunksNamed(n: NamedSource | undefined): unknown[][] {
  const words = (v: string | undefined) => v?.replace(/\s+/g, ' ').trim().slice(0, 160) || undefined;
  const [issuer, title] = [words(n?.issuer), words(n?.title)];
  const date = n?.date && /^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(n.date) ? n.date : undefined;
  const called = title ? [{ match: { title: { query: title, minimum_should_match: '2<70%' } } }] : [];
  const who: unknown[] = [
    ...(issuer ? [{ multi_match: { query: issuer, fields: ['issuer', 'title'], operator: 'and' } }] : []),
    ...called,
  ];
  // A day, a month or a year, as the question gives it: every chunk whose document bears a date within it.
  const when = date
    ? [{ range: { issued: { gte: date, lte: date, format: 'strict_date_optional_time||yyyy-MM||yyyy' } } }]
    : [];
  if (who.length === 0) return when.length ? [when] : [];
  // As KiWi's search does, what the question calls the document alone last, where it said who issued it as well.
  return [...(when.length ? [[...who, ...when]] : []), who, ...(issuer && title ? [called] : [])];
}

/**
 * Hybrid retrieval that also searches within the documents the question names, and puts what it finds there
 * before what the cross-encoder found about as good elsewhere: plain RAG with a self-querying retriever, given
 * the same reading of the question KiWi's search is given. What that step alone is worth to chunks.
 */
export async function selfQuery(q: string, named: NamedSource | undefined): Promise<Found> {
  const vector = await queryVector(q);
  const narrowed = chunksNamed(named);
  const lists = await searches([
    ...byWordsAndMeaning(q, vector, ['fixed']),
    ...narrowed.flatMap((only) => byWordsAndMeaning(q, vector, ['fixed'], [], only)),
  ]);
  // The strictest way of saying which documents are meant that found anything.
  const at = narrowed.findIndex((_, i) => lists[2 + i * 2]!.length + lists[3 + i * 2]!.length > 0);
  const within = at === -1 ? [] : [lists[2 + at * 2]!, lists[3 + at * 2]!];
  const inNamed = new Set(within.flat().map((h) => h._source.version_id));
  const all = fused([lists[0]!, lists[1]!, ...within]);
  if (!rerankEnabled() || all.length < 2) return { items: all.map((h) => itemOf(h)), reranked: false };
  const head = all.slice(0, RERANK_HEAD);
  const scores = await rerank(q, head.map(judgedAs), config.rerank.assistantTimeoutMs).catch(() => undefined);
  if (!scores) return { items: all.map((h) => itemOf(h)), reranked: false };
  const judged = head.map((h, i) => ({ h, s: scores[i]! })).sort((a, b) => b.s - a.s);
  const order = namedFirst(
    judged,
    (x) => inNamed.has(x.h._source.version_id),
    (x) => x.s,
  );
  return {
    items: [...order.map((x) => ({ ...itemOf(x.h), relevance: x.s })), ...all.slice(RERANK_HEAD).map((h) => itemOf(h))],
    reranked: true,
  };
}

export interface Found {
  items: Item[];
  reranked: boolean;
}

/**
 * BM25 and embeddings over the fixed chunks, fused, the head reordered by the cross-encoder where one is
 * configured. `without` leaves documents out: how a question is asked of every document but its own (questions.ts).
 */
export async function hybrid(q: string, opts: { without?: string[] } = {}): Promise<Found> {
  const got = await ordered(
    q,
    fused(await searches(byWordsAndMeaning(q, await queryVector(q), ['fixed'], opts.without))),
    judgedAs,
  );
  return { items: got.list.map((h) => judgedItem(h, got.judged)), reranked: got.reranked };
}

/** What the cross-encoder gives, of 1, to a chunk that looks like an answer to the question. */
const LOOKS_LIKE = 0.5;

/**
 * How crowded a question is: of the documents among its best candidates, how many hold a chunk the cross-encoder
 * takes for an answer. One is a question only its own document speaks to. Ten is a question ten firms' reports
 * answer in nearly the same words, of which one was asked for: the distractors that grow with an index, and
 * what a retriever has to tell apart to stay right as it grows. Nothing when no cross-encoder answered.
 */
export async function crowding(q: string): Promise<{ documents: number; editions: number } | undefined> {
  if (!rerankEnabled()) return undefined;
  const head = fused(await searches(byWordsAndMeaning(q, await queryVector(q), ['fixed']))).slice(0, RERANK_HEAD);
  if (head.length === 0) return { documents: 0, editions: 0 };
  const scores = await rerank(q, head.map(judgedAs), config.rerank.assistantTimeoutMs).catch(() => undefined);
  if (!scores) return undefined;
  const alike = head.filter((_, i) => scores[i]! >= LOOKS_LIKE);
  return {
    documents: new Set(alike.map((h) => h._source.document_id)).size,
    editions: new Set(alike.map((h) => h._source.version_id)).size,
  };
}

/** The passage a model imagines as the answer to a question (HyDE): searched by in place of the question's own vector. */
async function imagine(q: string, model: string): Promise<string> {
  return imagined.once([model, IMAGINE_VERSION, q], async () =>
    (
      await chat({ purpose: QUERY_PURPOSE, system: imagineSystem(q), user: q, maxTokens: 400, temperature: 0, model })
    ).text.trim(),
  );
}

/** Other wordings of a question (multi-query retrieval, RAG-Fusion). */
async function reword(q: string, model: string): Promise<string[]> {
  const kept = await wordings.once([model, WORDINGS_VERSION, q], async () => {
    const r = await chatJson(
      { purpose: QUERY_PURPOSE, system: wordingsSystem(q), user: q, maxTokens: 400, temperature: 0, model },
      Wordings,
    );
    return JSON.stringify(
      r.queries
        .map((x) => x.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .slice(0, WORDINGS),
    );
  });
  return JSON.parse(kept) as string[];
}

/**
 * One of the ways beyond plain hybrid retrieval, for one question. Each brings its candidates in its own way and
 * hands the head to the same cross-encoder, which reads every candidate as it will be read by the model that answers.
 */
export async function technique(
  arm: Exclude<Technique, 'rag-dense' | 'rag-hybrid' | 'rag-planned' | 'rag-selfquery'>,
  q: string,
  texts: Texts,
  model = modelFor('write'),
): Promise<Found> {
  const views = TECHNIQUES[arm];
  if (arm === 'rag-hyde') {
    // By the words of the question and by the meaning of the passage imagined for it; judged against the question.
    const vector = await queryVector(await imagine(q, model));
    const got = await ordered(q, fused(await searches(byWordsAndMeaning(q, vector, views))), judgedAs);
    return { items: got.list.map((h) => itemOf(h)), reranked: got.reranked };
  }
  if (arm === 'rag-fusion') {
    const queries = [q, ...(await reword(q, model))];
    const vectors = await Promise.all(queries.map(queryVector));
    const lists = await searches(queries.flatMap((query, i) => byWordsAndMeaning(query, vectors[i]!, views)));
    const got = await ordered(q, fused(lists), judgedAs);
    return { items: got.list.map((h) => itemOf(h)), reranked: got.reranked };
  }
  const found = fused(await searches(byWordsAndMeaning(q, await queryVector(q), views)));
  if (arm === 'rag-parent' || arm === 'rag-window') {
    // What is read is the stretch around what was found: several small chunks of one parent are that parent once, and
    // windows that overlap are one stretch. The cross-encoder judges what will be read.
    const stretches = joinedSpans(
      found.flatMap((h) => {
        const span = readSpan(h._source);
        return span ? [{ ...span, hit: h }] : [];
      }),
      (s) => s.hit._source.version_id,
    );
    const items = stretches.map((s) => itemOf(s.hit, texts, { start: s.start, end: s.end }));
    const got = await ordered(q, items, (it) => titled(it.title, it.text));
    return { items: got.list, reranked: got.reranked };
  }
  const got = await ordered(q, found, judgedAs);
  return { items: got.list.map((h) => itemOf(h, texts)), reranked: got.reranked };
}
