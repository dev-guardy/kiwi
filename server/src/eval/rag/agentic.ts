/**
 * An assistant that searches for itself, as one works over MCP (api/mcp.ts): the question goes to the answering model
 * with two tools, and the model decides what to search for, what to open and when it knows enough to answer.
 *
 *   wiki-agent  KiWi's own tools: `search` gives the text the MCP tool gives a model (api/agent.ts, searchText),
 *               `open` a page, a source's contents or a passage
 *   rag-agent   the same model with retrieval over the chunks as its tool: `search` gives what plain RAG done well
 *               finds (rag-planned: hybrid search with a cross-encoder, a query that asks several things searched once
 *               for each, as KiWi's search does), `open` the text around a chunk it was given
 *
 * Everything else is the same for both: the instructions, the rules an answer follows (answer.ts, ANSWER_RULES), at
 * most AGENT_CALLS calls, and what one call may give, the run's budget. What the tools returned is the context of the
 * answer: what the judge reads to say whether it held the answer, and where the places of the answer are looked for.
 *
 * The other arms measure what one search hands over. These measure what an organisation gets when its assistant is
 * given the search to use as it sees fit, which is how KiWi is meant to be used in place of a web search engine.
 */
import { z } from 'zod';
import { agentOpenText, agentSearchTurn, within } from '../../api/agent.ts';
import type { Viewer } from '../../auth/acl.ts';
import { sql } from '../../db.ts';
import { chatJson } from '../../llm/client.ts';
import { amendedNote } from '../../segment/amended.ts';
import { ANSWER_RULES, type Answered, CHOOSE_RULES, listedOptions, optionNamed, PURPOSE } from './answer.ts';
import { ragPlanned, sourcesLine } from './arms.ts';
import type { Texts } from './baseline.ts';
import { pack } from './context.ts';
import type { AgentArm, Item, Question } from './types.ts';

/** Calls an assistant may make before it answers: a search for each of the two or three things a question needs, or a search and a second look. */
export const AGENT_CALLS = 3;

/** What the text around a chunk opened reaches, before and after it: about two chunks. */
const AROUND_CHARS = 2000;
/** Beyond what a search gives in full, how many more it names in a line each. */
const NAMED_MORE = 8;

const Step = z.object({
  action: z.enum(['search', 'open', 'answer']),
  query: z.string().nullish(),
  ref: z.string().nullish(),
  found: z.boolean().nullish(),
  answer: z.string().nullish(),
  choice: z.string().nullish(),
  cites: z.array(z.number().int()).nullish(),
});

function systemFor(options: boolean): string {
  return `You answer questions for people inside an organisation by searching its documents, from what your searches return and from nothing else.
You have two tools, and may call them ${AGENT_CALLS} times in all before you answer:
- search: give a query; it returns numbered passages of the documents, best first, each under what it is from.
- open: give a ref a passage carried; it returns all of what the ref points to.
Each turn, reply with one call, {"action": "search", "query": "..."} or {"action": "open", "ref": "..."}, or with your answer. Search for each thing the question needs; when what came back does not hold it, search again in other words, or open what looks closest. Answer as soon as you can.
The context of your answer is everything the tools returned, by the numbers they gave it.
${options ? CHOOSE_RULES : ANSWER_RULES}
${options ? 'Your answer: {"action": "answer", "choice": "A", "cites": [1, 2]}' : 'Your answer: {"action": "answer", "found": true or false, "answer": "...", "cites": [1, 2]}'}
Reply with JSON only.`;
}

/** What one call returned: the text the model reads, and the items it holds, numbered from where the last call stopped. */
interface Returned {
  text: string;
  items: Item[];
  /** Items named in a line, not given: nothing of them is in the context until one is opened. */
  named?: Item[];
  /** A model server was late and the call went without it. */
  late?: boolean;
}

interface Tools {
  search(query: string, first: number): Promise<Returned>;
  /** `known`: every item a call so far has given or named, by which a ref the tool cannot look up itself is opened. */
  open(ref: string, first: number, known: Item[]): Promise<Returned>;
}

const NOTHING = 'Nothing is at that ref: pass a ref exactly as a passage carried it.';

/** The current ids of the passages cited by id when a page was written (passage_now). */
async function nowOf(ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await sql<
    { id: string; now: string }[]
  >`select id, passage_now(id) as now from unnest(${ids}::text[]) as t(id)`;
  return new Map(rows.map((r) => [r.id, r.now]));
}

function wikiTools(viewer: Viewer, budget: number): Tools {
  return {
    async search(query, first) {
      const r = await agentSearchTurn(viewer, query, { budget, first });
      const now = await nowOf(r.passages.flatMap((p) => p.citations.map((c) => c.id)));
      // Each passage as the wiki arm takes it (arms.ts): its text, what an amendment changed, and the sources of a section.
      const items = r.passages.map(
        (p): Item => ({
          ref: p.ref,
          title: p.part_of ? `${p.part_of} / ${p.title}` : p.title,
          where: [p.source ?? p.as_of, p.heading].filter(Boolean).join(' · '),
          text: [
            p.amended ? `${p.text}\n${amendedNote(p.amended)}` : p.text,
            p.ref.startsWith('segment:') ? '' : sourcesLine(p.citations),
          ]
            .filter(Boolean)
            .join('\n'),
          segment_ids: [...new Set(p.citations.map((c) => now.get(c.id) ?? c.id))],
        }),
      );
      return { text: r.text, items, ...(r.degraded.length ? { late: true } : {}) };
    },
    async open(ref, first) {
      // As the MCP tool `open` gives it to a model (api/agent.ts, agentOpenText).
      const opened = await agentOpenText(viewer, ref, '', budget);
      if (!opened) return { text: NOTHING, items: [] };
      const now = await nowOf(opened.cites);
      const title = opened.text.split('\n')[0]!;
      // An opened passage is held as a passage is: its place in the context is where its words are.
      const item: Item = {
        ref: ref.startsWith('segment:') ? ref : `open:${ref}`,
        title,
        where: '',
        text: opened.text,
        segment_ids: opened.cites.map((id) => now.get(id) ?? id),
      };
      return { text: `[${first}] ${opened.text}`, items: [item] };
    },
  };
}

