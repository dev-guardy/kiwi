/**
 * The query side of search.
 *
 * Three retrievers run in one round trip, each already filtered to what the
 * viewer may read:
 *   pages     BM25 over whole articles (title, names, questions, headings, body)
 *   passages  BM25 over article sections and source segments
 *   vectors   nearest neighbours over the same passages
 * Their rankings are merged by reciprocal rank fusion at the level of the thing a
 * person opens (an article or a source document), then adjusted by priors
 * (authority of the source, links pointing at the article, kind of page, and what
 * people read and open: see `habitLift`), and
 * optionally re-ordered by a cross-encoder with a deadline. A title or alias that
 * equals the query goes first: most intranet searches are for a known thing.
 *
 * Source documents are always searched next to the articles written from them. An
 * article is a reading aid; the segment is the authority, and a query for an exact
 * clause must be able to land on it.
 */

import { canSee, fullestOf, isRestricted, SHOWN, type Viewer } from '../auth/acl.ts';
import { kindWords } from '../compile/kind-words.ts';
import { config } from '../config.ts';
import { sql } from '../db.ts';
import { defaultLocale, type Translate, translator } from '../i18n/index.ts';
import { embeddingsEnabled, rerank, rerankEnabled } from '../llm/client.ts';
import { clicksFor, popularityOf } from '../popularity.ts';
import { amendedNote, amendmentsOf } from '../segment/amended.ts';
import { definitionOf } from '../segment/defined.ts';
import { chosungKey, isChosungOnly, jamoKey, mistypedIn, qwertyToHangul } from '../util/hangul.ts';
import { errorMessage, log } from '../util/log.ts';
import {
  bigrams,
  diceSimilarity,
  listingLike,
  normForHash,
  normName,
  plainSnippet,
  withinEdits,
} from '../util/text.ts';
import { aclFilters, viewerScope } from './acl-filter.ts';
import { askOf } from './asked.ts';
import { Breaker } from './breaker.ts';
import { resultCache } from './cache.ts';
import { type AskedOfSource, askedOfSource, calledSo as headedSo, type NamedPart, placesAsked } from './clause.ts';
import { lexicalFit } from './clauses.ts';
import { editionsAmong, newestFirst } from './editions.ts';
import { excerptAround, matchAt } from './excerpt.ts';
import { resultFacts } from './facts.ts';
import { foldBySource, heldShare, markWhole } from './grouping.ts';
import { heardNames, underOtherNames } from './heard.ts';
import { plainText, topHeadings } from './indexer.ts';
import { termsAsked } from './meaning.ts';
import { otherNamesIn, sayOtherwise } from './names.ts';
import { os, SearchError } from './os.ts';
import { placesFound, quoteFound } from './place-found.ts';
import {
  codeLike,
  namedFilters,
  namesSection,
  narrowingFilters,
  POOL,
  pageMarksQuery,
  pagesQuery,
  passagesQuery,
  phraseFilters,
  phrasesOf,
  vectorQuery,
} from './queries.ts';
import { logSearch } from './query-log.ts';
import { copiedWords, says } from './quoted.ts';
import {
  type Candidate,
  figureHits,
  habitLift,
  joinMarks,
  matchedFully,
  openingOf,
  passageOf,
  passagesGiven,
  reads,
  relevanceOf,
  sat,
} from './ranking.ts';
import { countsQuery, holds, inOtherLetters, rarestOf, wordsOf, writes } from './rare.ts';
import { rebuilding } from './rebuild.ts';
import type {
  Degraded,
  OsHit,
  OsSearch,
  PassageHit,
  PassageSrc,
  Ranked,
  SearchHit,
  SearchRequest,
  SearchResponse,
  TopPage,
  Vertical,
} from './results.ts';
import { markWeak } from './results.ts';
import { INDEX } from './schema.ts';
import { situationOf } from './situation.ts';
import { keyWords } from './understand.ts';
import { isValue, statesAsked } from './values.ts';
import { queryVectors } from './vectors.ts';

/** Reciprocal rank fusion: a result at rank r of a retriever's list adds 1 / (RRF_K + r + 1) to its score. */
const RRF_K = 60;
/** Results looked at for editions of one rule (search/editions.ts). */
const EDITIONS_OF = 50;

// ───────────────────────── search ─────────────────────────

/** How long a search waits for its query's vector before going on by words alone. */
const QUERY_VECTOR_MS = 1500;
/** How long an assistant's search does: it has read the question with a model before this, and writes with one after. */
const QUERY_VECTOR_PATIENT_MS = 6000;
/**
 * The two model servers a search asks, each left alone for a while when it does not answer (search/breaker.ts). A person's
 * searches and an assistant's keep count apart: they wait for different lengths of time, and a server too slow for the
 * one is in time for the other. Counted together, two results pages that gave up after a second and a half took the
 * meaning and the order out of every answer written in the next seconds.
 */
const servers = () => ({ embedder: new Breaker(), crossEncoder: new Breaker() });
const forPeople = servers();
const forAssistants = servers();

/**
 * What the cross-encoder makes of each text against the query, in order; nothing when it is late, fails or is being
 * left alone. A results page waits `RERANK_TIMEOUT_MS` for it; an assistant's search (`patient`) waits longer
 * (`RERANK_ASSISTANT_TIMEOUT_MS`): measured on a loaded machine, one in eight such searches went on without it at
 * the shorter wait, and gave an assistant passages in an order nobody had judged.
 */
export const judge = async (q: string, texts: string[], patient = false): Promise<number[] | undefined> => {
  const ms = patient ? config.rerank.assistantTimeoutMs : config.rerank.timeoutMs;
  const judged = await (patient ? forAssistants : forPeople).crossEncoder.ask(() => rerank(q, texts, ms), ms);
  return judged && listedAside(judged, texts);
};

/** What an entry of an index is worth beside a passage of text the reranker finds as good. */
const LISTED = 0.25;
/**
 * The scores of an index and of a table of contents set back. "Renewing a lost card · 21-119" is as near to the question
 * as a line can be, and says which volume answers it, not the answer: of the best six passages for fifteen questions
 * put to a wiki with two such books, 33 were entries of their indexes. Where nothing else answers, they still come.
 */
export const listedAside = (scores: number[], texts: string[]): number[] =>
  scores.map((score, i) => (score > 0 && listingLike(texts[i]!) ? score * LISTED : score));

/** Results that share only some of the query's words, put to the cross-encoder beside the others; and how far over the least score of a match it must put one. */
const UNSURE_JUDGED = 8;
const UNSURE_OVER = 0.02;
/** Variants of a query searched under the other names of what it names (search/names.ts). */
const OTHERWISE = 2;
/** Passages of one candidate shown to the reranker, beside the page's own summary. */
const RERANK_PASSAGES = 2;
/** Index entries read for the places a query asks for: a long article is several entries, and a query may ask for several. */
const PARTS_ASKED = 60;
/** Passages of the source a query names that are looked at for its other words. */
const WITHIN_POOL = 12;
/** What a source gains whose article the query asks for by number: more than a page's title does, which only shares its name. */
const PLACE_BOOST = 1.8;
/** What a source gains with an article called just what was typed: less than a page called so. */
const HEADED_BOOST = 0.6;
/** A source that says what the term asked about means goes before that; so many of them at the most (search/meaning.ts). */
const DEFINED_BOOST = 0.8;
const DEFINED_MOST = 3;
const DEFINED_POOL = 20;
/** Names this short ("정의", "목적") head an article of every rule, and where more than a few are called the same, none is meant. */
const HEADED_LEAST = 3;
const HEADED_MOST = 4;
/** Passages given with a result, and the most a caller may ask for. */
const PASSAGES = 3;
/** A name in other letters than the query's is searched on its own where at most `BY` of the first `LOOKED_AT` results write it, for this many passages each way. */
const CALLED_LOOKED_AT = 5;
const CALLED_BY = 1;
const CALLED_POOL = 12;
const MAX_PASSAGES = 12;
/**
 * Reading further into the first results (`deepen`): how many results, how many more passages each
 * retriever is asked for within them, and how many passages of them the cross-encoder reads in all.
 */
const DEEPEN_RESULTS = 5;
const DEEPEN_POOL = 40;
const DEEPEN_JUDGED = 40;
/**
 * The same for a person's question, lighter: a results page quotes under each result the place that answers, and the
 * first round has the cross-encoder read two passages of each.
 */
const LOOKED_INTO = 3;
const LOOKED_JUDGED = 20;
/** How far down the list the source a page is about may stand and still be quoted under it (search/grouping.ts). */
const LOOKED_SOURCES = 15;
/** Results whose passages are all judged, so that none is given in an order nobody judged: as many as an assistant may ask for. */
const DEEPEN_GIVEN = 10;
/**
 * How much of a passage the cross-encoder reads, around the words that were found. Reading is most of what a search
 * costs, and more of it does not order results better: measured on 632 queries and on 298 questions whose evidence
 * is known, 800 characters did as well as 1500, for a fifth less to read.
 */
const RERANK_CHARS = 800;
/** How far an amendment's page stands back after reranking when the query does not ask what changed. */
const CHANGES_ASIDE = 0.75;

/**
 * A query that asks what changed: pages about amendments rank up for it and down otherwise.
 * "변경" alone is not enough: "변경 절차", "지정 변경 시" ask how to change something, which a
 * section answers; "변경된", "변경 사항", "어떤 변경이" ask what an amendment changed.
 */
const WANTS_CHANGES =
  /개정|변경(?:되|된|이|사항|\s?내용|점|\s?이력)|바뀐|바뀌|달라진|달라졌|신구|\b(?:amend|chang|revis|differ|updat)\w*/i;

/**
 * A query that describes what it wants rather than naming a page: three words or more, or a
 * question word. For a name the page most linked to and the overview or concept page are the
 * likely ones meant; for a question they are only broader, and the page that answers comes first.
 */
const QUESTION =
  /[?？]|누가|누구|언제|어디|무엇|뭐|어떻게|어떤|왜|얼마|몇|나요|인가|는가|는지|려면|할 때|\b(?:who|when|where|what|how|why|which)\b/i;

/** How near the cross-encoder must judge a section of a source to the source's overview for the section to go first (partsFirst). */
const PART_WITHIN = 0.05;

/**
 * What a result gains when a passage the cross-encoder found relevant holds what was asked about as written, spaces
 * aside (the post asked about, in a roster's row), over results that only speak around it: the fused rank of a
 * long source is low however exactly one of its rows answers. For a short query only (`HOLDS_MOST` letters): a
 * question of many words is held by no passage word for word.
 */
const HOLDS_BONUS = 0.15;
/** And one that holds every word asked about, wherever they stand in it (holdsAll). */
export const HOLDS_ALL_BONUS = 0.08;
const HOLDS_LEAST = 4;
const HOLDS_MOST = 40;
const HOLDS_RELEVANT = 0.5;
/**
 * Whether a passage judged relevant holds every word of a query of several, wherever they stand: the row of the post
 * asked about under the heading asked for ("이름"), over a decree that names the post and not its holder. Not for a
 * question (isQuestion), whose words any long text holds.
 */
