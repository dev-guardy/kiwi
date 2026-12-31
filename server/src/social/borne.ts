/**
 * What a writer says as true without naming a passage. The rules of evidence hold a sentence with a figure to a source
 * (ground.ts); one without a figure could still tell why a rule was made, what papers to bring or what a court would
 * make of it, and nobody had read that anywhere.
 *
 * Each such sentence is put to a model by itself, with the text it stands in and the passages that text cites: does it
 * tell the reader nothing new (a question, a scene, a turn to the next point), what the sources say, what follows from
 * them, or something they do not have. Asked of twenty at once the model let through what sounded like advice or a
 * conclusion ("without consent the notice is void, so nobody can be fined"); asked of one it does not, and a sentence
 * goes only where it says so twice. Before it goes it is looked for among all the passages: the model gives the words
 * that bear it out, code finds them there, and the sentence is weighed against the passage around them. What a passage
 * says after all is cited to it and stays. What only "follows" from one does not: weighed against that passage alone,
 * "so the same goes for every other case" follows from anything.
 */
import { z } from 'zod';
import { quoteInParts, type Shown, validQuotes } from '../compile/claims.ts';
import { citedIds } from '../compile/markup.ts';
import { renderEvidence } from '../compile/write/evidence.ts';
import { hardNumbers } from '../compile/write/lines.ts';
import type { DocInfo, Ev } from '../compile/write/types.ts';
import { prompts } from '../content/index.ts';
import { chatJson } from '../llm/client.ts';
import { mapLimit } from '../util/concurrency.ts';
import { errorMessage, log } from '../util/log.ts';
import { truncate } from '../util/text.ts';
import { MARKER } from './sentences.ts';

const MARKS = /(?:\[@[a-z0-9_]+\])+/g;
/** Words a sentence says something with: "It is.", "안 돼요." answers the heading over it and is nothing alone. */
const WORDS_MIN = 4;
/** Uncited sentences of one text asked about, at the most, and how many calls at a time. */
const ASKED_MOST = 48;
const LANES = 6;
/** The passages the sentences are read with: those the text cites, so many and so much of each. */
const READ_WITH = 14;
const READ_CHARS = 1500;
/** The least of a quote, in letters and digits. */
const QUOTE_MIN = 6;
/** How much of a passage stands around the words found in it, before and in all. */
const BEFORE = 500;
const AROUND = 1400;

const Judged = z.object({ says: z.string().default(''), is: z.string().default('') });
const Kinds = z.object({
  lines: z.array(z.object({ n: z.coerce.number().int(), is: z.string().default('') })).default([]),
});
const Found = z.object({
  lines: z
    .array(
      z.object({
        n: z.coerce.number().int(),
        s: z.coerce.number().int().catch(0).default(0),
        quote: z.string().nullable().default(''),
      }),
    )
    .default([]),
});

/**
 * Whether a sentence is one to ask about: prose of some length that cites nothing and leads into nothing. One with a
 * figure is the verifier's (ground.ts), unless it only says one again (`figures`). Pure.
 */
