/**
 * Discovery: where a page across documents might be wanted, and on what evidence.
 *
 * Planning writes a page per document and per subject inside it, and a concept page when a name
 * recurs. What neither finds is a subject that only exists across documents: how several
 * institutions' outlooks on one company changed, how two competing approaches differ, how one
 * term is used from source to source. This module finds candidates for such pages; whether one
 * becomes a page is decided by a model in editorial.ts, given the evidence gathered here.
 *
 * A candidate starts from one of these places, each bounded per round:
 *
 *   new_material   a document whose current edition arrived since the last look (a walk through
 *                  documents in the order they arrived, so a first install is covered too)
 *   near_page      material very close to the evidence of an existing page across documents that
 *                  does not draw on it yet (found while looking at any seed)
 *   thin_page      a page across documents that rests on few sources or doubted lines, or has
 *                  not been written for a long time, looked at again for material it lacks
 *   under_used     the documents least cited and used
 *   conflict       two documents a page found saying different things about one matter
 *   rich_no_page   two documents with many close passages and no page across both (found while
 *                  looking at any seed)
 *   isolated       a document no page across documents draws on, and a page across documents
 *                  nobody links to
 *   search_gap     what several people searched for repeatedly and did not open anything for. Only
 *                  that aggregate counts: a search made by one person alone, however often, is
 *                  never a start, and the words searched are neither stored nor shown with the
 *                  decision (they are given to the model with the passages that answer them)
 *   sample         a document never looked at, picked by chance: it widens coverage, nothing more
 *
 * A round is reproducible. It is recorded (discovery_rounds) with the parameters in force and the
 * seed of its chance picks, and every decision keeps the round and why its candidate was raised:
 * the same database with the same round seed picks the same documents.
 *
 * What ties documents together is never a shared word and never chance. It is passages whose
 * meaning is close (the embeddings search already keeps): a seed's passages are looked up among
 * other documents' passages, and another document becomes a neighbour only when at least two of
 * the seed's passages each have a close passage in it. A document picked by chance with no such
 * neighbour raises nothing. Whether close passages are about the same subject (a chapter on
 * safety in an industry report is near a safety regulation in words, not in subject) is for the
 * model to judge; it is shown what each document is and who speaks in it (document-facts.ts).
 *
 * Only collections the administrator lets the agents explore are looked at (patrol.ts,
 * exploreCollections). Permissions are not applied here, as with mentions: what readers see is
 * decided per variant when a page is written, from the documents it was written from.
 */

import type { Scope } from '../agents/profiles.ts';
import { inScope as inAgentScope, unscoped } from '../agents/scope.ts';
import { config } from '../config.ts';
import { sql } from '../db.ts';
import { OF_ANY_SPACE, ofSpace } from '../search/acl-filter.ts';
import { os } from '../search/os.ts';
import { INDEX } from '../search/schema.ts';
import { vectorsFor } from '../search/vectors.ts';
import { readState, writeState } from '../tasks/state.ts';
import { sha256 } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { DEFAULT_PARAMS, type DiscoveryParams } from './discovery-params.ts';
import { exploreCollections } from './patrol.ts';

export type StartPoint =
  | 'conflict'
  | 'search_gap'
  | 'rich_no_page'
  | 'near_page'
  | 'thin_page'
  | 'new_material'
  | 'under_used'
  | 'isolated'
  | 'sample';
/** The order candidates are taken in when a round cannot take them all: what people already ran into first, chance last. */
export const START_ORDER: readonly StartPoint[] = [
  'conflict',
  'search_gap',
  'rich_no_page',
  'near_page',
  'thin_page',
  'new_material',
  'under_used',
  'isolated',
  'sample',
];

/** Why a candidate was raised: where it started, and the thing it started from. */
export interface Raised {
  start: StartPoint;
  document_id?: string;
  topic_id?: string;
  /** For a search: how often it was made, and by how many people (guests together count as one). Never its words. */
  searches?: number;
  searchers?: number;
  /** For two documents found close: how many of the seed's passages have a close passage in the other. */
  bridges?: number;
  /** The seed's place in its start point's list this round: with the round's parameters and chance seed, how to pick it again. */
  rank?: number;
}

export interface CandidatePassage {
  segment_id: string;
  document_id: string;
  label: string;
  text: string;
  tokens: number;
}

/** An existing page shown beside a candidate, so the model can say it already explains the subject. */
export interface NearPage {
  topic_id: string;
  kind: string;
  page_kind: string | null;
  title: string;
  lead: string;
  documents: number;
  /** How many of the candidate's passages the page already rests on. */
  shared: number;
  /** False for a page across documents that is decided on but has no published text yet: its draft is being written or waits. */
  written: boolean;
}

export interface Candidate {
  /** What the candidate is about regardless of its evidence: its documents (and the query it came from). */
  key: string;
  raised: Raised[];
  documents: string[];
  passages: CandidatePassage[];
  pages: NearPage[];
  /** The words of the search it came from: given to the model, not stored. */
  query?: string;
}

