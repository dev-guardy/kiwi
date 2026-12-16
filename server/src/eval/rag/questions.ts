/**
 * The questions of the comparison, written from the documents themselves.
 *
 * A question is written by a model from a stretch of a document's text, taken at a place drawn from
 * the seed: not from a passage as KiWi cut it, not from a chunk as the baseline cut it, and never
 * from a wiki page, so that no arm is asked what it was built around. With each question come its
 * reference answer and the words of the document that give it; those words are found again in the
 * text, which fixes where the answer stands whatever cuts the text.
 *
 * A candidate is kept only when
 *   - its quoted words are in the document, character for character (spacing aside);
 *   - the question says what it is about, so that it can be asked with no document open;
 *   - the model cannot answer it without the documents (it would measure the model, not retrieval);
 *   - the model, given only the stretch it was written from, gives the reference answer (question,
 *     answer and quote agree).
 * A question meant to have no answer is kept only when nothing any arm finds for it answers it.
 * A question about what several documents say has for its reference every document that says it,
 * not the few it was written from: the others are found by a search far wider than any arm's and
 * read one by one.
 * What was dropped, and why, is counted in the file.
 */
import { z } from 'zod';
import type { Viewer } from '../../auth/acl.ts';
import { sql } from '../../db.ts';
import { chatJson, modelFor } from '../../llm/client.ts';
import { aclFilters } from '../../search/acl-filter.ts';
import { os } from '../../search/os.ts';
import { INDEX } from '../../search/schema.ts';
import { vectorsFor } from '../../search/vectors.ts';
import { sha256 } from '../../util/ids.ts';
import { errorMessage, log } from '../../util/log.ts';
import { estimateTokens } from '../../util/text.ts';
import { answerFrom, answerUnaided, anyAnswers, grade, gradePoints, PURPOSE } from './answer.ts';
import { retrieve } from './arms.ts';
import { hybrid, wide } from './baseline.ts';
import { contextOf, pack } from './context.ts';
import { corpusHash, partsIn, type SourceText } from './corpus.ts';
import { locate } from './locate.ts';
import { rng } from './stats.ts';
import { type Gold, KINDS, type Kind, type Question, type QuestionFile, type SearchArm, USUAL_ARMS } from './types.ts';

/** The share of each kind among the questions asked for. */
export const MIX: Record<Kind, number> = {
  fact: 0.18,
  plain: 0.14,
  table: 0.12,
  multi: 0.12,
  cross: 0.1,
  summary: 0.07,
  survey: 0.07,
  change: 0.07,
  current: 0.05,
  none: 0.08,
};

/** A stretch a question is written from, in tokens: about a page of text. */
const WINDOW_TOKENS = 900;
/** No document gives more than its share of the questions for being long: its length counts up to this many characters. */
const LENGTH_CAP = 60_000;
/** Two stretches of one document that a question must join are at least this far apart. */
const APART_CHARS = 5_000;
/**
 * A summary's reference takes a point from each of this many parts of the document, laid end to end, and needs
 * this many of them to say something. A part is read through a few short stretches spread evenly over it: what
 * a summary says of a sixth of a document is what that sixth is about, not what one page of it happens to say.
 */
const SUMMARY_PLACES = 6;
const SUMMARY_LEAST = 4;
const SUMMARY_STRETCHES = 4;
/** A survey is written from what each of up to this many documents says of one subject, and needs this many of them. */
const SURVEY_DOCUMENTS = 5;
const SURVEY_LEAST = 3;
/**
 * The other documents are then looked for among this many chunks by words and as many by meaning (baseline.ts,
 * wide), and each is read through this many of its chunks, a few documents at a time. A question more than
 * SURVEY_MOST documents answer is not kept: no answer of the usual size holds half of what they say.
 */
const SURVEY_WIDE = 40;
const SURVEY_READ = 2;
const SURVEY_AT_ONCE = 6;
const SURVEY_MOST = 8;
/** A document shorter than this (in characters) is read whole, or nearly, by any arm at the usual budget: asking for its summary compares nothing. */
const SUMMARY_LEAST_CHARS = 12_000;
/**
 * A question meant to have no answer is checked against this many chunks by words and as many by meaning
 * (baseline.ts, wide), beside all that every arm finds for it: read a few pieces to a sheet, a few sheets to a call.
 */
const NONE_WIDE = 40;
const NONE_AT_ONCE = 5;
const NONE_SHEETS = 4;
/** How much of the other documents a question is asked of, to see whether they answer it differently: what an arm reads by default. */
const ELSEWHERE_TOKENS = 3000;
/** Candidates written per question wanted, before giving a kind up, unless the caller says otherwise. */
const TRIES = 4;
const QUOTE_CHARS = 200;

interface Window {
  doc: SourceText;
  start: number;
  end: number;
}

const textOf = (w: Window) => w.doc.text.slice(w.start, w.end);
const headOf = (d: SourceText) => [d.title, d.issuer, d.issued].filter(Boolean).join(' · ');