export const holdsAll = (key: string, p: { text: string; relevance?: number }): boolean =>
  key.trim().includes(' ') && (p.relevance ?? 0) >= HOLDS_RELEVANT && heldShare(key, p.text) === 1;
/** What a page gains whose name is the query but for a slip of the finger: enough to go before pages that only speak of it, not before one that answers better by far. */
const MISTYPED_LIFT = 0.3;
/** Letters of a page's name that a longer word of the query must hold to be made of it (주차장 in 주차장관리인). */
const NAME_IN_WORD = 3;

/**
 * Whether a page's names bear a word of what is asked about, or a word asked about is made of one of them. "출장 여비"
 * found the page of a rank of officials first, whose definition the travel rules quote: it is a page many others link
 * to, and none of its names has to do with travel or its costs. Pure; `names` as normName gives them.
 */
export const bearsWordOf = (key: string, names: string[]): boolean =>
  key
    .split(/\s+/)
    .map(normName)
    .some((w) => w.length >= 2 && names.some((n) => n.includes(w) || (n.length >= NAME_IN_WORD && w.includes(n))));

/**
 * What a part of a source gains whose own name has every word of a query of more than one: "receipt of complaints" is the
 * section called so before the page on complaints and the source as a whole, which hold one word of it. In full where the
 * words are half of the name or more, and less where they stand scattered in a long one that is about something else.
 */
const PART_NAMED_LIFT = 0.3;
export const partNamedLift = (words: string, nameNorm: string): number =>
  /\S\s+\S/.test(words) && wordsIn(words, nameNorm)
    ? PART_NAMED_LIFT * Math.min(1, (2 * normName(words).length) / nameNorm.length) ** 2
    : 0;

export function isQuestion(q: string): boolean {
  return q.trim().split(/\s+/).length >= 3 || QUESTION.test(q);
}

/** Whether every word of a query is in a title (as normalized), in any order: "주차관리 규정". */
export function wordsIn(query: string, titleNorm: string): boolean {
  const words = query.split(/\s+/).map(normName).filter(Boolean);
  return words.length > 0 && words.every((w) => titleNorm.includes(w));
}

export async function search(req: SearchRequest): Promise<SearchResponse> {
  const started = Date.now();
  const q = askOf(req.q);
  const vertical = req.vertical ?? 'all';
  const size = Math.max(1, Math.min(50, req.size ?? 10));
  const page = Math.max(1, Math.min(20, req.page ?? 1));
  const empty: SearchResponse = {
    q,
    vertical,
    search_id: null,
    total: 0,
    took_ms: 0,
    hits: [],
    stages: { pages: 0, passages: 0, vectors: 0, reranked: false },
  };
  if (!q) return empty;

  const useVectors = req.vectors !== false;
  const locale = req.locale ?? defaultLocale();
  const narrowing = narrowingFilters(req.filters);
  const named = namedFilters(req.named);
  const question = req.question ? askOf(req.question) : undefined;
  const shape = {
    deep: req.deep === true,
    passages: Math.max(1, Math.min(MAX_PASSAGES, req.passages ?? PASSAGES)),
    ...(named.length ? { named } : {}),
    ...(question && normName(question) !== normName(q) ? { question } : {}),
  };
  const cacheKey = `${viewerScope(req.viewer)}|${vertical}|${locale}|${useVectors ? '' : 'kw|'}${shape.deep ? 'deep|' : ''}${shape.passages}|${JSON.stringify(narrowing)}|${named.length ? `${JSON.stringify(named)}|` : ''}${shape.question ? `${shape.question}|` : ''}${q}`;
  const retrieve = (text: string) =>
    retrieveRanked(text, vertical, req.viewer, useVectors, translator(locale), narrowing, shape);
  let ranked = resultCache.get(cacheKey);
  if (!ranked) {
    ranked = await retrieve(q);
    // Words in quotes are asked for as written. Where nothing has them so, the same words are searched unquoted, and
    // the answer says so (`searched_for`): a question an assistant passes on quotes what it read ("an "app store for
    // AI""), and the source may say it otherwise. Left as asked, it found nothing at all (one question in a benchmark
    // of 600, whose sources held the answer).
    const unquoted = phrasesOf(q);
    if (ranked.total === 0 && unquoted.phrases.length && unquoted.text) {
      const plain = await retrieve(unquoted.text);
      if (plain.total) ranked = { ...plain, q, searched_for: unquoted.text };
    }
    if (ranked.total === 0) {
      // "tlrksdhlrmsan" finds nothing; "시간외근무", which is what those keys spell, might.
      const meant = qwertyToHangul(q);
      const alt = meant ? await retrieve(meant) : undefined;
      if (alt?.total) ranked = { ...alt, q, searched_for: meant };
    }
    // Initial consonants match nothing as words; whatever a nearest-neighbour search returned for
    // them is noise beside the name they spell.
    if ((ranked.total === 0 || isChosungOnly(q)) && !ranked.searched_for) {
      if (ranked.did_you_mean && plainlyMeant(q, ranked.did_you_mean)) {
        // Nothing to lose by answering the question that was meant; the page still says what was searched.
        const corrected = await retrieve(ranked.did_you_mean);
        if (corrected.total) ranked = { ...corrected, q, searched_for: ranked.did_you_mean };
      }
    }
    // How long it took is this search's, not that of whoever is answered from what is kept.
    // Nothing found is not kept either: whoever looks for what they have just added asks again until it is there.
    if (ranked.total && !ranked.stages.degraded) resultCache.set(cacheKey, { ...ranked, timings: undefined });
  }
  // What each result on this page says about itself (search/facts.ts); read for these only, after ranking.
  // On a page a person reads, a source takes one place and its other results stand under it (search/grouping.ts).
  const fold = req.group === true && !shape.deep && (vertical === 'all' || vertical === 'wiki');
  // What the reranker judged to answer hardly at all, beside what it judged to answer, is marked: a page folds it away.
  const looked = ranked.searched_for ?? q;
  const listed = markWeak(fold ? foldBySource(ranked.hits, looked, isQuestion(looked)) : ranked.hits);
  if (fold) ranked = { ...ranked, total: listed.length };
  const shown = listed.slice((page - 1) * size, page * size);
  const facts = await resultFacts(req.viewer, shown);
  const hits = shown.map((h) => ({ ...h, ...facts.get(`${h.type}:${h.id}`) }));
  // The named page introduces the results; it is not repeated above every further page of them.
  if (page > 1 && ranked.top) ranked = { ...ranked, top: undefined };
  else if (ranked.top) {
    // Read now, like the results' own facts, so that the card and the result for the same page agree.
    const key = `article:${ranked.top.id}`;
    const own = facts.get(key) ?? (await resultFacts(req.viewer, [{ type: 'article', id: ranked.top.id }])).get(key);
    ranked = {
      ...ranked,
      top: { ...ranked.top, as_of: own?.as_of ?? null, sources: own?.sources?.count ?? ranked.top.sources },
    };
  }
  // No page among the results: say why, where that can be checked. The pages tab asks the sources only then.
  const asked = ranked.searched_for ?? q;
  const sourcesMatch = async () =>
    (await retrieveRanked(asked, 'source', req.viewer, useVectors, translator(locale), narrowing)).total > 0;
  const situation =
    page === 1
      ? await situationOf(req.viewer, asked, vertical, ranked.hits, sourcesMatch, ranked.figures?.length)
      : undefined;
  if (situation) ranked = { ...ranked, situation };
  // The places asked for by number, with their text: what a results page opens with. An assistant reads them itself (api/agent.ts).
  const places =
    page === 1 && !shape.deep && (vertical === 'all' || vertical === 'source')
      ? await placesFound(req.viewer, asked)
          .then((found) => (found.length ? found : quoteFound(req.viewer, asked, ranked?.quoted ?? [])))
          .catch((e) => {
            log.warn('reading the places asked for failed', { error: errorMessage(e) });
            return [];
          })
      : [];
  if (places.length) ranked = { ...ranked, places };
  const took = Date.now() - started;
  let searchId: string | null = null;
  // What is looked for in a space is its members' own: nothing is learnt from it, and no administrator reads it in a list.
  if (req.record === false || req.viewer.space) return { ...ranked, hits, search_id: null, took_ms: took };
  try {
    searchId = await logSearch({
      userId: req.viewer.userId || null,
      q,
      vertical,
      results: ranked.total,
      topScore: ranked.hits[0]?.score ?? null,
      tookMs: took,
      via: req.via ?? 'web',
    });
  } catch (e) {
    log.warn('search log failed', { error: errorMessage(e) });
  }
  return { ...ranked, hits, search_id: searchId, took_ms: took };
}

/**
 * A passage as the cross-encoder reads it: whose it is and as of when, its page's or source's title, its own
 * heading, and the part of it that matched. A question that names a firm and a date is about one report among
 * ten on the same company: the cross-encoder can only tell them apart by what it is shown.
 */
export const passageForJudge = (
  title: string,
  p: Pick<PassageHit, 'heading' | 'text' | 'match_at' | 'source' | 'about'>,
) =>
  `${[p.source, title].filter(Boolean).join(' · ')}\n${[p.heading, p.about?.join(' · ')].filter(Boolean).join(' — ')}\n${excerptAround(p.text ?? '', p.match_at, RERANK_CHARS).text}`;

/**
 * Reads further into the first results, for a caller that answers from the passages themselves.
 *
 * The first round finds the right page or source far more often than the right place in it: a
 * result comes with the few passages of it that happened to stand among the sixty best of the whole
 * wiki, in the retrievers' order. Measured against plain RAG over the same text (docs/COMPARISON.md),
 * the right source was among the first three results for nearly every question whose answer was
 * missed; the passage that held the answer was not among those given. So the retrievers are asked
 * again, within these results only, and the cross-encoder reads the passages one by one. Each
 * result's passages then come best first, with what it made of each (`relevance`).
 *
 * A person's question is read further for as well, `brief`ly: what is quoted under a result is the place in it that
 * answers.
 *
 * One more round trip to the index and one more to the cross-encoder, under the same deadline: when
 * either fails, the results stand as they were. `rest` are the results after those read into. False
 * when the cross-encoder was asked and did not answer.
 */
/** A long passage is read whole, part by part, when it has at most this many parts; and at most this many parts are fetched and judged for it in one search. */
const PARTS_READ = 6;
const PARTS_FETCHED = 80;
const PARTS_JUDGED = 40;