/** Fixed bounds. What a profile or an administrator may change is in discovery-params.ts. */
export const LIMITS = {
  /** Seeds per round from each start point, at breadth 1 (DiscoveryParams.breadth multiplies them). */
  newMaterial: 4,
  underUsed: 2,
  isolated: 2,
  thinPages: 2,
  conflicts: 2,
  searchGaps: 2,
  /** Passages of a seed looked up among other documents. */
  seedPassages: 8,
  /** A passage shorter than this says too little to be compared (a heading, a page number). */
  seedPassageTokens: 40,
  /** Nearest passages asked for per seed passage. */
  nearest: 10,
  /** Close passages from distinct seed passages a document needs to be a neighbour. */
  minBridges: 2,
  /**
   * A seed passage close to passages of this many other documents (of its `nearest`) says what
   * every document of its kind says: a preamble, a standard clause, a table of the same valuation
   * figures. It ties no document to another. Measured on the development corpus: the preambles
   * of regulations and the standard tables of analyst reports were close to 9 of 10 documents,
   * passages of reports on one company to 3 to 5.
   */
  genericDocuments: 8,
  /** Close passages that make two documents "much related" (rich_no_page). */
  richBridges: 3,
  neighbours: 5,
  passages: 12,
  passagesPerDocument: 3,
  pages: 5,
  /** A seed looked at is not looked at again from the same start for this long (the walk of new material excepted). */
  reseedDays: 30,
  /**
   * A search is a gap when it was made this often, by this many people, in this window, and
   * nothing was opened from it. A count of people, not of searches, keeps one person's searches
   * (which may be private) from becoming a candidate.
   */
  gapSearches: 3,
  gapSearchers: 2,
  gapDays: 30,
};

// ───────────────────────── pure parts ─────────────────────────

/** `n` items spread evenly over a list, first and last included when there is room. Pure. */
export function spread<T>(items: T[], n: number): T[] {
  if (items.length <= n) return [...items];
  if (n <= 1) return items.slice(0, n);
  return Array.from({ length: n }, (_, i) => items[Math.round((i * (items.length - 1)) / (n - 1))]!);
}

/** One close pair: a seed passage and a passage of another document. */
export interface Bridge {
  from: string;
  to: string;
  document_id: string;
  cosine: number;
}

export interface Neighbour {
  document_id: string;
  /** Distinct seed passages with a close passage in this document. */
  bridges: number;
  score: number;
  /** The closest pairs, best first, one per seed passage. */
  pairs: Bridge[];
}

/**
 * The documents a seed is close to: those where at least `minBridges` different passages of the
 * seed each found a close passage, best first. One shared passage is not a relation (a quoted law,
 * a boilerplate paragraph); several are. A seed passage close to `generic` documents or more is
 * close to everything and counts for none of them. Pure.
 */
export function neighboursOf(
  bridges: Bridge[],
  minBridges = LIMITS.minBridges,
  max = LIMITS.neighbours,
  generic = LIMITS.genericDocuments,
): Neighbour[] {
  const reach = new Map<string, Set<string>>();
  for (const b of bridges) reach.set(b.from, (reach.get(b.from) ?? new Set()).add(b.document_id));
  const byDoc = new Map<string, Map<string, Bridge>>();
  for (const b of bridges) {
    if (reach.get(b.from)!.size >= generic) continue;
    const best = byDoc.get(b.document_id) ?? new Map<string, Bridge>();
    const had = best.get(b.from);
    if (!had || b.cosine > had.cosine) best.set(b.from, b);
    byDoc.set(b.document_id, best);
  }
  return [...byDoc]
    .map(([document_id, best]) => {
      const pairs = [...best.values()].sort((a, b) => b.cosine - a.cosine || (a.to < b.to ? -1 : 1));
      return { document_id, bridges: pairs.length, score: pairs.reduce((s, p) => s + p.cosine, 0), pairs };
    })
    .filter((n) => n.bridges >= minBridges)
    .sort((a, b) => b.score - a.score || (a.document_id < b.document_id ? -1 : 1))
    .slice(0, max);
}

/**
 * The passages a candidate shows: for each neighbour its closest pairs, both sides, until the
 * candidate holds `max` passages and no document more than `perDocument`. Pure; returns ids in
 * the order they were taken.
 */
export function pickPassages(
  neighbours: Neighbour[],
  max = LIMITS.passages,
  perDocument = LIMITS.passagesPerDocument,
  documentOf: (id: string) => string | undefined = () => undefined,
): string[] {
  const taken: string[] = [];
  const perDoc = new Map<string, number>();
  const take = (id: string, doc: string) => {
    if (taken.length >= max || taken.includes(id) || (perDoc.get(doc) ?? 0) >= perDocument) return;
    taken.push(id);
    perDoc.set(doc, (perDoc.get(doc) ?? 0) + 1);
  };
  // Round by round: every neighbour's best pair before anyone's second.
  for (let round = 0; round < perDocument; round++) {
    for (const n of neighbours) {
      const p = n.pairs[round];
      if (!p) continue;
      take(p.from, documentOf(p.from) ?? 'seed');
      take(p.to, n.document_id);
    }
  }
  return taken;
}

