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
 * What the source's own text says of the query is not folded into a link with the rest: its passage that holds most
 * of the query's words stands under the place (`original`). A page is a write-up, and a row of an appendix, a figure
 * or a name asked for may stand in the original alone: folded to a bare link, it was found and never shown.
 *
 * Only what a person reads is folded. An assistant's search (`deep`) and the measurements take the
 * ranked list as it is.
 */
import { normName } from '../util/text.ts';
import { PARTICLE } from './places.ts';
import { escapeHtml } from './ranking.ts';
import type { PassageHit, SearchHit } from './results.ts';
import { STRONG } from './results.ts';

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

/** What a source's own text says of the query, under that source's place. */
export interface OriginalOfSource {
  /** The source, and its file's format. */
  id: string;
  format?: string;
  /** At most ORIGINAL_KEPT, the one that holds most of the query's words first. */
  passages: Array<Pick<PassageHit, 'segment_id' | 'heading' | 'snippet' | 'page' | 'page_label'>>;
}

/** Passages of the original shown under a place. */
export const ORIGINAL_KEPT = 2;
/** A passage the reranker found to answer less than this is shown only when it holds every word of the query. */
const ORIGINAL_RELEVANT = 0.2;

/** The words of a query, each as it may stand in a text: with the particle at its end and without. */
const formsOf = (q: string): string[][] =>
  q.split(/\s+/).flatMap((w) => {
    const forms = [normName(w), normName(w.replace(PARTICLE, ''))].filter((f) => f.length >= 2);
    return forms.length ? [forms] : [];
  });

