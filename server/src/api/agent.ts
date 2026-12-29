/**
 * The two things a chat assistant needs from the wiki: search, and open what a
 * result points to. Both run with the permissions of the person the assistant is
 * working for. They are offered over REST (`/api/agent/*`) and as MCP tools (`/mcp`).
 *
 * A page opened here is the page as data (page-record.ts), the same object as /a/<id>.json
 * and the same content as /a/<id>.md: body, the passages it cites with where each stands,
 * as of when it is, when it changed. A search gives the passages that bear on the question, each
 * saying which passages of which documents it rests on, and the pages and sources they are from
 * with the same facts in brief.
 */
import { asOfArticle, asOfDocuments } from '../as-of.ts';
import { canSee, fullestOf, restrictedIn, type Viewer } from '../auth/acl.ts';
import { untrustedNumbers } from '../compile/trust.ts';
import { config } from '../config.ts';
import { prompts, withoutPlace, words } from '../content/index.ts';
import { sql } from '../db.ts';
import type { Locale } from '../i18n/index.ts';
import { rerankEnabled } from '../llm/client.ts';
import { casesAround } from '../records/around.ts';
import { askOf } from '../search/asked.ts';
import { itemAsked } from '../search/asked-item.ts';
import { brokenOff, holeIn, type Picture, picturesIn } from '../search/beside.ts';
import { isAnnexKind } from '../search/clause.ts';
import { editionsAmong, newestFirst } from '../search/editions.ts';
import { given, namedFirst, wholeBorneOut } from '../search/given.ts';
import { ABOUT_MOST, plainText, sourceLine } from '../search/indexer.ts';
import { answeredByALine, bestLines, LINES_MOST, unitsOf } from '../search/lines.ts';
import { type Linked, type Links, linksOf } from '../search/linked.ts';
import { namesakesUp } from '../search/namesakes.ts';
import { alsoGiven, partShown, partsOf, twoParts } from '../search/parts.ts';
import { type PlaceFound, placesFound } from '../search/place-found.ts';
import { planQuestion } from '../search/plan.ts';
import { HOLDS_ALL_BONUS, holdsAll, isQuestion, judge, passageForJudge, search } from '../search/query.ts';
import { logSearch } from '../search/query-log.ts';
import { byRelevance } from '../search/ranking.ts';
import type { Degraded, FigureHit, PassageHit, SearchFilters, SearchHit } from '../search/results.ts';
import {
  firstsThenBy,
  inTurn,
  inTurnByStrength,
  placesInTurn,
  sourcesInTurn,
  type TurnFloor,
} from '../search/turns.ts';
import { passedOn, wordsShared } from '../search/unjudged.ts';
import { type Amended, amendedNote, amendmentsOf } from '../segment/amended.ts';
import { onlyNamed } from '../segment/annex.ts';
import { outlineText } from '../segment/outline.ts';
import { SAME_PLACE, SAME_PLACE_NOTE, withSamePlaces } from '../segment/same-place.ts';
import { figureForReader } from '../segment/segmenter.ts';
import { specialIn } from '../segment/special.ts';
import { rowsAsked } from '../tables/asked.ts';
import { type Catalogued, catalogued } from '../tables/catalogue.ts';
import { factLines } from '../tables/facts.ts';
import { type FromTables, reckon } from '../tables/reckon.ts';
import { used } from '../usage.ts';
import { errorMessage, log } from '../util/log.ts';
import { yearsElsewhere } from '../util/months.ts';
import { estimateTokens, normName } from '../util/text.ts';
import { comesInTime } from '../util/within-time.ts';
import { decodeEntities } from '../view/svg.ts';
import {
  type PageRecord,
  type PassageRef,
  pageFor,
  pageRecord,
  passageRefs,
  passageUrl,
  RESTRICTED,
} from './page-record.ts';
import { articlePath } from './seo.ts';
import { loadDocument } from './views.ts';

/** Passages a quoted section rests on, given with it; past these an assistant opens the page. */
const CITATIONS_PER_PASSAGE = 8;

const strip = ({ text: _text, ...p }: PassageRef & { text: string }): PassageRef => p;

/**
 * Passages asked of each result, of which the best overall are given: three for every result asked for, chosen
 * across results. Twelve of one result: where one long source holds the answer, its passages are what there is to
 * give, and with six of them an assistant's context was two thirds full while retrieval over chunks of the same
 * text filled it (docs/COMPARISON.md). Which of them are given is still the cross-encoder's to say.
 */
export const PASSAGES_PER_RESULT = 12;
const PASSAGES_GIVEN_PER_RESULT = 3;
/** Sections of pages whose citations are followed to the passages they were written from, for each thing asked. */
const SECTIONS_FOLLOWED = 4;
/** Passages of sources whose references are followed, and passages followed from each of them, each way (search/linked.ts). */
const PASSAGES_FOLLOWED = 4;
const LINKS_FOLLOWED = 4;
/** Passages followed by references for one search, at the most. */
const LINKED_MOST = 12;
/** References named beside a passage that is given, each way. */
const LINKS_NAMED = 5;
/** Under an overview, at most this many of its source's pages. */
const TOPICS_UNDER = 40;
/** For a question about a whole source: how many of the best passages are looked at for the source they are of. */
const SOURCES_LOOKED_AT = 5;

/** What a passage is given from: a result of the search, or a source reached through a page's citation. */
type From = Pick<SearchHit, 'type' | 'id' | 'title' | 'short_title' | 'kind' | 'updated_at'> &
  Partial<
    Pick<
      SearchHit,
      'part_of' | 'document_id' | 'as_of' | 'sources' | 'disagreements' | 'named' | 'page_kind' | 'restricted'
    >
  >;
export interface Given {
  /** What the last amendment did to it, for a passage of a source that an amendment changed or added (segment/amended.ts). */
  amended?: Amended;
  /** For a long passage of a source that one of its lines answers: the lines given of it (search/lines.ts, byTheirLines). */
  lined?: string;
  /** For a passage given whole that was found by a part of it (firstOnesWhole): the part, for where the whole has no room (asFound). */
  found?: Pick<PassageHit, 'text' | 'part'>;
  /** For a passage of a source: what it refers to and what refers to it (search/linked.ts). */
  links?: Links;
  /** For an article that breaks off where its source has a table that was not read (search/beside.ts, holeIn). */
  hole?: true;
  /** For what was reckoned from all the rows of a source's tables (tables/reckon.ts): it is no passage of it, and stands before those. */
  reckoned?: true;
  /** For a source named by a look at the wiki's list of them (tables/catalogue.ts): its line of that list, and no passage of it. */
  listed?: true;
  /** What whoever answers has to know of it, beside its text: that the rows it shows are a part, that they are reckoned already. */
  note?: string;
  h: From;
  p: Pick<PassageHit, 'anchor' | 'heading' | 'text'> &
    Partial<
      Pick<
        PassageHit,
        | 'segment_id'
        | 'relevance'
        | 'stands'
        | 'figure'
        | 'source'
        | 'part'
        | 'cites'
        | 'about'
        | 'marked'
        | 'named'
        | 'asked'
        | 'defines'
      >
    >;
  /** Where the search put it: its result's place, and its own among that result's passages. */
  place: number;
  n: number;
  /** Whether it holds every word of a search for words (search/query.ts, holdsAll). */
  holds?: boolean;
}
/** A passage's name: a passage of a source, a section of a page, or (with no anchor) the page's own lead. */
const refOf = (x: Given) =>
  x.p.segment_id
    ? `segment:${x.p.segment_id}`
    : x.p.anchor
      ? `${x.h.type}:${x.h.id}#${x.p.anchor}`
      : `${x.h.type}:${x.h.id}`;
const keyOf = (h: From) => `${h.type}:${h.id}`;
/** The passages of sources a passage rests on: itself, for a passage of a source; for a section of a page, or the part of it given, those it cites. */
const citedBy = (x: Given): string[] => (x.p.segment_id ? [x.p.segment_id] : (x.p.cites ?? []));
/** How well a passage answers its search: as the cross-encoder judged it, a little more where it holds every word of a search for words (search/query.ts, holdsAll). */
const answers = (x: Given): number | undefined =>
  x.p.relevance === undefined ? undefined : x.p.relevance + (x.holds ? HOLDS_ALL_BONUS : 0);
/** How well a list holds a passage, for taking turns: the part a query points at is held as well as can be. */
const strengthOf = (x: Given) => (x.p.asked && x.p.relevance !== undefined ? 1 : answers(x));
/** The best passage of the best result, a passage of a source: what the search as a whole puts first. */
const leads = (x: Given) => x.place === 0 && x.n === 0 && !!x.p.segment_id;
/**
 * Best first. Of passages nobody judged, the best one of the best result, and then each by how it stood itself in the
 * lists the searches brought (`PassageHit.stands`), not by the place of its source: taken source by source, the
 * twelve passages of the first filled what an answer is written from. Measured without a cross-encoder on 240
 * questions about a cell of a table, the row was in what was given for 92% of them where it had been for 83%, and on
 * 236 questions as people ask them, the place of the answer for 88% where it had been for 84%.
 */
const bestFirst = byRelevance<Given>(
  answers,
  (a, b) =>
    Number(leads(b)) - Number(leads(a)) || (b.p.stands ?? 0) - (a.p.stands ?? 0) || a.place - b.place || a.n - b.n,
);

/** Pictures a search found by their words, at the most, given when nothing judged which pictures answer. */
const PICTURES_UNJUDGED = 4;

/** The pictures a search found by their words, as passages of their sources, those not given already. */
function picturesFound(figures: readonly FigureHit[], have: readonly Given[]): Given[] {
  const given = new Set(have.flatMap((x) => (x.p.segment_id ? [x.p.segment_id] : [])));
  return figures
    .filter((f) => !given.has(f.segment_id))
    .slice(0, PICTURES_UNJUDGED)
    .map((f, k) => ({
      h: {
        type: 'document' as const,
        id: f.document_id,
        title: f.document_title,
        short_title: f.document_title,
        kind: 'source',
        updated_at: null,
        as_of: null,
      },
      p: {
        anchor: f.segment_id,
        heading: f.label,
        // The caption or what the picture was read to show, as words (the snippet is marked-up HTML).
        text: decodeEntities(f.snippet.replace(/<\/?mark>/g, '')),
        segment_id: f.segment_id,
        figure: true,
      },
      place: 2000 + k,
      n: 1,
    }));
}

/**
 * The passages the best sections of pages were written from, and those the best passages of sources refer to or are
 * referred to by, judged against the query like any other.
 *
 * A page is also an index into its sources: a section that answers a question names, line by line, the
 * passages that say so, and those may stand anywhere (two chapters of one document, three documents) and
 * in words the question does not use. Following the citations brings in passages the search itself did not
 * find, with the exact wording, figures and place that a section only reports. Each is judged by the
 * cross-encoder and takes the place that earns it; with no cross-encoder nothing is followed, because
 * nothing would say where a followed passage belongs. Undefined when the cross-encoder was asked and did
 * not answer.
 *
 * Sources lead to one another as well: an act's article names the decree that sets the detail, a directive names the
 * article it applies, a ruling names both (search/linked.ts). What the best passages refer to, and what refers to
 * them from other sources, is read too: it is about the same thing by their own word, whatever words it uses.
 */
async function followCitations(viewer: Viewer, q: string, list: Given[]): Promise<Given[] | undefined> {
  if (!rerankEnabled()) return [];
  const have = new Set(list.flatMap((x) => (x.p.segment_id ? [x.p.segment_id] : [])));
  const sections = list.filter((x) => !x.p.segment_id && x.p.relevance !== undefined).slice(0, SECTIONS_FOLLOWED);
  const wanted = [
    ...new Set([
      ...sections.flatMap((x) => citedBy(x).slice(0, CITATIONS_PER_PASSAGE)),
      ...(await linkedFrom(viewer, list, have)),
    ]),
  ];
  const pieces = await piecesOf(viewer, wanted, have);
  if (pieces.length === 0) return [];
  // Read with what the last amendment did to it, as the search reads its own passages (search/query.ts, deepen).
  const amended = await amendmentsOf([...new Set(pieces.map((x) => x.r.id))]);
  const noted = (id: string) => (amended.has(id) ? `\n${amendedNote(amended.get(id)!)}` : '');
  const judged = await judge(
    q,
    pieces.map((x) => `${pieceForJudge(x)}${noted(x.r.id)}`),
    true,
  );
  if (!judged) return undefined;
  return bestPieces(pieces, judged).map((x) => ({
    ...x.given,
    p: { ...x.given.p, relevance: Number(x.score.toFixed(4)) },
  }));
}

/** Sections whose citations are followed where nobody judged them (search/unjudged.ts). */
const SECTIONS_PASSED_ON = 16;