/**
 * The parts, not yet among the results' passages, of every long passage one of whose parts is: fetched by their ids,
 * and every part of such a passage marked with how well the query's words match it beside its siblings (`words`).
 *
 * The retrievers bring the parts of a passage that stand among the best of the whole wiki; which half of a
 * statement holds the row asked for is not what they or the cross-encoder are good at telling. With all parts in
 * hand the choice of what to give is made within the passage (passagesGiven).
 */
async function otherParts(cands: Candidate[], q: string): Promise<Array<{ p: Ranked; c: Candidate }>> {
  const have = new Map<string, { c: Candidate; n: number; ks: Set<number> }>();
  for (const c of cands) {
    for (const p of c.passages.values()) {
      if (!p.part || p.part.n > PARTS_READ) continue;
      const e = have.get(p.of) ?? { c, n: p.part.n, ks: new Set<number>() };
      e.ks.add(p.part.k);
      have.set(p.of, e);
    }
  }
  const ids = [...have]
    .flatMap(([of, e]) => Array.from({ length: e.n }, (_, i) => `${of}~${i + 1}`))
    .slice(0, PARTS_FETCHED);
  if (ids.length === 0) return [];
  const fit = lexicalFit(
    q,
    ['text', 'heading^2', 'about^1.5', 'text.bigram^0.2', ...(codeLike(q) ? ['text.code^1.5'] : [])],
    [],
  );
  const res = await os<OsSearch<PassageSrc>>('POST', `/${INDEX.passages}/_search`, {
    size: ids.length,
    _source: { excludes: ['embedding'] },
    // Every part comes back, with the query's words counted where it has any.
    query: {
      bool: {
        filter: [{ ids: { values: ids } }],
        should: [{ multi_match: { query: fit.q, fields: fit.fields, type: 'most_fields', operator: 'or' } }],
      },
    },
  }).catch((e) => {
    log.warn('reading the other parts of long passages failed', { error: errorMessage(e) });
    return undefined;
  });
  const out: Array<{ p: Ranked; c: Candidate }> = [];
  for (const h of (res?.hits?.hits ?? []) as Array<OsHit<PassageSrc>>) {
    const e = h._source.part ? have.get(h._source.part.of) : undefined;
    if (!e) continue;
    let p = e.c.passages.get(h._id);
    if (!p) {
      // After every passage the retrievers brought, where the cross-encoder does not say otherwise.
      p = passageOf(h, POOL * 4);
      e.c.passages.set(h._id, p);
    }
    p.words = h._score;
    out.push({ p, c: e.c });
  }
  return out;
}

async function deepen(
  lead: Candidate[],
  rest: Candidate[],
  q: string,
  judgedBy: string,
  vector: number[] | undefined,
  worded: unknown[],
  byMeaning: unknown[],
  titleOf: (c: Candidate) => string,
  /** For somebody at a results page: fewer passages, and no waiting longer than the page does. */
  brief = false,
): Promise<boolean> {
  if (lead.length === 0) return true;
  const byParent = new Map(lead.map((c) => [c.id, c]));
  const ofThese = { terms: { parent: [...byParent.keys()] } };
  const searches: Array<Record<string, unknown>> = [
    passagesQuery(q, [...worded, ofThese], DEEPEN_POOL, await keyWords(q)),
  ];
  if (vector) searches.push(vectorQuery(vector, [...byMeaning, ofThese], q, DEEPEN_POOL));
  const ndjson = `${searches.map((body) => `${JSON.stringify({ index: INDEX.passages })}\n${JSON.stringify(body)}`).join('\n')}\n`;
  const res = await os<{ responses: Array<OsSearch<unknown>> }>('POST', '/_msearch', ndjson, true).catch((e) => {
    log.warn('reading further into the results failed', { error: errorMessage(e) });
    return undefined;
  });
  // This round's two rankings, fused: how each passage stands among the passages of these results alone.
  const within = new Map<string, number>();
  for (const list of res?.responses ?? []) {
    ((list.hits?.hits ?? []) as Array<OsHit<PassageSrc>>).forEach((h, i) => {
      const c = byParent.get(h._source.parent);
      if (!c) return;
      within.set(h._id, (within.get(h._id) ?? 0) + 1 / (RRF_K + i + 1));
      // Given after the passages of the first round where the cross-encoder does not say otherwise.
      if (!c.passages.has(h._id)) c.passages.set(h._id, passageOf(h, POOL * 2 + i));
    });
  }
  if (!rerankEnabled()) return true;
  const everyPart = brief ? [] : await otherParts([...lead, ...rest], q);
  // The cross-encoder reads the passages that stand highest in this round, whichever of these results they are
  // of: one source that holds every part of an answer is read as far into as five that each hold a little.
  // The results after them are not read further into, but the passages they came with are judged as well: a
  // passage nobody judged would be given after every passage somebody did, however good it is.
  // Read briefly, those each result came with are among them, or one nobody judged would give way to one somebody did.
  const cameWith = new Set(
    brief
      ? lead.flatMap((c) => [...c.passages.values()].sort((x, y) => x.rank - y.rank).slice(0, RERANK_PASSAGES))
      : [],
  );
  const unread = [
    ...lead
      .flatMap((c) =>
        [...c.passages].map(([id, p]) => ({ p, c, stands: (within.get(id) ?? 0) + (cameWith.has(p) ? 1 : 0) })),
      )
      .sort((x, y) => y.stands - x.stands || x.p.rank - y.p.rank)
      .slice(0, brief ? LOOKED_JUDGED : DEEPEN_JUDGED),
    ...rest.flatMap((c) =>
      [...c.passages.values()]
        .sort((x, y) => x.rank - y.rank)
        .slice(0, MAX_PASSAGES)
        .map((p) => ({ p, c })),
    ),
  ]
    .filter((x) => x.p.relevance === undefined)
    .map((x) => ({ p: x.p, text: passageForJudge(titleOf(x.c), x.p) }));
  // With every part it reads of a long passage, the passage's other parts (otherParts): which part answers is then
  // chosen among all of them, and not among those the retrievers happened to bring.
  const reading = new Set(unread.map((u) => u.p));
  const wholeOf = new Set(
    [
      ...unread.map((u) => u.p),
      ...[...lead, ...rest].flatMap((c) => [...c.passages.values()].filter((p) => p.relevance !== undefined)),
    ].flatMap((p) => (p.part ? [p.of] : [])),
  );
  for (const { p, c } of everyPart) {
    if (unread.length >= DEEPEN_JUDGED + PARTS_JUDGED) break;
    if (p.relevance !== undefined || reading.has(p) || !wholeOf.has(p.of)) continue;
    reading.add(p);
    unread.push({ p, text: passageForJudge(titleOf(c), p) });
  }
  if (unread.length === 0) return true;
  // A passage the last amendment changed is read with what it said before, as it will be given (segment/amended.ts): to
  // whoever asks what changed, that is what the passage says, and its text in force alone does not say it.
  const amended = await amendmentsOf([...new Set(unread.flatMap((u) => (u.p.segment_id ? [u.p.segment_id] : [])))]);
  for (const u of unread) {
    const a = u.p.segment_id ? amended.get(u.p.segment_id) : undefined;
    if (a) u.text = `${u.text}\n${amendedNote(a)}`;
  }
  const judged = await judge(
    judgedBy,
    unread.map((u) => u.text),
    !brief,
  );
  if (judged) for (const [i, u] of unread.entries()) u.p.relevance = Number(judged[i]!.toFixed(4));
  return judged !== undefined;
}

/** The page of its file each passage of a file stands on, as its edition in force has it, where the file has pages. */
async function withPages(hits: SearchHit[]): Promise<void> {
  const ids = [
    ...new Set(
      hits.flatMap((h) =>
        h.type === 'document' ? h.passages.flatMap((p) => (p.segment_id ? [p.segment_id] : [])) : [],
      ),
    ),
  ];
  if (ids.length === 0) return;
  const rows = await sql<{ segment_id: string; page: number | null; page_label: string | null }[]>`
    select vs.segment_id, vs.page_start as page, to_jsonb(vs) ->> 'page_label' as page_label
    from version_segments vs join segments s on s.id = vs.segment_id
    join documents d on d.id = s.document_id and d.current_version_id = vs.version_id
    where vs.segment_id = any(${ids})`;
  const by = new Map(rows.map((r) => [r.segment_id, r]));
  for (const h of hits) {
    if (h.type !== 'document') continue;
    for (const p of h.passages) {
      const r = p.segment_id ? by.get(p.segment_id) : undefined;
      if (!r?.page) continue;
      p.page = r.page;
      if (r.page_label) p.page_label = r.page_label;
    }
  }
}

/** Pages of the wiki: of one source, its sections and amendments, concepts, and pages across sources. */
const WIKI_KINDS = ['doc', 'section', 'concept', 'changes', 'synthesis'];
/** What the agents of the blog and the community wrote: found under their own tabs, never among the wiki's results. */
export const SOCIAL_KINDS = ['post', 'thread'];

/** The pages (and their sections) a vertical keeps: the wiki's, the blog's posts, the community's threads; and for all, not the last two. */
function pagesOf(vertical: Vertical): unknown[] {
  if (vertical === 'wiki') return [{ terms: { kind: WIKI_KINDS } }];
  if (vertical === 'blog') return [{ term: { kind: 'post' } }];
  if (vertical === 'community') return [{ term: { kind: 'thread' } }];
  return [{ bool: { must_not: [{ terms: { kind: SOCIAL_KINDS } }] } }];
}

/**
 * A source's section before the source's overview. The overview says what each section holds, naming the posts or
 * the terms a section lists, and the cross-encoder finds it as relevant as the section that holds the answer (the
 * roster's row); judged about alike, the section comes first. An overview asked for by its own name, or by the words of
 * it ("주차관리 규정"), stays where it is.
 */
export function partsFirst<C extends { exact: boolean; boost?: number; relevance?: number; score: number }>(
  list: C[],
  pageOf: (c: C) => { kind: string; document_id: string | null } | undefined,
): void {
  for (const whole of list) {
    const w = pageOf(whole);
    if (w?.kind !== 'doc' || !w.document_id || whole.exact || whole.boost || whole.relevance === undefined) continue;
    const parts = list.filter((c) => {
      const p = pageOf(c);
      return (
        p?.kind === 'section' &&
        p.document_id === w.document_id &&
        c.score < whole.score &&
        (c.relevance ?? 0) >= whole.relevance! - PART_WITHIN
      );
    });
    // The best of them, by the cross-encoder, just above the overview; the order is the caller's to take again.
    const best = parts.sort((a, b) => (b.relevance ?? 0) - (a.relevance ?? 0))[0];
    if (best) best.score = whole.score + 1e-6;
  }
}

/** Results whose own text is looked through for the query's words: more than a page of results shows, as many as are put in order. */
const MARKED = 60;

/**
 * Finds the query's words in the pages themselves, for the results that would otherwise show none: no passage of theirs
 * holds one, or they were asked for by name and are shown by their lead. It is asked while the cross-encoder reads, so
 * that nobody waits for it; without an answer a result shows its opening.
 */