/** A query's words as a pattern for each way they are written, the longest first; a space may stand between any two letters. */
const patternOf = (q: string): RegExp | undefined => {
  const forms = formsOf(q)
    .flat()
    .sort((a, b) => b.length - a.length)
    .map((f) => [...f].map((ch) => ch.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')).join('\\s*'));
  return forms.length ? new RegExp(forms.join('|'), 'gi') : undefined;
};

/**
 * A snippet whose marks fall on whole words of the query. The engine marks the pieces it cut a word into, and leaves
 * out those that are also particles ("수의계약" was marked as 수 and 계약). A word that stands in the snippet as it was
 * asked for, some of it marked, is marked whole; marks that touch become one. Pure; HTML in, HTML out.
 */
export function markWhole(html: string, q: string): string {
  const pattern = html.includes('<mark>') ? patternOf(q) : undefined;
  if (!pattern) return html;
  const marks: Array<[number, number]> = [];
  let text = '';
  for (const part of html.split(/(<\/?mark>)/)) {
    if (part === '<mark>') marks.push([text.length, text.length]);
    else if (part === '</mark>') marks[marks.length - 1]![1] = text.length;
    else text += part;
  }
  for (const m of text.matchAll(pattern)) {
    const [from, to] = [m.index, m.index + m[0].length];
    if (marks.some(([a, b]) => a < to && b > from)) marks.push([from, to]);
  }
  const joined: Array<[number, number]> = [];
  for (const [from, to] of marks.sort((a, b) => a[0] - b[0])) {
    const last = joined[joined.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else joined.push([from, to]);
  }
  let out = '';
  let at = 0;
  for (const [from, to] of joined) {
    out += `${text.slice(at, from)}<mark>${text.slice(from, to)}</mark>`;
    at = to;
  }
  return out + text.slice(at);
}

/** How much of a query a text holds: the share of its words that stand in it. */
export function heldShare(q: string, text: string): number {
  const words = formsOf(q);
  if (!words.length) return 0;
  const body = normName(text);
  return words.filter((forms) => forms.some((f) => body.includes(f))).length / words.length;
}

/** How much of a query a line holds, a word by its letters: the post asked about tells one row from another, "name" heads them all. */
function heldLetters(q: string, line: string): number {
  const body = normName(line);
  const words = formsOf(q);
  const all = words.reduce((n, [whole]) => n + whole!.length, 0);
  return words.reduce((n, forms) => n + (forms.some((f) => body.includes(f)) ? forms[0]!.length : 0), 0) / (all || 1);
}

/** A row is shown up to about this many characters; a cell without a word of the query gives way first. */
const ROW_CHARS = 220;
const CELL_CHARS = 60;

/**
 * The row of a passage's table that holds most of the query, its cells side by side and the query's words marked, as a
 * snippet marks them; none where a line of prose holds more of it. The search engine cuts a fragment out of a table
 * where it finds the most words, which is seldom at the row that was asked for.
 */
export function rowSaid(text: string, q: string): string | undefined {
  const lines = text.split('\n');
  const isRow = (l: string) => l.startsWith('|') && !/^\|[\s:|-]+$/.test(l);
  const most = (list: string[]) =>
    list.reduce<{ line: string; share: number }>(
      (best, line) => {
        const share = heldLetters(q, line);
        return share > best.share ? { line, share } : best;
      },
      { line: '', share: 0 },
    );
  const row = most(lines.filter(isRow));
  if (!row.share || most(lines.filter((l) => !isRow(l))).share > row.share) return undefined;
  const cells = row.line
    .split('|')
    .map((c) => c.trim())
    // A cell that spans several columns is written once for each.
    .filter((c, i, all) => c && c !== all[i - 1]);
  const marks = patternOf(q);
  const marked = (cell: string) =>
    marks ? escapeHtml(cell).replace(marks, (m) => `<mark>${m}</mark>`) : escapeHtml(cell);
  const long = cells.join(' · ').length > ROW_CHARS;
  return cells
    .map((c) => {
      const shown = marked(c);
      return long && c.length > CELL_CHARS && !shown.includes('<mark>')
        ? `${escapeHtml(c.slice(0, CELL_CHARS).trim())}…`
        : shown;
    })
    .join(' · ');
}

/** Relevances nearer to each other than this are taken for the same. */
const BAND = 0.05;
const bandOf = (relevance = 0): number => Math.round(relevance / BAND);

/**
 * The passages of an original worth showing beside a page written from it, best first; none when none of them answers.
 *
 * Words typed for a search are best held by the passage they were typed for. A question also has words that only ask
 * ("what records are kept for thirty years"), and the passage that shares the most of them is not the one that
 * answers: there what the reranker made of each goes before how many it holds, which tells apart those it finds as good.
 */
export function originalOf(h: SearchHit, q: string, asking = false): OriginalOfSource | undefined {
  const held = h.passages
    .filter((p) => p.segment_id && !p.figure)
    .map((p) => ({ p, share: heldShare(q, `${p.heading} ${p.text}`) }))
    .filter(({ p, share }) => share === 1 || (p.relevance ?? 0) >= ORIGINAL_RELEVANT)
    .sort((a, b) => {
      const said = (b.p.relevance ?? 0) - (a.p.relevance ?? 0);
      const better = asking ? bandOf(b.p.relevance) - bandOf(a.p.relevance) : 0;
      return better || b.share - a.share || said;
    });
  const best = held[0];
  if (!best) return undefined;
  // A second one, only where it says as much of what was asked.
  const shown = held.filter((x, i) => i === 0 || ((asking || x.share >= best.share) && (x.p.relevance ?? 0) >= STRONG));
  return {
    id: h.id,
    ...(h.format ? { format: h.format } : {}),
    passages: shown.slice(0, ORIGINAL_KEPT).map(({ p }) => ({
      segment_id: p.segment_id,
      heading: p.heading,
      snippet: rowSaid(p.text, q) ?? p.snippet,
      ...(p.page ? { page: p.page } : {}),
      ...(p.page_label ? { page_label: p.page_label } : {}),
    })),
  };
}

/** The source a result is of: the document a page was written from, or the document itself. None for a page across sources. */
const sourceOf = (h: SearchHit): string | null => (h.type === 'document' ? h.id : (h.document_id ?? null));

/** The ranked list with each source's later results folded under its first. Pure; the order of what stays is kept. */
export function foldBySource(hits: SearchHit[], q = '', asking = false, kept = MORE_KEPT): SearchHit[] {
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
    const original = h.type === 'document' ? originalOf(h, q, asking) : undefined;
    if (original) {
      first.original = original;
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
