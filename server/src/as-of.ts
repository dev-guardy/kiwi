/**
 * As of when a page's content is.
 *
 * A page says what its documents say, so it is as current as the newest of them: the latest
 * content date among the documents its current revision was written from. A document's content
 * date is that of ingest/timeline.ts: a date a person set, else the as-of date its profile read
 * (the date its figures describe), else the date of issue or of coming into force of its edition
 * in force. A page written from nothing dated has no such date, and says so with null rather
 * than with the day it was written, which is another thing (`modified`).
 *
 * This is the one place the rule lives. Search results, the Markdown and JSON of a page, the
 * tools for connected AI, the index (for the date filter) and the article page all ask here.
 *
 * A date is a day (YYYY-MM-DD), or only a month or a year (YYYY-MM, YYYY) where that is all a
 * document says; it is shown as such, never with a day made up.
 */
import { sql } from './db.ts';
import { contentDates } from './ingest/timeline.ts';

/** The as-of date of each page, by page id; null for a page whose documents carry no date. */
export async function asOfArticles(articleIds: string[]): Promise<Map<string, string | null>> {
  const ids = [...new Set(articleIds.filter(Boolean))];
  const out = new Map<string, string | null>(ids.map((id) => [id, null]));
  if (ids.length === 0) return out;
  const rows = await sql<{ id: string; documents: string[] }[]>`
    select a.id, r.evidence_document_ids as documents
    from articles a join revisions r on r.id = a.current_revision_id
    where a.id = any(${ids})`;
  const dates = await asOfDocuments(rows.flatMap((r) => r.documents));
  for (const r of rows) {
    // Dates of a day, a month or a year compare as text: "2026" sorts before "2026-03", which is as far as either says.
    const newest = r.documents
      .map((d) => dates.get(d))
      .filter((d): d is string => !!d)
      .sort()
      .pop();
    out.set(r.id, newest ?? null);
  }
  return out;
}

/** The as-of date of one page. */
export async function asOfArticle(articleId: string): Promise<string | null> {
  return (await asOfArticles([articleId])).get(articleId) ?? null;
}

/** The content date of each document as a source (ingest/timeline.ts). */
export async function asOfDocuments(documentIds: string[]): Promise<Map<string, string | null>> {
  const ids = [...new Set(documentIds.filter(Boolean))];
  const out = new Map<string, string | null>(ids.map((id) => [id, null]));
  if (ids.length === 0) return out;
  for (const [id, d] of await contentDates(ids)) out.set(id, d.date);
  return out;
}