/** What a candidate is, whatever its evidence: its documents, and the query it came from. */
export const candidateKey = (documents: string[], query?: string): string =>
  sha256(JSON.stringify([[...new Set(documents)].sort(), query ?? ''])).slice(0, 32);

/** Candidates about the same documents joined: their reasons and passages together. Pure. */
export function mergeCandidates(list: Candidate[], maxPassages = LIMITS.passages): Candidate[] {
  const byKey = new Map<string, Candidate>();
  for (const c of list) {
    const had = byKey.get(c.key);
    if (!had) {
      byKey.set(c.key, { ...c, raised: [...c.raised], passages: [...c.passages], pages: [...c.pages] });
      continue;
    }
    for (const r of c.raised) if (!had.raised.some((x) => JSON.stringify(x) === JSON.stringify(r))) had.raised.push(r);
    for (const p of c.passages)
      if (had.passages.length < maxPassages && !had.passages.some((x) => x.segment_id === p.segment_id))
        had.passages.push(p);
    for (const p of c.pages) if (!had.pages.some((x) => x.topic_id === p.topic_id)) had.pages.push(p);
  }
  return [...byKey.values()];
}

/** Every passage of the candidate already rests under one page across documents: there is nothing to ask. Pure. */
export const coveredAlready = (c: Pick<Candidate, 'passages' | 'pages'>): boolean =>
  c.passages.length > 0 && c.pages.some((p) => p.shared >= c.passages.length);

/** The rank of a candidate's most urgent reason: lower is taken first. Pure. */
export const urgency = (c: Pick<Candidate, 'raised'>): number =>
  Math.min(...c.raised.map((r) => START_ORDER.indexOf(r.start)));

// ───────────────────────── reading what exists ─────────────────────────

/**
 * The documents a round may explore: those with a current edition, in the collections the wiki
 * allows (setting ai.explore) and, when the agent taking the round has a scope, in its collections
 * and languages too (agents/scope.ts). Null: all of the wiki's. What is in a space is explored by nobody: a page across
 * its files is planned when one of them is read, and no more is made of them unasked (spaces/store.ts).
 */
export async function exploreScope(within?: Scope): Promise<Set<string> | null> {
  const collections = await exploreCollections();
  const narrowed = within && !unscoped(within) ? within : null;
  if (!collections && !narrowed) return null;
  if (collections?.length === 0) return new Set();
  const rows = await sql<{ id: string }[]>`
    select d.id from documents d
     where d.current_version_id is not null and d.space_id is null ${collections ? sql`and d.collection_id = any(${collections})` : sql``} ${narrowed ? inAgentScope(narrowed) : sql``}`;
  return new Set(rows.map((r) => r.id));
}

const inScope = (scope: Set<string> | null, documentId: string) => !scope || scope.has(documentId);

async function passagesOf(segmentIds: string[]): Promise<Map<string, CandidatePassage>> {
  if (segmentIds.length === 0) return new Map();
  const rows = await sql<CandidatePassage[]>`
    select distinct on (s.id) s.id as segment_id, s.document_id, vs.label, s.text, s.tokens
    from segments s join documents d on d.id = s.document_id
    join version_segments vs on vs.version_id = d.current_version_id and vs.segment_id = s.id
    where s.id = any(${segmentIds})
    order by s.id, vs.ordinal`;
  return new Map(rows.map((r) => [r.segment_id, r]));
}

/** A seed's passages to look up: material passages long enough to say something, spread over the document. */
async function seedPassagesOfDocument(documentId: string): Promise<string[]> {
  const rows = await sql<{ id: string }[]>`
    select s.id from documents d join version_segments vs on vs.version_id = d.current_version_id
    join segments s on s.id = vs.segment_id
    where d.id = ${documentId} and s.material and s.tokens >= ${LIMITS.seedPassageTokens}
    order by vs.ordinal`;
  return spread(
    rows.map((r) => r.id),
    LIMITS.seedPassages,
  );
}

async function seedPassagesOfTopic(topicId: string): Promise<string[]> {
  const rows = await sql<{ id: string }[]>`
    select s.id from topic_evidence te join segments s on s.id = te.segment_id
    join documents d on d.id = s.document_id
    join version_segments vs on vs.version_id = d.current_version_id and vs.segment_id = s.id
    where te.topic_id = ${topicId} and s.material and s.tokens >= ${LIMITS.seedPassageTokens}
    order by s.document_id, vs.ordinal`;
  return spread(
    rows.map((r) => r.id),
    LIMITS.seedPassages,
  );
}

