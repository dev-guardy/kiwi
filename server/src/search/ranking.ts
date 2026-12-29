/**
 * Ranking what the retrievers found: a candidate and its passages as the search engine returned them, passages put
 * best first, the lift a page gets from how often people read and choose it, and the figures found.
 */

import { canSee, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';
import { figureDescription, figureSnippet } from '../segment/segmenter.ts';
import { matchAt } from './excerpt.ts';
import { sourceLine, withoutTableSyntax } from './indexer.ts';
import { alsoGiven, twoParts } from './parts.ts';
import type { FigureHit, OsHit, PassageHit, PassageSrc, Ranked } from './results.ts';

/** Tokens of one word are highlighted separately by the engine; show them as one mark. */
/** A fragment is cut where the engine pleases: it does not open with the tail of the sentence before ("." "-" "|"). */
export const joinMarks = (s: string | undefined) =>
  s === undefined
    ? undefined
    : withoutTableSyntax(s.replace(/<\/mark>(\s?)<mark>/g, '$1')).replace(/^[\s.,;:·|)\]}>–—-]+(?=\S)/, '');
/** The opening of a text where the engine marked nothing: plain, without table syntax, escaped. */
export const openingOf = (s: string, chars: number) => escapeHtml(withoutTableSyntax(s).slice(0, chars));
/**
 * Whether a fragment reads as words. A row of a table or the labels of a chart's axes ("(조원) 150 50 40 100 30
 * 1Q24 4Q24") matches a query on a company's results as well as a sentence does, and says nothing shown on its own:
 * a fragment most of whose tokens are figures, periods and bracketed units is not shown where a sentence can be.
 * Pure; takes a fragment with or without the engine's marks.
 */
export function reads(fragment: string): boolean {
  const tokens = fragment
    .replace(/<\/?mark>/g, '')
    .replace(/&[a-z]+;/g, ' ')
    .split(/[\s·|,;]+/)
    .filter(Boolean);
  if (tokens.length < 6) return true;
  const figures = tokens.filter((t) => /\d/.test(t) || /^[(（[][^)）\]]{0,8}[)）\]]:?$/.test(t)).length;
  return figures / tokens.length < FIGURES_SHARE;
}
/** The share of figure-like tokens from which a fragment is a row of figures, not a sentence with figures in it. */
const FIGURES_SHARE = 0.6;

export const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface Candidate {
  key: string;
  type: 'article' | 'document';
  id: string;
  rrf: number;
  score: number;
  /** By index entry: the parts of a long passage are entries of their own until the result is put together (`passagesGiven`). */
  passages: Map<string, Ranked>;
  pageSnippet?: string;
  /** The page's own summary where the query's words are in it. */
  leadSnippet?: string;
  exact: boolean;
  /**
   * What being asked for by name is worth, added on top of any ranking: 1 for a name or alias,
   * more when the query is the page's own title, a little when a whole page's title contains it.
   */
  boost: number;
  /** What the page itself earned in the lists of pages, for its lead (`PassageHit.stands`). */
  paged: number;
  /** Reached by a passage close enough in meaning, or by a match on every word of the query. */
  grounded: boolean;
  /** Reached by words, not by meaning alone: what a quoted phrase asks for. */
  worded: boolean;
  /** Shares some of the query's words and is not close to it in meaning: a result only where the cross-encoder says so. */
  unsure?: true;
  /** What the cross-encoder made of it, 0 to 1, when it was asked. */
  relevance?: number;
  /** What it made of the page's lead alone: the page's own summary, judged like a passage. */
  lead?: number;
  /** Found by the search narrowed to the source the question names. */
  named?: true;
}

export const relevanceOf = (c: Candidate) => (c.relevance === undefined ? undefined : Number(c.relevance.toFixed(4)));

/** The hit matched every word of the query (or a title outright), not just most of them. */
export const matchedFully = (h: OsHit<unknown>) => (h.matched_queries ?? []).some((n) => n.startsWith('full.'));

export function passageOf(h: OsHit<PassageSrc>, rank: number): Ranked {
  const s = h._source;
  const cut = joinMarks(h.highlight?.text?.[0]) ?? openingOf(s.text, 200);
  const snippet = s.kind === 'figure' ? figureSnippet(cut) : cut;
  const at = matchAt(s.text, h.highlight?.text?.[0]);
  const source = sourceLine(s.issuers ?? [], s.as_of);
  return {
    anchor: s.anchor,
    heading: s.heading,
    snippet,
    segment_id: s.segment_id,
    ...(s.type === 'segment' && s.kind === 'figure' ? { figure: true } : {}),
    text: s.text,
    ...(at === undefined ? {} : { match_at: at }),
    ...(source ? { source } : {}),
    ...(s.part ? { part: { k: s.part.k, n: s.part.n } } : {}),
    ...(s.cites?.length ? { cites: s.cites } : {}),
    ...(s.marked ? { marked: s.marked } : {}),
    ...(s.about?.length ? { about: s.about } : {}),
    rank,
    of: s.part?.of ?? h._id,
  };
}