/**
 * What a search found when no cross-encoder judged it, each passage a section cites with what the section earned passed
 * on to it (search/unjudged.ts): those found already stand higher for it, and the others are brought in.
 */
async function withTheirSources(viewer: Viewer, q: string, list: Given[]): Promise<Given[]> {
  const sections = list.filter((x) => !x.p.segment_id && x.p.stands).slice(0, SECTIONS_PASSED_ON);
  const citing = sections.map((x) => ({ stands: x.p.stands!, cites: citedBy(x).slice(0, CITATIONS_PER_PASSAGE) }));
  const cited = new Set(citing.flatMap((c) => c.cites));
  if (cited.size === 0) return list;
  const own = list.filter((x) => x.p.segment_id && cited.has(x.p.segment_id));
  const have = new Set(list.flatMap((x) => (x.p.segment_id ? [x.p.segment_id] : [])));
  const pieces = await piecesOf(viewer, [...cited], have);
  const shared = wordsShared(q, [
    ...own.map((x) => `${x.h.title}\n${x.p.heading}\n${x.p.text}`),
    ...pieces.map(pieceForJudge),
  ]);
  const brought = bestPieces(pieces, shared.slice(own.length));
  const earned = passedOn(
    citing,
    new Map([
      ...brought.map((x) => [x.given.p.segment_id!, x.score] as const),
      ...own.map((x, i) => [x.p.segment_id!, shared[i]!] as const),
    ]),
  );
  const more = (x: Given): Given => {
    const by = x.p.segment_id ? earned.get(x.p.segment_id) : undefined;
    return by ? { ...x, p: { ...x.p, stands: (x.p.stands ?? 0) + by } } : x;
  };
  return [...list, ...brought.map((x) => x.given)].map(more).sort(bestFirst);
}

/** A passage reached through a citation or a reference, or one part of a long one, as the search reads it (search/parts.ts). */
interface Piece {
  r: {
    id: string;
    document_id: string;
    title: string;
    label: string;
    kind: string;
  };
  part: ReturnType<typeof partsOf>[number];
  source: string | undefined;
  about: string[] | undefined;
  as_of: string | null;
}

/** The passages of these ids that this reader may read and has not got, part by part. */
async function piecesOf(viewer: Viewer, wanted: string[], have: ReadonlySet<string>): Promise<Piece[]> {
  if (wanted.length === 0) return [];
  // As each passage stands now (a file read again may have cut it anew), in its source's edition in force.
  const rows = await sql<
    {
      id: string;
      document_id: string;
      title: string;
      issuer: string | null;
      audience_id: string;
      level: number;
      label: string;
      text: string;
      kind: string;
      about: string[] | null;
    }[]
  >`
    select distinct on (s.id) s.id, s.document_id, d.title, d.issuer, d.audience_id, d.level, vs.label, s.text, s.kind,
           -- What the sections of its own source say it is about, as the index has it (search/indexer.ts, aboutOf).
           (select array_agg(distinct t.name) from topic_evidence te join topics t on t.id = te.topic_id
             where te.segment_id = s.id and t.document_id = s.document_id and t.kind = 'section' and t.status = 'active') as about
    from unnest(${wanted}::text[]) as c(id)
    join segments s on s.id = passage_now(c.id)
    join documents d on d.id = s.document_id
    join version_segments vs on vs.segment_id = s.id and vs.version_id = d.current_version_id
    -- A picture with nothing to learn from is not offered, whoever cites it (search/indexer.ts).
    where s.kind <> 'figure' or s.material
    order by s.id`;
  const fresh = rows.filter(
    (r) => !have.has(r.id) && canSee(viewer, { required_audiences: [r.audience_id], level: r.level }),
  );
  if (fresh.length === 0) return [];
  const asOf = await asOfDocuments(fresh.map((r) => r.document_id));
  // A long passage is read part by part, as the search reads it (search/parts.ts), and given by the part that answers best.
  return fresh.flatMap((r) =>
    partsOf(r.text).map((part) => ({
      r,
      part,
      source: sourceLine(r.issuer ? [r.issuer] : [], asOf.get(r.document_id)) || undefined,
      about: r.about && r.about.length <= ABOUT_MOST ? r.about : undefined,
      as_of: asOf.get(r.document_id) ?? null,
    })),
  );
}

const pieceForJudge = (x: Piece): string =>
  passageForJudge(x.r.title, {
    heading: x.r.label,
    text: x.part.text,
    ...(x.source ? { source: x.source } : {}),
    ...(x.about ? { about: x.about } : {}),
  });

/** Each passage by its best part, and the part found about as good with it (search/parts.ts, alsoGiven), with the best part's score. */
function bestPieces(pieces: readonly Piece[], scores: readonly number[]): Array<{ given: Given; score: number }> {
  const best = new Map<string, { i: number; next?: number }>();
  pieces.forEach((x, i) => {
    const b = best.get(x.r.id);
    if (!b) best.set(x.r.id, { i });
    else if (scores[i]! > scores[b.i]!) best.set(x.r.id, { i, next: b.i });
    else if (b.next === undefined || scores[i]! > scores[b.next]!) b.next = i;
  });
  return [...best.values()].map(({ i, next }, at) => {
    const { r, part, source, about, as_of } = pieces[i]!;
    const other = next !== undefined && alsoGiven(scores[i], scores[next]) ? pieces[next]!.part : undefined;
    const shown = other
      ? twoParts(part, other, part.n)
      : { text: part.text, ...(part.n > 1 ? { part: { k: part.k, n: part.n } } : {}) };
    return {
      score: scores[i]!,
      given: {
        h: {
          type: 'document' as const,
          id: r.document_id,
          title: r.title,
          short_title: r.title,
          kind: 'source',
          updated_at: null,
          as_of,
        },
        p: {
          anchor: r.id,
          heading: r.label,
          text: shown.text,
          segment_id: r.id,
          ...(shown.part ? { part: shown.part } : {}),
          ...(r.kind === 'figure' ? { figure: true } : {}),
          ...(source ? { source } : {}),
          ...(about ? { about } : {}),
        },
        // After what the search found itself, where nothing says otherwise; never a result's first passage.
        place: 1000 + at,
        n: 1,
      },
    };
  });
}

/** The passages the best passages of sources found refer to, and those of other sources that refer to them, in turn. */
async function linkedFrom(viewer: Viewer, list: Given[], have: ReadonlySet<string>): Promise<string[]> {
  const best = list
    .filter((x) => x.p.segment_id && !x.p.figure && (x.p.asked || (x.p.relevance ?? 0) >= config.rerank.minScore))
    .slice(0, PASSAGES_FOLLOWED);
  const links = await linksOf(
    viewer,
    best.map((x) => x.p.segment_id!),
  ).catch(() => new Map<string, Links>());
  const turns = best.flatMap((x) => {
    const l = links.get(x.p.segment_id!);
    if (!l) return [];
    return [l.to.slice(0, LINKS_FOLLOWED), l.from.filter((f) => f.document_id !== x.h.id).slice(0, LINKS_FOLLOWED)];
  });
  return inTurn(turns, (l) => l.segment_id, LINKED_MOST)
    .map((l) => l.segment_id)
    .filter((id) => !have.has(id));
}

/**
 * A question about a whole source is given the source part by part: its overview's lead, its table of
 * contents (the names of its passages, in order), then the lead of every page written from the same
 * source, in the source's order, and after them the passages as they were judged.
 *
 * "What does this instruction lay down?" is answered by no two or three passages that happen to share
 * its words, but by the document as someone already put it in order. This is what a wiki has that a
 * pile of passages has not, and it costs nothing at the time of asking: the leads of a source's pages
 * are a summary of it that was written, checked and cited when the pages were. Measured
 * (docs/COMPARISON.md), answers to such questions covered half as much again of the document as answers
 * from retrieved chunks.
 *
 * Whether a question is about a whole source is for the model that reads the question to say (`whole`,
 * search/plan.ts): when it says so, the source is the one the best passage is from, or is from a page of;
 * when it says not, nothing is put before the passages. Where nobody said (a few words, no model, a late
 * answer, an assistant that phrases its own searches), an overview page standing first is taken to mean it, unless
 * what stands first is one section of it: an overview whose section on a decree's amendments names a librarian was
 * taken for a question about the whole decree, and thirty leads of its pages were given in place of his row.
 *
 * The model's word is checked against the cross-encoder's (wholeStands): a question about a whole source
 * is one its overview answers about as well as any single passage does. Asked "what are this service's
 * main features?", the model said the whole document was meant; the cross-encoder gave the passage that
 * lists them 0.97 and the overview's lead next to nothing, and the answer was in that passage. Measured on
 * questions people wrote (docs/COMPARISON.md), a quarter of those the model read as whole were of this kind.
 *
 * Only a whole source is given this way. A page on one subject whose lead is the best passage was given
 * whole for a while; measured, its sections crowded out the passages that held the particular thing asked.
 */
async function sourceInParts(viewer: Viewer, q: string, list: Given[], whole: boolean | undefined): Promise<Given[]> {
  // The model read the question and it asks for something in particular: the passages as they were judged.
  if (whole === false) return list;
  const first = list[0];
  let overview: (From & { lead?: string }) | undefined =
    whole === undefined && first && first.h.type === 'article' && first.h.kind === 'doc' && !first.p.segment_id
      ? first.h
      : undefined;
  // Asked about a whole source: the one the best passage is from, or is a page of. A page across several sources (a concept)
  // is of no one source, and the passage after it is looked at.
  if (whole) {
    const tried = new Set<string>();
    for (const x of list.slice(0, SOURCES_LOOKED_AT)) {
      if (tried.has(keyOf(x.h))) continue;
      tried.add(keyOf(x.h));
      overview = await overviewOf(viewer, x.h);
      if (overview) break;
    }
  }
  if (!overview) return list;
  const lead =
    list.find((x) => x.h.type === 'article' && x.h.id === overview.id && !x.p.segment_id && !x.p.anchor) ??
    (overview.lead ? { h: overview, p: { anchor: '', heading: '', text: overview.lead }, place: 0, n: 0 } : undefined);
  // Found by a section of its own, with a lead that says nothing to the question: the section is the answer, not the source.
  if (!lead && whole === undefined) return list;
  if (lead && !(await wholeStands(q, lead, list, whole === undefined))) return list;
  const place = lead?.place ?? 0;
  const [outline, under] = await Promise.all([outlineOf(viewer, overview, place), topicLeads(viewer, overview, place)]);
  const head = [...(lead ? [lead] : []), ...(outline ? [outline] : []), ...under];
  if (head.length <= (lead ? 1 : 0)) return list;
  const shown = new Set(head.map(refOf));
  return [...head, ...list.filter((x) => !shown.has(refOf(x)))];
}

/**
 * Whether the cross-encoder bears out that a question is about a whole source (search/given.ts, wholeBorneOut):
 * what it made of the overview's lead, beside the best passage of any source. A lead that was not among the
 * results is read now, as the search reads a page's lead. `unsaid`: nobody read the question, so a section of a page
 * that answers better than the lead says as well that something in particular is asked.
 */
async function wholeStands(q: string, lead: Given, list: Given[], unsaid: boolean): Promise<boolean> {
  const judged = list.flatMap((x) =>
    (x.p.segment_id || (unsaid && x.p.anchor)) && x.p.relevance !== undefined ? [x.p.relevance] : [],
  );
  if (judged.length === 0) return true;
  const own =
    lead.p.relevance ??
    (rerankEnabled() ? (await judge(q, [`${lead.h.title}\n${lead.p.text}`], true))?.[0] : undefined);
  return wholeBorneOut(own, Math.max(...judged));
}

/**
 * The source of an overview page as its own table of contents (segment/outline.ts): the names of its passages
 * in its order, under its chapters. It stands for the source itself (`document:<id>`), which `open` gives with
 * every passage. Nothing for a reader who may read the page but not the source.
 */
async function outlineOf(viewer: Viewer, overview: From, place: number): Promise<Given | undefined> {
  const rows = await sql<
    {
      id: string;
      title: string;
      audience_id: string;
      level: number;
      label: string;
      path: string[];
      page_start: number | null;
      page_end: number | null;
    }[]
  >`
    select d.id, d.title, d.audience_id, d.level, vs.label, vs.path, vs.page_start, vs.page_end
    from articles o join topics ot on ot.id = o.topic_id join documents d on d.id = ot.document_id
    join version_segments vs on vs.version_id = d.current_version_id join segments s on s.id = vs.segment_id
    where o.id = ${overview.id} and s.material and s.kind <> 'figure'
    order by vs.ordinal`;
  const d = rows[0];
  if (!d || !canSee(viewer, { required_audiences: [d.audience_id], level: d.level })) return undefined;
  const text = outlineText(
    rows.map((r) => {
      const name = withoutPlace(r.label, r.page_start, r.page_end);
      return {
        label: name,
        path: r.path,
        ...(name !== r.label && r.page_start !== null
          ? { pages: { from: r.page_start, to: r.page_end ?? r.page_start } }
          : {}),
      };
    }),
    (label, from, to) => words.segment.under(label, words.segment.pages(from, to)),
  );
  if (!text) return undefined;
  return {
    h: {
      type: 'document',
      id: d.id,
      title: d.title,
      short_title: d.title,
      kind: 'source',
      updated_at: null,
      as_of: overview.as_of ?? null,
    },
    p: { anchor: '', heading: words.contents, text },
    place,
    n: 0,
  };
}