/** How passages are looked up by meaning. The search index in the service; a table in tests. */
export interface Nearness {
  /** The stored vectors of these passages, by segment id. */
  vectorsOf(segmentIds: string[]): Promise<Map<string, number[]>>;
  /**
   * For each vector, the nearest passages of other documents (not `exclude`, and in `only` when given). Without `only`,
   * those of the wiki, or of the space given and nothing else (spaces/store.ts).
   */
  nearest(
    vectors: number[][],
    opts: { exclude: string[]; only: string[] | null; k: number; space?: string | null },
  ): Promise<Array<Array<{ segment_id: string; document_id: string; cosine: number }>>>;
}

interface PassageSource {
  segment_id: string;
  document_id: string;
  embedding?: number[];
  /** For an entry that is one part of a long passage (search/parts.ts): which part. */
  part?: { k: number };
}

/** Entries asked for per passage: a long passage is several (its parts), and the first of them stands for it here. */
const ENTRIES_PER_PASSAGE = 12;

/** The search index's passages and vectors (search/indexer.ts writes them; Lucene scores cosine as (1 + cos) / 2). */
export const indexNearness: Nearness = {
  async vectorsOf(segmentIds) {
    if (segmentIds.length === 0) return new Map();
    const res = await os<{ hits: { hits: Array<{ _source: PassageSource }> } }>('POST', `/${INDEX.passages}/_search`, {
      size: Math.min(10_000, segmentIds.length * ENTRIES_PER_PASSAGE),
      _source: ['segment_id', 'document_id', 'embedding', 'part'],
      query: { bool: { filter: [{ term: { type: 'segment' } }, { terms: { segment_id: segmentIds } }] } },
    });
    // A passage's vector is its own, or its opening part's: where a long passage begins is where it says what it is.
    const first = new Map<string, PassageSource>();
    for (const h of res.hits.hits) {
      const s = h._source;
      const had = first.get(s.segment_id);
      if (s.embedding && (!had || (s.part?.k ?? 1) < (had.part?.k ?? 1))) first.set(s.segment_id, s);
    }
    return new Map([...first].map(([id, s]) => [id, s.embedding!]));
  },
  async nearest(vectors, { exclude, only, k, space }) {
    if (vectors.length === 0) return [];
    const filter: unknown[] = [{ term: { type: 'segment' } }];
    const not: unknown[] = [{ terms: { document_id: exclude } }];
    if (only) filter.push({ terms: { document_id: only } });
    else if (space) filter.push(ofSpace(space));
    else not.push(OF_ANY_SPACE);
    const body = (vector: number[]) => ({
      size: k,
      _source: ['segment_id', 'document_id'],
      query: {
        knn: {
          embedding: { vector, k, filter: { bool: { filter, must_not: not } } },
        },
      },
    });
    const ndjson = `${vectors.map((v) => `${JSON.stringify({ index: INDEX.passages })}\n${JSON.stringify(body(v))}`).join('\n')}\n`;
    const res = await os<{
      responses: Array<{ hits?: { hits: Array<{ _score: number; _source: PassageSource }> }; error?: unknown }>;
    }>('POST', '/_msearch', ndjson, true);
    // Nearest first, a passage once: of a long passage's parts, the nearest stands for it.
    return res.responses.map((r) => {
      const seen = new Set<string>();
      return (r.hits?.hits ?? []).flatMap((h) => {
        if (seen.has(h._source.segment_id)) return [];
        seen.add(h._source.segment_id);
        return [{ segment_id: h._source.segment_id, document_id: h._source.document_id, cosine: 2 * h._score - 1 }];
      });
    });
  },
};

/**
 * Close pairs between a seed's passages and the passages of other documents in scope. `closeness`
 * is well above the floor of search (EMBEDDING_MIN_COSINE), which compares a short query with a
 * passage: two passages of one subject are much closer than that, and passages sharing only
 * vocabulary reach that floor easily.
 */
async function bridgesFrom(
  seedIds: string[],
  exclude: string[],
  scope: Set<string> | null,
  near: Nearness,
  closeness: number,
): Promise<Bridge[]> {
  const vectors = await near.vectorsOf(seedIds);
  const seeds = seedIds.filter((id) => vectors.has(id));
  const only = scope ? [...scope].filter((d) => !exclude.includes(d)) : null;
  if (only && only.length === 0) return [];
  const found = await near.nearest(
    seeds.map((id) => vectors.get(id)!),
    { exclude, only, k: LIMITS.nearest },
  );
  const out: Bridge[] = [];
  found.forEach((hits, i) => {
    for (const h of hits)
      if (h.cosine >= closeness && inScope(scope, h.document_id))
        out.push({ from: seeds[i]!, to: h.segment_id, document_id: h.document_id, cosine: h.cosine });
  });
  return out;
}

/**
 * Pages across documents (concept and synthesis) resting on these passages or on two or more of these documents, most overlap first.
 * Each is shown as the fullest variant that every reader of all these documents may read: what the editors are given about a
 * page, and so what they name a new one from, is what the readers of the candidate may read (editorial.ts). A page with no
 * such variant is not shown.
 *
 * A page the editors decided on that has no published text yet is shown too, by the title and subject it was given, when
 * every document it rests on is one those readers may read. Left out, the same subject was decided on again each round
 * while its first draft waited: seven pages comparing the same two companies' target prices on one wiki.
 */
