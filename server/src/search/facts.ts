/**
 * What a search result says about itself beyond its words, so that a person can judge it from
 * the list: as of when its content is, which documents it rests on, when it last changed and
 * why, and whether its documents disagree somewhere. Read for the results of one page of a
 * search only, after ranking: none of it decides the order.
 */

import { disagreementKey, loadReviews } from '../api/disagreements.ts';
import { asOfArticles, asOfDocuments } from '../as-of.ts';
import { canSee, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';

export interface ResultFacts {
  /** As of when the content is (as-of.ts): a day, or a month or a year where that is all the documents say. */
  as_of: string | null;
  /** The documents a page rests on that this reader may read: how many, and the names of the first few. */
  sources?: { count: number; titles: string[] };
  /** Places where its documents say different things and nobody has settled it. */
  disagreements?: number;
  /** The page's latest revision: what kind of change it was, when, and what it changed in a line (cut to NOTE_CHARS). */
  revised?: { kind: string; at: string; note: string };
}

/** Names of sources given with a result; the rest are counted. */
const SOURCE_TITLES = 3;
/** A revision's note as a result gives it: enough for "what changed", not the whole account. */
const NOTE_CHARS = 160;

const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

interface Conflict {
  a: { segment_id: string; quote: string };
  b: { segment_id: string; quote: string };
}

/** Facts for the results given, by `<type>:<id>`. Everything is filtered to what this viewer may read. */
export async function resultFacts(
  viewer: Viewer,
  hits: Array<{ type: 'article' | 'document'; id: string }>,
): Promise<Map<string, ResultFacts>> {
  const out = new Map<string, ResultFacts>();
  const articleIds = hits.filter((h) => h.type === 'article').map((h) => h.id);
  const documentIds = hits.filter((h) => h.type === 'document').map((h) => h.id);
  if (documentIds.length)
    for (const [id, as_of] of await asOfDocuments(documentIds)) out.set(`document:${id}`, { as_of });
  if (articleIds.length === 0) return out;

  const [asOf, rows] = await Promise.all([
    asOfArticles(articleIds),
    sql<
      {
        id: string;
        change_kind: string;
        at: Date;
        note: string | null;
        documents: string[];
        conflicts: Conflict[] | null;
      }[]
    >`
      select a.id, r.change_kind, r.created_at as at, r.note, r.evidence_document_ids as documents, r.meta->'conflicts'->'items' as conflicts
      from articles a join revisions r on r.id = a.current_revision_id where a.id = any(${articleIds})`,
  ]);
  const docIds = [...new Set(rows.flatMap((r) => r.documents))];
  const docs = new Map(
    (docIds.length
      ? await sql<
          { id: string; title: string; audience_id: string; level: number }[]
        >`select id, title, audience_id, level from documents where id = any(${docIds})`
      : []
    )
      .filter((d) => canSee(viewer, { required_audiences: [d.audience_id], level: d.level }))
      .map((d) => [d.id, d.title]),
  );

  // Disagreements count when both sides are passages this reader may read and nobody has resolved them.
  const conflicts = rows.flatMap((r) => r.conflicts ?? []);
  const segIds = [...new Set(conflicts.flatMap((c) => [c.a.segment_id, c.b.segment_id]))];
  const readableSegs = new Set(
    segIds.length
      ? (
          await sql<
            { id: string; audience_id: string; level: number }[]
          >`select s.id, d.audience_id, d.level from segments s join documents d on d.id = s.document_id where s.id = any(${segIds})`
        )
          .filter((s) => canSee(viewer, { required_audiences: [s.audience_id], level: s.level }))
          .map((s) => s.id)
      : [],
  );
  const reviews = await loadReviews(conflicts.map((c) => disagreementKey(c)));

  for (const r of rows) {
    const titles = r.documents.map((d) => docs.get(d)).filter((t): t is string => !!t);
    const open = (r.conflicts ?? []).filter(
      (c) =>
        readableSegs.has(c.a.segment_id) &&
        readableSegs.has(c.b.segment_id) &&
        reviews.get(disagreementKey(c))?.status !== 'resolved',
    ).length;
    out.set(`article:${r.id}`, {
      as_of: asOf.get(r.id) ?? null,
      sources: { count: titles.length, titles: titles.slice(0, SOURCE_TITLES) },
      ...(open ? { disagreements: open } : {}),
      revised: { kind: r.change_kind, at: r.at.toISOString(), note: cut(r.note ?? '', NOTE_CHARS) },
    });
  }
  return out;
}