async function markPages(list: Candidate[], said: string[]): Promise<void> {
  const unmarked = new Map(
    list
      .slice(0, MARKED)
      .filter(
        (c) =>
          c.type === 'article' &&
          c.worded &&
          (c.exact || ![...c.passages.values()].some((p) => p.snippet.includes('<mark>'))),
      )
      .map((c) => [c.id, c]),
  );
  if (unmarked.size === 0) return;
  const res = await os<OsSearch<unknown>>(
    'POST',
    `/${INDEX.pages}/_search`,
    pageMarksQuery([...unmarked.keys()], said),
  ).catch((e) => {
    log.warn('marking pages failed', { error: errorMessage(e) });
    return undefined;
  });
  for (const h of res?.hits?.hits ?? []) {
    const c = unmarked.get(h._id);
    if (!c) continue;
    c.leadSnippet = joinMarks(h.highlight?.lead?.[0]);
    c.pageSnippet = c.leadSnippet ?? joinMarks(h.highlight?.body?.[0]);
  }
}

/** Several searches asked in one request. */
const askedTogether = (searches: Array<[string, object]>): Promise<{ responses: Array<OsSearch<unknown>> }> =>
  os(
    'POST',
    '/_msearch',
    `${searches.map(([index, body]) => `${JSON.stringify({ index })}\n${JSON.stringify(body)}`).join('\n')}\n`,
    true,
  );