export async function nearPages(
  segmentIds: string[],
  documentIds: string[],
  max = LIMITS.pages,
): Promise<Array<NearPage & { evidence_documents: string[] }>> {
  return sql<Array<NearPage & { evidence_documents: string[] }>>`
    with readers as (
      select coalesce(array_agg(distinct readers_of(d.audience_id)), '{}') as audiences, coalesce(max(d.level), 0) as level from documents d where d.id = any(${documentIds})
    ),
    hit as (
      select te.topic_id,
             count(*) filter (where te.segment_id = any(${segmentIds}))::int as passages,
             count(distinct te.document_id) filter (where te.document_id = any(${documentIds}))::int as documents
      from topic_evidence te join topics t on t.id = te.topic_id
      where t.kind in ('concept', 'synthesis') and t.status = 'active'
        and (te.segment_id = any(${segmentIds}) or te.document_id = any(${documentIds}))
      group by te.topic_id
    )
    select t.id as topic_id, t.kind, t.page_kind, coalesce(a.title, t.name) as title,
           coalesce(left(a.summary, 400), left(t.descriptor, 400), '') as lead, h.passages as shared, a.title is not null as written,
           (select count(distinct document_id)::int from topic_evidence where topic_id = t.id) as documents,
           (select array_agg(distinct document_id) from topic_evidence where topic_id = t.id) as evidence_documents
    from hit h join topics t on t.id = h.topic_id
    cross join readers rd
    left join lateral (
      select x.title, x.summary from articles x where x.topic_id = t.id and x.status <> 'retired' and x.current_revision_id is not null
        and x.level <= rd.level
        and not exists (select 1 from unnest(x.required_audiences) r(aud) left join audiences au on au.id = r.aud
                        where not (r.aud = any(rd.audiences)) and not coalesce('all' = any(au.principals), false))
      order by cardinality(x.required_audiences) desc, x.level desc limit 1) a on true
    where (h.passages > 0 or h.documents >= 2)
      and (a.title is not null
           or (t.kind = 'synthesis'
               and not exists (select 1 from articles x where x.topic_id = t.id and x.status <> 'retired' and x.current_revision_id is not null)
               and not exists (select 1 from topic_evidence e join documents d on d.id = e.document_id left join audiences au on au.id = readers_of(d.audience_id)
                               where e.topic_id = t.id
                                 and (d.level > rd.level or not (readers_of(d.audience_id) = any(rd.audiences) or coalesce('all' = any(au.principals), false))))))
    order by h.passages desc, h.documents desc, t.id
    limit ${max}`;
}

/** Whether a cross-document page already spans both documents. */
async function sharedPage(a: string, b: string): Promise<boolean> {
  const [row] = await sql<{ x: number }[]>`
    select 1 as x from topic_evidence x join topic_evidence y on y.topic_id = x.topic_id and y.document_id = ${b}
    join topics t on t.id = x.topic_id and t.kind in ('concept', 'synthesis') and t.status = 'active'
    where x.document_id = ${a} limit 1`;
  return !!row;
}

/**
 * The candidate around one seed: the seed's close neighbours and the passages that tie them.
 * Null when nothing in scope is close enough: a seed alone is not a subject.
 */
async function aroundSeed(
  seed: { documentId?: string; topicId?: string },
  raised: Raised,
  scope: Set<string> | null,
  near: Nearness,
  closeness: number,
): Promise<Candidate | null> {
  const seedIds = seed.topicId
    ? await seedPassagesOfTopic(seed.topicId)
    : await seedPassagesOfDocument(seed.documentId!);
  if (seedIds.length === 0) return null;
  const seedDocs = seed.topicId
    ? (
        await sql<
          { document_id: string }[]
        >`select distinct document_id from topic_evidence where topic_id = ${seed.topicId}`
      ).map((r) => r.document_id)
    : [seed.documentId!];
  const bridges = await bridgesFrom(seedIds, seedDocs, scope, near, closeness);
  const docOfSeed = new Map<string, string>();
  const seedRows = await passagesOf(seedIds);
  for (const [id, p] of seedRows) docOfSeed.set(id, p.document_id);
  const neighbours = neighboursOf(bridges);
  if (neighbours.length === 0) return null;
  const ids = pickPassages(neighbours, LIMITS.passages, LIMITS.passagesPerDocument, (id) => docOfSeed.get(id));
  const rows = await passagesOf(ids);
  const passages = ids.map((id) => rows.get(id)).filter((p): p is CandidatePassage => !!p);
  const documents = [...new Set(passages.map((p) => p.document_id))];
  if (documents.length < 2) return null;
  const out: Raised[] = [raised];
  // Two documents tied by many passages that no page spans: a subject waiting for a page.
  for (const n of neighbours) {
    if (n.bridges >= LIMITS.richBridges && seed.documentId && !(await sharedPage(seed.documentId, n.document_id))) {
      out.push({ start: 'rich_no_page', document_id: n.document_id, bridges: n.bridges });
    }
  }
  const pages = await nearPages(ids, documents);
  // A page across documents resting on these very passages that does not draw on the seed yet.
  for (const p of pages)
    if (seedDocs.some((d) => !p.evidence_documents.includes(d)) && p.topic_id !== seed.topicId)
      out.push({ start: 'near_page', topic_id: p.topic_id });
  return {
    key: candidateKey(documents),
    raised: out,
    documents,
    passages,
    pages: pages.map(({ evidence_documents: _, ...p }) => p),
  };
}