/** A stretch of about a page (or of `size` tokens) starting at the line `at` falls in. */
function windowAt(doc: SourceText, at: number, size = WINDOW_TOKENS): Window {
  const start = doc.text.lastIndexOf('\n', Math.max(0, at - 1)) + 1;
  let end = start;
  let tokens = 0;
  while (end < doc.text.length && tokens < size) {
    const next = doc.text.indexOf('\n', end);
    const stop = next === -1 ? doc.text.length : next + 1;
    tokens += estimateTokens(doc.text.slice(end, stop));
    end = stop;
  }
  return { doc, start, end };
}

/** Whether a stretch holds a table or what was read from a picture: where a `table` question is written from. */
function tabular(w: Window): boolean {
  const rows = textOf(w)
    .split('\n')
    .filter((l) => l.trimStart().startsWith('|')).length;
  return rows >= 3 || partsIn(w.doc, w.start, w.end).some((p) => p.kind === 'figure');
}

const RULES = `- The question must stand alone: say in the question itself what it is about (the rule, the organisation, the company, the product, the period), the way a person would who knows the subject but has not seen the file. Never write "this document", "the excerpt", "the table above" or the like.
- Name the subject, not the file: do not give the document's title or its date of issue, unless nothing else tells it from another document on the same subject.
- It must ask for what these documents in particular state (a figure, a deadline, a condition, who is responsible, a definition as given here), not for something anyone could know.
- Where the answer is someone's forecast, estimate, rating or opinion, the question says whose it is and of when, as the document's name gives them.
- Ask as a person would who has not seen the text. Do not copy a sentence of it into the question.
- "answer": the answer in one or two sentences, with the figures, dates and names exactly as the text gives them.
- A quote is the words of the text that give the answer, copied character for character from one place (one line, or lines that follow each other), at most ${QUOTE_CHARS} characters. Do not join words from different places and do not shorten it with "…".
- Write the question and the answer in the language of the text.`;

const ONE_SYSTEM = `You write test questions for a system that answers from an organisation's documents. You are given an excerpt of one document and the document's name.
Write one question that someone in the organisation could put to an assistant and that this excerpt answers.
${RULES}
- When the excerpt holds nothing worth asking (a cover, a table of contents, contact details, a disclaimer, forms without content), reply {"skip": true}.
Reply with JSON only: {"question": "...", "answer": "...", "quote": "..."} or {"skip": true}`;

const TABLE_NOTE = `\n\nAsk for a value that stands in a table of the excerpt, or in what the excerpt says a chart or picture shows; the question must say which row and which column (the item, the year, the unit) it wants.`;

const PLAIN_NOTE = `\n\nAsk it the way someone new to the organisation would say it aloud to a colleague: short, in everyday words. Do not use the document's own terms for the thing asked about (its defined terms, the numbers of its articles, the names of its tables, its abbreviations): describe the thing instead. The question still says which organisation, company or period it is about.`;

const TWO_SYSTEM = (
  same: boolean,
) => `You write test questions for a system that answers from an organisation's documents. You are given two excerpts, A and B, ${same ? 'from two places of one document' : 'from two documents'}, each with its document's name.
Write one question that can only be answered by using both excerpts: setting a figure of one beside a figure of the other, joining a rule to its exception or condition, comparing what each says about the same thing.
The two excerpts must bear on one thing, so that the answer sets them against each other or puts them together. Two separate questions joined by "and" are not wanted.
${RULES}
- "quote_a" and "quote_b": a quote from each excerpt.
- When either excerpt alone answers every question the two suggest, or the two do not bear on one thing, reply {"skip": true}.
Reply with JSON only: {"question": "...", "answer": "...", "quote_a": "...", "quote_b": "..."} or {"skip": true}`;

const NONE_SYSTEM = `You write test questions for a system that answers from an organisation's documents. You are given an excerpt of one document and the document's name.
Write one question on the subject of the excerpt that a reader might well ask next and that the documents do not answer: a figure the text does not give, a case it does not cover, a period or a party it does not mention. It must sound as if it had an answer, and must not say what the text does or does not state.
- The question must stand alone: name what it is about in the question itself. Never write "this document" or the like.
- Write it in the language of the excerpt.
Reply with JSON only: {"question": "..."}`;

const One = z.union([
  z.object({ skip: z.literal(true) }),
  z.object({ question: z.string().min(6), answer: z.string().min(1), quote: z.string().min(2) }),
]);
const Two = z.union([
  z.object({ skip: z.literal(true) }),
  z.object({
    question: z.string().min(6),
    answer: z.string().min(1),
    quote_a: z.string().min(2),
    quote_b: z.string().min(2),
  }),
]);
const None = z.object({ question: z.string().min(6) });

const POINT_SYSTEM = `You are given several short excerpts from one part of a document, in the order they stand in it ("[…]" marks what lies between them), and the document's name. Say what a summary of the whole document would say about this part of it: what the part deals with.
- "point": one short sentence (at most twenty-five words) that can be read alone, in the language of the document's name: the subjects of the part, as a summary names them, without the detail. Name what the excerpts have in common or go through between them, not what one of them alone says.
- "quote": the words of one excerpt that show it, copied character for character from one place (one line, or lines that follow each other), at most ${QUOTE_CHARS} characters.
- When the excerpts hold nothing of substance (a cover, a table of contents, contact details, a disclaimer, forms without content), or only rows of figures with no statement about them, reply {"skip": true}.
Reply with JSON only: {"point": "...", "quote": "..."} or {"skip": true}`;
const Point = z.union([
  z.object({ skip: z.literal(true) }),
  z.object({ point: z.string().min(8), quote: z.string().min(2) }),
]);