/**
 * What counts as one source when the sources of a question take turns (`across`, search/plan.ts): a source and
 * the pages written from it alone are one; a page across sources is one of its own.
 */
const sourceOf = ({ h }: Pick<Given, 'h'>): string => {
  if (h.type === 'document') return `document:${h.id}`;
  if (h.document_id) return `document:${h.document_id}`;
  // Of a source that is not shown, whose id no hit says: its page, and the pages that are part of it.
  const whole = h.kind === 'doc' ? h.title : h.part_of;
  return whole ? `part of ${whole}` : keyOf(h);
};

/** The overview page of the source a passage is from, or is from a page of, as this reader may read it; none for a page across sources. */
async function overviewOf(viewer: Viewer, hit: From): Promise<(From & { lead?: string }) | undefined> {
  if (hit.type === 'article' && hit.kind === 'doc') return hit;
  const rows = await sql<
    { id: string; title: string; summary: string; required_audiences: string[]; level: number; updated_at: Date }[]
  >`
    select a.id, a.title, a.summary, a.required_audiences, a.level, a.updated_at
    from topics t join articles a on a.topic_id = t.id and a.status <> 'retired' and a.current_revision_id is not null
    where t.kind = 'doc' and t.status = 'active'
      and t.document_id = ${hit.type === 'document' ? hit.id : sql`(select st.document_id from articles sa join topics st on st.id = sa.topic_id where sa.id = ${hit.id})`}`;
  const a = fullestOf(rows.filter((r) => canSee(viewer, r)));
  if (!a) return undefined;
  return {
    type: 'article',
    id: a.id,
    title: a.title,
    short_title: a.title,
    kind: 'doc',
    updated_at: a.updated_at.toISOString(),
    as_of: await asOfArticle(a.id),
    lead: plainText(a.summary),
  };
}

/** The lead of every page written from the same source as an overview page, in the source's order: the source, part by part. */
async function topicLeads(viewer: Viewer, overview: From, place: number): Promise<Given[]> {
  const rows = await sql<
    {
      id: string;
      title: string;
      name: string;
      summary: string;
      topic_id: string;
      required_audiences: string[];
      level: number;
      updated_at: Date;
      doc_title: string;
    }[]
  >`
    select a.id, a.title, t.name, a.summary, a.topic_id, a.required_audiences, a.level, a.updated_at, d.title as doc_title
    from articles o join topics ot on ot.id = o.topic_id join documents d on d.id = ot.document_id
    join topics t on t.document_id = d.id and t.kind = 'section' and t.status = 'active'
    join articles a on a.topic_id = t.id and a.status <> 'retired' and a.current_revision_id is not null and a.summary <> ''
    where o.id = ${overview.id}
    order by (select min(vs.ordinal) from topic_evidence te join version_segments vs on vs.segment_id = te.segment_id and vs.version_id = d.current_version_id where te.topic_id = t.id) nulls last, t.created_at, t.id`;
  // One page for each topic: the variant written from the most sources that this reader may read.
  const byTopic = new Map<string, Array<(typeof rows)[number]>>();
  for (const r of rows.filter((x) => canSee(viewer, x)))
    byTopic.set(r.topic_id, [...(byTopic.get(r.topic_id) ?? []), r]);
  return [...byTopic.values()].slice(0, TOPICS_UNDER).map((variants, i): Given => {
    const a = fullestOf(variants)!;
    return {
      h: {
        type: 'article',
        id: a.id,
        title: a.title,
        short_title: a.name,
        kind: 'section',
        updated_at: a.updated_at.toISOString(),
        part_of: a.doc_title,
        as_of: overview.as_of ?? null,
      },
      p: { anchor: '', heading: '', text: plainText(a.summary) },
      place,
      n: i + 1,
    };
  });
}

/**
 * The passages that bear on a question, best first, whichever page or source each is from: what an
 * assistant is given (agentSearch) and what the wiki's own answer above the results is written from.
 *
 * They are one list because whoever answers reads from the top until its context is full. A list of
 * results, each with its own passages, puts the second and third passage of the first result before
 * the best passage of the next; measured (docs/COMPARISON.md), that order left the passage holding
 * the answer out of the context more often than plain retrieval over chunks did. The order is the
 * cross-encoder's where one is configured (`relevance`), and the search's own otherwise. A question
 * that asks several things is searched once per thing (search/plan.ts) and the lists are taken in
 * turn: the best passage for each thing, then the second for each. The citations of the best
 * sections of pages are followed to the passages they were written from (followCitations), a
 * passage an amendment changed comes with what it said before (segment/amended.ts), and where the
 * question says which source its answer is to come from, that source is searched on its own as well
 * and its passages lead (search/plan.ts, `named`).
 */
export async function passagesFor(
  viewer: Viewer,
  q: string,
  o: {
    size: number;
    filters?: SearchFilters;
    record?: boolean;
    locale?: Locale;
    plan?: boolean;
    question?: string;
    /** False: the list of the sources itself is not asked. */
    listed?: boolean;
    /** False: nothing is reckoned, neither from that list nor from the tables of the sources found. */
    tables?: boolean;
  },
) {
  const asked = o.question ?? q;
  // Of the list of the sources itself (tables/catalogue.ts): asked beside the search.
  const listed = o.filters || o.listed === false || o.tables === false ? undefined : listedFor(viewer, asked);
  const [{ lists, searches, whole, brief, ...found }, places] = await Promise.all([
    listsFor(viewer, q, o),
    o.filters ? [] : placesIn(viewer, [q, o.question]),
  ]);
  const passages = await givenOf(lists, { searches, whole, brief, size: o.size, question: q });
  const [all, tables] = await Promise.all([
    withNamesakes(passages, asked)
      .then((list) => connected(viewer, withPlaces(places, list, asked)))
      .then((list) => withBeside(viewer, list, asked)),
    reckon(o.tables === false ? '' : asked, passages.slice(0, RECKONED_OF).flatMap(documentsOf)),
  ]);
  const { found: catalogue, late } = (await listed?.()) ?? {};
  const given = withItems(
    await withCases(
      await withCounts(withReckoned(all, catalogue?.overall ? { ...tables, reckoned: [] } : tables), asked),
    ),
    asked,
  );
  return {
    searches,
    ...found,
    degraded: late ? [...found.degraded, 'lists' as const].sort() : found.degraded,
    // What is reckoned from the list is a list as often as a name.
    brief: catalogue ? false : brief,
    places,
    ...(catalogue ? { catalogue: NOTES[catalogue.of].note(catalogue.text) } : {}),
    groups: catalogue?.groups,
    passages: catalogue ? withSources(given, catalogue) : given,
  };
}

/** How whoever answers is told what came of the list, by what it is of. */
const NOTES = { sources: prompts.catalogue, cases: prompts.catalogue.cases, people: prompts.people.told };

/**
 * How long the list of sources is waited for once the search is done: until it is known whether the question is one for
 * it, and then until it has its answer. Without that answer such a question is told from passages that happen to use its
 * words, so it is worth the seconds. Any other question is known to be one in the time the search takes (1.1 s, 1.7 s
 * for one in ten) and is not kept waiting: what is not known by then is most often a query being written.
 */
const CATALOGUE_ASKED_MS = 3500;
const CATALOGUE_FOUND_MS = 10_500;
/** What came of the lists, or that they were late: told from the passages alone, a count is a guess and the newest is the newest of ten. */
function listedFor(viewer: Viewer, question: string): () => Promise<{ found?: Catalogued; late?: true }> {
  let coming!: () => void;
  const known = new Promise<void>((ok) => {
    coming = ok;
  });
  const found = catalogued(viewer, question, coming);
  return () => comesInTime(found, known, { coming: CATALOGUE_ASKED_MS, there: CATALOGUE_FOUND_MS });
}

/** The sources a look at the list named, each by its line of it, before the passages: they are what the answer is about, to be cited and opened. */
function withSources(list: Given[], { sources }: Catalogued): Given[] {
  const own = sources.map(
    (s, n): Given => ({
      h: {
        type: 'document',
        id: s.id,
        title: s.title,
        short_title: s.title,
        kind: 'source',
        updated_at: null,
        as_of: s.as_of,
      },
      p: {
        anchor: '',
        heading: '',
        text: s.record,
        ...([s.issuer, s.as_of].some(Boolean) ? { source: [s.issuer, s.as_of].filter(Boolean).join(', ') } : {}),
      },
      listed: true,
      place: -1,
      n,
    }),
  );
  return [...own, ...list];
}

/** Of the passages given, the first this many that show a table are counted. */
const COUNTED_OF = 4;

/**
 * What code counted of the tables given first, told with each (tables/facts.ts). A model that reads fifteen rows says that
 * seven airports are civil and lists eight, and takes the last quarter for the largest: of 89 questions of how many and
 * which is the most, asked of tables one passage shows whole, a third were answered wrong, half of those from the very table.
 * With it the rows the question names, each cell with its column (tables/asked.ts).
 */
async function withCounts(list: Given[], asked: string): Promise<Given[]> {
  const shown = list
    .filter((x) => x.p.segment_id && !x.p.figure && !x.reckoned && x.p.text.includes('|'))
    .slice(0, COUNTED_OF);
  if (!shown.length || !config.tables.on) return list;
  const ids = shown.map((x) => x.p.segment_id!);
  const [rows, unsure] = await Promise.all([
    sql<{ id: string; label: string; text: string }[]>`
      select distinct on (s.id) s.id, vs.label, s.text
      from segments s join documents d on d.id = s.document_id
      join version_segments vs on vs.segment_id = s.id and vs.version_id = d.current_version_id
      where s.id = any(${ids}) order by s.id`,
    untrustedNumbers(ids),
  ]);
  const sure = new Map(rows.filter((r) => !unsure.has(r.id)).map((r) => [r.id, r] as const));
  return list.map((x) => {
    const table = shown.includes(x) ? sure.get(x.p.segment_id!) : undefined;
    if (!table) return x;
    const facts = factLines(table, words.parse.facts, asked);
    const named = rowsAsked(table, asked);
    const told = [
      ...(facts.length ? [prompts.table.counted(x.h.title, x.p.heading, facts)] : []),
      ...(named.length ? [prompts.table.row(x.h.title, x.p.heading, named)] : []),
    ];
    return told.length ? { ...x, note: [x.note, ...told].filter(Boolean).join('\n') } : x;
  });
}

/** Each passage of a source that tells several cases with the one it is of, and so each section of a page written from one of them (records/around.ts). */
async function withCases(list: Given[]): Promise<Given[]> {
  const around = await casesAround(
    list.flatMap((x) => (x.p.figure ? [] : citedBy(x))),
    { toTell: true },
  );
  if (around.size === 0) return list;
  return list.map((x) => {
    const cites = x.p.figure ? [] : citedBy(x);
    const told = cites.flatMap((id) => around.get(id) ?? []);
    const [c] = told;
    // A section drawn from two of them, or mostly from elsewhere, is of none.
    if (!c || told.length * 2 <= cites.length || told.some((o) => o.id !== c.id)) return x;
    const raised = [c.raised_on, c.raised_by].filter(Boolean).join(' ');
    const dealt = [c.outcome_on, c.handled_by].filter(Boolean).join(' ');
    if (!raised && !dealt) return x;
    return { ...x, note: [x.note, prompts.answer.ofCase(c.title, raised, dealt)].filter(Boolean).join('\n') };
  });
}

/** Of the passages given, the first this many are looked at for the item of a list that the question describes. */
const ITEMS_OF = 4;
/** With each, the item the question describes and the sentence that item hangs from (search/asked-item.ts). */
const withItems = (list: Given[], asked: string): Given[] =>
  list.map((x, i) => {
    const said = i < ITEMS_OF && !x.p.figure && !x.reckoned ? itemAsked(textGiven(x).text, asked) : undefined;
    if (!said) return x;
    return { ...x, note: [x.note, prompts.table.item(x.h.title, x.p.heading, said)].filter(Boolean).join('\n') };
  });

/** The spreadsheets whose tables a question may be reckoned from are those among the first this many passages. */
const RECKONED_OF = 6;
/** Passages of rows given beside what was reckoned from their table, at the most. */
const ROWS_BESIDE = 2;
/** The source a passage is of, or the one its page is written from. */
const documentsOf = (x: Given): string[] =>
  x.h.type === 'document' ? [x.h.id] : x.h.document_id ? [x.h.document_id] : [];