function ragTools(texts: Texts, budget: number): Tools {
  return {
    async search(query, first) {
      const found = await ragPlanned(query);
      const items = pack(found.items, budget);
      const more = found.items.slice(items.length, items.length + NAMED_MORE);
      const text = [
        ...items.map(
          (it, k) => `[${first + k}] ${[it.title, it.where].filter(Boolean).join(' — ')} · ref ${it.ref}\n${it.text}`,
        ),
        ...(more.length
          ? [
              'Not shown, to keep this short (open a ref to read one):',
              ...more.map(
                (it, k) =>
                  `[${first + items.length + k}] ${it.title}${it.where ? ` — ${it.where}` : ''} · ref ${it.ref}`,
              ),
            ]
          : []),
      ].join('\n\n');
      // Those named in a line hold nothing until they are opened: only what was given in full is in the context.
      return { text, items, named: more, ...(found.late ? { late: true } : {}) };
    },
    async open(ref, first, known) {
      const it = known.find((x) => x.ref === ref);
      const edition = it?.range ? texts.get(it.range.version_id) : undefined;
      if (!it?.range || !edition) return { text: NOTHING, items: [] };
      // The chunk with what stands around it, in whole lines.
      let start = Math.max(0, it.range.start - AROUND_CHARS);
      let end = Math.min(edition.text.length, it.range.end + AROUND_CHARS);
      start = start === 0 ? 0 : edition.text.indexOf('\n', start) + 1 || start;
      end = edition.text.lastIndexOf('\n', end) > it.range.end ? edition.text.lastIndexOf('\n', end) : end;
      const text = within(edition.text.slice(start, end), budget);
      const range = { version_id: it.range.version_id, start, end: start + text.length };
      return {
        text: `[${first}] ${it.title} — around ${it.where || 'the chunk'} · ref ${ref}\n${text}`,
        items: [{ ref: `open:${ref}`, title: it.title, where: it.where, text, range, segment_ids: [] }],
      };
    },
  };
}

export interface Searched {
  items: Item[];
  /** What the tools returned, in the order they returned it: the context the answer was written from. */
  context: string;
  answer: Answered;
  calls: number;
  ms: number;
  late: boolean;
}

/** The question put to the model with the tools of its arm, until it answers or has no call left. */
export async function searchAndAnswer(
  arm: AgentArm,
  q: Question,
  viewer: Viewer,
  texts: Texts,
  budget: number,
  model?: string,
): Promise<Searched> {
  const started = Date.now();
  const tools = arm === 'wiki-agent' ? wikiTools(viewer, budget) : ragTools(texts, budget);
  const items: Item[] = [];
  const named: Item[] = [];
  const said: string[] = [];
  let late = false;
  let calls = 0;
  const system = systemFor(!!q.options);
  for (;;) {
    const left = AGENT_CALLS - calls;
    const user = [
      `[Question]\n${q.question}`,
      ...(q.options ? [`[Options]\n${listedOptions(q.options)}`] : []),
      ...said,
      left > 0 ? `[${left} ${left === 1 ? 'call' : 'calls'} left]` : '[No calls left: answer now.]',
    ].join('\n\n');
    const step = await chatJson(
      { purpose: PURPOSE.answer, system, user, maxTokens: 1200, temperature: 0, ...(model ? { model } : {}) },
      Step,
    );
    const asked = (step.action === 'search' ? step.query : step.action === 'open' ? step.ref : undefined)
      ?.replace(/\s+/g, ' ')
      .trim();
    if (asked && left > 0) {
      calls++;
      const got =
        step.action === 'search'
          ? await tools.search(asked.slice(0, 300), items.length + 1)
          : await tools.open(asked, items.length + 1, [...items, ...named]);
      items.push(...got.items);
      named.push(...(got.named ?? []));
      late ||= got.late === true;
      said.push(`[${step.action === 'search' ? 'Search' : 'Open'} ${calls}] ${asked}\n${got.text}`);
      continue;
    }
    // An answer, or a call with none left: what it said stands, and a call is no answer.
    const cites = [...new Set(step.cites ?? [])].filter((n) => n >= 1 && n <= items.length);
    const answer: Answered = q.options
      ? ((chosen) => ({ found: chosen !== undefined, answer: chosen ?? '', cites }))(
          step.action === 'answer' ? optionNamed(step.choice ?? step.answer ?? '', q.options) : undefined,
        )
      : {
          found: step.action === 'answer' && step.found === true && !!step.answer?.trim(),
          answer: step.action === 'answer' ? (step.answer ?? '').trim() : '',
          cites,
        };
    return { items, context: said.join('\n\n'), answer, calls, ms: Date.now() - started, late };
  }
}
