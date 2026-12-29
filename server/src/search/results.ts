/**
 * What a search is asked and what it returns: the request, the pages and passages found with their facts, the
 * figures and the top page, and what the search engine itself sends back.
 */
import type { Viewer } from '../auth/acl.ts';
import type { Locale } from '../i18n/index.ts';
import type { ResultFacts } from './facts.ts';
import type { MoreOfSource, OriginalOfSource } from './grouping.ts';
import type { PartOf } from './indexer.ts';
import type { PartGiven } from './parts.ts';
import type { PlaceFound } from './place-found.ts';
import type { NamedSource } from './plan.ts';
import type { Situation } from './situation.ts';

/**
 * What a search looks among: everything the wiki and the files hold (and, set apart beside it, what the blog and the
 * community say: search/query.ts, `social`); the wiki (pages on one source, their sections and amendments, concepts,
 * pages across sources); the blog's posts; the community's threads; the original files; their pictures. What the blog
 * and the community wrote is never in what an assistant is given (api/agent.ts searches 'all').
 */
export type Vertical = 'all' | 'wiki' | 'blog' | 'community' | 'source' | 'figures';
export const VERTICALS: readonly Vertical[] = ['all', 'wiki', 'blog', 'community', 'source', 'figures'];
/** Verticals of earlier versions, as an address may still carry them. */
export const FORMER_VERTICALS: Readonly<Record<string, Vertical>> = { changes: 'wiki', research: 'wiki' };

/**
 * What a search can be narrowed to, as the address of a search carries it. A page counts when
 * any document it was written from qualifies; a passage of a document, when its document does.
 */
export interface SearchFilters {
  /** Collections, by id: a result counts when it is in any of them. In an address, `collection=a,b`. */
  collections?: string[];
  /** A type of document ("regulation", "report", ...). */
  type?: string;
  /** Who issued the sources, exactly as a source names it ("가람시", "서린투자리서치"). */
  issuer?: string;
  /** As of when the content is (as-of.ts), from and to, both included: YYYY, YYYY-MM or YYYY-MM-DD. */
  from?: string;
  to?: string;
}

/** A date as the filters take it: a year, a month or a day. */
export const FILTER_DATE = /^\d{4}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?$/;

export interface SearchRequest {
  q: string;
  viewer: Viewer;
  vertical?: Vertical;
  filters?: SearchFilters;
  page?: number;
  size?: number;
  via?: 'web' | 'agent';
  /** false: leave no line in the search log. For measurements (the evaluation run), which must not look like demand. */
  record?: boolean;
  /** false: keyword retrieval only, as an installation without an embedding model would run. For measurements. */
  vectors?: boolean;
  /** The language of the labels on a result ("Concept", "Source text"). The deployment's default when left out. */
  locale?: Locale;
  /**
   * Read further into the first results: ask for more passages of each and have the cross-encoder
   * judge them one by one, so that each result's passages come best first (see `deepen`). What an
   * assistant answers from; a results page shows three passages and does without the extra round.
   */
  deep?: boolean;
  /** Passages given with each result (default 3). */
  passages?: number;
  /** One place per source, its other results as links under it (search/grouping.ts). For a results page a person reads. */
  group?: boolean;
  /**
   * The source the question says its answer is to come from, as whoever read the question said (search/plan.ts):
   * the passages of that source are searched for on their own as well, beside the open search (`namedFilters`).
   */
  named?: NamedSource;
  /**
   * The question a person asked, where an assistant made the query of it in words of its own: it is searched as well,
   * and the cross-encoder judges what is found by it. An assistant's query drops what the question asks about its
   * subject ("기조실장" for "기조실장 누구야", who holds the post) or puts in what it does not (its duties and powers).
   */
  question?: string;
}