/** What was reckoned from whole tables before what was found of them; and where a table's rows are given in part, the word that they are. */
function withReckoned(list: Given[], { reckoned, parts }: FromTables): Given[] {
  const own = reckoned.map((r, n): Given => {
    const from = list.find((x) => x.h.type === 'document' && x.h.id === r.document_id);
    return {
      h: from?.h ?? {
        type: 'document',
        id: r.document_id,
        title: r.title,
        short_title: r.title,
        kind: 'source',
        updated_at: null,
        as_of: null,
      },
      p: {
        anchor: '',
        heading: r.sheet,
        text: r.text,
        ...(from?.p.source ? { source: from.p.source } : {}),
        ...(list[0]?.p.relevance === undefined ? {} : { relevance: list[0].p.relevance }),
      },
      reckoned: true,
      note: prompts.table.first(r.title),
      place: -1,
      n,
    };
  });
  const done = new Set(reckoned.map((r) => r.document_id));
  // Rows of a table reckoned as a whole say little beside it, and a dozen passages of them leave no room for other sources.
  let kept = 0;
  const others = list.filter((x) => !(done.has(x.h.id) && parts.has(x.p.segment_id ?? '')) || ++kept <= ROWS_BESIDE);
  return [
    ...own,
    ...others.map((x) =>
      x.p.segment_id && parts.has(x.p.segment_id) && !done.has(x.h.id)
        ? { ...x, note: prompts.table.part(x.h.title) }
        : x,
    ),
  ];
}

/**
 * The articles of other sources headed as one of the first is, where the question names it (search/namesakes.ts); none
 * where a source was named. They come whole, as the first ones do: which half of an article answers is the guess of a
 * ranking that had put it twentieth, and "all the grounds for a leave" are in both.
 */
export async function withNamesakes(list: Given[], asked: string): Promise<Given[]> {
  if (list.some((x) => x.h.named || x.p.named)) return list;
  const all = namesakesUp(list, asked, {
    label: (x) => (x.p.segment_id && !x.p.figure ? x.p.heading : undefined),
    source: sourceOf,
  });
  const places = new Map(list.map((x, i) => [x, i]));
  return inWhole(all, (x, i) => i < places.get(x)!);
}

/** Said with an article whose table is not in the wiki: a model otherwise answers from the article that is nearest to it. */
export const HOLE_NOTE =
  'It breaks off here: the table or drawing its source has after "as follows" was not read into the wiki. Say that it is not here and is in the original file, and do not tell what it would say.';

/** Of the passages given, the first this many are looked at for what stands beside them; and how much is brought in, at most. */
const BESIDE_OF = 8;
const BESIDE_MOST = 3;

/**
 * What a passage given does not say by itself, set after it: the picture an article breaks off at ("as follows:", and a
 * table the source prints as an image), and the special rule that holds in its place for some cases or some years
 * (search/linked.ts, `special`), where the question is about what that rule is special in. A search for the question's
 * words finds the general rule, says fifty, and is wrong until the years the decree names have passed.
 */
async function withBeside(viewer: Viewer, given: Given[], question: string): Promise<Given[]> {
  let list = given;
  let top = list.slice(0, BESIDE_OF);
  const cited = [...new Set(top.flatMap((x) => (x.p.figure ? [] : citedBy(x))))];
  if (cited.length === 0) return list;
  const [pictures, links] = await Promise.all([
    picturesIn(
      top.flatMap((x) => (x.p.segment_id && !x.p.figure && brokenOff(x.p.text) !== undefined ? [x.p.segment_id] : [])),
    ),
    linksOf(viewer, cited, { to: 1, from: BESIDE_MOST }),
  ]).catch((): [Map<string, Picture[]>, Map<string, Links>] => [new Map(), new Map()]);
  // Where nothing the wiki holds goes there, that is said with it.
  const told = (x: Given): Given =>
    x.p.segment_id && !x.p.figure && holeIn(x.p.heading, x.p.text, pictures.has(x.p.segment_id)) !== undefined
      ? { ...x, hole: true }
      : x;
  top = top.map(told);
  list = [...top, ...list.slice(BESIDE_OF)];
  const asked = normName(question);
  const special = (id: string) =>
    (links.get(id)?.from ?? []).filter((l) => l.special && specialIn(l.label)?.some((w) => asked.includes(w)));
  const have = new Set(list.flatMap((x) => (x.p.segment_id ? [x.p.segment_id] : [])));
  const wanted = new Map<string, { after: Given; figure: boolean }>();
  for (const x of top) {
    for (const p of x.p.segment_id ? (pictures.get(x.p.segment_id) ?? []) : [])
      if (!have.has(p.segment_id)) wanted.set(p.segment_id, { after: x, figure: true });
    // One that was found, further down, comes up to the rule it changes.
    for (const l of x.p.figure ? [] : citedBy(x).flatMap(special))
      if (!wanted.has(l.segment_id) && !top.some((y) => y.p.segment_id === l.segment_id))
        wanted.set(l.segment_id, { after: x, figure: false });
  }
  if (wanted.size === 0) return list;
  const brought = await passagesNamed(viewer, [...wanted.keys()].slice(0, BESIDE_MOST));
  const set = new Set(brought.map((b) => b.p.segment_id));
  const rest = list.filter((x) => !x.p.segment_id || !set.has(x.p.segment_id));
  return rest.flatMap((x) => [
    x,
    ...brought
      .filter((b) => wanted.get(b.p.segment_id!)?.after === x)
      .map((b): Given => ({ ...b, place: x.place, n: x.n, p: { ...b.p, relevance: x.p.relevance } })),
  ]);
}

/** Passages of sources by their ids, as this reader may read them, ready to be given. */
async function passagesNamed(viewer: Viewer, ids: string[]): Promise<Given[]> {
  const rows = await sql<
    {
      segment_id: string;
      label: string;
      text: string;
      kind: string;
      document_id: string;
      title: string;
      issuer: string | null;
      audience_id: string;
      level: number;
    }[]
  >`
    select vs.segment_id, vs.label, s.text, s.kind, d.id as document_id, d.title, d.issuer, d.audience_id, d.level
    from documents d join version_segments vs on vs.version_id = d.current_version_id join segments s on s.id = vs.segment_id
    where vs.segment_id = any(${ids})`;
  const may = rows.filter((r) => canSee(viewer, { required_audiences: [r.audience_id], level: r.level }));
  const asOf = await asOfDocuments([...new Set(may.map((r) => r.document_id))]);
  return may.map((r): Given => {
    const at = asOf.get(r.document_id) ?? null;
    const source = sourceLine(r.issuer ? [r.issuer] : [], at);
    return {
      h: {
        type: 'document',
        id: r.document_id,
        title: r.title,
        short_title: r.title,
        kind: 'source',
        updated_at: null,
        as_of: at,
      },
      p: {
        anchor: r.segment_id,
        heading: r.label,
        text: r.text,
        segment_id: r.segment_id,
        ...(r.kind === 'figure' ? { figure: true } : {}),
        ...(source ? { source } : {}),
      },
      place: 0,
      n: 0,
    };
  });
}

/** The places a question asks for by number (search/place-found.ts): of the query, or of the question it was made of. */
async function placesIn(viewer: Viewer, asked: Array<string | undefined>): Promise<PlaceFound[]> {
  for (const q of asked) {
    const places = q ? await placesFound(viewer, q).catch(() => []) : [];
    if (places.length) return places;
  }
  return [];
}

/**
 * What was found, after the places asked for by number, each whole: whoever asks what article 28 says is given article
 * 28, whatever its words share with the question. Several places, or one of many parts, take turns
 * (search/turns.ts, placesInTurn). Where the wiki does not hold the place, the passages that cite it come first of what
 * was found.
 */
function withPlaces(places: PlaceFound[], found: Given[], question: string): Given[] {
  const parts = placesInTurn(
    places.map((f) => ({ named: `${f.source} ${f.place}`, parts: f.passages.map((p) => ({ f, p, text: p.text })) })),
    question,
  );
  const own = parts.flatMap(({ f, p: passage }, at) =>
    // With the pictures that stand in it, each a passage of its own.
    [{ ...passage, figure: false }, ...(passage.pictures ?? []).map((x) => ({ ...x, figure: true }))].map(
      (p): Given => {
        const source = sourceLine(f.issuer ? [f.issuer] : [], f.as_of);
        return {
          h: {
            type: 'document',
            id: f.document_id!,
            title: f.source,
            short_title: f.source,
            kind: 'source',
            updated_at: null,
            as_of: f.as_of ?? null,
          },
          p: {
            anchor: p.segment_id,
            heading: p.label,
            text: p.text,
            segment_id: p.segment_id,
            relevance: 1,
            asked: true,
            ...(p.figure ? { figure: true } : {}),
            ...(source ? { source } : {}),
          },
          place: -1,
          n: at,
        };
      },
    ),
  );
  const have = new Set(own.map((x) => x.p.segment_id));
  const rest = found.filter((x) => !x.p.segment_id || !have.has(x.p.segment_id));
  return [...own, ...rest.filter((x) => x.p.asked), ...rest.filter((x) => !x.p.asked)];
}

/** Each passage of a source with what it refers to and what refers to it, for whoever answers to read on by. */
async function connected(viewer: Viewer, list: Given[]): Promise<Given[]> {
  const ids = [...new Set(list.flatMap((x) => (x.p.segment_id && !x.p.figure ? [x.p.segment_id] : [])))];
  const links = await linksOf(viewer, ids, { to: LINKS_NAMED, from: LINKS_NAMED }).catch(
    () => new Map<string, Links>(),
  );
  return list.map((x) =>
    x.p.segment_id && links.has(x.p.segment_id) ? { ...x, links: links.get(x.p.segment_id)! } : x,
  );
}

/**
 * What each search a question was read as found (passagesFor): for each, its passages best first, with the passages its
 * best sections were written from, those of the source the question names before those as good from elsewhere, and a
 * source asked about whole part by part; and the results the searches found, taken in turn.
 */
export async function listsFor(
  viewer: Viewer,
  q: string,
  o: { size: number; filters?: SearchFilters; record?: boolean; locale?: Locale; plan?: boolean; question?: string },
) {
  const record = o.record !== false;
  const started = Date.now();
  // A caller that has already split and phrased its queries (plan: false) is searched as it asks.
  const { searches, whole, across, brief, late, named }: Awaited<ReturnType<typeof planQuestion>> =
    o.plan === false ? { searches: [askOf(q)] } : await planQuestion(q);
  const several = searches.length > 1;
  const found = await Promise.all(
    searches.map((s, i) =>
      search({
        q: s,
        viewer,
        size: o.size,
        via: 'agent',
        filters: o.filters,
        record: record && !several,
        deep: true,
        passages: PASSAGES_PER_RESULT,
        ...(named?.[i] ? { named: named[i] } : {}),
        ...(o.locale ? { locale: o.locale } : {}),
        // The question a caller's own query was made of (search/results.ts, `question`).
        ...(o.question ? { question: o.question } : {}),
      }),
    ),
  );
  // What was asked is logged once, as it was asked: the searches made of it were typed by nobody.
  if (record && several && !viewer.space) {
    const total = found.reduce((n, r) => n + r.total, 0);
    await logSearch({
      userId: viewer.userId || null,
      q,
      vertical: 'all',
      results: total,
      topScore: found[0]?.hits[0]?.score ?? null,
      tookMs: Date.now() - started,
      via: 'agent',
    }).catch((e) => log.warn('search log failed', { error: errorMessage(e) }));
  }
  const hits = inTurn(
    found.map((r) => r.hits),
    keyOf,
    o.size * found.length,
  );
  // What the searches went without because a model server was late (search/results.ts, Degraded): what is given is then
  // found by words alone, or stands partly in an order nobody judged.
  const degraded = new Set<Degraded>([
    ...(late ? ['reading' as const] : []),
    ...found.flatMap((r) => r.stages.degraded ?? []),
  ]);
  const lists = await Promise.all(
    found.map(async (res, i) => {
      // Best first by what the cross-encoder made of each; a passage it did not read keeps the search's order, after those it did.
      const words = isQuestion(searches[i]!) ? '' : searches[i]!;
      // Of a passage found for the term it defines, what defines it: the article it stands in defines thirty.
      const told = (x: Given): Given => ({
        ...x,
        holds: holdsAll(words, x.p),
        ...(x.p.defines ? { lined: x.p.defines } : {}),
      });
      const taken = res.hits
        .flatMap((h, place) => h.passages.map((p, n): Given => told({ h, p, place, n })))
        .sort(bestFirst);
      const unjudged = taken.every((x) => x.p.relevance === undefined);
      const own = unjudged && !o.filters ? await withTheirSources(viewer, searches[i]!, taken) : taken;
      // A source narrowed to (a collection, an issuer, a period) stays narrowed: citations lead out of it.
      const followed = o.filters ? [] : await followCitations(viewer, searches[i]!, own);
      if (!followed) degraded.add('order');
      // Without the cross-encoder no section's citations are followed, and the pictures they lead to would be lost with
      // them: the pictures the search found by their own words (search/ranking.ts, figureHits) are given instead, after
      // the passages it found itself.
      const pictures = followed ? [] : picturesFound(res.figures ?? [], own);
      // A passage the cross-encoder found beside the point is left out (RERANK_MIN_SCORE), except a result's best: a result that stands is shown by something.
      const kept = [...own, ...(followed ?? []).map(told), ...pictures]
        .sort(bestFirst)
        .filter(
          (x) => x.n === 0 || x.p.asked || x.p.relevance === undefined || x.p.relevance >= config.rerank.minScore,
        );
      // The source the question names, where the search narrowed to it found one: its passages, and those of the pages
      // written from it alone, go before the others (search/given.ts, namedFirst). A page across sources is that source's
      // only in the sections the narrowed search found, which cite it: its section on what another paper reported is not.
      const namedSources = new Set(
        res.hits.flatMap((h) => (h.named && (h.type === 'document' || h.document_id) ? [sourceOf({ h })] : [])),
      );
      const ofNamed = (x: Given) => namedSources.has(sourceOf(x)) || x.p.named === true;
      const byName = res.hits.some((h) => h.named) ? namedFirst(kept, ofNamed, (x) => x.p.relevance) : kept;
      // The part of the source that the query itself points at, by its heading or by words only it holds (search/clause.ts):
      // first, whatever the cross-encoder makes of a long table with one row on the point.
      const judged = [...byName.filter((x) => x.p.asked), ...byName.filter((x) => !x.p.asked)];
      // Sources in turn only where the question was searched as one: a search made for one of the things it asks is
      // about that thing's source, and the others' passages have their own searches.
      return across && !several
        ? sourcesInTurn(judged, sourceOf, refOf)
        : sourceInParts(viewer, searches[i]!, judged, whole);
    }),
  );
  return {
    searches,
    several,
    whole,
    brief,
    hits,
    lists,
    searched_for: several ? undefined : found[0]!.searched_for,
    degraded: [...degraded].sort(),
  };
}