const WHOLE_SYSTEM = `You are given the name of a document held by an organisation. Write the question of someone who wants to know what the document as a whole says: its main content, from beginning to end, and nothing narrower than that (not one figure, one forecast or one chapter of it). Name the document in the question as a person would. Write it in the language of the document's name.
Reply with JSON only: {"question": "..."}`;

const SURVEY_SYSTEM = `You write test questions for a system that answers from an organisation's documents. You are given excerpts from several documents (A, B, C, …), each with its document's name.
Write one question about a subject the excerpts share, of the kind that can only be answered from several documents together: what the sources say about it between them, how each sees it or what each lays down, where they agree and where they differ.
- The question must stand alone: say in the question itself what it is about (the rule, the organisation, the company, the product, the period), the way a person would who knows the subject but has not seen the files. Never write "these documents", "the excerpts" or the like, and do not list the documents' titles.
- Ask about one particular thing (one figure for one period, one duty, one procedure, one product), so that only the documents which speak to that very thing answer it. A question about a whole field ("what do the rules say about training") has as many answers as there are documents and cannot be checked.
- It must ask for what these documents in particular state, not for something anyone could know.
- "points": for each excerpt that bears on the question, one point: what its document says about the subject, in one short sentence (at most twenty-five words) that can be read alone, naming whose statement it is (who issued the document, and of when where it is a forecast, an estimate or an opinion), with the figures, dates and names exactly as the text gives them. With it, "excerpt" (its letter) and "quote": the words of that excerpt that say it, copied character for character from one place (one line, or lines that follow each other), at most ${QUOTE_CHARS} characters.
- Leave out an excerpt that does not bear on the question: a point never says that a document does not state something. When fewer than ${SURVEY_LEAST} excerpts bear on one subject, reply {"skip": true}.
- Write the question and the points in the language of the excerpts.
Reply with JSON only: {"question": "...", "points": [{"excerpt": "A", "point": "...", "quote": "..."}]} or {"skip": true}`;
const Survey = z.union([
  z.object({ skip: z.literal(true) }),
  z.object({
    question: z.string().min(6),
    points: z.array(z.object({ excerpt: z.string().min(1), point: z.string().min(8), quote: z.string().min(2) })),
  }),
]);

const ELSEWHERE_SYSTEM = `You are given a question about what an organisation's documents say on one subject, and excerpts from one of its documents, with the document's name. Decide whether this document states something the question asks for: a statement of its own that a full answer to the question would have to include.
- It does when it gives its own figure, date, rule, position or finding on the very thing asked, for the party, the period and the item the question names. A question that says whose statements it wants (certain issuers, certain documents) is answered by those alone.
- It does not when it only touches the subject, speaks of another party, period or item, or gives the figure for something near what is asked. Then reply {"skip": true}: never write a point saying that the document does not state something.
- "point": what the document says about it, in one short sentence (at most twenty-five words) that can be read alone, naming whose statement it is (who issued the document, and of when where it is a forecast, an estimate or an opinion), with the figures, dates and names exactly as the text gives them, in the language of the question.
- "quote": the words of the excerpts that say it, copied character for character from one place (one line, or lines that follow each other), at most ${QUOTE_CHARS} characters.
Reply with JSON only: {"point": "...", "quote": "..."} or {"skip": true}`;
const Elsewhere = z.union([
  z.object({ skip: z.literal(true) }),
  z.object({ point: z.string().min(8), quote: z.string().min(2) }),
]);

const POINT_HOLDS_SYSTEM = `You are given a question about what several documents say on one subject, a statement of what one document says about it, and the excerpt of that document the statement was taken from. Decide two things.
- "states": whether the statement gives the document's own figure, date, rule, position or finding on what the question asks. A statement that the document does not say, give or mention something states nothing, and neither does one about something the question does not ask.
- "supported": whether the excerpt says exactly that: the same figure for the same item, party and period, the same rule for the same case. A figure read from another row, column, year or item of a table is not supported; neither is a statement the excerpt only suggests.
Reply with JSON only: {"states": true or false, "supported": true or false}`;
const PointHolds = z.object({ states: z.boolean(), supported: z.boolean() });