export interface PassageHit {
  anchor: string;
  heading: string;
  /** HTML-escaped text with <mark> around matches. */
  snippet: string;
  segment_id?: string;
  /** For a passage of a file with pages: the page it starts on, and the number printed on it where the file gives one. */
  page?: number;
  page_label?: string;
  /** Set when the passage is a picture; it can be shown from /api/media/<segment_id>. */
  figure?: boolean;
  /** Plain text of the passage; used for answers and by agents. */
  text: string;
  /** Where in `text` the query matched, as a character offset: absent when the passage was found by meaning alone. */
  match_at?: number;
  /** What the cross-encoder made of this passage against the query, 0 to 1, where it was asked. */
  relevance?: number;
  /**
   * Where the cross-encoder was not asked: how the passage itself stood in the lists the searches brought, fused as
   * results are (more is better). Passages of several results are put in one order by it (api/agent.ts).
   */
  stands?: number;
  /**
   * Found by the search narrowed to the source the question names (`SearchRequest.named`). A source's passages are all
   * of it; a page across sources holds that source's passages only in the sections that cite it.
   */
  named?: true;
  /** The passage is the place the query asks for by its number, or by its heading (search/clause.ts). */
  asked?: true;
  /** The words by which it defines the term whose meaning the query asks for (segment/defined.ts). */
  defines?: string;
  /** Who issued what the passage is from, and as of when ("Ninefold Research, 2026-05-11"), where the sources say. */
  source?: string;
  /** For a long passage: which of its parts `text` is, and how many it has (search/parts.ts). The part is the one that answered the query best; `also`, the part given with it where another answered about as well. */
  part?: PartGiven;
  /** For a section of a page: the passages of sources that `text` rests on (of this part alone, where it is a part), by id. */
  cites?: string[];
  /** For a section of a page that cites: its text with each citation where it stands, as an assistant is given it. */
  marked?: string;
  /**
   * For a passage of a source: the names of the wiki's sections written from it. What it is about, where its own
   * words do not say: a statement of accounts deep in a report on a dozen companies names none of them.
   */
  about?: string[];
}

export interface SearchHit extends Partial<ResultFacts> {
  type: 'article' | 'document';
  id: string;
  kind: string;
  /** For a page across sources: its kind (compile/editorial.ts, PAGE_KINDS), or 'research' for a research report. */
  page_kind?: string;
  /** For an original file: its format ('pdf', 'hwp'…). */
  format?: string;
  title: string;
  /** Title without the document prefix, for display under a breadcrumb. */
  short_title: string;
  breadcrumb: string[];
  snippet: string;
  passages: PassageHit[];
  /** Sections under a source's overview page: the full title (for its address) and the section's own name. */
  children?: Array<{ id: string; title: string; name: string }>;
  updated_at: string | null;
  status?: string;
  score: number;
  exact?: boolean;
  /** For a section of a source or its amendments: the source's title (its own `short_title` is the section's name). */
  part_of?: string;
  /** A post's blogger and when it was written. */
  post?: { author: { id: string; name: string } | null; created_at: string };
  /** For a page written from one source (its overview, a section of it, its amendments): that source. A page across sources has none. */
  document_id?: string;
  /** The query, when it is another name of this page (a former title, an abbreviation, a name in another language) rather than its title. */
  named_as?: string;
  /** The reranker's own judgement, 0 to 1, when one is configured: for tuning RERANK_MIN_SCORE. */
  relevance?: number;
  /** The result is of the source the question names (`SearchRequest.named`): the search narrowed to that source found it. */
  named?: true;
  /** For a page written from one source, on a results page: what the source's own text says of the query (search/grouping.ts). */
  original?: OriginalOfSource;
  /** Other results of the same source, folded under this one on a results page (search/grouping.ts), best first. */
  more?: MoreOfSource[];
  /** How many results of the source were folded under this one: `more` lists the first of them. */
  more_total?: number;
  /**
   * The reranker judged it to answer the query hardly at all, beside a result it judged to answer it (markWeak): a
   * results page folds it away.
   */
  weak?: true;
  /** Not everybody may read it (auth/acl.ts, isRestricted). */
  restricted?: true;
}

/** The reranker's judgement a result must reach for those beside it to be weighed against it: one that answers. */
export const STRONG = 0.5;
/** A result judged to answer this share as well as the best or less, beside one that answers, is weak. */
export const WEAK_SHARE = 0.1;

/**
 * Results the reranker judged to answer the query hardly at all, marked weak where another answers it: a query that
 * shares one word with an index at the back of a book ("차량") finds that index, and it is no answer beside the rule
 * that is. Where nothing answers well, nothing is weak: what there is, is what there is. A page asked for by name, or
 * of the source the question names, is never weak. Pure.
 */
export function markWeak<H extends { relevance?: number; exact?: boolean; named?: true; weak?: true }>(hits: H[]): H[] {
  const best = Math.max(0, ...hits.map((h) => h.relevance ?? 0));
  if (best < STRONG) return hits;
  return hits.map((h) =>
    h.relevance !== undefined && !h.exact && !h.named && h.relevance < best * WEAK_SHARE ? { ...h, weak: true } : h,
  );
}