/**
 * A question searched as several things (search/plan.ts), its passages in the order the question as it was asked puts
 * them: the best passage of each search first, in turn, so that every thing asked has its place at the head; then
 * every other passage as the cross-encoder judges it against the whole question, not against the one search that
 * found it.
 *
 * Taken in turn by what each search found, the second passage of every search went before the third of any. A passage
 * that answers two of the things asked at once was second for one search and fourth for the other, below passages
 * that answer one thing alone, and an answer written from the head of the list was put together from pieces where one
 * passage said it whole. Measured (docs/COMPARISON.md), on the questions the planner split, right answers rose by three
 * points on the Korean set and on UltraDomain alike; ordering every passage by the whole question, each search's best
 * among them, gained less. Where the cross-encoder does not answer in time, the turns stand. `question` is the
 * question as it was asked.
 */
async function forTheQuestion(lists: Given[][], inOrder: Given[], question: string): Promise<Given[]> {
  const firsts = new Set(lists.flatMap((list) => (list[0] ? [refOf(list[0])] : [])));
  const rest = inOrder.filter((x) => !firsts.has(refOf(x)));
  if (rest.length < 2) return inOrder;
  const judged = await judge(
    askOf(question),
    rest.map((x) =>
      passageForJudge(x.h.title, {
        heading: x.p.heading,
        text: x.p.text,
        ...(x.p.source ? { source: x.p.source } : {}),
        ...(x.p.about ? { about: x.p.about } : {}),
      }),
    ),
    true,
  );
  if (!judged) return inOrder;
  const forIt = new Map(rest.map((x, i) => [refOf(x), judged[i]!]));
  return firstsThenBy(lists, inOrder, refOf, (x) => forIt.get(refOf(x)));
}

/**
 * What is given of the lists the searches of a question made (listsFor), `size` the results asked for: three passages
 * for each, taken in turn, what a list holds badly after what every list holds well (search/turns.ts, `floor`, which a
 * measurement may set), and for a question searched as several things the rest in the order of the whole question
 * (forTheQuestion); then what search/given.ts leaves out, and long passages by their lines (byTheirLines).
 */
export async function givenOf(
  lists: Given[][],
  o: {
    searches: string[];
    whole: boolean | undefined;
    brief?: boolean;
    size: number;
    floor?: TurnFloor;
    question?: string;
  },
): Promise<Given[]> {
  // Twice as many as will be given, so that what is left out below has something to make room for.
  const turns = inTurnByStrength(lists, refOf, o.size * PASSAGES_GIVEN_PER_RESULT * 2, strengthOf, o.floor);
  const inOrder = await editionsInOrder(
    o.question && lists.length > 1 && !o.whole ? await forTheQuestion(lists, turns, o.question) : turns,
    o.question ?? o.searches.join(' '),
  );
  // What is given of them (search/given.ts): not a section whose passages are all given above it, nor what only repeats
  // what stands above it; a passage an amendment changed always, for what it read before.
  const sectionCites = [...new Set(inOrder.flatMap((x) => (x.p.segment_id ? [] : citedBy(x))))];
  const standsNow = new Map(
    (sectionCites.length
      ? await sql<
          { id: string; now: string }[]
        >`select id, passage_now(id) as now from unnest(${sectionCites}::text[]) as t(id)`
      : []
    ).map((r) => [r.id, r.now]),
  );
  // Each passage of a source says what the last amendment did to it: the edition in force knows what it replaced.
  const amended = await amendmentsOf(inOrder.flatMap((x) => (x.p.segment_id ? [x.p.segment_id] : [])));
  const taken = given(inOrder, o.size * PASSAGES_GIVEN_PER_RESULT, (x) => ({
    ...(x.p.segment_id ? { segment: x.p.segment_id } : {}),
    part: inPart(x),
    text: x.p.text,
    cites: x.p.segment_id ? [] : citedBy(x).map((id) => standsNow.get(id) ?? id),
    amended: !!x.p.segment_id && amended.has(x.p.segment_id),
  }));
  return byTheirLines(
    (await firstOnesWhole(taken)).map((x) =>
      x.p.segment_id && amended.has(x.p.segment_id) ? { ...x, amended: amended.get(x.p.segment_id)! } : x,
    ),
    o.searches,
    o.whole || !o.brief,
  );
}

/** Of the editions of one rule kept as sources of their own, the newest first, or the one the question names (search/editions.ts). */
async function editionsInOrder(list: Given[], question: string): Promise<Given[]> {
  const editions = await editionsAmong(list.flatMap(documentsOf), question);
  if (editions.size === 0) return list;
  const of = (x: Given) => editions.get(documentsOf(x)[0] ?? '');
  const newest = new Map<string, string>();
  for (const e of list.flatMap((x) => of(x) ?? []))
    if (e.sure && e.as_of && e.as_of > (newest.get(e.rule) ?? '')) newest.set(e.rule, e.as_of);
  return newestFirst(list, (x) => ({ edition: of(x), heading: x.p.heading, text: x.p.text })).map((x) => {
    const e = of(x);
    // Not of the one the question names, which goes first.
    const later = e?.as_of && e.turn > 0 ? newest.get(e.rule) : undefined;
    return later && later > e!.as_of! ? { ...x, note: prompts.answer.earlier(x.h.title, e!.as_of!, later) } : x;
  });
}

/**
 * Of the passages given for a question that asks one thing, the first this many are not cut to their lines, however
 * short the answer: the article that says "thirty days" says two lines below in which case it is not thirty. What
 * stands further down makes room: of 480 questions no place of an answer fell out of what is given for it.
 */
const WHOLE_ANYWAY = 2;

/** Of the passages given, the first this many come whole, where the whole is no longer than this. */
const WHOLE_FIRST = 3;
const WHOLE_CHARS = 4000;

/**
 * The passages that stand first, whole where they were found by a part (search/parts.ts). Which half of an annex
 * holds the row asked for is a guess of the ranking: both halves name the source, the head of the table and the
 * unit. Asked up to which class the ships of an allowance go, it brought the half that begins below their rows, and
 * the answer said that the sources do not tell. What the other half takes is the room of the tenth passage,
 * which seldom answers anything.
 */
const firstOnesWhole = (list: Given[]): Promise<Given[]> => inWhole(list, (_, i) => i < WHOLE_FIRST);

/** The passages of these that are wanted whole and were found by a part, whole. */
async function inWhole(list: Given[], wanted: (x: Given, i: number) => boolean): Promise<Given[]> {
  const cut = list.flatMap((x, i) =>
    x.p.segment_id && !x.p.figure && x.p.part && wanted(x, i) ? [x.p.segment_id] : [],
  );
  if (cut.length === 0) return list;
  const rows = await sql<{ id: string; text: string }[]>`
    select id, text from segments where id = any(${cut}) and length(text) <= ${WHOLE_CHARS}`;
  const whole = new Map(rows.map((r) => [r.id, r.text]));
  return list.map((x, i) => {
    const text = x.p.segment_id && x.p.part && wanted(x, i) ? whole.get(x.p.segment_id) : undefined;
    if (text === undefined) return x;
    const { part, ...p } = x.p;
    return { ...x, found: { text: x.p.text, part }, p: { ...p, text } };
  });
}

/** A passage given whole as it was found, by its part: for a reader who has no room for the whole. Nothing for one that came as it was found. */
export const asFound = (x: Given): Given | undefined =>
  x.found && x.lined === undefined ? { ...x, found: undefined, p: { ...x.p, ...x.found } } : undefined;

/**
 * The long passages of sources among those given, each by its lines where one of its lines is what answers
 * (answeringLines), for a question whose answer is short (search/plan.ts, `brief`). `whole` says to give every passage
 * whole: a question about a whole source, and any question whose answer is not short or that nobody read.
 *
 * A name, a figure or a yes is stated by a sentence, and a question that needs one from each of three articles needs
 * room for the three: given by their lines, the long passages of MultiHop-RAG put every place of the answer in what
 * fits three thousand tokens for 44.4% of its questions, given whole for 40.7% (docs/COMPARISON.md). An account, a list
 * or a table is not stated by one line: the lines left out the condition, the second item or the total, and with
 * passages given whole for such questions KiWi answered 80.7% of the Korean set right, where it answered 76.0% with
 * every long passage by its lines. A passage an amendment changed is given whole, with what it read before; a picture's
 * description is short. So are the first ones of a question that is one search (WHOLE_ANYWAY).
 */
async function byTheirLines(list: Given[], searches: string[], whole: boolean | undefined): Promise<Given[]> {
  if (whole) return list;
  const first = searches.length === 1 ? WHOLE_ANYWAY : 0;
  const lines = await answeringLines(
    list.map((x, i) =>
      i >= first && x.p.segment_id && !x.p.figure && !x.amended && x.lined === undefined
        ? { title: x.h.title, text: textGiven(x).text, relevance: x.p.relevance }
        : undefined,
    ),
    searches,
  );
  return list.map((x, i) => (lines[i] === undefined ? x : { ...x, lined: lines[i] }));
}

/**
 * For each passage, the lines of it to give where one of its lines is what answers (search/lines.ts), and nothing where
 * it is given whole: a passage no longer than LINES_MOST, one the cross-encoder did not judge whole, one whose best line
 * earns too little of what the whole earned, and every entry left undefined. Each line is judged by the cross-encoder
 * against every search the question was read as, and counted by the best of them. Nothing changes where no
 * cross-encoder is configured, or it does not answer in time: a passage given whole is never wrong, only long.
 */
export async function answeringLines(
  passages: Array<{ title: string; text: string; relevance?: number } | undefined>,
  searches: string[],
): Promise<Array<string | undefined>> {
  const none = passages.map((): string | undefined => undefined);
  if (!rerankEnabled()) return none;
  const long = passages.flatMap((p, i) =>
    p && p.relevance !== undefined && estimateTokens(p.text) > LINES_MOST ? [{ i, p, units: unitsOf(p.text) }] : [],
  );
  if (long.length === 0) return none;
  const texts = long.flatMap(({ p, units }) => units.map((u) => `${p.title}\n${u}`));
  const judged = await Promise.all(searches.map((s) => judge(s, texts, true)));
  if (judged.some((j) => !j)) return none;
  let at = 0;
  for (const { i, p, units } of long) {
    const scores = units.map((_, k) => Math.max(...judged.map((j) => j![at + k]!)));
    at += units.length;
    if (units.length > 1 && answeredByALine(p.relevance, scores))
      none[i] = bestLines(units, scores, LINES_MOST, p.text);
  }
  return none;
}