/**
 * A result's passages as they are given: best first, a long passage once, by the part of it that stands
 * first, and with it another part the cross-encoder found about as good, where there is one (search/parts.ts,
 * alsoGiven). Until here its parts were entries of their own, so that the cross-encoder could read each.
 *
 * Which parts are on the point is the cross-encoder's to say; which of those it cannot tell apart to give is not.
 * Three parts of one statement of accounts all read 0.9997 to it, and the row asked for stands in one of them:
 * among the parts it found about as good as the best, those the query's words match best are given (`words`,
 * measured across the parts of that passage in `deepen`).
 */
export function passagesGiven(list: Ranked[], most: number): PassageHit[] {
  const seen = new Set<string>();
  const out: PassageHit[] = [];
  // The passage asked for by its number or heading stands first, whatever the words made of it.
  const inOrder = [...list].sort(
    (a, b) => Number(b.asked ?? false) - Number(a.asked ?? false) || (a.asked ? a.rank - b.rank : bestFirst(a, b)),
  );
  for (const first of inOrder) {
    if (seen.has(first.of)) continue;
    seen.add(first.of);
    // The parts of this passage found about as good as its best, those the query's words match best first.
    const alike = first.part
      ? inOrder
          .filter((o) => o.of === first.of && o.part && (o === first || alsoGiven(first.relevance, o.relevance)))
          .sort((a, b) => (b.words ?? 0) - (a.words ?? 0))
      : [first];
    const [best, next] = alike as [Ranked, Ranked | undefined];
    const { rank: _rank, of: _of, words: _words, fused: _fused, ...p } = best;
    // A long passage stands as well as its parts do together: each was found for what it says of the query.
    const earned =
      first.relevance === undefined ? inOrder.reduce((sum, o) => sum + (o.of === first.of ? (o.fused ?? 0) : 0), 0) : 0;
    const judged = {
      ...(first.relevance === undefined ? {} : { relevance: first.relevance }),
      ...(earned > 0 ? { stands: earned } : {}),
    };
    if (best.part && next?.part) {
      const two = twoParts({ k: best.part.k, text: best.text }, { k: next.part.k, text: next.text }, best.part.n);
      const cites = [...new Set([...(best.cites ?? []), ...(next.cites ?? [])])];
      // The two parts with their citations, joined as their texts are, where either part cites.
      const marked =
        best.marked || next.marked
          ? twoParts(
              { k: best.part.k, text: best.marked ?? best.text },
              { k: next.part.k, text: next.marked ?? next.text },
              best.part.n,
            ).text
          : undefined;
      // Where the words matched was a place in one part alone; the passage stands where its best part was judged.
      const { part: _part, match_at: _at, cites: _cites, marked: _marked, ...rest } = p;
      out.push({
        ...rest,
        ...judged,
        ...(best.named || next.named ? { named: true as const } : {}),
        text: two.text,
        ...(two.part ? { part: two.part } : {}),
        ...(cites.length ? { cites } : {}),
        ...(marked ? { marked } : {}),
      });
    } else out.push({ ...p, ...judged });
    if (out.length >= most) break;
  }
  return out;
}

export const sat = (x: number, half: number) => x / (x + half);

/**
 * What reading habits may add to a result's fused score, as a factor.
 *
 * Two kinds of evidence, both decayed sums from popularity.ts:
 *   readers  how much the page is read lately, whatever people searched for. Worth little:
 *            a much-read page is not the answer to every query that happens to match it.
 *   clicks   how often people who typed this very query opened this result, corrected for
 *            the position it was shown at. Worth more: it is about this query.
 * Both saturate, so the factor is bounded: at most +10% and +30%. In the fused list that
 * moves a result past neighbours that are about as relevant, never past one that is clearly
 * better; a name that equals the query is added on top of all this and stays first, and
 * with a cross-encoder the fused score is only a third of the final one.
 */
const READERS_LIFT = 0.1;
/** Decayed readers at which half of the lift is reached: a page some twenty people read this fortnight. */
export const READERS_HALF = 20;
const CLICKS_LIFT = 0.3;
/** Three people choosing the same result for the same query is already a pattern. */
const CLICKS_HALF = 3;
export const habitLift = (readers: number, clicks: number): number =>
  (1 + READERS_LIFT * sat(readers, READERS_HALF)) * (1 + CLICKS_LIFT * sat(clicks, CLICKS_HALF));