async function retrieveRanked(
  typed: string,
  vertical: Vertical,
  viewer: Viewer,
  useVectors: boolean,
  t: Translate,
  narrowing: unknown[] = [],
  shape: { deep?: boolean; passages?: number; named?: unknown[][]; question?: string } = {},
): Promise<Omit<SearchResponse, 'search_id' | 'took_ms'>> {
  const q = typed;
  const { text, phrases } = phrasesOf(typed);
  const acl = [...aclFilters(viewer), ...narrowing];
  const pageFilters = [
    ...acl,
    ...phraseFilters(phrases, ['title', 'aliases', 'headings', 'lead', 'body']),
    ...pagesOf(vertical),
  ];
  const passageFilters = [
    ...acl,
    ...(vertical === 'wiki' || vertical === 'blog' || vertical === 'community'
      ? [{ term: { type: 'section' } }, ...pagesOf(vertical)]
      : vertical === 'all'
        ? pagesOf(vertical)
        : []),
    ...(vertical === 'source' ? [{ term: { type: 'segment' } }] : []),
    ...(vertical === 'figures' ? [{ term: { type: 'segment' } }, { term: { kind: 'figure' } }] : []),
  ];
  if (!text) return { q, vertical, total: 0, hits: [], stages: { pages: 0, passages: 0, vectors: 0, reranked: false } };
  const laps = stopwatch();
  // The question an assistant made the query of is searched too.
  const asked = shape.question ? phrasesOf(shape.question).text : '';
  const wantsVector = useVectors && embeddingsEnabled();
  // While the index is being filled again (another model was chosen to search by meaning with), it holds no vectors yet
  // or another model's: what stands near is not what is nearest, so the words alone are searched until it is done.
  const refilling = await rebuilding();
  const nearKnown = wantsVector && !refilling;
  const parts = !phrases.length && vertical !== 'wiki' && vertical !== 'blog' && vertical !== 'community';
  // The analyzer, the names and the vector are asked for side by side: none of them needs another's answer. The query's
  // vector is cached by text, so a repeated query costs nothing here.
  const meaningOf = (texts: string[]) =>
    (shape.deep ? forAssistants : forPeople).embedder.ask(
      () => queryVectors(texts),
      shape.deep ? QUERY_VECTOR_PATIENT_MS : QUERY_VECTOR_MS,
    );
  const ownVectors = nearKnown ? meaningOf([text, ...(asked ? [asked] : [])]) : undefined;
  const none: AskedOfSource = { parts: [] };
  const [key, also, alsoAsked, heard, placed, ofTyped] = await Promise.all([
    // What is asked about, not how it is asked (search/understand.ts): a page is called that, and a source named by it.
    keyWords(text),
    // What the query names, said otherwise: "기조실장 누구야" is also searched as "기획조정실장 누구야", the words of the
    // roster that answers it (search/names.ts). Words in quotes are asked for as written.
    phrases.length ? [] : otherNamesIn(text, viewer).catch(() => []),
    asked ? otherNamesIn(asked, viewer).catch(() => []) : [],
    // And what it names in the letters of one script where a source writes it in those of another (search/heard.ts).
    phrases.length ? [] : heardNames(asked ? `${text}\n${asked}` : text, viewer).catch(() => []),
    // A place in a source asked for by its number, however it is typed: "도서관법 28조" (search/clause.ts).
    parts ? placesAsked(text, viewer).catch(() => []) : [],
    // A part of a source asked for by the source and its heading, or words of it: "가람시 기록관리 규정 보존 기간".
    parts ? askedOfSource(text, viewer).catch(() => none) : none,
  ]);
  // Where the wiki does not hold the place itself, the passages that cite it are what it has of it.
  const places: NamedPart[] = placed.flatMap((p) =>
    p.segments.length ? p.segments.map((id) => ({ document_id: p.document_id!, segment_id: id })) : p.citing,
  );
  const heardAs = heard.length ? underOtherNames(text, heard) : text;
  const otherwise = [
    ...new Set([heardAs, ...sayOtherwise(text, also), ...(asked ? [asked] : []), ...sayOtherwise(asked, alsoAsked)]),
  ]
    .filter((x) => x !== text)
    .slice(0, OTHERWISE + (asked ? 2 : 0) + (heardAs === text ? 0 : 1));
  // What is searched by its meaning a second time, or a third: the question, and the query under another name.
  const renamed = heard.length ? underOtherNames(asked || text, heard) : asked ? undefined : otherwise[0];
  // What the cross-encoder judges by: the question where there is one, the query, and the other names of what they name.
  const names = [...new Set([...[...also, ...alsoAsked].flatMap((a) => a.as), ...heard.map((h) => h.as)])];
  const judgedBy = [asked, text, names.length ? `(${names.join(', ')})` : ''].filter(Boolean).join('\n');
  const [vectors, saidVector, ofSource, saidKeys] = await Promise.all([
    ownVectors,
    nearKnown && renamed ? meaningOf([renamed]) : undefined,
    // A part's source and heading are matched as typed, particles and all; failing that, by the key words.
    parts && !places.length && !ofTyped.parts.length && key !== text
      ? askedOfSource(key, viewer)
          .then((of) => (of.parts.length || of.within ? of : ofTyped))
          .catch(() => ofTyped)
      : ofTyped,
    Promise.all(otherwise.map(keyWords)),
  ]);
  const partsAsked = places.length ? places : ofSource.parts;
  // The source the query names by its title: what it says besides is searched for in that source alone too.
  const within = places.length ? undefined : ofSource.within;
  const vector = vectors?.[0];
  const vectorsOtherwise = [
    { of: asked, vector: vectors?.[1] },
    { of: renamed ?? '', vector: saidVector?.[0] },
  ].flatMap(({ of, vector }) => (vector ? [{ of, vector }] : []));
  laps.lap('prepare');

  const searches: Array<[string, Record<string, unknown>]> = [];
  /** The words are all there is to find by. */
  const alone = !vector;
  const usePages = vertical !== 'source' && vertical !== 'figures';
  // A quoted phrase must be in the passage itself (or the heading or title it sits under).
  const wordedPassages = [...passageFilters, ...phraseFilters(phrases, ['text', 'heading', 'title'])];
  if (usePages) searches.push([INDEX.pages, pagesQuery(text, pageFilters, key, alone)]);
  searches.push([INDEX.passages, passagesQuery(text, wordedPassages, undefined, key, { alone })]);
  if (vector) searches.push([INDEX.passages, vectorQuery(vector, passageFilters, key)]);
  otherwise.forEach((said, k) => {
    if (usePages) searches.push([INDEX.pages, pagesQuery(said, pageFilters, saidKeys[k], alone)]);
    searches.push([INDEX.passages, passagesQuery(said, wordedPassages, undefined, saidKeys[k], { alone })]);
  });
  for (const other of vectorsOtherwise)
    searches.push([
      INDEX.passages,
      vectorQuery(other.vector, passageFilters, saidKeys[otherwise.indexOf(other.of)] ?? other.of),
    ]);
  // The same two searches again within the source the question names, once for each way of saying which it is (namedFilters).
  for (const only of shape.named ?? []) {
    searches.push([INDEX.passages, passagesQuery(text, [...wordedPassages, ...only], undefined, key, { alone })]);
    if (vector) searches.push([INDEX.passages, vectorQuery(vector, [...passageFilters, ...only], key)]);
  }
  if (within)
    searches.push([
      INDEX.passages,
      passagesQuery(within.words, [...wordedPassages, { terms: { document_id: within.documents } }], WITHIN_POOL),
    ]);
  if (partsAsked.length)
    searches.push([
      INDEX.passages,
      {
        size: PARTS_ASKED,
        _source: { excludes: ['embedding'] },
        query: {
          bool: {
            filter: [
              ...acl,
              { term: { type: 'segment' } },
              { terms: { segment_id: partsAsked.map((p) => p.segment_id) } },
            ],
          },
        },
      },
    ]);
  // What the term asked about means, as the sources say, or the one the query names (search/meaning.ts).
  const terms = new Set(
    !parts || places.length
      ? []
      : within
        ? termsAsked(within.words, await keyWords(within.words))
        : [asked, text].flatMap((x, k) => (x ? termsAsked(x, k ? key : x) : [])),
  );
  if (terms.size)
    searches.push([
      INDEX.passages,
      {
        size: DEFINED_POOL,
        _source: { excludes: ['embedding'] },
        query: {
          bool: {
            filter: [
              ...passageFilters,
              { term: { type: 'segment' } },
              { terms: { defines: [...terms] } },
              ...(within ? [{ terms: { document_id: within.documents } }] : []),
            ],
          },
        },
      },
    ]);
  // How seldom the wiki writes each word the query leaves in other letters (search/rare.ts).
  const counted =
    phrases.length || partsAsked.length || (vertical !== 'all' && vertical !== 'source')
      ? []
      : heard.length
        ? heard.map((h) => h.as)
        : inOtherLetters(wordsOf(key));
  if (counted.length) searches.push([INDEX.passages, countsQuery(counted, passageFilters)]);
  const res = await askedTogether(searches);
  laps.lap('retrieve');
  // An index that did not answer is not an index with nothing in it: said so, not shown as "no results" (and not kept).
  const failed = res.responses.filter((r) => r.error);
  for (const r of failed) log.warn('search stage failed', { error: JSON.stringify(r.error).slice(0, 300) });
  if (failed.length === searches.length)
    throw new SearchError(503, `no stage of the search answered: ${JSON.stringify(failed[0]!.error).slice(0, 300)}`);
  // What the search went without so far: a vector for the query, a part of the index (or what is not in it yet).
  const degradedSoFar: Degraded[] = [
    ...(wantsVector && !vector ? ['meaning' as const] : []),
    ...(failed.length || refilling ? ['index' as const] : []),
  ];
  let i = 0;
  const pages = usePages ? ((res.responses[i++]?.hits?.hits ?? []) as Array<OsHit<unknown>>) : [];
  const lexical = (res.responses[i++]?.hits?.hits ?? []) as Array<OsHit<PassageSrc>>;
  // Nearest neighbours always exist, however unrelated the query. Lucene scores cosine as (1 + cos) / 2.
  const floor = (1 + config.embedding.minCosine) / 2;
  const near = () =>
    ((res.responses[i++]?.hits?.hits ?? []) as Array<OsHit<PassageSrc>>).filter((h) => h._score >= floor);
  const semantic = vector ? near() : [];
  const saidOtherwise = otherwise.map(() => ({
    pages: usePages ? ((res.responses[i++]?.hits?.hits ?? []) as Array<OsHit<unknown>>) : [],
    lexical: (res.responses[i++]?.hits?.hits ?? []) as Array<OsHit<PassageSrc>>,
  }));
  const semanticOtherwise = vectorsOtherwise.map(near);
  // Within the named source: what the strictest way of saying which it is found, or the next.
  let ofNamed: { lexical: Array<OsHit<PassageSrc>>; semantic: Array<OsHit<PassageSrc>> } | undefined;
  for (const _only of shape.named ?? []) {
    const found = {
      lexical: (res.responses[i++]?.hits?.hits ?? []) as Array<OsHit<PassageSrc>>,
      semantic: vector ? near() : [],
    };
    if (!ofNamed && found.lexical.length + found.semantic.length > 0) ofNamed = found;
  }
  const withinHits = within ? ((res.responses[i++]?.hits?.hits ?? []) as Array<OsHit<PassageSrc>>) : [];
  const partHits = partsAsked.length ? ((res.responses[i++]?.hits?.hits ?? []) as Array<OsHit<PassageSrc>>) : [];
  const definedHits = terms.size ? ((res.responses[i++]?.hits?.hits ?? []) as Array<OsHit<PassageSrc>>) : [];
  const buckets = counted.length ? res.responses[i++]?.aggregations?.of?.buckets : undefined;
  const called =
    buckets &&
    rarestOf(
      counted,
      counted.map((_, n) => buckets[`w${n}`]?.doc_count ?? 0),
    );

  const figures = await figureHits(
    text,
    lexical,
    phrases.length ? [] : semantic,
    viewer,
    vertical === 'figures' ? 60 : 8,
  );
  if (vertical === 'figures') {
    return {
      q,
      vertical,
      total: figures.length,
      hits: [],
      figures,
      stages: {
        pages: 0,
        passages: lexical.length,
        vectors: semantic.length,
        reranked: false,
        ...(degradedSoFar.length ? { degraded: degradedSoFar } : {}),
      },
    };
  }

  // Reciprocal rank fusion over parents. A parent's rank in a passage list is the rank of its best passage.
  const cands = new Map<string, Candidate>();
  const get = (type: 'article' | 'document', id: string) => {
    const key = `${type}:${id}`;
    let c = cands.get(key);
    if (!c) {
      c = {
        key,
        type,
        id,
        rrf: 0,
        score: 0,
        passages: new Map(),
        exact: false,
        boost: 0,
        paged: 0,
        grounded: false,
        worded: false,
      };
      cands.set(key, c);
    }
    return c;
  };
  // A page is called what was typed, or what is asked about, not how it is asked: "기조실장 누구야" names the page
  // called 기조실장, and a section's name typed whole names it, particles and all.
  const norm = normName(key);
  const typedNorm = normName(text);
  const named = (n: string | null | undefined) => !!n && (n === norm || n === typedNorm);
  const addPages = (list: Array<OsHit<unknown>>) =>
    list.forEach((h, rank) => {
      const c = get('article', h._id);
      c.rrf += 1 / (RRF_K + rank + 1);
      c.paged += 1 / (RRF_K + rank + 1);
      c.grounded ||= matchedFully(h);
      c.worded = true;
    });
  addPages(pages);
  // Under another of its names, a page or passage counts as one found under the name asked for: a list of its own.
  for (const other of saidOtherwise) addPages(other.pages);
  /** The candidates a passage of which writes the name looked for below. */
  const callsIt = new Set<string>();
  const addPassages = (
    list: Array<OsHit<PassageSrc>>,
    weight: number,
    grounds: (h: OsHit<PassageSrc>) => boolean,
    worded: boolean,
    named = false,
  ) => {
    const seen = new Set<string>();
    let parentRank = 0;
    list.forEach((h, rank) => {
      const s = h._source;
      const c =
        s.type === 'section' ? get('article', s.article_id ?? s.parent) : get('document', s.document_id ?? s.parent);
      if (!seen.has(c.key)) {
        seen.add(c.key);
        c.rrf += weight / (RRF_K + parentRank + 1);
        parentRank++;
      }
      if (called && holds(called, [s.text, s.heading, s.title, ...(s.about ?? []), ...(s.issuers ?? [])]))
        callsIt.add(c.key);
      c.grounded ||= grounds(h);
      c.worded ||= worded;
      if (named) c.named = true;
      const prev = c.passages.get(h._id);
      const earned = weight / (RRF_K + rank + 1);
      if (!prev)
        c.passages.set(h._id, { ...passageOf(h, rank), fused: earned, ...(named ? { named: true as const } : {}) });
      else {
        prev.fused = (prev.fused ?? 0) + earned;
        if (named) prev.named = true;
        if (h.highlight?.text?.[0]) {
          prev.snippet = passageOf(h, rank).snippet;
          prev.match_at ??= matchAt(h._source.text, h.highlight.text[0]);
        }
      }
    });
  };
  addPassages(lexical, 1, matchedFully, true);
  addPassages(semantic, 0.8, () => true, false);
  for (const other of saidOtherwise) addPassages(other.lexical, 1, matchedFully, true);
  for (const found of semanticOtherwise) addPassages(found, 0.8, () => true, false);
  // The named source's passages stand in lists of their own, so that it is among the results however many
  // sources like it there are: ten firms' reports on one company share nearly every word of a question about it.
  if (ofNamed) {
    addPassages(ofNamed.lexical, 1, matchedFully, true, true);
    addPassages(ofNamed.semantic, 0.8, () => true, false, true);
  }
  // The name a query leaves in other letters, where most of the best of what was found does not write it: what does
  // (search/rare.ts).
  const best = called ? [...cands.values()].sort((a, b) => b.rrf - a.rrf).slice(0, CALLED_LOOKED_AT) : [];
  if (called && best.filter((c) => callsIt.has(c.key)).length <= CALLED_BY) {
    const only = [...passageFilters, writes(called)];
    const { responses } = await askedTogether([
      [INDEX.passages, passagesQuery(text, only, CALLED_POOL, key, { any: true })],
      ...(vector ? [[INDEX.passages, vectorQuery(vector, only, key, CALLED_POOL)] as [string, object]] : []),
    ]);
    const [worded = [], near = []] = responses.map((r) => (r.hits?.hits ?? []) as Array<OsHit<PassageSrc>>);
    addPassages(worded, 1, () => true, true);
    addPassages(near, 0.8, () => true, true);
  }
  // Within the source the query names, the words besides its name say which passage is meant: those come before what the
  // title's own words found, which every passage of the source has.
  if (withinHits.length) {
    addPassages(withinHits, 1, () => true, true, true);
    const at = new Map(withinHits.map((h, k) => [h._id, k]));
    for (const c of cands.values())
      for (const [id, p] of c.passages) if (at.has(id)) p.rank = Math.min(p.rank, at.get(id)! - 0.5);
  }
  // The part of a source the query names is that source's first passage, whatever else of it the words found.
  if (partHits.length) {
    addPassages(partHits, 1, () => true, true, true);
    const order = new Map(partsAsked.map((p, i) => [p.segment_id, i - partsAsked.length]));
    const ids = new Set(partHits.map((h) => h._id));
    for (const c of cands.values())
      for (const [id, p] of c.passages)
        if (ids.has(id)) {
          p.rank = order.get(p.segment_id ?? '') ?? -1;
          p.asked = true;
        }
  }
  // What a source says the term asked about means: the first thing whoever asks for the term wants to read.
  const definedBy = new Set<string>();
  if (definedHits.length) {
    addPassages(definedHits, 1, () => true, true);
    const ids = new Set(definedHits.map((h) => h._id));
    const defining = [...cands.values()]
      .filter((c) => c.type === 'document')
      .sort((a, b) => b.rrf - a.rrf)
      .flatMap((c) => {
        for (const [id, p] of c.passages) {
          const said = ids.has(id) ? definitionOf(p.heading, p.text, terms) : undefined;
          if (said) return [{ c, p, said }];
        }
        return [];
      });
    // "처리과" and not "처리", which a reader of particles would have it be.
    const longest = Math.max(0, ...defining.map((d) => d.said.key.length));
    for (const { c, p, said } of defining.filter((d) => d.said.key.length === longest).slice(0, DEFINED_MOST)) {
      definedBy.add(c.key);
      Object.assign(p, { asked: true, defines: said.text, rank: -PARTS_ASKED, snippet: openingOf(said.text, 200) });
    }
  }
  const sourcesAsked = new Set(partHits.map((h) => h._source.document_id ?? h._source.parent));
  // A sentence copied out of a source is found where it stands, before the pages that say it in their own words.
  const words = vertical === 'all' || vertical === 'source' ? copiedWords(text) : undefined;
  const copies = words
    ? [...cands.values()]
        .filter((c) => c.type === 'document')
        .flatMap((c) =>
          [...c.passages.values()]
            .filter((p) => p.segment_id && !p.figure && says(p.text, words))
            .map((p) => ({ c, p })),
        )
        .sort((a, b) => a.p.rank - b.p.rank)
    : [];
  for (const { c } of copies) [c.grounded, c.worded] = [true, true];
  // Articles called just what was typed ("민원인 등의 정보 보호"), where that is the name of a few and not of one in every
  // rule ("목적"): what is asked for stands under them.
  const headed =
    typedNorm.length >= HEADED_LEAST && (vertical === 'all' || vertical === 'source')
      ? [...cands.values()].flatMap((c) =>
          c.type === 'document'
            ? [...c.passages.values()]
                .filter((p) => p.segment_id && !p.figure && headedSo(p.heading, typedNorm))
                .map((p) => ({ c, p }))
            : [],
        )
      : [];
  const headedBy = new Set(headed.length <= HEADED_MOST ? headed.map((x) => x.c.key) : []);
  if (headedBy.size) for (const { c, p } of headed) [c.grounded, p.rank] = [true, Math.min(p.rank, -0.5)];
  // A date or a telephone number typed alone: the passages that state it, however it is written there.
  const stated = isValue(text) ? statesAsked(text) : undefined;
  const statedBy = new Set<string>();
  if (stated)
    for (const c of cands.values())
      for (const p of c.passages.values())
        if (stated(`${p.heading}\n${p.text}`)) {
          p.rank = Math.min(p.rank, -0.5);
          statedBy.add(c.key);
        }
  // The source itself is named as surely as by its title; one that only cites the place is not, and comes after it.
  const onlyCites = placed.length > 0 && placed.every((p) => !p.segments.length);
  // A page that shares only some of the query's words and is not close to it in meaning is noise:
  // "없는 말" would otherwise match every clause that says "없다". Without vectors there is no second
  // opinion, so partial matches stay. Nor is there one for an assistant's search where nothing at all came near
  // enough in meaning to count: the cross-encoder judges what the words found. The searches a model makes of a
  // question's parts are vaguer than people's words ("individual who recruited a colleague from Jane Street to join his
  // trading and development teams"), the nearest passage fell under the floor, and every word match went with it:
  // one search in seventy of a multi-hop benchmark had come back with nothing (docs/COMPARISON.md).
  //
  // Which of them is noise the cross-encoder can say, where one is set up that knows what no match is: the best few are
  // put to it. "포인트 머지 장점" had found nothing: the textbook that tells what 포인트 머지 is good for never says
  // 장점, and stood under the floor in meaning.
  if (vector && (semantic.length > 0 || !shape.deep)) {
    const judges = rerankEnabled() && config.rerank.minScore > 0;
    const unsure = [...cands.values()].filter((c) => !c.grounded).sort((a, b) => b.rrf - a.rrf);
    for (const [i, c] of unsure.entries())
      if (judges && i < UNSURE_JUDGED) c.unsure = true;
      else cands.delete(c.key);
  }
  // Asked for words in quotes: what has them, not what only means something like them.
  if (phrases.length) for (const c of [...cands.values()]) if (!c.worded) cands.delete(c.key);

  // Load what is needed to show and to rank the candidates, and test permissions again:
  // the index may lag behind a permission change by a refresh.
  const articleIds = [...cands.values()].filter((c) => c.type === 'article').map((c) => c.id);
  const documentIds = [...cands.values()].filter((c) => c.type === 'document').map((c) => c.id);
  const articlesFound = articleIds.length
    ? sql<
        {
          id: string;
          topic_id: string;
          title: string;
          title_norm: string;
          summary: string;
          status: string;
          kind: string;
          required_audiences: string[];
          level: number;
          inlinks: number;
          updated_at: Date;
          document_id: string | null;
          doc_title: string | null;
          /** False: its source is worked from and not shown, and the hit does not say which it is. */
          doc_shown: boolean | null;
          authority: number | null;
          names: string[] | null;
          other_names: string[] | null;
          topic_name: string;
          page_kind: string | null;
          created_at: Date;
          post_by: string | null;
          post_by_name: string | null;
        }[]
      >`
        select a.id, a.topic_id, a.title, a.title_norm, a.summary, a.status, t.kind, a.required_audiences, a.level, a.inlinks, a.updated_at, t.name as topic_name,
               t.document_id, d.title as doc_title, ${SHOWN} as doc_shown, t.page_kind, a.created_at,
               -- A post's blogger, named as its blog names it (the search's blog tab shows who wrote each).
               (select r.meta->'post'->>'by' from revisions r where r.id = a.current_revision_id) as post_by,
               (select p.name from revisions r join editor_profiles p on p.id = r.meta->'post'->>'by' where r.id = a.current_revision_id) as post_by_name,
               (select max(dd.authority) from revisions r join documents dd on dd.id = any(r.evidence_document_ids) where r.id = a.current_revision_id) as authority,
               (select array_agg(an.norm) from article_names an where an.article_id = a.id) as names,
               -- Only an alias or a former title is another name: a section is also found under the concept it covers.
               (select array_agg(an.norm) from article_names an where an.article_id = a.id and an.kind in ('alias', 'former')) as other_names
        from articles a join topics t on t.id = a.topic_id left join documents d on d.id = t.document_id
        where a.topic_id in (select x.topic_id from articles x where x.id = any(${articleIds})) and a.status <> 'retired' and a.current_revision_id is not null`
    : [];
  const documentsFound = documentIds.length
    ? sql<
        {
          id: string;
          title: string;
          title_norm: string;
          audience_id: string;
          level: number;
          authority: number;
          rule_no: string | null;
          issuer: string | null;
          doc_type: string;
          issued: string | null;
          format: string | null;
        }[]
      >`
        select d.id, d.title, d.title_norm, d.audience_id, d.level, d.authority, d.rule_no, d.issuer, d.doc_type,
               (select coalesce(v.issued_date, v.effective_date)::text from document_versions v where v.id = d.current_version_id) as issued,
               (select v.format from document_versions v where v.id = d.current_version_id) as format
        from documents d where d.id = any(${documentIds})`
    : [];
  const [articles, documents] = await Promise.all([articlesFound, documentsFound]);
  const aById = new Map(articles.filter((a) => canSee(viewer, a)).map((a) => [a.id, a]));
  // A topic written once per audience set is one result: the variant from the most sources
  // that this viewer may read. A match on a lesser variant counts for that one.
  const byTopic = new Map<string, Array<(typeof articles)[number]>>();
  for (const a of aById.values()) byTopic.set(a.topic_id, [...(byTopic.get(a.topic_id) ?? []), a]);
  for (const c of [...cands.values()]) {
    const a = c.type === 'article' ? aById.get(c.id) : undefined;
    const best = a && fullestOf(byTopic.get(a.topic_id)!);
    if (!a || !best || best.id === a.id) continue;
    const target = get('article', best.id);
    target.rrf = Math.max(target.rrf, c.rrf);
    target.grounded = true;
    target.worded ||= c.worded;
    // Found for certain by either, it is found for certain.
    target.unsure = target.unsure && c.unsure;
    cands.delete(c.key);
  }
  const dById = new Map(
    documents
      .filter((d) => canSee(viewer, { required_audiences: [d.audience_id], level: d.level }))
      .map((d) => [d.id, d]),
  );
  const wantsChanges = WANTS_CHANGES.test(text);
  const asking = isQuestion(text);
  const [readers, opened] = await Promise.all([popularityOf([...aById.keys()]), clicksFor(q)]);

  // The word for a kind of thing ("committee"), which one source shortens the name of one of them to, names no page.
  const shortened = [...aById.values()].filter(
    (a) => a.kind === 'concept' && !named(a.title_norm) && (a.other_names ?? []).some(named),
  );
  const kinds = await kindWords(
    shortened.flatMap((a) => (a.other_names ?? []).filter(named)),
    shortened.map((a) => a.topic_id),
  );
  for (const a of kinds.size ? shortened : []) {
    a.names = (a.names ?? []).filter((n) => !kinds.has(n));
    a.other_names = (a.other_names ?? []).filter((n) => !kinds.has(n));
  }

  // Whether the reader has a page called what was searched, by its title or another name of it. A part of a
  // source is found under a concept it covers (compile/write/publish.ts, syncConceptNames) as a way to the
  // concept for a reader with no page of it; beside that page it is one more page that speaks of the concept.
  const calledSo = [...aById.values()].some((a) => named(a.title_norm) || (a.other_names ?? []).some(named));
  // Words that are the name of a page are its name, though its source prints them as a heading: no line of the source.
  const isName = copies.length > 0 && [...aById.values()].some((a) => [a.title_norm, ...(a.names ?? [])].some(named));
  const pasted = isName ? [] : copies;
  pasted.forEach(({ c, p }, n) => {
    p.rank = n - pasted.length;
    p.asked = true;
    sourcesAsked.add(c.id);
  });
  const quoted = [...new Set(pasted.map((x) => x.p.segment_id!))];
  const list: Candidate[] = [];
  for (const c of cands.values()) {
    if (c.type === 'article') {
      const a = aById.get(c.id);
      if (!a) continue;
      const titled = named(a.title_norm);
      c.exact = titled || (a.other_names ?? []).some(named) || (!calledSo && (a.names ?? []).some(named));
      // "DOCK" is first the page called DOCK, then the pages that mention it under that name. A short
      // query whose words are all in a whole page's title ("공유 킥보드 현황", "주차관리 규정") means
      // that page before its sections. A part of a source found under a name it covers ("JADC2" for the section on
      // JADC2's background) comes after the concept or the source that is called so.
      const whole = a.kind === 'doc' || a.kind === 'concept';
      c.boost = c.exact
        ? titled
          ? 1.5
          : whole
            ? 1
            : 0.8
        : whole && norm.length >= 4 && (wordsIn(text, a.title_norm) || wordsIn(key, a.title_norm))
          ? 0.4
          : // Its name, a keystroke or two off: before the pages that speak of it, where no page is called what was typed.
            whole && !calledSo && !asking && mistypedIn(text, a.title)
            ? MISTYPED_LIFT
            : 0;
      // A section asked for by its source's title and its own name is named as surely as by its title;
      // with only a clear part of the source's title it still goes before any page that merely matches.
      const isPart = !c.exact && (a.kind === 'section' || a.kind === 'changes');
      const section =
        isPart && a.doc_title
          ? (namesSection(text, a.doc_title, a.topic_name) ?? namesSection(key, a.doc_title, a.topic_name))
          : undefined;
      if (section === 'full') [c.exact, c.boost] = [true, 1.5];
      else if (section === 'part') c.boost = 1;
      else if (isPart)
        c.boost = Math.max(c.boost, ...[text, key].map((words) => partNamedLift(words, normName(a.topic_name))));
      // Concept and overview pages, and pages many others link to, are favoured for a name, not for a question; and
      // of those, the ones that bear a word of it: any other only speaks of it, and is no more what was meant for that.
      const favoured =
        !asking && (!whole || bearsWordOf(key, [a.title_norm, ...(a.names ?? []), ...(a.other_names ?? [])]));
      const kindPrior =
        a.kind === 'concept'
          ? favoured
            ? 1.1
            : 1
          : a.kind === 'doc'
            ? favoured
              ? 1.05
              : 1
            : a.kind === 'changes'
              ? wantsChanges
                ? 1.3
                : 0.75
              : 1;
      const linked = favoured ? 1 + 0.25 * sat(a.inlinks, 5) : 1;
      c.score =
        c.rrf *
        kindPrior *
        (0.9 + 0.2 * ((a.authority ?? 50) / 100)) *
        linked *
        habitLift(readers.get(a.id) ?? 0, opened.get(c.key) ?? 0) *
        (a.status === 'needs_review' ? 0.9 : 1);
    } else {
      const d = dById.get(c.id);
      if (!d) continue;
      c.exact = named(d.title_norm);
      c.boost = c.exact ? 1 : 0;
      // The source of the part asked for (search/clause.ts): before the pages that only share its title's words.
      if (sourcesAsked.has(d.id)) [c.exact, c.boost] = [true, Math.max(c.boost, onlyCites ? 0.6 : PLACE_BOOST)];
      else if (definedBy.has(c.key)) c.boost = Math.max(c.boost, DEFINED_BOOST);
      else if (headedBy.has(c.key)) c.boost = Math.max(c.boost, HEADED_BOOST);
      // In the combined view the article written from a document goes before the document itself.
      c.score =
        c.rrf *
        (vertical === 'all' ? 0.85 : 1) *
        (0.9 + 0.2 * (d.authority / 100)) *
        habitLift(0, opened.get(c.key) ?? 0);
    }
    if (statedBy.has(c.key)) [c.exact, c.boost] = [true, Math.max(c.boost, HEADED_BOOST)];
    c.score += c.boost;
    list.push(c);
  }
  // Ties are broken the same way every time, so that a list cut into pages is cut the same way.
  const byScore = (a: Candidate, b: Candidate) => b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  list.sort(byScore);

  laps.lap('load');
  const marking = markPages(list, [key, ...saidKeys]);
  // Cross-encoder over the head of the list, when one is configured and answers in time.
  let reranked = false;
  let unjudged = false;
  // With a floor set even a single candidate is put to the reranker: it may be nothing but the nearest neighbour.
  if (rerankEnabled() && list.length > (config.rerank.minScore > 0 ? 0 : 2)) {
    const sure = list.filter((c) => !c.unsure);
    const head = [...sure.slice(0, config.rerank.topN), ...list.filter((c) => c.unsure)];
    // Without its word they are what they were: words in common, and no result.
    list.splice(0, list.length, ...sure);
    // A candidate is judged by its best side: what the page says it is about, and the passages
    // that brought it here. One passage alone is often not the one that answers the question.
    const texts: string[] = [];
    const owner: number[] = [];
    const judgedPassage: Array<Ranked | undefined> = [];
    const leadAt = new Map<number, Candidate>();
    head.forEach((c, k) => {
      const title = c.type === 'article' ? aById.get(c.id)!.title : dById.get(c.id)!.title;
      const summary = c.type === 'article' ? aById.get(c.id)!.summary : '';
      const passages = [...c.passages.values()].sort((x, y) => x.rank - y.rank).slice(0, RERANK_PASSAGES);
      // A long passage is judged by the part of it that matched, not by its opening (search/excerpt.ts).
      if (summary || passages.length === 0) {
        texts.push(
          `${[passages[0]?.source, title].filter(Boolean).join(' · ')}\n${plainText(summary)}`.slice(0, RERANK_CHARS),
        );
        owner.push(k);
        judgedPassage.push(undefined);
        leadAt.set(texts.length - 1, c);
      }
      for (const p of passages) {
        texts.push(passageForJudge(title, p));
        owner.push(k);
        judgedPassage.push(p);
      }
    });
    // The cross-encoder is told the other names too: it cannot know that the roster's 기획조정실장 is the 기조실장 asked about.
    const judged = await judge(judgedBy, texts, shape.deep === true);
    if (!judged) unjudged = true;
    const scores = judged && head.map((_, k) => Math.max(...judged.filter((_s, i) => owner[i] === k)));
    if (judged) {
      for (const [i, p] of judgedPassage.entries()) if (p) p.relevance = Number(judged[i]!.toFixed(4));
      for (const [i, c] of leadAt) c.lead = Number(judged[i]!.toFixed(4));
    }
    if (scores) {
      const lo = Math.min(...scores);
      const hi = Math.max(...scores);
      const unit = lo >= 0 && hi <= 1;
      const top = Math.max(...head.map((c) => c.score - c.boost)) || 1;
      head.forEach((c, k) => {
        // A reranker that answers in 0..1 is taken at its word: when it finds every candidate
        // relevant, stretching 0.986 and 0.999 apart would let noise decide the order. Raw
        // scores on some other scale can only be compared with each other.
        const r = unit ? scores[k]! : hi > lo ? (scores[k]! - lo) / (hi - lo) : 0;
        c.relevance = scores[k]!;
        c.score = c.boost + 0.65 * r + 0.35 * Math.min(1, (c.score - c.boost) / top);
        // An amendment's page quotes the text it changed, so the reranker finds it as relevant as the
        // section itself; unless the query asks what changed, the section is the answer.
        if (!wantsChanges && c.type === 'article' && aById.get(c.id)!.kind === 'changes')
          c.score = c.boost + (c.score - c.boost) * CHANGES_ASIDE;
      });
      const states = statesAsked(text);
      if (states)
        for (const c of head)
          if ([...c.passages.values()].some((p) => states(`${p.heading}\n${p.text}`))) c.score += HOLDS_BONUS;
      const sought = key.replace(/\s+/g, '').toLowerCase();
      if (sought.length >= HOLDS_LEAST && sought.length <= HOLDS_MOST)
        for (const c of head) {
          const held = [...c.passages.values()].some(
            (p) => (p.relevance ?? 0) >= HOLDS_RELEVANT && p.text.replace(/\s+/g, '').toLowerCase().includes(sought),
          );
          if (held) c.score += HOLDS_BONUS;
          else if (!asking && [...c.passages.values()].some((p) => holdsAll(key, p))) c.score += HOLDS_ALL_BONUS;
        }
      partsFirst(head, (c) => (c.type === 'article' ? aById.get(c.id) : undefined));
      head.sort(byScore);
      // The fused list always has a nearest neighbour; the cross-encoder can say that none of
      // them answers the query. A page asked for by name stays whatever it says.
      const least = (c: Candidate) => config.rerank.minScore + (c.unsure ? UNSURE_OVER : 0);
      const kept = head.filter((c) => c.exact || c.relevance! >= least(c));
      list.splice(0, list.length, ...kept, ...sure.slice(config.rerank.topN));
      reranked = true;
    }
  }
  laps.lap('rerank');

  const title = (c: Candidate) => (c.type === 'article' ? aById.get(c.id)!.title : dById.get(c.id)!.title);
  if (shape.deep) {
    if (
      !(await deepen(
        list.slice(0, DEEPEN_RESULTS),
        list.slice(DEEPEN_RESULTS, DEEPEN_GIVEN),
        text,
        judgedBy,
        vector,
        wordedPassages,
        passageFilters,
        title,
      ))
    )
      unjudged = true;
  } else if (asking && reranked) {
    const first = list.slice(0, LOOKED_INTO);
    // A page's source is quoted under the page, from its own passages.
    const about = new Set(first.map((c) => (c.type === 'article' ? aById.get(c.id)!.document_id : undefined)));
    const theirs = list.slice(LOOKED_INTO, LOOKED_SOURCES).filter((c) => c.type === 'document' && about.has(c.id));
    const into = [...first, ...theirs];
    await deepen(into, [], text, judgedBy, vector, wordedPassages, passageFilters, title, true);
    laps.lap('look');
  }

  // Of the editions of one rule that are sources of their own, the newest first: the sources, and the pages of each.
  const editions = await editionsAmong(
    list.slice(0, EDITIONS_OF).flatMap((c) => (c.type === 'document' ? c.id : (aById.get(c.id)!.document_id ?? []))),
    q,
  );
  if (editions.size)
    list.splice(
      0,
      list.length,
      ...newestFirst(list, (c) => {
        const a = c.type === 'article' ? aById.get(c.id)! : undefined;
        const edition = editions.get(a ? (a.document_id ?? '') : c.id);
        const part = a && a.kind !== 'doc' ? a.topic_name : '';
        return edition?.sure ? { edition, heading: `${a?.kind ?? 'source'} ${part}` } : undefined;
      }),
    );

  await marking;
  // Sub-pages under a document overview, the way site links sit under a home page.
  const docHits = list.slice(0, 50).filter((c) => c.type === 'article' && aById.get(c.id)?.kind === 'doc');
  const children = new Map<string, Array<{ id: string; title: string; name: string }>>();
  if (docHits.length) {
    const rows = await sql<
      { document_id: string; id: string; title: string; name: string; required_audiences: string[]; level: number }[]
    >`
      select t.document_id, a.id, a.title, t.name, a.required_audiences, a.level
      from topics t join articles a on a.topic_id = t.id and a.status <> 'retired'
      where t.kind = 'section' and t.status = 'active' and t.document_id = any(${docHits.map((c) => aById.get(c.id)!.document_id!).filter(Boolean)})
      order by t.created_at, t.id`;
    for (const r of rows) {
      if (!canSee(viewer, r)) continue;
      const l = children.get(r.document_id) ?? [];
      if (l.length < 6) l.push({ id: r.id, title: r.title, name: r.name });
      children.set(r.document_id, l);
    }
  }

  const hits: SearchHit[] = list.slice(0, 200).map((c) => {
    // For a caller that answers from the passages, a page's lead is one of them: what the page says in sum, which is
    // what a question about its whole subject asks for. It stands before the page's sections where nobody judged it.
    const summary = shape.deep && c.type === 'article' ? plainText(aById.get(c.id)!.summary) : '';
    const lead: Ranked[] = summary
      ? [
          {
            anchor: '',
            heading: '',
            snippet: openingOf(summary, 200),
            text: summary,
            ...(c.lead === undefined ? {} : { relevance: c.lead }),
            rank: -1,
            of: '',
            // A page asked for by its name is given by what it says of itself, before anybody's passages.
            fused: c.paged + (c.exact ? 1 : 0),
          },
        ]
      : [];
    const passages = passagesGiven([...lead, ...c.passages.values()], (shape.passages ?? PASSAGES) + lead.length);
    // What a result shows of itself is the place that answered the query: the best passage that has the
    // query's words in it, then the page's own best fragment, then the best passage at all. A page asked
    // for by its name is shown by its summary, which says what it is.
    // A sentence before a row of figures: a table's row matches a query's words and tells nothing on a results page.
    // An index or a table of contents matches a query's words too, and shows only entries and their pages: a passage
    // that is text is shown where one matched.
    const marked = passages.filter((p) => p.snippet.includes('<mark>'));
    const prose = marked.filter((p) => !p.text || !listingLike(p.text));
    const matching = (prose.length ? prose : marked).map((p) => p.snippet);
    const answering = matching.find(reads) ?? matching[0];
    if (c.type === 'article') {
      const a = aById.get(c.id)!;
      const lead = c.exact
        ? (c.leadSnippet ?? (a.summary ? openingOf(plainText(a.summary), 200) : undefined))
        : undefined;
      // A section's own name is its topic's; its full title also carries the source's, which may itself contain "/".
      const short = a.kind === 'section' || a.kind === 'changes' ? a.topic_name : a.title;
      const breadcrumb =
        a.kind === 'concept'
          ? [t('search.crumb.concept')]
          : a.kind === 'post'
            ? [t('search.crumb.blog'), POST_FORM_CRUMB[a.page_kind ?? ''] ? t(POST_FORM_CRUMB[a.page_kind!]!) : '']
            : a.kind === 'synthesis'
              ? // A page across sources is from no one source: it says what it is, and which kind where the kind has a name.
                [
                  t('search.crumb.synthesis'),
                  PAGE_KIND_CRUMB[a.page_kind ?? ''] ? t(PAGE_KIND_CRUMB[a.page_kind!]!) : '',
                ]
              : a.kind === 'doc'
                ? [t('search.crumb.document')]
                : a.kind === 'changes'
                  ? [a.doc_title ?? '', t('search.crumb.changes')]
                  : [a.doc_title ?? ''];
      return {
        type: 'article',
        id: a.id,
        kind: a.kind,
        ...(a.page_kind ? { page_kind: a.page_kind } : {}),
        title: a.title,
        short_title: short,
        breadcrumb: breadcrumb.filter(Boolean),
        snippet: shownOf(
          [lead, answering, c.pageSnippet, passages[0]?.snippet],
          a.summary ? openingOf(plainText(a.summary), 200) : undefined,
        ),
        passages,
        children: a.kind === 'doc' && a.document_id ? children.get(a.document_id) : undefined,
        updated_at: a.updated_at.toISOString(),
        status: a.status,
        score: Number(c.score.toFixed(5)),
        exact: c.exact || undefined,
        relevance: relevanceOf(c),
        ...(c.exact && (a.other_names ?? []).some(named) ? { named_as: text } : {}),
        ...((a.kind === 'section' || a.kind === 'changes') && a.doc_title ? { part_of: a.doc_title } : {}),
        ...(a.kind === 'post'
          ? {
              post: {
                author: a.post_by && a.post_by_name ? { id: a.post_by, name: a.post_by_name } : null,
                created_at: a.created_at.toISOString(),
              },
            }
          : {}),
        ...(a.document_id && a.doc_shown ? { document_id: a.document_id } : {}),
        ...(c.named ? { named: true as const } : {}),
        ...(isRestricted(viewer, a) ? { restricted: true as const } : {}),
      };
    }
    const d = dById.get(c.id)!;
    return {
      type: 'document',
      id: d.id,
      kind: 'source',
      ...(d.format ? { format: d.format } : {}),
      title: d.title,
      short_title: d.title,
      breadcrumb: [t('search.crumb.source'), [d.issuer, d.rule_no].filter(Boolean).join(' ')].filter(Boolean),
      snippet: shownOf([answering, passages[0]?.snippet], undefined),
      passages,
      updated_at: d.issued,
      score: Number(c.score.toFixed(5)),
      exact: c.exact || undefined,
      relevance: relevanceOf(c),
      ...(c.named ? { named: true as const } : {}),
      ...(isRestricted(viewer, { required_audiences: [d.audience_id], level: d.level })
        ? { restricted: true as const }
        : {}),
    };
  });

  // The page whose title or name is the query itself, as a search engine sets out the thing searched for: one titled
  // so before one that only answers to the name, a concept (what a name is) before a source, and either before a part
  // of something that covers the name; the best-placed of those. It was loaded and tested against the viewer with the
  // other candidates; only its text is still to be read.
  const nameRank = (id: string) => {
    const a = aById.get(id)!;
    return named(a.title_norm) ? 0 : a.kind === 'concept' ? 1 : a.kind === 'doc' ? 2 : 3;
  };
  const byName = list
    .filter((c) => c.type === 'article' && c.exact)
    .reduce<(typeof list)[number] | undefined>(
      (best, c) => (!best || nameRank(c.id) < nameRank(best.id) ? c : best),
      undefined,
    );
  const top = byName ? await topPage(aById.get(byName.id)!) : undefined;

  // And the cross-encoder's order.
  const degraded: Degraded[] = [...degradedSoFar, ...(unjudged ? ['order' as const] : [])];
  // A file's passages say which page of it they are on: a reader is taken there (web: the original's viewer).
  await withPages(hits);
  for (const shown of [...hits, ...hits.flatMap((h) => h.passages), ...figures])
    shown.snippet = markWhole(shown.snippet, q);
  const out: Omit<SearchResponse, 'search_id' | 'took_ms'> = {
    q,
    vertical,
    total: hits.length,
    hits,
    ...(top ? { top } : {}),
    ...(quoted.length ? { quoted } : {}),
    // Beside a search that found nothing, pictures that only resemble the query are noise, and
    // "no results" next to them contradicts itself. The figures tab still shows them.
    ...(figures.length && hits.length && vertical === 'all' ? { figures } : {}),
    stages: {
      pages: pages.length,
      passages: lexical.length,
      vectors: semantic.length,
      reranked,
      ...(degraded.length ? { degraded } : {}),
    },
    timings: laps.laps,
  };
  // Words in quotes were asked for as written: another spelling is offered only when they found nothing.
  if (phrases.length ? hits.length === 0 : hits.length < 3 || isChosungOnly(q)) {
    const alt = await didYouMean(q, viewer);
    if (alt) out.did_you_mean = alt;
  }
  laps.lap('present');
  return out;
}