/** Whether what is given of a passage is one part of it (search/parts.ts), or the lines of it that answer (search/lines.ts). */
const inPart = (x: Given) => x.lined !== undefined || (x.p.part?.n ?? 1) > 1;

/**
 * A passage as it is given to be read. Most come whole. A long one (a statement of sixty rows, a section
 * with a long table) comes as the part of it that answers the question best, marked where it goes on
 * before and after; `open` gives the rest. Whole, three such passages filled what an assistant reads
 * before answering, and the fourth, which held the other half of the answer, was never read. A long
 * passage of a source that one of its lines answers comes as those lines (byTheirLines).
 */
export const textGiven = (x: Given): { text: string; cut: boolean } => ({
  text: x.lined ?? partShown(figureForReader(x.p.text), x.p.part),
  cut: inPart(x),
});

/** What a text's years come to where it counts them by another calendar, on a line of its own under it. */
export const withYears = (text: string): string => {
  const years = yearsElsewhere(text);
  return years.length ? `${text}\n${prompts.evidence.years(years)}` : text;
};

const MARK = /\[@([a-z0-9_]+)\]/g;
/** The passages a marked text cites, in the order their marks first stand. */
const markedIds = (marked: string): string[] => [...new Set([...marked.matchAll(MARK)].map((m) => m[1]!))];

/** Marks that stand together ("…grew.[@a][@b]", "… [@a] [@b]"), with the space before them. */
const MARK_RUN = /([ \t]*)((?:\[@[a-z0-9_]+\][ \t]*)*\[@[a-z0-9_]+\])/g;

/**
 * The documents a section's listed citations are from, numbered from 1 in the order they are first cited: the number
 * each citation goes by. Passages of one document share a number. Pure.
 */
export function numberByDocument(listed: string[], documentOf: (id: string) => string): Map<string, number> {
  const documents = new Map<string, number>();
  return new Map(
    listed.map((id) => {
      const d = documentOf(id);
      if (!documents.has(d)) documents.set(d, documents.size + 1);
      return [id, documents.get(d)!];
    }),
  );
}

/**
 * A section of a page as an assistant is given it: each citation where it stands, as the number of its document
 * (`numbers`, numberByDocument), marks standing together said once each. A citation not numbered (one the reader may
 * not open, or past the most that are listed) is left out with its mark. A page drawn from several sources then says,
 * line by line, which source and which date each statement is from: without it, a section on a company built from
 * five reports could not be read for what one of them reported, or for which came first. Numbered by passage, a
 * section citing six passages of one report said its title six times over, in the context the answer had to fit. Pure.
 */
export function numberedText(
  marked: string,
  numbers: ReadonlyMap<string, number>,
  label: (n: number) => string = (n) => `[${n}]`,
): string {
  return marked
    .replace(MARK_RUN, (_, lead: string, run: string) => {
      const said = [
        ...new Set([...run.matchAll(MARK)].flatMap((m) => (numbers.has(m[1]!) ? [numbers.get(m[1]!)!] : []))),
      ];
      return said.length ? `${lead}${said.map(label).join('')}` : '';
    })
    .replace(/[ \t]+$/gm, '');
}

/**
 * What an assistant gets for a question: the passages that bear on it (passagesFor), each saying which
 * passages of which documents it rests on, and then the pages and sources they are from with what is
 * known about each. `searches` says how a question that asks several things was read.
 *
 * `record: false` leaves no trace (search log, reading counts): for measurements, which must not look like demand.
 */
export async function agentSearch(
  viewer: Viewer,
  q: string,
  k = 6,
  base = '',
  filters?: SearchFilters,
  opts: { record?: boolean; plan?: boolean; question?: string; tables?: boolean } = {},
) {
  return asJson(await agentFound(viewer, q, k, base, filters, opts), base);
}

/** The same search as text a model reads (searchText): what the MCP tool `search` answers unless JSON is asked for. */
export async function agentSearchText(
  viewer: Viewer,
  q: string,
  k = 6,
  base = '',
  filters?: SearchFilters,
  opts: { record?: boolean; plan?: boolean; question?: string; tables?: boolean } = {},
): Promise<string | undefined> {
  return textFound(await agentFound(viewer, q, k, base, filters, opts), base);
}

/** Whether the lists say something, or were late to: with no passage beside it, that is what there is to tell. */
export const listsTold = (found: { catalogue?: string; degraded?: Degraded[] }): boolean =>
  !!found.catalogue || !!found.degraded?.includes('lists');

/** What was found as text; nothing at all when there is neither a passage nor a reason for its absence to tell. */
export function textFound(found: AgentFound, base: string): string | undefined {
  if (found.kept.length || found.listed.length || listsTold(found)) return searchText(found, base).text;
  // Nothing to read, but why is known: the article asked for is of a source the wiki does not hold.
  const notes = placeNotes(found.places);
  return notes.length ? [`Search: ${found.query}`, ...notes, 'No passage was found.'].join('\n') : undefined;
}

/**
 * One search of an assistant that searches more than once (eval/rag/agentic.ts): the text as the MCP tool gives it,
 * within `budget` tokens of passages and numbered from `first`, and the passages it gives in full, as data.
 */
export async function agentSearchTurn(viewer: Viewer, q: string, o: { budget: number; first: number; k?: number }) {
  // As many results as the MCP tool asks for when nothing is said (api/mcp.ts).
  const found = await agentFound(viewer, q, o.k ?? 10, '', undefined, { record: false });
  const { text, shown } = searchText(found, '', { budget: o.budget, first: o.first });
  return { text, degraded: found.degraded, passages: asJson(found, '').passages.slice(0, shown) };
}

/** What a search found for an assistant, before it is written out as JSON (agentSearch) or as text (agentSearchText). */
export interface AgentFound {
  query: string;
  searches?: string[];
  searched_for?: string;
  degraded: Degraded[];
  /** The places the question asks for by number, held or not (search/place-found.ts). */
  places: PlaceFound[];
  /** What the wiki's list of its sources says to a question about them (tables/catalogue.ts). */
  catalogue?: string;
  kept: Given[];
  /** The passages of sources that each given passage cites and the reader may open, as they are named. */
  refs: Map<string, PassageRef & { text: string }>;
  /** The citations of a given passage that are listed: in the order its marks first stand, those the reader may open, at most CITATIONS_PER_PASSAGE. */
  cites: (x: Given) => string[];
  /** The pages and sources the passages are from, in the order their passages come; then what else was found. */
  listed: From[];
}

async function agentFound(
  viewer: Viewer,
  q: string,
  k: number,
  base: string,
  filters: SearchFilters | undefined,
  opts: { record?: boolean; plan?: boolean; question?: string; tables?: boolean },
): Promise<AgentFound> {
  const record = opts.record !== false;
  const size = Math.max(1, Math.min(10, k));
  const {
    searches,
    several,
    hits,
    passages: kept,
    searched_for,
    degraded,
    places,
    catalogue,
  } = await passagesFor(viewer, q, {
    size,
    filters,
    record,
    plan: opts.plan,
    ...(opts.tables === false ? { tables: false } : {}),
    ...(opts.question ? { question: opts.question } : {}),
  });
  // A section given with its citations where they stand lists them in the order its marks first stand.
  const shownCites = (x: Given) => (x.p.marked ? markedIds(x.p.marked) : citedBy(x)).slice(0, CITATIONS_PER_PASSAGE);
  const refs = await passageRefs(viewer, [...new Set(kept.flatMap(shownCites))], base);
  // The pages and sources the passages are from, in the order their passages come; then what else was found, up to the number asked for.
  const from = new Map<string, From>();
  for (const x of kept)
    if (!from.has(keyOf(x.h))) from.set(keyOf(x.h), hits.find((h) => keyOf(h) === keyOf(x.h)) ?? x.h);
  const listed = [...from.values(), ...hits.filter((h) => !from.has(keyOf(h)))].slice(0, Math.max(size, from.size));
  await markRestricted(viewer, listed);
  // The passages go straight into an assistant's answer: being returned here is being used.
  if (record) for (const h of listed) used(h.type, h.id, 'agent');
  return {
    query: askOf(q),
    ...(several ? { searches } : {}),
    ...(searched_for ? { searched_for } : {}),
    degraded,
    places,
    ...(catalogue ? { catalogue } : {}),
    kept,
    refs,
    cites: (x) => shownCites(x).filter((id) => refs.has(id)),
    listed,
  };
}

/** Marks those not everybody may read, however each was come by: in a search, by a citation, by its name. */
async function markRestricted(viewer: Viewer, found: From[]): Promise<void> {
  const ids = (type: From['type']) => found.filter((h) => h.type === type).map((h) => h.id);
  const rows = await sql<{ id: string }[]>`
    select a.id from articles a where a.id = any(${ids('article')}) and ${restrictedIn(viewer, 'a')}
    union all
    select d.id from (select id, level, array[audience_id] as required_audiences from documents
                      where id = any(${ids('document')})) d where ${restrictedIn(viewer, 'd')}`;
  const kept = new Set(rows.map((r) => r.id));
  for (const h of found) if (kept.has(h.id)) h.restricted = true;
}

/** The address of a page or source found. */
const resultUrl = (h: From, base: string) =>
  h.type === 'article' ? `${base}${encodeURI(articlePath(h.id, h.title))}` : `${base}/d/${h.id}`;

/** What there is to say of the places asked for that are not here, in the words of the text a model reads. */
export const placeNotes = (places: PlaceFound[]): string[] =>
  places.flatMap((p) => {
    if (p.missing === 'place') return [`${p.source} has no ${p.place} in its edition in force.`];
    if (p.missing === 'text')
      return [
        `The file of ${p.source} in the wiki has only the title of its ${p.place} (${p.passages[0]?.text.trim().replace(/\s+/g, ' ')}); what the ${p.place} says is not in the file. Say so, and do not tell what it would say.`,
      ];
    if (p.missing === 'source')
      return [
        `The wiki does not hold ${p.source} itself, so the text of its ${p.place} is not here${p.citing.length ? '; passages that cite it come first below' : ''}.`,
      ];
    if (p.part?.lacks)
      return [
        `${p.source} ${p.place} has no ${p.part.lacks} in the edition in force${p.part.of === undefined ? '' : p.part.of > 0 ? ` (it has ${p.part.of} paragraphs)` : ' (it is not divided into paragraphs)'}. Say so before telling what the ${p.place} does say, and give no other article's ${p.part.lacks} for it.`,
      ];
    if (p.pages)
      return [
        `What the wiki has of ${p.source} on ${p.place} comes first below, whole (passages: ${p.passages.length}); one of them may begin on the page before or go on to the next.`,
      ];
    // A chapter is told as one: its articles below say nothing of which chapter they are in.
    if (p.divisions)
      return p.divisions
        .slice(0, DIVISIONS_TOLD)
        .map((d) =>
          isAnnexKind(p.place)
            ? `${p.source} has ${d.holds.length} of ${p.place}, in order: ${headsOf(d.holds.map((h) => h.label))}.`
            : `${p.source} ${p.place} is headed "${d.title}" and holds, in order: ${headsOf(d.holds.map((h) => h.label))}.`,
        );
    // The part asked for, set apart: in a long article the eye, and the model, goes to the paragraph before it.
    if (p.part?.text) return [`${p.source} ${p.place} ${p.part.said}, asked for, says: ${clip(p.part.text)}`];
    return [];
  });

/** Chapters told of where each has a section of the number asked for, and what each holds, as far as this many of its articles. */
const DIVISIONS_TOLD = 6;
const HOLDS_TOLD = 80;
const headsOf = (labels: string[]): string =>
  labels.slice(0, HOLDS_TOLD).join('; ') +
  (labels.length > HOLDS_TOLD ? `; and ${labels.length - HOLDS_TOLD} more` : '');

/** A part of an article as a note gives it: the passage has it whole. */
const PART_CHARS = 700;
const clip = (text: string): string => {
  const line = text.trim().replace(/\s*\n\s*/g, ' / ');
  return line.length > PART_CHARS ? `${line.slice(0, PART_CHARS)}…` : line;
};

/** A passage at the other end of a reference, as a line names it. */
const linkedName = (l: Linked) =>
  `${l.title} › ${l.label}${l.special ? ', a special rule that holds in its place where it applies' : ''} (ref segment:${l.segment_id})`;
/** What a passage refers to: a chapter by its own name, with the passage it begins with. */
const partOr = (l: Linked) =>
  l.part ? `${l.title} › ${l.part}, all of it, from ${l.label} on (ref segment:${l.segment_id})` : linkedName(l);
