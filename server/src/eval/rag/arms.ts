/**
 * What each arm finds for one question: its pieces of context, best first (context.ts takes those
 * that fit the budget).
 *
 * `wiki` asks exactly what an assistant asks over MCP (api/agent.ts, agentSearch) and uses what
 * comes back as it comes: nothing is packed better here than the product packs it, so the
 * comparison measures what an assistant actually gets. `wiki-sources` is the same search kept to
 * the source passages: with it, what the pages add can be told from what the passages and the
 * search add. `gold` searches for nothing: it is handed the places the reference answer was written
 * from, which says how far the answering model gets with the right context.
 */

import { agentSearch, answeringLines, PASSAGES_PER_RESULT } from '../../api/agent.ts';
import type { Viewer } from '../../auth/acl.ts';
import { sql } from '../../db.ts';
import { excerptAround } from '../../search/excerpt.ts';
import { given, namedFirst } from '../../search/given.ts';
import { partShown } from '../../search/parts.ts';
import { planQuestion } from '../../search/plan.ts';
import { search } from '../../search/query.ts';
import { byRelevance } from '../../search/ranking.ts';
import { inTurnByStrength } from '../../search/turns.ts';
import { amendedNote, amendmentsOf } from '../../segment/amended.ts';
import { dense, hybrid, selfQuery, type Texts, technique } from './baseline.ts';
import { editionSource, editionTitle, type SourceText } from './corpus.ts';
import { type Item, isExternal, type Question, type SearchArm } from './types.ts';

/** Results asked of KiWi: the most an assistant may ask for (api/agent.ts). */
const RESULTS = 10;

export interface Retrieved {
  items: Item[];
  ms: number;
  /** Whether a cross-encoder ordered the list: false in an arm that has none, and when it did not answer in time. */
  reranked: boolean;
  /** A model server was late and the search went without it (by words alone, or in an order nobody judged): not what the arm does when everything answers. */
  late?: boolean;
}

/** A passage a page cites by the id it had when the page was written, as the passage it is now (passage_now). */
async function current(ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await sql<
    { id: string; now: string }[]
  >`select id, passage_now(id) as now from unnest(${ids}::text[]) as t(id)`;
  return new Map(rows.map((r) => [r.id, r.now]));
}

/**
 * The sources a section of a page cites, each once, as the numbers in its text stand for them: "Sources: [1] TechCrunch,
 * 2023-10-01 — title; [2] …". A section of one source has no numbers in its text, and says it once: "Source: …".
 */
export function sourcesLine(citations: Array<{ n: number; source?: string; document_title: string }>): string {
  const sources = new Map<number, string>();
  for (const c of citations)
    if (!sources.has(c.n)) sources.set(c.n, [c.source, c.document_title].filter(Boolean).join(' — '));
  if (sources.size === 0) return '';
  if (sources.size === 1) return `Source: ${[...sources.values()][0]}`;
  return `Sources: ${[...sources].map(([n, s]) => `[${n}] ${s}`).join('; ')}`;
}

async function wiki(q: string, viewer: Viewer): Promise<Retrieved> {
  const started = Date.now();
  const found = await agentSearch(viewer, q, RESULTS, '', undefined, { record: false });
  const ms = Date.now() - started;
  const now = await current(found.passages.flatMap((p) => p.citations.map((c) => c.id)));
  const items = found.passages.map(
    (p): Item => ({
      ref: p.ref,
      title: p.part_of ? `${p.part_of} / ${p.title}` : p.title,
      where: [p.source ?? p.as_of, p.heading, p.about?.join(' · ')].filter(Boolean).join(' · '),
      // As an assistant reads the passage: its text, after it what the last amendment changed in it, and, for a section
      // of a page, the sources it cites, each once, with whose it is and of when (numbered where there are several).
      text: [
        p.amended ? `${p.text}\n${amendedNote(p.amended)}` : p.text,
        p.ref.startsWith('segment:') ? '' : sourcesLine(p.citations),
      ]
        .filter(Boolean)
        .join('\n'),
      segment_ids: [...new Set(p.citations.map((c) => now.get(c.id) ?? c.id))],
    }),
  );
  // The overview and the leads put before the passages of a question about a whole source are judged by nobody: any passage that was says the cross-encoder answered.
  return {
    items,
    ms,
    reranked: found.passages.some((p) => p.relevance !== undefined),
    ...(found.degraded ? { late: true } : {}),
  };
}