/** How long each stage of a search took, in milliseconds, as the route says it in `Server-Timing` (api/app.ts). */
function stopwatch(): { laps: Record<string, number>; lap: (stage: string) => void } {
  const laps: Record<string, number> = {};
  let from = performance.now();
  return {
    laps,
    lap: (stage) => {
      const now = performance.now();
      laps[stage] = Math.round((now - from) * 10) / 10;
      from = now;
    },
  };
}

/** The kinds of page across sources that have a name of their own (i18n, page.article.pageKind.*). */
/** A post's form as its result says it (social/blog.ts, agents/params.ts POST_FORMS). */
const POST_FORM_CRUMB: Record<string, Parameters<Translate>[0]> = {
  explainer: 'page.post.form.explainer',
  howto: 'page.post.form.howto',
  checklist: 'page.post.form.checklist',
  case: 'page.post.form.case',
  compare: 'page.post.form.compare',
  faq: 'page.post.form.faq',
  background: 'page.post.form.background',
};

const PAGE_KIND_CRUMB: Record<string, Parameters<Translate>[0]> = {
  outlook_over_time: 'page.article.pageKind.outlook_over_time',
  comparison: 'page.article.pageKind.comparison',
  concept_across_sources: 'page.article.pageKind.concept_across_sources',
  change_history: 'page.article.pageKind.change_history',
  findings_across_studies: 'page.article.pageKind.findings_across_studies',
  briefing: 'page.article.pageKind.briefing',
  explainer: 'page.article.pageKind.explainer',
  roundup: 'page.article.pageKind.roundup',
};

