/**
 * What an agent of the blog or the community is shown: pages and passages a lens may read (social/lens.ts), found by
 * what they are about, by what a page cites, by meaning, and by KiWi's own search.
 *
 * The wiki and the sources are what everything here rests on. Posts and threads are never material for another post
 * or answer: an agent answering from another agent's answer would carry its mistakes on, so the search asked here
 * leaves them out (search/query.ts, `via: 'agent'`).
 */
import { agentSearch } from '../api/agent.ts';
import { keptPassages } from '../api/kept.ts';
import { SHOWN, type Viewer } from '../auth/acl.ts';
import { indexNearness, type Nearness } from '../compile/discover.ts';
import { citedIds } from '../compile/markup.ts';
import { passagesAsEvidence } from '../compile/write/evidence.ts';
import type { DocInfo, Ev } from '../compile/write/types.ts';
import { config } from '../config.ts';
import { sql } from '../db.ts';
import { splitSections } from '../search/indexer.ts';
import { vectorsFor } from '../search/vectors.ts';
import { errorMessage, log } from '../util/log.ts';
import { listingLike } from '../util/text.ts';

/** A page as an agent is shown it: the fullest variant of its topic that the lens may read. */
export interface PageRow {
  article_id: string;
  topic_id: string;
  title: string;
  kind: string;
  page_kind: string | null;
  summary: string;
  required_audiences: string[];
  level: number;
  revision_id: string;
  documents: string[];
  views: number;
  inlinks: number;
  updated_at: Date;
}

/** The pages of the wiki (never posts) a lens may read, of these kinds or these topics. */
export async function pagesFor(
  lens: Viewer,
  o: { kinds?: readonly string[]; topics?: readonly string[]; limit?: number } = {},
): Promise<PageRow[]> {
  const kinds = o.kinds ?? ['doc', 'section', 'concept', 'changes', 'synthesis'];
  const rows = await sql<PageRow[]>`
    select distinct on (a.topic_id) a.id as article_id, a.topic_id, a.title, t.kind, t.page_kind, a.summary,
           a.required_audiences, a.level, r.id as revision_id, r.evidence_document_ids as documents, a.views, a.inlinks,
           a.updated_at
    from articles a join topics t on t.id = a.topic_id join revisions r on r.id = a.current_revision_id
    where a.status <> 'retired' and t.status = 'active' and t.kind = any(${kinds as string[]})
      ${o.topics ? sql`and a.topic_id = any(${o.topics as string[]})` : sql``}
      and cardinality(a.required_audiences) > 0 and a.required_audiences <@ ${lens.audiences}::text[] and a.level <= ${lens.clearance}
    order by a.topic_id, cardinality(a.required_audiences) desc, a.level desc, a.id
    ${o.limit ? sql`limit ${o.limit}` : sql``}`;
  return rows;
}

/** The documents a lens may read, among these. */
export async function readableDocuments(lens: Viewer, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await sql<{ id: string }[]>`
    select id from documents where id = any(${ids as string[]}) and current_version_id is not null
      and audience_id = any(${lens.audiences}) and level <= ${lens.clearance}`;
  return rows.map((r) => r.id);
}

/** The passages these revisions cite, the most used first, at most `per` of each. */
export async function citedBy(revisionIds: readonly string[], per: number): Promise<string[]> {
  if (revisionIds.length === 0) return [];
  // Each as it now stands: a passage read again since is cited under its successor (ingest/successors.ts).
  const rows = await sql<{ segment_id: string }[]>`
    select passage_now(segment_id) as segment_id from (
      select c.segment_id, row_number() over (partition by c.revision_id order by c.uses desc, c.segment_id) as n
      from citations c where c.revision_id = any(${revisionIds as string[]})
    ) x where n <= ${per}`;
  return [...new Set(rows.map((r) => r.segment_id))];
}

/** The passages of these documents closest in meaning to a text, at most `per` of each. */
export async function nearestPassages(
  text: string,
  documents: readonly string[],
  per: number,
  near: Nearness = indexNearness,
): Promise<string[]> {
  if (documents.length === 0 || !text.trim()) return [];
  const [vector] = await vectorsFor([text]).catch((e) => {
    log.warn('social: no vector for a text', { error: errorMessage(e) });
    return [undefined];
  });
  if (!vector) return [];
  const out: string[] = [];
  for (const d of documents) {
    const [hits = []] = await near.nearest([vector], { exclude: [], only: [d], k: per }).catch(() => [[]]);
    for (const h of hits) if (h.cosine >= config.embedding.minCosine && h.document_id === d) out.push(h.segment_id);
  }
  return out;
}

