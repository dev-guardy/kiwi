/**
 * One source, one result.
 *
 * A source is written up as an overview and a page for each of its subjects, and its own text can be
 * found as well. A query on what that source is about matches many of them, and a list in order of
 * relevance alone becomes a column of one report's sections with everything else below the fold: a
 * search for a company's results returned ten sections of three brokers' reports before the one page
 * that set those reports side by side.
 *
 * On a results page each source therefore takes one place, that of its best result, and its other
 * results stand under it as links, in the order they were ranked. Pages across sources (a concept, a
 * page the editors wrote from several sources) belong to no one source and are never folded. Nor is a
 * result the query names outright. Nothing is dropped: every folded result is reachable from its
 * source's place, and the pages tab narrowed to that source lists them in full.
 *
 * Only what a person reads is folded. An assistant's search (`deep`) and the measurements take the
 * ranked list as it is.
 */
import type { SearchHit } from './results.ts';

/** Links kept under a source's place. Further results of the source are counted, not listed. */
export const MORE_KEPT = 4;

/** Another result of the same source, under that source's place. */
export interface MoreOfSource {
  type: SearchHit['type'];
  id: string;
  /** The full title, for the page's address. */
  title: string;
  /** Its own name: a section's, without the source's. */
  name: string;
  kind: string;
}

/** The source a result is of: the document a page was written from, or the document itself. None for a page across sources. */
const sourceOf = (h: SearchHit): string | null => (h.type === 'document' ? h.id : (h.document_id ?? null));

/** The ranked list with each source's later results folded under its first. Pure; the order of what stays is kept. */
export function foldBySource(hits: SearchHit[], kept = MORE_KEPT): SearchHit[] {
  const place = new Map<string, SearchHit>();
  const out: SearchHit[] = [];
  for (const h of hits) {
    const source = sourceOf(h);
    const first = source ? place.get(source) : undefined;
    if (!source || !first || h.exact) {
      // A result named outright keeps a place of its own, and leads its source when it is the first of it.
      const own = { ...h };
      if (source && !first) place.set(source, own);
      out.push(own);
      continue;
    }
    first.more_total = (first.more_total ?? 0) + 1;
    if ((first.more?.length ?? 0) < kept)
      first.more = [
        ...(first.more ?? []),
        { type: h.type, id: h.id, title: h.title, name: h.short_title, kind: h.kind },
      ];
  }
  return out;
}