/**
 * What a result shows of itself: the first of its fragments, in the order given, that reads as words; failing
 * that the page's own summary, which is prose; failing that the first fragment there is, figures or not.
 */
function shownOf(fragments: Array<string | undefined>, summary: string | undefined): string {
  const have = fragments.filter((f): f is string => !!f);
  // A fragment of a page's Markdown is shown as the words it is: a list's dashes and a heading's hashes taken off.
  return plainSnippet(have.find(reads) ?? summary ?? have[0] ?? '');
}

/** What `top` says about a page the viewer has already been found able to read. */
async function topPage(a: {
  id: string;
  title: string;
  kind: string;
  summary: string;
  updated_at: Date;
  topic_name: string;
}): Promise<TopPage | undefined> {
  const [text] = await sql<{ body: string; sources: number }[]>`
    select r.body, (select count(*)::int from documents d where d.id = any(r.evidence_document_ids) and ${SHOWN}) as sources
    from articles x join revisions r on r.id = x.current_revision_id where x.id = ${a.id}`;
  if (!text) return undefined;
  return {
    id: a.id,
    title: a.title,
    short_title: a.kind === 'section' || a.kind === 'changes' ? a.topic_name : a.title,
    kind: a.kind,
    lead: plainText(a.summary),
    sections: topHeadings(text.body),
    sources: text.sources,
    updated_at: a.updated_at.toISOString(),
  };
}