// ───────────────────────── the start points ─────────────────────────

/** Where the walk through new material has got to (job_state). */
const NEW_STATE = 'discover.new';
interface NewWalk {
  at: string;
  id: string;
}

async function newMaterial(
  scope: Set<string> | null,
  limit: number,
): Promise<{ seeds: string[]; walk: NewWalk | null }> {
  const walk = (await readState<NewWalk>(NEW_STATE)) ?? { at: '1970-01-01T00:00:00Z', id: '' };
  const rows = await sql<{ id: string; at: Date }[]>`
    select d.id, coalesce(v.linked_at, v.created_at) as at
    from documents d join document_versions v on v.id = d.current_version_id
    where d.space_id is null and (coalesce(v.linked_at, v.created_at), d.id) > (${walk.at}::timestamptz, ${walk.id})
    order by 2, 1 limit ${limit * 4}`;
  const seeds: string[] = [];
  let last: NewWalk | null = null;
  for (const r of rows) {
    last = { at: r.at.toISOString(), id: r.id };
    if (inScope(scope, r.id)) seeds.push(r.id);
    if (seeds.length >= limit) break;
  }
  return { seeds, walk: last };
}

/** Seeds looked at lately from a start point, which are not looked at again from it yet. */
const notSeededLately = (seed: ReturnType<typeof sql>, start: StartPoint) =>
  sql`not exists (select 1 from discovery_seeds x where x.seed = ${seed} and x.start = ${start} and x.seeded_at > now() - make_interval(days => ${LIMITS.reseedDays}))`;

async function underUsed(scope: Set<string> | null, limit: number): Promise<string[]> {
  const rows = await sql<{ id: string }[]>`
    select d.id from documents d left join document_usage u on u.document_id = d.id and u.days = 30
    where d.current_version_id is not null and d.space_id is null and ${notSeededLately(sql`'doc:' || d.id`, 'under_used')}
    order by coalesce(u.citations, 0), coalesce(u.total, 0), d.id limit ${limit * 10}`;
  return rows
    .map((r) => r.id)
    .filter((id) => inScope(scope, id))
    .slice(0, limit);
}

/** Documents no page across documents draws on, and pages across documents nobody links to or sees beside another. */
async function isolated(scope: Set<string> | null, limit: number): Promise<{ documents: string[]; topics: string[] }> {
  const docs = await sql<{ id: string }[]>`
    select d.id from documents d
    where d.current_version_id is not null and d.space_id is null and ${notSeededLately(sql`'doc:' || d.id`, 'isolated')}
      and not exists (select 1 from topic_evidence te join topics t on t.id = te.topic_id and t.kind in ('concept', 'synthesis') and t.status = 'active' where te.document_id = d.id)
    order by md5(d.id) limit ${limit * 10}`;
  const pages = await sql<{ id: string }[]>`
    select t.id from topics t
    where t.kind in ('concept', 'synthesis') and t.status = 'active' and t.space_id is null and ${notSeededLately(sql`'topic:' || t.id`, 'isolated')}
      and exists (select 1 from articles a where a.topic_id = t.id and a.status = 'published' and a.current_revision_id is not null)
      and not exists (select 1 from articles a where a.topic_id = t.id and a.inlinks > 0)
      and not exists (select 1 from topic_relations r where (r.topic_id = t.id or r.related_id = t.id) and r.relation = 'see_also')
    order by md5(t.id) limit ${limit}`;
  return {
    documents: docs
      .map((r) => r.id)
      .filter((id) => inScope(scope, id))
      .slice(0, limit),
    topics: pages.map((r) => r.id),
  };
}

/**
 * Pages across documents that most need more material: doubted pages first, then those resting on
 * the fewest documents, then those written longest ago.
 */
async function thinPages(limit: number): Promise<string[]> {
  const rows = await sql<{ id: string }[]>`
    select t.id from topics t
    join lateral (
      select x.status, x.updated_at from articles x where x.topic_id = t.id and x.status <> 'retired' and x.current_revision_id is not null
      order by cardinality(x.required_audiences) desc limit 1) a on true
    where t.kind in ('concept', 'synthesis') and t.status = 'active' and t.space_id is null and not t.dirty and ${notSeededLately(sql`'topic:' || t.id`, 'thin_page')}
    order by (a.status = 'needs_review') desc,
             (select count(distinct te.document_id) from topic_evidence te where te.topic_id = t.id),
             a.updated_at, t.id
    limit ${limit}`;
  return rows.map((r) => r.id);
}