/** A picture from a document (a chart, a diagram, a form, a photo) found by what was read in it. */
export interface FigureHit {
  segment_id: string;
  document_id: string;
  document_title: string;
  /** Where in the document it sits. */
  label: string;
  /** HTML-escaped text with <mark> around matches: the caption or what the picture was read to show. */
  snippet: string;
  width: number;
  height: number;
}

/**
 * The page a query names outright, by its title or by another name it goes by. Someone who
 * types a name wants that page, so the first page of results opens with what it is: its
 * opening lines, its sections, how many documents it was written from.
 */
export interface TopPage {
  id: string;
  title: string;
  /** Its own name: for a section of a source, the section's (never cut out of `title`). */
  short_title: string;
  kind: string;
  /** The page's opening summary as plain text. */
  lead: string;
  /** Its top-level headings, in order. */
  sections: string[];
  /** How many documents it was written from. */
  sources: number;
  updated_at: string;
  /** As of when its content is. */
  as_of?: string | null;
}

export interface SearchResponse {
  q: string;
  vertical: Vertical;
  search_id: string | null;
  total: number;
  took_ms: number;
  hits: SearchHit[];
  /** Set on the first page of results when the query is exactly a page's title or one of its names. */
  top?: TopPage;
  /** The places the query asks for by number ("도서관법 28조"), with what they say (search/place-found.ts): on a first page. */
  places?: PlaceFound[];
  /** The passages of sources that say the query word for word, best first (search/quoted.ts): a sentence of a source, pasted. */
  quoted?: string[];
  /** Pictures that match: a short row above the results, or everything in the figures vertical. */
  figures?: FigureHit[];
  did_you_mean?: string;
  /**
   * Set when the query found nothing and the results are for what was plainly meant:
   * Korean typed on the English layout, initial consonants only, or a keystroke or two off a name.
   */
  searched_for?: string;
  /** On a first page with no page among the results: why, as far as it can be checked (situation.ts). */
  situation?: Situation;
  /**
   * Which stages contributed, for the debug view and for tuning. `degraded` names what the search went without
   * because a server did not answer in time: 'meaning' (no vector for the query: it went by words alone), 'index' (a
   * part of the search index did not answer, or it is being filled again: where no part answers, the search is refused,
   * not answered with nothing) and
   * 'order' (the cross-encoder was asked for its order, of the results or of the passages read further into, and
   * did not give it). Such a list is not kept for the next asker (resultCache). An assistant's search may also have
   * gone without the 'reading' of its question (search/plan.ts): it was then searched as it stood; and without the
   * 'lists' of the sources and of what they record (tables/catalogue.ts), which were not read or counted in time.
   */
  stages: { pages: number; passages: number; vectors: number; reranked: boolean; degraded?: Degraded[] };
  /** Milliseconds each stage took; none for an answer that was kept. The route sends them as `Server-Timing`, not in the body. */
  timings?: Record<string, number>;
}

/** What a search went without when a server was late. */
export type Degraded = 'meaning' | 'index' | 'order' | 'reading' | 'lists';

export interface OsHit<T> {
  _id: string;
  _score: number;
  _source: T;
  highlight?: Record<string, string[]>;
  matched_queries?: string[];
}
export interface OsSearch<T> {
  hits?: { hits: Array<OsHit<T>> };
  aggregations?: Record<string, { buckets?: Record<string, { doc_count: number }> }>;
  error?: unknown;
}
export interface PassageSrc {
  type: 'section' | 'segment';
  parent: string;
  article_id?: string;
  document_id?: string;
  segment_id?: string;
  anchor: string;
  heading: string;
  text: string;
  kind: string;
  title?: string;
  issuers?: string[];
  as_of?: string;
  /** For a passage of a source: the names of the wiki's sections written from it. */
  about?: string[];
  /** For an entry that is one part of a long passage: the entry the passage would be whole, and which part of how many. */
  part?: PartOf;
  /** For a section of a page: the passages it cites. */
  cites?: string[];
  /** For a section of a page that cites: its text with each citation where it stands (search/indexer.ts, SectionPart). */
  marked?: string;
}

/**
 * A passage among a result's: where the retrievers ranked it, and the passage it is (a part of), by which the parts of
 * one passage are told from other passages. `words`: for a part of a long passage whose parts were all read (`deepen`),
 * how well the query's words match this part beside the other parts of the same passage. `fused`: what it earned in each
 * list it was found in, added up.
 */
export type Ranked = PassageHit & { rank: number; of: string; words?: number; fused?: number };

export interface Suggestion {
  text: string;
  article_id: string;
  kind: string;
  article_kind: string;
  /** The document a section belongs to. */
  context?: string;
}