export function mayState(sentence: string, figures = false): boolean {
  const s = sentence.trim();
  if (!s || /^(?:#|>|\||\{\{)/.test(s) || /^\*\*[^*]+\*\*\s*[:：]?$/.test(s)) return false;
  if (/\[@[a-z0-9_]+\]/.test(s) || /[?？:：]["'”’)\]]*$/.test(s)) return false;
  if (!figures && hardNumbers(s).length) return false;
  return s.replace(MARKER, '').split(/\s+/).length >= WORDS_MIN || /[\p{Script=Han}\p{Script=Hiragana}]{8}/u.test(s);
}

/** The words of a passage around those found in it, on one line. Pure. */
export function around(text: string, quote: string): string {
  const flat = text.replace(/\s+/g, ' ');
  const at = Math.max(0, flat.indexOf(quote.replace(/\s+/g, ' ').slice(0, 20)));
  const from = Math.max(0, at - BEFORE);
  return flat.slice(from, from + AROUND);
}

const bare = (sentence: string) => sentence.replace(MARKER, '').replace(/\*\*/g, '').trim();
const numbered = (list: readonly string[]) => list.map((s, i) => `${i + 1}. ${s}`).join('\n');

type Ask = <T>(schema: z.ZodType<T>, maxTokens: number, system: string, user: string) => Promise<T>;
const asks =
  (purpose: string, taskId: string | number): Ask =>
  (schema, maxTokens, system, user) =>
    chatJson({ purpose, taskId, maxTokens, temperature: 0, system, user }, schema);

/** What bears a sentence out: the passage, its words found there by code, and whether it says the sentence. */
export interface Borne {
  id: string;
  quote: string;
  /** 'told': the passage says it. 'follows': anybody could say it from that. 'guessed': neither. Undefined: no answer. */
  is?: 'told' | 'follows' | 'guessed';
}

/**
 * For each of these sentences, by its place among them, what in the passages bears it out; one that nothing does is
 * not in it. Asked whether a sentence is in a passage a small model says no of some that stand there word for word;
 * asked for the words, it finds them, and they are found or not by code. Throws where a call fails.
 */
export async function whatBears(
  sentences: readonly string[],
  shown: { ev: Ev[]; docs: Map<string, DocInfo> },
  ask: { purpose: string; taskId: string | number },
): Promise<Map<number, Borne>> {
  const { ev, docs } = shown;
  if (!sentences.length || !ev.length) return new Map();
  const p = prompts.social.borne;
  const put = asks(ask.purpose, ask.taskId);
  const evidence = renderEvidence(ev, docs);
  const passages: Shown[] = ev.map((e) => ({ id: e.id, label: e.label, text: e.text, shown: e.shown }));
  const all = new Set(passages.map((x) => x.id));
  const every = sentences.map((_, i) => i);
  /** For each of these sentences, the passage that has the words given for it, and those words. */
  const look = async (list: readonly number[]) => {
    const reply = await put(
      Found,
      // Words of a regulation run long, and a reply cut off is no reply: every sentence would go unlooked for.
      400 + list.length * 320,
      p.find,
      p.found(evidence, numbered(list.map((i) => bare(sentences[i]!)))),
    );
    const got = new Map<number, Borne>();
    for (const { n, s, quote } of reply.lines) {
      const i = list[n - 1];
      const words = quote?.trim() ?? '';
      if (i === undefined || words.replace(/[^\p{L}\p{N}]/gu, '').length < QUOTE_MIN) continue;
      const id =
        validQuotes([{ n: s, quote: words }], all, (k) => passages[k - 1], passages)[0]?.segment_id ??
        [passages[s - 1], ...passages].find((x) => x && quoteInParts(words, x))?.id;
      if (id) got.set(i, { id, quote: words });
    }
    return got;
  };
  // Asked of twenty at once a small model passes over some that are there; asked of those alone it finds them.
  const found = await look(every);
  const missed = every.filter((i) => !found.has(i));
  if (missed.length) for (const [i, f] of await look(missed)) found.set(i, f);

  const pairs = every.filter((i) => found.has(i));
  if (!pairs.length) return found;
  const textOf = new Map(ev.map((e) => [e.id, e.text]));
  const weighed = await put(
    Kinds,
    60 + pairs.length * 20,
    p.weigh,
    pairs
      .map((i, k) => {
        const f = found.get(i)!;
        return p.pair(k + 1, around(textOf.get(f.id) ?? f.quote, f.quote), bare(sentences[i]!));
      })
      .join('\n\n'),
  );
  for (const [k, i] of pairs.entries()) {
    const said = weighed.lines.find((l) => l.n === k + 1)?.is;
    const is = /told/i.test(said ?? '') ? 'told' : /follows/i.test(said ?? '') ? 'follows' : 'guessed';
    found.set(i, { ...found.get(i)!, ...(said === undefined ? {} : { is }) });
  }
  return found;
}

/** Whether an uncited sentence tells the reader something neither the passages nor the cited sentences have: twice asked, twice said. */
async function adds(
  units: ReadonlyArray<string | null>,
  i: number,
  shown: { ev: Ev[]; docs: Map<string, DocInfo> },
  by: { purpose: string; taskId: string },
): Promise<boolean> {
  const p = prompts.social.borne;
  const text = units.map((u) => u ?? '').join('\n');
  const cited = new Set(citedIds(text));
  const read = [...shown.ev.filter((e) => cited.has(e.id)), ...shown.ev.filter((e) => !cited.has(e.id))]
    .slice(0, Math.min(READ_WITH, cited.size || READ_WITH))
    .map((e) => truncate(e.text, READ_CHARS));
  const user = p.asked(numbered(read), text.replace(MARKS, p.mark), bare(units[i]!));
  for (const temperature of [0, 0.5]) {
    const { is } = await chatJson({ ...by, maxTokens: 240, temperature, system: p.adds, user }, Judged);
    if (!/adds/i.test(is)) return false;
  }
  return true;
}

/**
 * The sentences of a text with what no passage bears out taken out (null) and the rest of what they state cited: all of
 * them, or the first `of` alone, the others read with them; `also` are those with a figure to be asked about as well.
 * A call that fails leaves them as they were.
 */
export async function borneOut(
  units: ReadonlyArray<string | null>,
  shown: { ev: Ev[]; docs: Map<string, DocInfo> },
  taskId: string,
  { of = units.length, also }: { of?: number; also?: ReadonlySet<number> } = {},
): Promise<Array<string | null>> {
  const at = units.flatMap((u, i) => (u && i < of && mayState(u, also?.has(i)) ? [i] : [])).slice(0, ASKED_MOST);
  if (!at.length || !shown.ev.length) return [...units];
  const by = { purpose: 'social.borne', taskId };
  try {
    const judged = await mapLimit(at, LANES, (i) => adds(units, i, shown, by));
    const stated = at.filter((_, k) => judged[k]);
    if (!stated.length) return [...units];
    const borne = await whatBears(
      stated.map((i) => units[i]!),
      shown,
      by,
    );
    const next = [...units];
    stated.forEach((i, k) => {
      const f = borne.get(k);
      next[i] = null;
      // Unanswered it is not shown to be a guess.
      if (f && f.is === undefined) next[i] = units[i]!;
      else if (f?.is === 'told') next[i] = `${units[i]!.trimEnd()}[@${f.id}]`;
    });
    return next;
  } catch (e) {
    log.warn('what a writer states without a source left as it is', { error: errorMessage(e) });
    return [...units];
  }
}