/**
 * Documents never looked at from any start point, by chance. The chance is the round's seed: the
 * order is a hash of each document's id with it, so the round can be picked again.
 */
async function sample(scope: Set<string> | null, limit: number, seed: string): Promise<string[]> {
  if (limit <= 0) return [];
  const rows = await sql<{ id: string }[]>`
    select d.id from documents d
    where d.current_version_id is not null and d.space_id is null and not exists (select 1 from discovery_seeds x where x.seed = 'doc:' || d.id)
    order by md5(d.id || ${seed}), d.id limit ${limit * 10}`;
  return rows
    .map((r) => r.id)
    .filter((id) => inScope(scope, id))
    .slice(0, limit);
}

/** Places two documents disagree, as the patrol found them on pages across documents (patrol.ts, conflicts). */
async function conflicts(scope: Set<string> | null, limit: number, mark: Mark): Promise<Candidate[]> {
  const rows = await sql<{ topic_id: string; a: string; b: string }[]>`
    select a.topic_id, c->'a'->>'segment_id' as a, c->'b'->>'segment_id' as b
    from articles a join revisions r on r.id = a.current_revision_id join topics t on t.id = a.topic_id
    cross join lateral jsonb_array_elements(coalesce(r.meta->'conflicts'->'items', '[]'::jsonb)) c
    where a.status <> 'retired' and t.space_id is null and ${notSeededLately(sql`'conflict:' || (c->'a'->>'segment_id') || ':' || (c->'b'->>'segment_id')`, 'conflict')}
    order by a.inlinks desc, a.id limit ${limit * 4}`;
  const out: Candidate[] = [];
  for (const r of rows) {
    if (out.length >= limit) break;
    const passages = [...(await passagesOf([r.a, r.b])).values()];
    const documents = [...new Set(passages.map((p) => p.document_id))];
    if (documents.length < 2 || !documents.every((d) => inScope(scope, d))) continue;
    const pages = (
      await nearPages(
        passages.map((p) => p.segment_id),
        documents,
      )
    ).map(({ evidence_documents: _, ...p }) => p);
    out.push({
      key: candidateKey(documents),
      raised: [{ start: 'conflict', topic_id: r.topic_id }],
      documents,
      passages,
      pages,
    });
    await mark(`conflict:${r.a}:${r.b}`, 'conflict');
  }
  return out;
}

/** The seed of a search: a hash of its normal form, so the words are not kept. The same in SQL and here. */
const searchSeed = (qNorm: string): string => `q:${sha256(qNorm)}`;

/** What several people searched for more than once and opened nothing from, with the passages that answer it best. */
async function searchGaps(scope: Set<string> | null, limit: number, near: Nearness, mark: Mark): Promise<Candidate[]> {
  const rows = await sql<{ q_norm: string; q: string; n: number; people: number }[]>`
    select l.q_norm, (array_agg(l.q order by l.at desc))[1] as q, count(*)::int as n, count(distinct coalesce(l.user_id, ''))::int as people
    from search_log l
    where l.at > now() - make_interval(days => ${LIMITS.gapDays}) and length(l.q_norm) >= 2
      and not exists (select 1 from click_log c where c.search_id = l.id)
      and ${notSeededLately(sql`'q:' || encode(sha256(convert_to(l.q_norm, 'UTF8')), 'hex')`, 'search_gap')}
    group by l.q_norm having count(*) >= ${LIMITS.gapSearches} and count(distinct coalesce(l.user_id, '')) >= ${LIMITS.gapSearchers}
      -- Searched, and nothing opened from it every time.
      and not exists (select 1 from search_log s join click_log c on c.search_id = s.id where s.q_norm = l.q_norm)
    order by count(*) desc, l.q_norm limit ${limit * 3}`;
  const out: Candidate[] = [];
  for (const r of rows) {
    if (out.length >= limit) break;
    await mark(searchSeed(r.q_norm), 'search_gap');
    const [vector] = await vectorsFor([r.q]);
    if (!vector) continue;
    const only = scope ? [...scope] : null;
    if (only && only.length === 0) continue;
    // A query is short; the floor search itself uses for a query against a passage.
    const [hits = []] = await near.nearest([vector], { exclude: [], only, k: 30 });
    const good = hits.filter((h) => h.cosine >= config.embedding.minCosine && inScope(scope, h.document_id));
    const perDoc = new Map<string, string[]>();
    for (const h of good)
      if ((perDoc.get(h.document_id)?.length ?? 0) < LIMITS.passagesPerDocument)
        perDoc.set(h.document_id, [...(perDoc.get(h.document_id) ?? []), h.segment_id]);
    if (perDoc.size < 2) continue;
    const ids = [...perDoc.values()].flat().slice(0, LIMITS.passages);
    const rowsById = await passagesOf(ids);
    const passages = ids.map((id) => rowsById.get(id)).filter((p): p is CandidatePassage => !!p);
    const documents = [...new Set(passages.map((p) => p.document_id))];
    if (documents.length < 2) continue;
    const pages = (await nearPages(ids, documents)).map(({ evidence_documents: _, ...p }) => p);
    out.push({
      key: candidateKey(documents, r.q_norm),
      raised: [{ start: 'search_gap', searches: r.n, searchers: r.people }],
      documents,
      passages,
      pages,
      query: r.q,
    });
  }
  return out;
}