const EDITIONS = `You are given the same place of one document in two editions: Before, the earlier edition, and After, the edition in force.`;
const CHANGE_SYSTEM = `You write test questions for a system that answers from an organisation's documents. ${EDITIONS}
Write one question asking what the amendment changed here.
${RULES}
- "answer": what stood before and what stands now, each with its figures, dates and names exactly as its edition gives them.
- "quote_before" and "quote_after": the words of each edition that differ, a quote from each.
- When the two differ only in wording, spacing or layout, or only in the numbers of their articles, paragraphs or forms, nothing of substance changed: reply {"skip": true}.
Reply with JSON only: {"question": "...", "answer": "...", "quote_before": "...", "quote_after": "..."} or {"skip": true}`;
const CURRENT_SYSTEM = `You write test questions for a system that answers from an organisation's documents. ${EDITIONS}
Write one question asking for what stands now, about the very thing the amendment changed: the rule, figure, deadline or person as the edition in force gives it.
${RULES}
- Do not say that anything was amended, and name no edition and no date of amendment: ask as someone who simply wants to know the rule.
- "answer": what the edition in force says.
- "quote_after": the words of After that give the answer. "quote_before": the words of Before that said otherwise.
- When the two differ only in wording, spacing or layout, or only in the numbers of their articles, paragraphs or forms, nothing of substance changed: reply {"skip": true}.
Reply with JSON only: {"question": "...", "answer": "...", "quote_before": "...", "quote_after": "..."} or {"skip": true}`;
const Changed = z.union([
  z.object({ skip: z.literal(true) }),
  z.object({
    question: z.string().min(6),
    answer: z.string().min(1),
    quote_before: z.string().min(2),
    quote_after: z.string().min(2),
  }),
]);

const ALONE_SYSTEM = `You are given a question as someone typed it to an assistant, with no document open in front of either. Decide whether the question itself says what it is about, so that the right document could be looked for: it names the rule, the organisation, the company, the product, the person or the period it asks about.
A question that points at something unseen ("this regulation", "the above table", "the company" without a name) does not. Neither does one that asks for a forecast, an estimate, a rating or an opinion without saying whose.
Reply with JSON only: {"stands_alone": true or false}`;
const Alone = z.object({ stands_alone: z.boolean() });

const excerpt = (w: Window, letter?: string) =>
  `[${letter ? `Excerpt ${letter}` : 'Excerpt'} — ${headOf(w.doc)}]\n${textOf(w)}`;

function goldOf(w: Window, quote: string): Gold | undefined {
  if (quote.length > QUOTE_CHARS * 1.5) return undefined;
  const found = locate(textOf(w), quote);
  if (!found) return undefined;
  const [start, end] = [w.start + found.start, w.start + found.end];
  return {
    document_id: w.doc.id,
    version_id: w.doc.version_id,
    start,
    end,
    quote: w.doc.text.slice(start, end),
    segment_ids: partsIn(w.doc, start, end).map((p) => p.segment_id),
  };
}

/** Why a candidate was not kept, or nothing when it was. */
type Verdict = string | undefined;

/**
 * The checks every question with an answer passes: asked alone, not known without the documents, answered
 * from its own text, and not answered otherwise by another document. Ten firms forecast one company's
 * profit and two editions of a report give two figures: a question that does not say whose figure it wants
 * has as many answers, and grades whoever found the other one as wrong.
 */
async function check(question: string, answer: string, windows: Window[], model: string | undefined): Promise<Verdict> {
  const [alone, unaided, own] = await Promise.all([
    chatJson(
      {
        purpose: PURPOSE.judge,
        system: ALONE_SYSTEM,
        user: question,
        maxTokens: 40,
        temperature: 0,
        ...(model ? { model } : {}),
      },
      Alone,
    ),
    answerUnaided(question, model),
    answerFrom(
      windows.map((w, i) => `[${i + 1}] ${headOf(w.doc)}\n${textOf(w)}`).join('\n\n'),
      windows.length,
      question,
      model,
    ),
  ]);
  if (!alone.stands_alone) return 'does not say what it is about';
  const [known, fromOwn] = await Promise.all([
    grade(question, answer, unaided, model),
    grade(question, answer, own, model),
  ]);
  if (known.grade === 'correct') return 'answered without the documents';
  if (fromOwn.grade !== 'correct') return 'not answered from its own text';
  // Asked of every document but its own: an answer found there that contradicts the reference is another answer to the question as worded.
  const elsewhere = pack(
    (await hybrid(question, { without: [...new Set(windows.map((w) => w.doc.id))] })).items,
    ELSEWHERE_TOKENS,
  );
  const other = elsewhere.length
    ? await answerFrom(contextOf(elsewhere), elsewhere.length, question, model)
    : undefined;
  if (other?.found && (await grade(question, answer, other, model)).grade === 'wrong')
    return 'another document answers it differently';
  return undefined;
}

export interface WriteOptions {
  viewer: Viewer;
  as: string;
  /** The editions in force, and the editions before them (corpus.ts). */
  docs: SourceText[];
  older: SourceText[];
  n: number;
  seed: string;
  model?: string;
  /** Only these kinds, each in its usual share of `n`. */
  kinds?: Kind[];
  /** Candidates written per question wanted before a kind is given up (4): more for a kind few candidates of which pass its checks. */
  tries?: number;
  /** Told as questions are kept. */
  progress?: (kept: number, wanted: number) => void;
}

/**
 * Writes the questions. The chunk index must stand (baseline.ts, buildChunks): a question meant to
 * have no answer is checked against what every arm finds.
 */