/** What refers to a passage: by the chapter it opens, where that is what the words name. */
const byWhom = (l: Linked) => (l.part ? `${linkedName(l)}, of ${l.part} as a whole` : linkedName(l));
/** What a passage refers to and what refers to it, in the words of the text a model reads. */
const linkLines = (links: Links | undefined): string[] =>
  links
    ? [
        ...(links.to.length ? [`Refers to: ${links.to.map(partOr).join('; ')}`] : []),
        ...(links.from.length
          ? [
              `Referred to by${links.from_total > links.from.length ? ` (${links.from_total} in all)` : ''}: ${links.from.map(byWhom).join('; ')}`,
            ]
          : []),
        ...(links.elsewhere.length
          ? [`Cites what the wiki does not hold: ${links.elsewhere.slice(0, 8).join('; ')}`]
          : []),
        // Told as what is there now: the citation may have been right when it was written.
        ...(links.misfits
          ? [
              `Cites what is not in the edition in force: ${links.misfits
                .slice(0, 8)
                .map(
                  (m) =>
                    `${m.said} (${m.of.title} ${m.why === 'deleted' ? `${m.lacks} was deleted` : `has no such ${m.lacks}`})`,
                )
                .join('; ')}`,
            ]
          : []),
      ]
    : [];

/** What each kind of page is, in the words of the text a model reads. */
const PAGE_KINDS: Record<string, string> = {
  doc: 'the overview page of one source',
  section: 'a topic page of one source',
  concept: 'a page across sources',
  synthesis: 'a page across sources',
  changes: 'a page of amendments',
  source: 'a source',
};

/** What a model is told a server's lateness cost the search. */
const WENT_WITHOUT: Record<Degraded, string> = {
  meaning: 'it was searched by its words alone',
  index: 'a part of the index was not searched',
  order: 'some passages come in an order nobody judged',
  reading: 'the question was searched as it stands',
  lists:
    'what the lists of the sources and of the cases say is not among it: no count and no newest one below comes from them',
};

/**
 * A search as the text a model reads, in place of the JSON (agentSearch): each passage under one line that says what
 * it is, whose and of when, how well it answers and how to open it; the sources that sections drawn from several cite
 * line by line (as [S1], [S2]: the same document is the same number everywhere in the answer), once at the end; and
 * the pages and sources found. Nothing a model does not read: no ids but the refs it opens, no address twice.
 *
 * On 20 questions of a public multi-hop benchmark, the JSON of one search came to 13,300 tokens on average, much of it
 * the edition, label and address of every citation of every passage; the text of the same searches came to 8,000. Pure.
 */
export function searchText(
  found: AgentFound,
  base: string,
  o: { budget?: number; first?: number } = {},
): { text: string; shown: number } {
  const { query, searches, searched_for, degraded, kept, refs } = found;
  const budget = o.budget ?? config.agentText.tokens;
  const first = o.first ?? 1;
  // The documents sections cite line by line, numbered across the whole answer in the order they are first cited: those
  // of the passages given in full, which come first, are numbered first and without a gap.
  const documents = new Map<string, number>();
  const cites = kept.map((x) => found.cites(x));
  const manySources = kept.map(
    (x, i) => !x.p.segment_id && !!x.p.marked && new Set(cites[i]!.map((id) => refs.get(id)!.document_id)).size > 1,
  );
  kept.forEach((_, i) => {
    if (manySources[i])
      for (const id of cites[i]!)
        if (!documents.has(refs.get(id)!.document_id)) documents.set(refs.get(id)!.document_id, documents.size + 1);
  });
  const out: string[] = [`Search: ${query}`];
  if (searches)
    out.push(
      `Read as ${searches.length} searches, whose passages take turns: ${searches.map((s, i) => `(${i + 1}) ${s}`).join(' ')}`,
    );
  if (searched_for) out.push(`No passage has the quoted words as written. Searched for: ${searched_for}`);
  if (degraded.length)
    out.push(
      `A server was late, so ${degraded.map((d) => WENT_WITHOUT[d]).join(', and ')}. Asking again in a moment gets the whole search.`,
    );
  out.push(...placeNotes(found.places));
  if (found.catalogue) out.push(found.catalogue);
  out.push(`${kept.length} passages, best first. Open a ref for all of a page, a source or a passage.`);
  const before = out.length;
  // Passages in full while they fit the budget (the first always), then one line each: what it is and its ref.
  let spent = 0;
  let shown = 0;
  const brief: string[] = [];
  const blockOf = (x: Given, i: number): string => {
    const { h, p } = x;
    const own = cites[i]!.map((id) => refs.get(id)!);
    const title = [h.part_of, h.short_title].filter(Boolean).join(' / ');
    const heading = p.heading && p.heading !== h.short_title ? ` › ${p.heading}` : '';
    const kind = p.segment_id
      ? p.figure
        ? 'picture in a source, as described'
        : 'passage of a source'
      : x.reckoned
        ? 'reckoned from every row of a table of a source'
        : x.listed
          ? 'what the wiki’s list says of a source'
          : h.type === 'document'
            ? 'contents of a source'
            : `${p.anchor ? 'section' : 'summary'} of ${PAGE_KINDS[h.kind] ?? 'a page'}`;
    // Whose and of when: a passage's own source; a section's, said once where it is one source and by number where it is several.
    const whose = p.segment_id
      ? p.source
      : manySources[i]
        ? `from ${[...new Set(own.map((r) => documents.get(r.document_id)!))].map((n) => `[S${n}]`).join('')}`
        : own[0]
          ? `from ${[own[0].source, own[0].document_title !== h.part_of && own[0].document_title !== h.short_title ? own[0].document_title : ''].filter(Boolean).join(' — ')}`
          : h.as_of
            ? `as of ${h.as_of}`
            : '';
    const link = p.segment_id
      ? own[0]?.url
      : h.type === 'article'
        ? `${resultUrl(h, base)}${p.anchor ? `#${p.anchor}` : ''}`
        : resultUrl(h, base);
    const facts = [
      kind,
      whose,
      p.about?.length ? `about ${p.about.join(' · ')}` : '',
      p.relevance === undefined ? '' : `relevance ${p.relevance.toFixed(2)}`,
      inPart(x) ? 'part of it' : '',
      x.p.segment_id && onlyNamed(x.p.text) ? 'its title only: the text is not in the file' : '',
      h.restricted || own.some((r) => r.restricted) ? RESTRICTED : '',
      `ref ${refOf(x)}`,
      link ?? '',
    ].filter(Boolean);
    const text = manySources[i]
      ? partShown(
          numberedText(
            p.marked!,
            new Map(cites[i]!.map((id) => [id, documents.get(refs.get(id)!.document_id)!])),
            (n) => `[S${n}]`,
          ),
          p.part,
        )
      : withYears(textGiven(x).text);
    return [
      `[${first + i}] ${title}${heading}`,
      facts.join(' · '),
      withSamePlaces(text, !p.segment_id),
      ...(x.hole ? [HOLE_NOTE] : []),
      ...(x.note ? [x.note] : []),
      ...(x.amended ? [amendedNote(x.amended)] : []),
      ...linkLines(x.links),
      ...(p.figure && p.segment_id ? [`Picture: ${base}/api/media/${p.segment_id}`] : []),
    ].join('\n');
  };
  kept.forEach((x, i) => {
    if (shown < i) return;
    let block = blockOf(x, i);
    // What came whole and does not fit comes as the part it was found by, before it is only named.
    const part = asFound(x);
    if (shown > 0 && part && spent + estimateTokens(block) > budget) block = blockOf(part, i);
    const cost = estimateTokens(block);
    if (shown > 0 && spent + cost > budget) {
      // Over the budget, it and those after it are named in a line each, for the model to open what it needs.
      brief.push(
        ...kept
          .slice(i)
          .map(
            (y, k) =>
              `[${first + i + k}] ${[y.h.part_of, y.h.short_title].filter(Boolean).join(' / ')}${y.p.heading && y.p.heading !== y.h.short_title ? ` › ${y.p.heading}` : ''}${y.p.relevance === undefined ? '' : ` · relevance ${y.p.relevance.toFixed(2)}`} · ref ${refOf(y)}`,
          ),
      );
      return;
    }
    spent += cost;
    shown++;
    out.push('', block);
  });
  if (out.slice(before).some((block) => SAME_PLACE.test(block))) out.splice(before, 0, SAME_PLACE_NOTE);
  if (brief.length)
    out.push(
      '',
      'Not shown, to keep this short. What these say is not known from here: open a ref to read one, and tell nothing of what it says before that:',
      ...brief,
    );
  // The sources of the sections shown: numbered as they were across all passages, so a number means one document throughout.
  const named = new Set(
    kept.slice(0, shown).flatMap((_, i) => (manySources[i] ? cites[i]!.map((id) => refs.get(id)!.document_id) : [])),
  );
  if (named.size) {
    out.push('', 'Sources the sections above cite line by line:');
    const firstRef = new Map<string, PassageRef>();
    for (const r of cites.flat().map((id) => refs.get(id)!))
      if (!firstRef.has(r.document_id)) firstRef.set(r.document_id, r);
    for (const [id, n] of documents) {
      if (!named.has(id)) continue;
      const r = firstRef.get(id)!;
      out.push(`[S${n}] ${[r.document_title, r.source].filter(Boolean).join(' — ')} · ${base}/d/${id}`);
    }
  }
  const results = found.listed;
  if (results.length) {
    out.push('', 'Pages and sources found:');
    for (const h of results) {
      const facts = [
        (PAGE_KINDS[h.kind] ?? h.kind).replace(/^(?:a|an|the) /, ''),
        h.as_of ? `as of ${h.as_of}` : '',
        h.sources ? `${h.sources.count} sources` : '',
        h.disagreements ? 'its sources disagree' : '',
        h.restricted ? 'restricted' : '',
      ].filter(Boolean);
      out.push(
        `- ${[h.part_of, h.short_title].filter(Boolean).join(' / ')} (${facts.join(', ')}) · ref ${keyOf(h)} · ${resultUrl(h, base)}`,
      );
    }
  }
  return { text: out.join('\n'), shown };
}

const linkedJson = (l: Linked) => ({
  ref: `segment:${l.segment_id}`,
  title: l.title,
  heading: l.label,
  said: l.said,
  ...(l.part ? { part: l.part } : {}),
  ...(l.special ? { special: true } : {}),
});