type Mark = (seed: string, start: StartPoint) => Promise<void>;

async function markSeeded(seed: string, start: StartPoint): Promise<void> {
  await sql`insert into discovery_seeds (seed, start) values (${seed}, ${start}) on conflict (seed, start) do update set seeded_at = now()`;
}

export interface Round {
  candidates: Candidate[];
  /** Seeds looked at, by start point. */
  looked: Partial<Record<StartPoint, number>>;
  /** The seed of the round's chance picks. */
  seed: string;
}

/** How many of a start point's seeds a round takes at this breadth: none at breadth 0, at least one otherwise. */
export const atBreadth = (base: number, breadth: number): number =>
  breadth <= 0 ? 0 : Math.max(1, Math.round(base * breadth));

/**
 * One round of looking: seeds from every start point, the candidate around each, joined by their
 * documents and ordered by urgency. Bounded by LIMITS and the parameters whatever the size of the
 * wiki. `seed` makes the chance picks of an earlier round again.
 */
export async function findCandidates(
  opts: {
    params?: DiscoveryParams;
    near?: Nearness;
    starts?: StartPoint[];
    seed?: string;
    record?: boolean;
    within?: Scope;
  } = {},
): Promise<Round> {
  const near = opts.near ?? indexNearness;
  // A look that records nothing (cli discover --dry) leaves the next round's seeds where they were.
  const record = opts.record !== false;
  const mark: Mark = record ? markSeeded : async () => {};
  const params = opts.params ?? DEFAULT_PARAMS;
  const seed = opts.seed ?? sha256(`${Date.now()}:${Math.random()}`).slice(0, 16);
  const n = (base: number) => atBreadth(base, params.breadth);
  const wanted = new Set<StartPoint>(opts.starts ?? START_ORDER);
  const scope = await exploreScope(opts.within);
  const looked: Partial<Record<StartPoint, number>> = {};
  if (scope && scope.size === 0) return { candidates: [], looked, seed };
  const found: Candidate[] = [];
  const around = async (from: { documentId?: string; topicId?: string }, raised: Raised) => {
    looked[raised.start] = (looked[raised.start] ?? 0) + 1;
    try {
      const c = await aroundSeed(from, raised, scope, near, params.closeness);
      if (c) found.push(c);
    } catch (e) {
      log.warn('discover: seed failed', { start: raised.start, error: errorMessage(e) });
    }
  };

  if (wanted.has('conflict')) found.push(...(await conflicts(scope, n(LIMITS.conflicts), mark)));
  if (wanted.has('search_gap')) found.push(...(await searchGaps(scope, n(LIMITS.searchGaps), near, mark)));
  if (wanted.has('thin_page')) {
    for (const [rank, t] of (await thinPages(n(LIMITS.thinPages))).entries()) {
      await around({ topicId: t }, { start: 'thin_page', topic_id: t, rank });
      await mark(`topic:${t}`, 'thin_page');
    }
  }
  if (wanted.has('new_material')) {
    const { seeds, walk } = await newMaterial(scope, n(LIMITS.newMaterial));
    for (const [rank, d] of seeds.entries()) {
      await around({ documentId: d }, { start: 'new_material', document_id: d, rank });
      await mark(`doc:${d}`, 'new_material');
    }
    if (walk && record) await writeState(NEW_STATE, walk);
  }
  if (wanted.has('under_used')) {
    for (const [rank, d] of (await underUsed(scope, n(LIMITS.underUsed))).entries()) {
      await around({ documentId: d }, { start: 'under_used', document_id: d, rank });
      await mark(`doc:${d}`, 'under_used');
    }
  }
  if (wanted.has('isolated')) {
    const iso = await isolated(scope, n(LIMITS.isolated));
    for (const [rank, d] of iso.documents.entries()) {
      await around({ documentId: d }, { start: 'isolated', document_id: d, rank });
      await mark(`doc:${d}`, 'isolated');
    }
    for (const [rank, t] of iso.topics.entries()) {
      await around({ topicId: t }, { start: 'isolated', topic_id: t, rank });
      await mark(`topic:${t}`, 'isolated');
    }
  }
  if (wanted.has('sample')) {
    for (const [rank, d] of (await sample(scope, params.unfamiliar, seed)).entries()) {
      await around({ documentId: d }, { start: 'sample', document_id: d, rank });
      await mark(`doc:${d}`, 'sample');
    }
  }
  const candidates = mergeCandidates(found)
    .filter((c) => c.documents.length >= 2 && !coveredAlready(c))
    .sort((a, b) => urgency(a) - urgency(b) || b.documents.length - a.documents.length || (a.key < b.key ? -1 : 1));
  return { candidates, looked, seed };
}