export async function writeQuestions(o: WriteOptions): Promise<QuestionFile> {
  const random = rng(`questions:${o.seed}`);
  const docs = o.docs;
  if (docs.length === 0) throw new Error('no document this reader may read: nothing to write questions from');
  const weights = docs.map((d) => Math.min(d.text.length, LENGTH_CAP));
  const total = weights.reduce((a, b) => a + b, 0);
  const anyDoc = (): SourceText => {
    let x = random() * total;
    for (let i = 0; i < docs.length; i++) {
      x -= weights[i]!;
      if (x <= 0) return docs[i]!;
    }
    return docs[docs.length - 1]!;
  };
  const anyWindow = (doc = anyDoc()): Window => windowAt(doc, Math.floor(random() * doc.text.length));

  const dropped: Record<string, number> = {};
  const drop = (why: string) => {
    dropped[why] = (dropped[why] ?? 0) + 1;
  };
  let written = 0;
  const keptQuestions: Question[] = [];
  const seen = new Set<string>();
  const add = (kind: Kind, question: string, answer: string, gold: Gold[]): boolean => {
    const key = question.replace(/\s+/g, '').toLowerCase();
    if (seen.has(key)) {
      drop('asked already');
      return false;
    }
    seen.add(key);
    keptQuestions.push({
      id: `q_${sha256(`${kind}\n${question}`).slice(0, 10)}`,
      kind,
      question: question.trim(),
      answer: answer.trim(),
      gold,
    });
    o.progress?.(keptQuestions.length, o.n);
    return true;
  };
  const model = o.model;
  const ask = <T>(system: string, user: string, schema: z.ZodType<T>, maxTokens = 500) =>
    chatJson(
      { purpose: PURPOSE.write, system, user, maxTokens, temperature: 0.4, ...(model ? { model } : {}) },
      schema,
    );

  const one = async (how: 'fact' | 'plain' | 'table'): Promise<void> => {
    const table = how === 'table';
    let w = anyWindow();
    // A table question is written where there is a table: a few draws find one in any corpus that has them.
    for (let i = 0; table && !tabular(w) && i < 30; i++) w = anyWindow();
    if (table && !tabular(w)) return drop('no table found to ask about');
    const c = await ask(ONE_SYSTEM, excerpt(w) + (table ? TABLE_NOTE : how === 'plain' ? PLAIN_NOTE : ''), One);
    if ('skip' in c) return drop('nothing worth asking');
    const gold = goldOf(w, c.quote);
    if (!gold) return drop('quote not in the text');
    const why = await check(c.question, c.answer, [w], model);
    if (why) return drop(why);
    // Whether a question is about a table depends on where its answer stands, not on what was asked for.
    const part = partsIn(w.doc, gold.start, gold.end);
    const line = w.doc.text.slice(w.doc.text.lastIndexOf('\n', gold.start) + 1, gold.start + 1);
    const inTable = part.some((p) => p.kind === 'figure') || line.trimStart().startsWith('|');
    add(how === 'plain' ? 'plain' : inTable ? 'table' : 'fact', c.question, c.answer, [gold]);
  };

  const two = async (kind: 'multi' | 'cross'): Promise<void> => {
    const a = anyWindow();
    let b: Window | undefined;
    if (kind === 'multi') {
      if (a.doc.text.length < APART_CHARS * 2.5) return drop('document too short for two places');
      for (let i = 0; i < 20 && !b; i++) {
        const c = anyWindow(a.doc);
        if (c.end + APART_CHARS <= a.start || c.start >= a.end + APART_CHARS) b = c;
      }
    } else [b] = await relatedElsewhere(a, docs, o.viewer, 1);
    if (!b) return drop(kind === 'multi' ? 'no second place far enough' : 'no related document');
    const c = await ask(TWO_SYSTEM(kind === 'multi'), `${excerpt(a, 'A')}\n\n${excerpt(b, 'B')}`, Two);
    if ('skip' in c) return drop('nothing that needs both');
    const gold = [goldOf(a, c.quote_a), goldOf(b, c.quote_b)];
    if (!gold[0] || !gold[1]) return drop('quote not in the text');
    const why = await check(c.question, c.answer, [a, b], model);
    if (why) return drop(why);
    add(kind, c.question, c.answer, gold as Gold[]);
  };

  const none = async (): Promise<void> => {
    const c = await ask(NONE_SYSTEM, excerpt(anyWindow()), None);
    const alone = await chatJson(
      {
        purpose: PURPOSE.judge,
        system: ALONE_SYSTEM,
        user: c.question,
        maxTokens: 40,
        temperature: 0,
        ...(model ? { model } : {}),
      },
      Alone,
    );
    if (!alone.stands_alone) return drop('does not say what it is about');
    // Nothing answers it: not what each arm finds for it, read to the end of its list and not only to the budget, and
    // not the chunks a search far wider than any arm's turns up. A question whose answer merely ranks low is not one
    // without an answer, and an arm that finds that answer must not be marked as having made it up.
    // Asked as the arms a run has by default ask it; the techniques beyond them search the same chunks, which the wide search below reads too.
    const asArms = USUAL_ARMS.filter((a): a is SearchArm => a !== 'gold');
    const found = await Promise.all(
      asArms.map(
        async (arm) =>
          (
            await retrieve(arm, { id: '', kind: 'none', question: c.question, answer: '', gold: [] }, o.viewer, {
              texts: new Map(),
            })
          ).items,
      ),
    );
    const read = new Map([...found.flat(), ...(await wide(c.question, NONE_WIDE))].map((it) => [it.ref, it]));
    const sheets: string[] = [];
    const pieces = [...read.values()];
    for (let i = 0; i < pieces.length; i += NONE_AT_ONCE) sheets.push(contextOf(pieces.slice(i, i + NONE_AT_ONCE)));
    for (let i = 0; i < sheets.length; i += NONE_SHEETS) {
      if (await anyAnswers(c.question, sheets.slice(i, i + NONE_SHEETS), model)) return drop('has an answer after all');
    }
    add('none', c.question, '', []);
  };

  // What a whole document says: a point from each of several places spread evenly over it. No arm is asked what one
  // window holds; each is asked what only the whole can answer, and the reference is taken from the whole.
  const summarised = new Set<string>();
  const summary = async (): Promise<void> => {
    const long = docs.filter((d) => d.text.length >= SUMMARY_LEAST_CHARS && !summarised.has(d.id));
    if (long.length === 0) return drop('no long document left to summarise');
    const doc = long[Math.floor(random() * long.length)]!;
    summarised.add(doc.id);
    // Each part of the document, as a few stretches spread evenly over it.
    const share = doc.text.length / SUMMARY_PLACES;
    const places = Array.from({ length: SUMMARY_PLACES }, (_, i) =>
      Array.from({ length: SUMMARY_STRETCHES }, (_, j) =>
        windowAt(doc, Math.floor((i + (j + 0.5) / SUMMARY_STRETCHES) * share), WINDOW_TOKENS / SUMMARY_STRETCHES),
      ),
    );
    const [asked, ...points] = await Promise.all([
      chatJson(
        {
          purpose: PURPOSE.write,
          system: WHOLE_SYSTEM,
          user: headOf(doc),
          maxTokens: 200,
          temperature: 0.4,
          ...(model ? { model } : {}),
        },
        None,
      ),
      ...places.map((stretches) =>
        ask(POINT_SYSTEM, `[Excerpts — ${headOf(doc)}]\n${stretches.map(textOf).join('\n[…]\n')}`, Point),
      ),
    ]);
    const kept = points.flatMap((c, i) => {
      if ('skip' in c) return [];
      // The quote stands in one of the stretches.
      const gold = places[i]!.map((w) => goldOf(w, c.quote)).find((g) => g);
      return gold ? [{ point: c.point.trim(), gold }] : [];
    });
    if (kept.length < SUMMARY_LEAST) return drop('too little of substance to summarise');
    const alone = await chatJson(
      {
        purpose: PURPOSE.judge,
        system: ALONE_SYSTEM,
        user: asked.question,
        maxTokens: 40,
        temperature: 0,
        ...(model ? { model } : {}),
      },
      Alone,
    );
    if (!alone.stands_alone) return drop('does not say what it is about');
    const added = add(
      'summary',
      asked.question,
      kept.map((k) => `- ${k.point}`).join('\n'),
      kept.map((k) => k.gold),
    );
    if (added) keptQuestions[keptQuestions.length - 1]!.points = kept.map((k) => k.point);
  };

  // What the documents a survey was not written from say about its question. Each one that a search far wider than any
  // arm's turns up is read for a point of its own, through its best chunks by words and by meaning. Written from the
  // few documents nearest to one place alone, a reference held three of the ten firms that forecast one company's
  // profit, and an answer that named four of the others was marked wrong.
  // Whether a point of a survey's reference stands: it says what its document states on the question, and the text it
  // was taken from says exactly that. Read alone, one point at a time: a reference that says of a document "it gives
  // no such figure", or takes a figure from the row beside the right one, grades every right answer down.
  const pointHolds = async (question: string, point: string, read: string): Promise<boolean> => {
    const res = await chatJson(
      {
        purpose: PURPOSE.judge,
        system: POINT_HOLDS_SYSTEM,
        user: `[Question]\n${question}\n\n[Statement]\n${point}\n\n${read}`,
        maxTokens: 60,
        temperature: 0,
        ...(model ? { model } : {}),
      },
      PointHolds,
    );
    return res.states && res.supported;
  };

  const byVersion = new Map(docs.map((d) => [d.version_id, d]));
  const pointsElsewhere = async (
    question: string,
    have: Set<string>,
    room: number,
  ): Promise<Array<{ point: string; gold: Gold; read: string }> | 'too many'> => {
    const chunks = new Map<string, Window[]>();
    for (const it of await wide(question, SURVEY_WIDE)) {
      const doc = it.range ? byVersion.get(it.range.version_id) : undefined;
      if (!doc || have.has(doc.id)) continue;
      const own = chunks.get(doc.id) ?? [];
      if (own.length < SURVEY_READ) chunks.set(doc.id, [...own, { doc, start: it.range!.start, end: it.range!.end }]);
    }
    const found: Array<{ point: string; gold: Gold; read: string }> = [];
    const others = [...chunks.values()];
    for (let i = 0; i < others.length; i += SURVEY_AT_ONCE) {
      const read = await Promise.all(
        others.slice(i, i + SURVEY_AT_ONCE).map(async (windows) => {
          const read = `[Excerpts — ${headOf(windows[0]!.doc)}]\n${windows.map(textOf).join('\n[…]\n')}`;
          const c = await chatJson(
            {
              purpose: PURPOSE.judge,
              system: ELSEWHERE_SYSTEM,
              user: `[Question]\n${question}\n\n${read}`,
              maxTokens: 300,
              temperature: 0,
              ...(model ? { model } : {}),
            },
            Elsewhere,
          );
          if ('skip' in c) return [];
          // Where its words are not found again as quoted, the place is the stretch that was read.
          const first = windows[0]!;
          const gold = windows.map((w) => goldOf(w, c.quote)).find((g) => g) ?? {
            document_id: first.doc.id,
            version_id: first.doc.version_id,
            start: first.start,
            end: first.end,
            quote: '',
            segment_ids: partsIn(first.doc, first.start, first.end).map((part) => part.segment_id),
          };
          return (await pointHolds(question, c.point, read)) ? [{ point: c.point.trim(), gold, read }] : [];
        }),
      );
      found.push(...read.flat());
      if (found.length > room) return 'too many';
    }
    return found;
  };

  // What several documents say about one subject: a place, and the places of other documents nearest to it in meaning, one
  // for each document, from which the question is written; then every other document that answers it. The reference is what
  // each of them says; no one document, and no two, hold it.
  const survey = async (): Promise<void> => {
    const first = anyWindow();
    const places = [first, ...(await relatedElsewhere(first, docs, o.viewer, SURVEY_DOCUMENTS - 1))];
    if (places.length < SURVEY_LEAST) return drop('too few documents on one subject');
    const letters = places.map((_, i) => String.fromCharCode(65 + i));
    const c = await ask(SURVEY_SYSTEM, places.map((w, i) => excerpt(w, letters[i])).join('\n\n'), Survey, 900);
    if ('skip' in c) return drop('no subject several documents share');
    const kept = c.points.flatMap((p) => {
      const at = letters.indexOf(p.excerpt.trim().toUpperCase().slice(-1));
      const gold = at === -1 ? undefined : goldOf(places[at]!, p.quote);
      return gold ? [{ point: p.point.trim(), gold, at }] : [];
    });
    // A point from each document, once: what a document says twice is still one document. And only a point that stands.
    const once = [...new Map(kept.map((k) => [k.at, k])).values()];
    if (once.length < SURVEY_LEAST) return drop('too few documents on one subject');
    const holds = await Promise.all(once.map((k) => pointHolds(c.question, k.point, excerpt(places[k.at]!))));
    const each = once.filter((_, i) => holds[i]);
    if (each.length < SURVEY_LEAST) return drop('too few documents state it');
    const points = each.map((k) => k.point);
    const [alone, unaided, own] = await Promise.all([
      chatJson(
        {
          purpose: PURPOSE.judge,
          system: ALONE_SYSTEM,
          user: c.question,
          maxTokens: 40,
          temperature: 0,
          ...(model ? { model } : {}),
        },
        Alone,
      ),
      answerUnaided(c.question, model),
      answerFrom(
        each.map((k, i) => `[${i + 1}] ${headOf(places[k.at]!.doc)}\n${textOf(places[k.at]!)}`).join('\n\n'),
        each.length,
        c.question,
        model,
      ),
    ]);
    if (!alone.stands_alone) return drop('does not say what it is about');
    const [known, fromOwn] = await Promise.all([
      gradePoints('survey', c.question, points, unaided, model),
      gradePoints('survey', c.question, points, own, model),
    ]);
    if (known.grade === 'correct') return drop('answered without the documents');
    if (fromOwn.grade !== 'correct') return drop('not answered from its own text');
    const more = await pointsElsewhere(
      c.question,
      new Set(each.map((k) => places[k.at]!.doc.id)),
      SURVEY_MOST - each.length,
    );
    if (more === 'too many') return drop('more documents answer it than one answer holds');
    const all = [...each.map((k) => ({ point: k.point, gold: k.gold })), ...more];
    // A corpus has few subjects that several of its documents speak to, and the draws come back to them: a question whose
    // reference stands in the places of one already kept is that question in other words.
    const stands = new Set(all.flatMap((k) => k.gold.segment_ids));
    const samePlaces = (q: Question) => {
      const own = new Set(q.gold.flatMap((g) => g.segment_ids));
      return [...own].filter((id) => stands.has(id)).length * 2 >= Math.min(own.size, stands.size);
    };
    if (keptQuestions.some((q) => q.kind === 'survey' && samePlaces(q))) return drop('asked already');
    const added = add(
      'survey',
      c.question,
      all.map((k) => `- ${k.point}`).join('\n'),
      all.map((k) => k.gold),
    );
    if (added) keptQuestions[keptQuestions.length - 1]!.points = all.map((k) => k.point);
  };

  // The places an amendment changed: a passage of the edition in force that KiWi aligned with a passage of the edition before it.
  const amended = await changedPlaces(docs, o.older);
  const changed = async (kind: 'change' | 'current'): Promise<void> => {
    if (amended.length === 0) return drop('no document has an earlier edition');
    const place = amended[Math.floor(random() * amended.length)]!;
    const c = await ask(
      kind === 'change' ? CHANGE_SYSTEM : CURRENT_SYSTEM,
      `[Before — ${headOf(place.was.doc)}]\n${textOf(place.was)}\n\n[After, in force — ${headOf(place.now.doc)}]\n${textOf(place.now)}`,
      Changed,
    );
    if ('skip' in c) return drop('nothing of substance changed');
    const [before, after] = [goldOf(place.was, c.quote_before), goldOf(place.now, c.quote_after)];
    if (!before || !after) return drop('quote not in the text');
    // What stands now is answered from the edition in force alone; what changed, from both.
    const why = await check(c.question, c.answer, kind === 'change' ? [place.was, place.now] : [place.now], model);
    if (why) return drop(why);
    add(kind, c.question, c.answer, kind === 'change' ? [before, after] : [after]);
  };

  const write: Record<Kind, () => Promise<void>> = {
    fact: () => one('fact'),
    plain: () => one('plain'),
    table: () => one('table'),
    multi: () => two('multi'),
    cross: () => two('cross'),
    summary,
    survey,
    change: () => changed('change'),
    current: () => changed('current'),
    none,
  };
  for (const kind of KINDS.filter((k) => !o.kinds || o.kinds.includes(k))) {
    const wanted = Math.round(o.n * MIX[kind]);
    const have = () => keptQuestions.filter((q) => q.kind === kind).length;
    // A few at a time: the draws stay in one order, and a kind stops as soon as it has enough.
    const most = wanted * (o.tries ?? TRIES);
    for (let tries = 0; have() < wanted && tries < most; ) {
      const batch = Math.min(8, wanted - have(), most - tries);
      tries += batch;
      written += batch;
      await Promise.all(
        Array.from({ length: batch }, () =>
          write[kind]().catch((e) => {
            log.warn('a question could not be written', { kind, error: errorMessage(e) });
            drop('the model reply could not be read');
          }),
        ),
      );
    }
  }
  // A question asked for as a fact whose answer stands in a table counts as one about a table, and the other way
  // round, so a kind may have more than its share: what is over is left out.
  const questions = KINDS.flatMap((kind) =>
    keptQuestions.filter((q) => q.kind === kind).slice(0, Math.round(o.n * MIX[kind])),
  );
  return {
    made_at: new Date().toISOString(),
    seed: o.seed,
    viewer: o.as,
    model: model ?? modelFor('write'),
    corpus: {
      documents: docs.length,
      editions: docs.length + o.older.length,
      characters: docs.reduce((n, d) => n + d.text.length, 0),
      hash: corpusHash([...docs, ...o.older]),
    },
    candidates: { written, kept: questions.length, dropped },
    questions,
  };
}