/**
 * Whether a marked text matched by a word, not by a bare number of a query that has words: "제28조" is no more in a table
 * that says "28년 근속" than in any other picture with a 28 in it. A query of numbers alone is matched by them.
 */
export const markedWord = (marked: string, q: string): boolean =>
  !/\p{L}{2}/u.test(q) || [...marked.matchAll(/<mark>(.*?)<\/mark>/gs)].some((m) => /\p{L}/u.test(m[1]!));

/**
 * The pictures among the passages found. A picture is found by its caption and by what was
 * read in it, so words alone decide; a picture that only resembles the query in meaning is
 * taken when nothing matched by words. Permission is tested again against the database.
 */
export async function figureHits(
  q: string,
  lexical: Array<OsHit<PassageSrc>>,
  semantic: Array<OsHit<PassageSrc>>,
  viewer: Viewer,
  limit: number,
): Promise<FigureHit[]> {
  const isFigure = (h: OsHit<PassageSrc>) =>
    h._source.type === 'segment' && h._source.kind === 'figure' && !!h._source.segment_id;
  // A picture answers a query by what it shows: its description, the letters in it, its caption. One that matches
  // only through the title of its document (every picture of a deck named like the query) comes last, and only
  // when no picture answers by itself.
  const own = (h: OsHit<PassageSrc>) => (h.highlight?.text ?? []).some((t) => markedWord(t, q));
  // One that matched by a bare number alone is no answer, and its likeness in meaning is to the rest of the query.
  const numbered = new Set(
    lexical.filter((h) => isFigure(h) && h.highlight?.text?.length && !own(h)).map((h) => h._source.segment_id),
  );
  const figures = lexical.filter((h) => isFigure(h) && !numbered.has(h._source.segment_id));
  const worded = figures.filter((h) => own(h) && matchedFully(h));
  const partial = figures.filter((h) => own(h) && !worded.includes(h));
  const found =
    worded.length || partial.length
      ? [...worded, ...partial]
      : [
          ...semantic.filter((h) => isFigure(h) && !numbered.has(h._source.segment_id)),
          ...figures.filter((h) => !own(h)),
        ];
  const byId = new Map<string, OsHit<PassageSrc>>();
  for (const h of found) if (!byId.has(h._source.segment_id!)) byId.set(h._source.segment_id!, h);
  if (byId.size === 0) return [];
  const rows = await sql<
    {
      id: string;
      document_id: string;
      title: string;
      label: string;
      audience_id: string;
      level: number;
      width: number;
      height: number;
    }[]
  >`
    select s.id, s.document_id, d.title, coalesce(vs.label, s.label) as label, d.audience_id, d.level, m.width, m.height
    from segments s join media m on m.id = s.media_id join documents d on d.id = s.document_id
    join version_segments vs on vs.version_id = d.current_version_id and vs.segment_id = s.id
    -- A picture found while the index still had it, and since judged to hold nothing (search/indexer.ts).
    where s.id = any(${[...byId.keys()]}) and s.material`;
  const info = new Map(
    rows.filter((r) => canSee(viewer, { required_audiences: [r.audience_id], level: r.level })).map((r) => [r.id, r]),
  );
  const out: FigureHit[] = [];
  for (const [id, h] of byId) {
    const r = info.get(id);
    if (!r) continue;
    // The stored text opens with a marker and may carry the letters read off the picture; show the description.
    // A chart with no caption of its own opens with the letters on its axes: what it was read to show says more.
    const lines = figureDescription(h._source.text).split('\n');
    const plain = lines.filter(reads).join(' ') || lines.join(' ');
    const highlighted = joinMarks(h.highlight?.text?.[0]);
    const whole = highlighted === undefined ? undefined : figureSnippet(highlighted);
    const marked = whole !== undefined && reads(whole) ? whole : undefined;
    out.push({
      segment_id: id,
      document_id: r.document_id,
      document_title: r.title,
      label: r.label,
      snippet: marked ?? openingOf(plain, 160),
      width: r.width,
      height: r.height,
    });
    if (out.length >= limit) break;
  }
  void q;
  return out;
}

/**
 * An order for passages: those the cross-encoder judged, best first; then those it did not, as `otherwise`
 * orders them, which also settles ties.
 */
export const byRelevance =
  <T>(relevance: (x: T) => number | undefined, otherwise: (a: T, b: T) => number) =>
  (a: T, b: T): number => {
    const [x, y] = [relevance(a), relevance(b)];
    if (x !== undefined && y !== undefined) return y - x || otherwise(a, b);
    return x !== undefined ? -1 : y !== undefined ? 1 : otherwise(a, b);
  };

/** A result's passages in the order they are given: best first, then as the retrievers ranked them. */
const bestFirst = byRelevance<Ranked>(
  (p) => p.relevance,
  (x, y) => x.rank - y.rank,
);