/** Pictures of these documents (in their current editions; of those that are shown) whose words share the most with a text. */
export async function figuresFor(text: string, documents: readonly string[], max: number): Promise<string[]> {
  if (documents.length === 0 || max <= 0) return [];
  const rows = await sql<{ id: string; text: string }[]>`
    select s.id, s.label || ' ' || s.text as text
    from segments s join documents d on d.id = s.document_id
    join version_segments vs on vs.version_id = d.current_version_id and vs.segment_id = s.id
    where s.document_id = any(${documents as string[]}) and s.kind = 'figure' and s.media_id is not null and s.material and ${SHOWN}`;
  const words = new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 2),
  );
  const score = (t: string) => {
    const lower = t.toLowerCase();
    let n = 0;
    for (const w of words) if (lower.includes(w)) n++;
    return n;
  };
  return rows
    .map((r) => ({ id: r.id, n: score(r.text) }))
    .filter((x) => x.n >= 2)
    .sort((a, b) => b.n - a.n || a.id.localeCompare(b.id))
    .slice(0, max)
    .map((x) => x.id);
}

/** A section of a page, as a search names it. */
const SECTION = /^article:([^#]+)#(.+)$/;

/**
 * The passages of sources worked from and not shown that these sections of pages cite, by section. The index does not
 * have them (search/indexer.ts), so that no reader is led to such a source; who writes from the page still needs to
 * read what it was written from, as of any other source.
 */
export async function unshownCited(refs: readonly string[]): Promise<Map<string, string[]>> {
  const asked = refs.flatMap((ref) => {
    const m = SECTION.exec(ref);
    return m ? [{ ref, article: m[1]!, anchor: m[2]! }] : [];
  });
  if (asked.length === 0) return new Map();
  const rows = await sql<{ id: string; body: string }[]>`
    select a.id, r.body from articles a join revisions r on r.id = a.current_revision_id
    where a.id = any(${[...new Set(asked.map((x) => x.article))]})`;
  const sections = new Map(rows.map((r) => [r.id, splitSections(r.body)]));
  const cited = asked.map(({ ref, article, anchor }) => ({
    ref,
    ids: (sections.get(article) ?? []).flatMap((s) => (s.anchor === anchor ? citedIds(s.text) : [])),
  }));
  const kept = await keptPassages(cited.flatMap((c) => c.ids));
  return new Map(cited.map((c) => [c.ref, c.ids.filter((id) => kept.has(id))]));
}

/** What KiWi's own search finds for a lens: the passages of sources it gives, and the pages they were found on. */
export async function searchFor(
  lens: Viewer,
  q: string,
  k = 6,
): Promise<{ passages: string[]; pages: Array<{ id: string; title: string }> }> {
  try {
    const found = (await agentSearch(lens, q, k, '', undefined, { record: false, plan: false })) as {
      passages: Array<{ ref: string; citations: Array<{ id: string }> }>;
      results: Array<{ ref: string; title: string; kind: string }>;
    };
    const unshown = await unshownCited(found.passages.map((p) => p.ref));
    const passages = found.passages.flatMap((p) =>
      p.ref.startsWith('segment:')
        ? [p.ref.slice('segment:'.length)]
        : [...p.citations.map((c) => c.id), ...(unshown.get(p.ref) ?? [])],
    );
    const pages = found.results
      .filter((r) => r.ref.startsWith('article:'))
      .map((r) => ({ id: r.ref.slice('article:'.length), title: r.title }));
    return { passages: [...new Set(passages)], pages };
  } catch (e) {
    log.warn('social: search failed', { error: errorMessage(e) });
    return { passages: [], pages: [] };
  }
}

/** Passages as the models read them, numbered in the order given, with the documents they are of. */
export interface Shown {
  ev: Ev[];
  docs: Map<string, DocInfo>;
}

/** The passages by id, in order, those of documents the lens may not read left out, at most `max`. */
export async function shownPassages(lens: Viewer, ids: readonly string[], max: number): Promise<Shown> {
  const unique = [...new Set(ids)].slice(0, max * 2);
  const { ev, docs } = await passagesAsEvidence(unique);
  const readable = new Set(
    [...docs.values()]
      .filter((d) => lens.audiences.includes(d.audience_id) && d.level <= lens.clearance)
      .map((d) => d.id),
  );
  // An index or a table of contents (dot leaders, page numbers, scraps of words) is a way to find text, not text: an agent
  // shown one asks about it, cites it, or quotes it whole, and none of that reads as anything.
  const kept = ev
    .filter((e) => readable.has(e.document_id) && (e.kind === 'figure' || !listingLike(e.text)))
    .slice(0, max);
  const keptDocs = new Map([...docs].filter(([id]) => kept.some((e) => e.document_id === id)));
  return { ev: kept, docs: keptDocs };
}

/** A page's text as an agent reads it: its lead and body, marks and tokens taken out, cut to `chars`. */
export function readable(summary: string, body: string, chars: number): string {
  const text = `${summary}\n\n${body}`
    .replace(/\[@[a-z0-9_]+\]/g, '')
    .replace(/\{\{[^{}]*\}\}/g, '')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text.length > chars ? `${text.slice(0, chars).replace(/\s+\S*$/, '')} …` : text;
}