function asJson(found: AgentFound, base: string) {
  const { query, searches, searched_for, degraded, kept, refs, listed } = found;
  return {
    query,
    ...(searches ? { searches } : {}),
    ...(searched_for ? { searched_for } : {}),
    // Said so that whoever depends on the whole search (a batch, a measurement) can ask again: a model server did not answer in time.
    ...(degraded.length ? { degraded } : {}),
    // The places asked for by number: whether each is held, and why not.
    ...(found.places.length
      ? {
          places: found.places.map((p) => ({
            place: p.place,
            source: p.source,
            ...(p.document_id ? { document: `document:${p.document_id}` } : {}),
            refs: p.passages.map((x) => `segment:${x.segment_id}`),
            ...(p.pages ? { pages: true } : {}),
            ...(p.missing ? { missing: p.missing } : {}),
            // The part of it asked for ("제2항"): its words, or what the place lacks of it.
            ...(p.part
              ? {
                  part: {
                    said: p.part.said,
                    ...(p.part.text ? { text: p.part.text } : {}),
                    ...(p.part.lacks ? { lacks: p.part.lacks } : {}),
                  },
                }
              : {}),
            // A chapter or a section: its heading and all it holds, of which `refs` are the first.
            ...(p.divisions
              ? {
                  divisions: p.divisions.slice(0, DIVISIONS_TOLD).map((d) => ({
                    title: d.title,
                    holds: d.holds
                      .slice(0, HOLDS_TOLD)
                      .map((h) => ({ ref: `segment:${h.segment_id}`, heading: h.label })),
                  })),
                }
              : {}),
            // Its words may still be told by what cites it.
            ...(p.citing.length ? { cited_by: p.citing.map((c) => `segment:${c.segment_id}`) } : {}),
          })),
        }
      : {}),
    // Of the sources themselves (which there are, their numbers and dates, what cites what), from the wiki's own list.
    ...(found.catalogue ? { catalogue: found.catalogue } : {}),
    passages: kept.map((x) => {
      const { h, p } = x;
      const shown = textGiven(x);
      const listed = found.cites(x);
      const numbers = numberByDocument(listed, (id) => refs.get(id)!.document_id);
      // Numbers say which source each line is from, where there is more than one to tell apart; a section of one
      // source is given as it reads, its source said once with its citations.
      const severalSources = new Set(numbers.values()).size > 1;
      return {
        ref: refOf(x),
        // The page or source it is from (an entry of `results`), named here so that the passage can be read alone.
        from: keyOf(h),
        title: h.short_title,
        ...(h.part_of ? { part_of: h.part_of } : {}),
        // Who issued what it is from, and as of when, in one line: what tells one firm's report from another's.
        ...(p.source ? { source: p.source } : {}),
        as_of: h.as_of ?? null,
        heading: p.heading,
        // For a passage of a source: the sections of the wiki written from it, which say what it is about where its own words do not.
        ...(p.about?.length ? { about: p.about } : {}),
        // A section of a page drawn from several sources: with each citation where it stands, as the number of its source in `citations`.
        text:
          p.marked && !p.segment_id && severalSources ? partShown(numberedText(p.marked, numbers), p.part) : shown.text,
        ...(shown.cut ? { partial: true } : {}),
        ...(p.relevance === undefined ? {} : { relevance: p.relevance }),
        ...(p.asked ? { asked: true } : {}),
        ...(x.hole ? { breaks_off: HOLE_NOTE } : {}),
        ...(x.reckoned ? { reckoned: true } : {}),
        ...(x.note ? { note: x.note } : {}),
        ...(x.amended ? { amended: x.amended } : {}),
        // What the passage refers to and what refers to it, by the sources' own words: each opens by its ref.
        ...(x.links?.to.length ? { refers_to: x.links.to.map(linkedJson) } : {}),
        ...(x.links?.from.length ? { referred_by: x.links.from.map(linkedJson) } : {}),
        ...(x.links?.elsewhere.length ? { cites_elsewhere: x.links.elsewhere.slice(0, 8) } : {}),
        // Places it cites that their source, as it is in force, does not have: an article deleted, a paragraph renumbered away.
        ...(x.links?.misfits
          ? {
              cites_missing: x.links.misfits
                .slice(0, 8)
                .map((m) => ({ said: m.said, source: m.of.title, lacks: m.lacks, why: m.why })),
            }
          : {}),
        // A passage of source text is its own citation; a section of a page cites the passages it was written from.
        citations: listed.map((id) => ({ n: numbers.get(id)!, ...strip(refs.get(id)!) })),
        ...(p.figure && p.segment_id ? { image: `${base}/api/media/${p.segment_id}` } : {}),
      };
    }),
    results: listed.map((h) => ({
      ref: keyOf(h),
      url: resultUrl(h, base),
      // A section of a source is named by its section and says which source it is part of: never cut out of the full title, whose parts may contain "/".
      title: h.short_title,
      ...(h.part_of ? { part_of: h.part_of } : {}),
      kind: h.kind,
      // For a page across sources: which kind ('comparison', 'briefing', 'research'…); for a post, its form.
      ...(h.page_kind ? { page_kind: h.page_kind } : {}),
      as_of: h.as_of ?? null,
      modified: h.type === 'article' ? h.updated_at : null,
      ...(h.sources ? { sources: h.sources } : {}),
      ...(h.disagreements ? { disagreements: h.disagreements } : {}),
      // Not everybody may read it: whoever passes its words on has to know.
      ...(h.restricted ? { restricted: true } : {}),
    })),
  };
}

/** A footnote reference to a passage in a page record's text, and a run of them standing together. */
const FOOTNOTE = /\[\^(seg_[a-z0-9_]+)\]/g;
const FOOTNOTE_RUN = /((?:\[\^seg_[a-z0-9_]+\][ \t]*)*\[\^seg_[a-z0-9_]+\])/g;

/**
 * What `open` gives as the text a model reads (the MCP tool `open`, unless JSON is asked for), and the passages of
 * sources it cites in what it gives. A page: what it is, as of when and its address, the sources it rests on, numbered,
 * then its summary and body with each statement followed by the number of the source it rests on ([S1]: the footnote
 * of a passage, said as its document). A source: what it is, then its contents, each passage with the ref that opens
 * it. A passage: where it stands and whose it is, then its text. Within `budget` tokens, the rest marked as left out.
 * Unknown and unreadable look the same.
 */
export async function agentOpenText(
  viewer: Viewer,
  ref: string,
  base = '',
  budget = config.agentText.tokens,
): Promise<{ text: string; cites: string[] } | undefined> {
  const opened = await agentOpen(viewer, ref, base);
  if (!opened) return undefined;
  if (ref.startsWith('article:')) {
    const page = opened as unknown as PageRecord & { moved_from?: string };
    const numbers = new Map<string, number>();
    for (const c of page.citations) if (!numbers.has(c.document_id)) numbers.set(c.document_id, numbers.size + 1);
    const docOf = new Map(page.citations.map((c) => [c.id, c.document_id]));
    // A run of footnotes is said once for each source in it, in the order they stand.
    const numbered = (md: string) =>
      md.replace(FOOTNOTE_RUN, (run) =>
        [
          ...new Set(
            [...run.matchAll(FOOTNOTE)].flatMap((m) => (docOf.has(m[1]!) ? [numbers.get(docOf.get(m[1]!)!)!] : [])),
          ),
        ]
          .map((n) => `[S${n}]`)
          .join(''),
      );
    const head = [
      `${page.part_of ? `${page.part_of.title} / ` : ''}${page.title} — ${PAGE_KINDS[page.kind] ?? 'a page'} · as of ${page.as_of ?? 'no date'} · changed ${page.modified.slice(0, 10)}${page.restricted ? ` · ${RESTRICTED}` : ''} · ref ${page.ref} · ${page.url}`,
      ...(page.moved_from ? [`(${page.moved_from} is now this page.)`] : []),
      ...(page.sources.length
        ? [
            'Sources, as the numbers in the text name them:',
            ...page.sources
              .filter((d) => numbers.has(d.document_id))
              .sort((a, b) => numbers.get(a.document_id)! - numbers.get(b.document_id)!)
              .map(
                (d) =>
                  `[S${numbers.get(d.document_id)}] ${[d.title, [d.issuer, d.issued].filter(Boolean).join(', ')].filter(Boolean).join(' — ')} · ${d.url}`,
              ),
          ]
        : []),
      ...(page.disagreements.length
        ? [`Its sources disagree on: ${page.disagreements.map((d) => d.topic).join('; ')}`]
        : []),
    ].join('\n');
    const body = within(
      withSamePlaces([numbered(page.summary), numbered(page.body)].filter(Boolean).join('\n\n'), true),
      Math.max(200, budget - estimateTokens(head)),
    );
    const shownIds = new Set(page.citations.map((c) => c.id));
    const cites = citedInFootnotes(`${page.summary}\n${page.body}`).filter(
      (id) => shownIds.has(id) && body.includes(`[S${numbers.get(docOf.get(id)!)}]`),
    );
    return { text: [head, ...sameNote(body), '', body].join('\n'), cites };
  }
  if (ref.startsWith('document:')) {
    const d = opened as {
      ref: string;
      url: string;
      title: string;
      doc_type: string;
      issuer: string | null;
      as_of: string | null;
      restricted?: true;
      outline: Array<{ ref: string; label: string; path: string[]; kind?: 'figure'; decorative?: true }>;
    };
    const head = `${d.title} — a source${d.issuer ? ` · ${d.issuer}` : ''} · as of ${d.as_of ?? 'no date'}${d.restricted ? ` · ${RESTRICTED}` : ''} · ref ${d.ref} · ${d.url}\nIts contents, in order (open a ref for the text of a passage):`;
    // A picture is marked as one (its label is in the source's language); a decoration is left out.
    const lines = d.outline
      .filter((o) => !o.decorative)
      .map(
        (o) =>
          `- ${[...o.path, o.label].filter((x, i, all) => x && all.indexOf(x) === i).join(' › ')}${o.kind === 'figure' ? ' · picture' : ''} · ref ${o.ref}`,
      );
    return { text: `${head}\n${within(lines.join('\n'), Math.max(200, budget - estimateTokens(head)))}`, cites: [] };
  }
  const p = opened as {
    id: string;
    label: string;
    page: number | null;
    source?: string;
    url: string;
    text: string;
    image?: string;
    restricted?: true;
    document: { ref: string; title: string };
  };
  const head = `${p.document.title}${p.label && p.label !== p.document.title ? ` › ${p.label}` : ''}${p.source ? ` — ${p.source}` : ''}${p.restricted ? ` · ${RESTRICTED}` : ''} · ref segment:${p.id} · ${p.url} · in ${p.document.ref}`;
  const text = within(withSamePlaces(p.text), Math.max(200, budget - estimateTokens(head)));
  return {
    text: [head, ...sameNote(text), text, ...(p.image ? [`Picture: ${p.image}`] : [])].join('\n'),
    cites: [p.id],
  };
}

const sameNote = (text: string): string[] => (SAME_PLACE.test(text) ? [SAME_PLACE_NOTE] : []);

/** The passages a page record's text cites by footnote, in the order they first stand. */
const citedInFootnotes = (md: string): string[] => [...new Set([...md.matchAll(FOOTNOTE)].map((m) => m[1]!))];

/** The opening of a text that fits `budget` tokens, in whole lines, marked where it is cut. */
export function within(text: string, budget: number): string {
  if (estimateTokens(text) <= budget) return text;
  const lines = text.split('\n');
  const out: string[] = [];
  let spent = 0;
  for (const line of lines) {
    const cost = estimateTokens(line) + 1;
    if (spent + cost > budget) break;
    out.push(line);
    spent += cost;
  }
  // A first line longer than the budget is cut within it.
  if (out.length === 0)
    out.push(
      lines[0]!.slice(0, Math.max(1, Math.floor((budget * lines[0]!.length) / Math.max(1, estimateTokens(lines[0]!))))),
    );
  return `${out.join('\n')}\n… (left out: open with format json, or read it at its address)`;
}

/** Said of a register whose rows are not all in its outline. */
const ROWS_NOTE = 'More rows of its sheet are not listed here. Search for what the row holds to find it.';

/** `ref` is a value the search returned: `article:…`, `document:…` or `segment:…`. Unknown and unreadable look the same. */
export async function agentOpen(viewer: Viewer, ref: string, base = ''): Promise<Record<string, unknown> | undefined> {
  const [type, rest] = ref.split(':');
  const id = (rest ?? '').split('#')[0] ?? '';
  if (type === 'article') {
    // A lesser version of the page, or a page joined to another, opens as the page this reader gets.
    const page = await pageFor(viewer, id);
    const record = page && (await pageRecord(viewer, page.id, base));
    if (!record) return undefined;
    used('article', record.id, 'agent');
    return { ...record, ...(record.id !== id ? { moved_from: `article:${id}` } : {}) };
  }
  if (type === 'document') {
    const d = await loadDocument(viewer, id);
    if (!d) return undefined;
    used('document', d.id, 'agent');
    const issued = (await asOfDocuments([d.id])).get(d.id) ?? null;
    return {
      ref: `document:${d.id}`,
      url: `${base}/d/${d.id}`,
      title: d.title,
      doc_type: d.doc_type,
      issuer: d.issuer,
      rule_no: d.rule_no,
      version_id: d.current_version_id,
      as_of: issued,
      ...(!viewer.space && !d.readers.everyone ? { restricted: true } : {}),
      outline: d.segments.map((s) => ({
        ref: `segment:${s.id}`,
        label: s.label,
        path: s.path,
        // A picture says so, with where it is fetched from: its label is words, and in another language other words.
        // One with nothing to learn from (a cover, a logo, a stamp) says that too: it is never offered as a picture.
        ...(s.kind === 'figure'
          ? {
              kind: 'figure',
              ...(s.material ? {} : { decorative: true }),
              ...(s.media ? { image: `${base}/api/media/${s.id}` } : {}),
            }
          : {}),
        page: s.page,
        ...(s.page_label && s.page !== null && s.page_label !== String(s.page) ? { page_label: s.page_label } : {}),
        url: passageUrl(base, { document_id: d.id, id: s.id, version_id: null }),
      })),
      // The rest of a long sheet's rows, not listed one run after another: any of them is found by what it holds.
      ...(d.row_runs_left ? { outline_left: d.row_runs_left, outline_note: ROWS_NOTE } : {}),
    };
  }
  if (type === 'segment') {
    const [s] = await sql<
      { id: string; document_id: string; audience_id: string; level: number; media_id: string | null }[]
    >`
      select s.id, s.document_id, d.audience_id, d.level, s.media_id from segments s join documents d on d.id = s.document_id where s.id = ${id}`;
    if (!s || !canSee(viewer, { required_audiences: [s.audience_id], level: s.level })) return undefined;
    const p = (await passageRefs(viewer, [s.id], base)).get(s.id);
    if (!p) return undefined;
    used('document', s.document_id, 'agent');
    // A picture comes as what was read in it, with the address of the picture itself for whoever can show one.
    return {
      ...strip(p),
      document: { ref: `document:${p.document_id}`, title: p.document_title },
      text: figureForReader(p.text),
      ...(s.media_id ? { image: `${base}/api/media/${s.id}` } : {}),
    };
  }
  return undefined;
}