/**
 * Whether a suggestion is close enough to search for without asking: the name the initial
 * consonants spell, or a name one or two keystrokes away. Anything looser stays a suggestion.
 */
function plainlyMeant(q: string, suggestion: string): boolean {
  if (isChosungOnly(q)) return chosungKey(q).length >= 2 && chosungKey(suggestion).startsWith(chosungKey(q));
  const typed = jamoKey(q);
  return typed.length >= 4 && withinEdits(typed, jamoKey(suggestion), typed.length >= 9 ? 2 : 1);
}

/** The name of the condition that a title has most of the query's pairs of letters (didYouMean). */
const LETTERS = 'letters';

/**
 * Whether two texts are made of the same pairs of letters for the most part, the one and the other: a long title has
 * most pairs of letters of any question, and "Did you mean Appendix to the Rules on Mooring Fees …?" was asked back of
 * "What is the capital of France?".
 */
export const lettersAlike = (a: string, b: string): boolean =>
  diceSimilarity(bigrams(normForHash(a)), bigrams(normForHash(b))) >= 0.6;

/** A visible title or alias that is close to the query, when the query itself finds little. */
async function didYouMean(q: string, viewer: Viewer): Promise<string | undefined> {
  try {
    const res = await os<OsSearch<{ display: string }>>('POST', `/${INDEX.suggest}/_search`, {
      size: 5,
      _source: ['display'],
      query: {
        bool: {
          filter: aclFilters(viewer),
          should: [
            { match: { text: { query: q, fuzziness: 'AUTO', operator: 'and', _name: 'words' } } },
            { match: { 'text.bigram': { query: q, minimum_should_match: '70%', _name: LETTERS } } },
            // One or two keystrokes off a name ("당직근뮤"), or only its initial consonants ("ㄷㅈㄱㅁ").
            {
              fuzzy: { key_jamo: { value: jamoKey(q), fuzziness: 'AUTO', prefix_length: 2, boost: 2, _name: 'keys' } },
            },
            // The name they spell in full before a longer one that begins with them.
            ...(isChosungOnly(q) && chosungKey(q).length >= 2
              ? [
                  { prefix: { key_chosung: { value: chosungKey(q), _name: 'initials' } } },
                  { term: { key_chosung: { value: chosungKey(q), _name: 'initials' } } },
                ]
              : []),
          ],
          minimum_should_match: 1,
        },
      },
    });
    // A section is offered by its own name (indexer.ts keeps it apart from the source's title).
    const display = res.hits?.hits
      .find((h) => h.matched_queries?.some((m) => m !== LETTERS) || lettersAlike(q, h._source.display))
      ?._source.display.trim();
    return display && normName(display) !== normName(q) ? display : undefined;
  } catch {
    return undefined;
  }
}