/** The assistant's search kept to the source passages: planned, read into, ordered and given by their lines as api/agent.ts does it. */
async function wikiSources(q: string, viewer: Viewer): Promise<Retrieved> {
  const started = Date.now();
  const plan = await planQuestion(q);
  const found = await Promise.all(
    plan.searches.map((s, i) =>
      search({
        q: s,
        viewer,
        vertical: 'source',
        size: RESULTS,
        via: 'agent',
        record: false,
        deep: true,
        passages: PASSAGES_PER_RESULT,
        ...(plan.named?.[i] ? { named: plan.named[i] } : {}),
      }),
    ),
  );
  const lists = found.map((res) => {
    const judged = res.hits
      .flatMap((h, place) => h.passages.map((p, n) => ({ h, p, place, n })))
      .sort(
        byRelevance(
          (x) => x.p.relevance,
          (a, b) => a.place - b.place || a.n - b.n,
        ),
      );
    // The passages of the source the question names lead, as in the assistant's search (search/given.ts).
    return namedFirst(
      judged,
      (x) => x.h.named === true,
      (x) => x.p.relevance,
    ).flatMap(({ h, p }): Item[] =>
      p.segment_id
        ? [
            {
              ref: `segment:${p.segment_id}`,
              title: h.title,
              where: [p.source, p.heading, p.about?.join(' · ')].filter(Boolean).join(' · '),
              text: partShown(p.text, p.part),
              segment_ids: [p.segment_id],
              ...(p.relevance === undefined ? {} : { relevance: p.relevance }),
            },
          ]
        : [],
    );
  });
  const inOrder = inTurnByStrength(
    lists,
    (it) => it.ref,
    RESULTS * 6,
    (it) => it.relevance,
  );
  const amended = await amendmentsOf(inOrder.map((it) => it.segment_ids[0]!));
  // Without what only repeats a passage above it, as the assistant's search leaves it out (search/given.ts): a passage
  // an amendment changed stays, for what it read before.
  const taken = given(inOrder, RESULTS * 3, (it) => ({
    segment: it.segment_ids[0]!,
    part: false,
    text: it.text,
    cites: [],
    amended: amended.has(it.segment_ids[0]!),
  }));
  // For a question whose answer is short, a long passage that one of its lines answers is given by those lines, as the
  // assistant's search gives it (api/agent.ts, byTheirLines); one an amendment changed is given whole, with what it read
  // before.
  const lines =
    plan.whole || !plan.brief
      ? []
      : await answeringLines(
          taken.map((it) =>
            amended.has(it.segment_ids[0]!) ? undefined : { title: it.title, text: it.text, relevance: it.relevance },
          ),
          plan.searches,
        );
  const items = taken.map((it, i) =>
    amended.has(it.segment_ids[0]!)
      ? { ...it, text: `${it.text}\n${amendedNote(amended.get(it.segment_ids[0]!)!)}` }
      : lines[i] !== undefined
        ? { ...it, text: lines[i]! }
        : it,
  );
  // A search that found two sources or fewer has nothing for the cross-encoder to order (search/query.ts): it is whole
  // as it is, not one the cross-encoder was late for, which says so in what it went without.
  return {
    items,
    ms: Date.now() - started,
    reranked: found.every((r) => r.stages.reranked || r.hits.length <= 2),
    ...(plan.late || found.some((r) => r.stages.degraded) ? { late: true } : {}),
  };
}

/**
 * Plain RAG done well, given the same reading of the question: each thing asked is searched over the chunks, and the
 * lists take turns as KiWi's do, what each holds well before what it holds badly (search/turns.ts).
 */
export async function ragPlanned(q: string): Promise<Retrieved> {
  const started = Date.now();
  const plan = await planQuestion(q);
  const found = await Promise.all(plan.searches.map((s) => hybrid(s)));
  return {
    items: inTurnByStrength(
      found.map((f) => f.items),
      (it) => it.ref,
      60,
      (it) => it.relevance,
    ),
    ms: Date.now() - started,
    reranked: found.every((f) => f.reranked),
    ...(plan.late ? { late: true } : {}),
  };
}

/** Plain RAG with the question read as KiWi reads it: each thing asked searched on its own, and within the documents it names. */
async function ragSelfQuery(q: string): Promise<Retrieved> {
  const started = Date.now();
  const plan = await planQuestion(q);
  const found = await Promise.all(plan.searches.map((s, i) => selfQuery(s, plan.named?.[i])));
  return {
    items: inTurnByStrength(
      found.map((f) => f.items),
      (it) => it.ref,
      60,
      (it) => it.relevance,
    ),
    ms: Date.now() - started,
    reranked: found.every((f) => f.reranked),
    ...(plan.late ? { late: true } : {}),
  };
}

/** Around each place of the reference, about this much of its edition's text: the size of the chunks it is compared with. */
const GOLD_CHARS = 1200;

/**
 * The places a question's reference answer was written from, as context: a stretch of the edition's text
 * around each, in whole lines (a table's head row with its rows). Nothing is searched for. A question the
 * documents do not answer has no such place, and its context is empty.
 */
export function goldItems(q: Question, editions: SourceText[]): Retrieved {
  const items = q.gold.flatMap((g): Item[] => {
    const d = editions.find((e) => e.version_id === g.version_id);
    if (!d) return [];
    // A place known only as a page is the page: all of it is handed over.
    const text = g.quote ? excerptAround(d.text, g.start, GOLD_CHARS).text : d.text.slice(g.start, g.end);
    // Under its file and who issued it when: the right context says whose each piece is.
    return [
      {
        ref: `gold:${g.version_id}:${g.start}`,
        title: editionTitle(d, editions),
        where: editionSource(d),
        text,
        range: { version_id: g.version_id, start: g.start, end: g.end },
        segment_ids: g.segment_ids,
      },
    ];
  });
  return { items, ms: 0, reranked: false };
}

/** What a run hands every search: the editions' texts (for a chunk read as more than it holds), the model that writes for a technique, and what other systems found. */
export interface Hands {
  texts: Texts;
  model?: string;
  external?: Map<string, Map<string, Item[]>>;
}

export async function retrieve(arm: SearchArm, question: Question, viewer: Viewer, hands: Hands): Promise<Retrieved> {
  const q = question.question;
  if (arm === 'wiki') return wiki(q, viewer);
  if (arm === 'wiki-sources') return wikiSources(q, viewer);
  // Another system's context, as it was written down for this question: nothing is searched here, and nothing found is no context.
  if (isExternal(arm)) return { items: hands.external?.get(arm)?.get(question.id) ?? [], ms: 0, reranked: false };
  const started = Date.now();
  if (arm === 'rag-dense') return { items: await dense(q), ms: Date.now() - started, reranked: false };
  if (arm === 'rag-planned') return ragPlanned(q);
  if (arm === 'rag-selfquery') return ragSelfQuery(q);
  const h = arm === 'rag-hybrid' ? await hybrid(q) : await technique(arm, q, hands.texts, hands.model);
  return { items: h.items, ms: Date.now() - started, reranked: h.reranked };
}