/** The same place in two editions of one document: as it stands in force, and as it stood in the edition before. */
interface Amended {
  now: Window;
  was: Window;
}

/** Every passage of an edition in force that KiWi aligned with a different passage of the edition before it (version_segments.change = 'modified'). */
async function changedPlaces(docs: SourceText[], older: SourceText[]): Promise<Amended[]> {
  const out: Amended[] = [];
  for (const doc of docs) {
    const before = older.filter((o) => o.id === doc.id && o.seq < doc.seq).sort((a, b) => b.seq - a.seq)[0];
    if (!before) continue;
    const rows = await sql<{ now_id: string; was_id: string }[]>`
      select segment_id as now_id, prev_segment_id as was_id from version_segments
      where version_id = ${doc.version_id} and change = 'modified' and prev_segment_id is not null order by ordinal`;
    for (const r of rows) {
      const [now, was] = [
        doc.parts.find((p) => p.segment_id === r.now_id),
        before.parts.find((p) => p.segment_id === r.was_id),
      ];
      if (now && was)
        out.push({
          now: { doc, start: now.start, end: now.end },
          was: { doc: before, start: was.start, end: was.end },
        });
    }
  }
  return out;
}

/**
 * Stretches of other documents about what `a` is about: around the passage of each that is nearest to `a`
 * by embedding, one for each document, nearest first, `most` at most.
 */
async function relatedElsewhere(a: Window, docs: SourceText[], viewer: Viewer, most: number): Promise<Window[]> {
  const [vector] = await vectorsFor([textOf(a)]);
  if (!vector) return [];
  const filter = {
    bool: {
      filter: [...aclFilters(viewer), { term: { type: 'segment' } }],
      must_not: [{ term: { document_id: a.doc.id } }],
    },
  };
  const k = Math.max(5, most * 8);
  const res = await os<{ hits: { hits: Array<{ _source: { document_id: string; segment_id: string } }> } }>(
    'POST',
    `/${INDEX.passages}/_search`,
    {
      size: k,
      _source: ['document_id', 'segment_id'],
      query: { knn: { embedding: { vector, k, filter } } },
    },
  );
  const out = new Map<string, Window>();
  for (const h of res.hits.hits) {
    if (out.size >= most) break;
    if (out.has(h._source.document_id)) continue;
    const doc = docs.find((d) => d.id === h._source.document_id);
    const part = doc?.parts.find((p) => p.segment_id === h._source.segment_id);
    if (doc && part) out.set(doc.id, windowAt(doc, part.start));
  }
  return [...out.values()];
}
