/**
 * The model calls of the comparison: answering from a context, and judging.
 *
 * Every arm's context goes to the same model under the same instructions, so what differs between
 * arms is the context alone. The judge reads each answer alone, without knowing which arm gave it,
 * and grades it against the reference answer, not against what it knows. A model judging a model (often the same one) is a measurement to read with its limits:
 * the run also reports what needs no judge (whether the place the answer stands in was in the
 * context), and keeps every answer with its grade and reason for people to check.
 *
 * The prompts are in English whatever language the documents are in: they are read by models, and
 * each says to answer in the language of the question.
 */
import { z } from 'zod';
import { chatJson } from '../../llm/client.ts';
import { type Grade, type Holds, READINGS } from './types.ts';

export const PURPOSE = { answer: 'eval.rag.answer', judge: 'eval.rag.judge', write: 'eval.rag.question' } as const;

/** How an answer is given, whatever the context was found by: the same rules for every arm, the searching ones too (agentic.ts). */
export const ANSWER_RULES = `- Use only what the context says. What you know from elsewhere does not count.
- When the context does not hold the answer, set "found" to false and leave "answer" empty. Do not guess, and do not answer a neighbouring question instead.
- Answer in the language of the question, with the figures, dates, names and conditions exactly as the context gives them: in one to three sentences. Where the question asks what a whole document or subject says (an overview, a summary, a list), go through everything the context shows of it instead: one short line for each part or item, twenty at most, leaving none out.
- In "cites", list the numbers of the context items the answer rests on.`;

const ANSWER_SYSTEM = `You answer questions for people inside an organisation, from the numbered context you are given and from nothing else.
${ANSWER_RULES}
Reply with JSON only: {"found": true or false, "answer": "...", "cites": [1, 2]}`;

const Answer = z.object({
  found: z.boolean(),
  answer: z.string().default(''),
  cites: z.array(z.number().int()).default([]),
});

export interface Answered {
  found: boolean;
  answer: string;
  /** Numbers of context items, 1-based, as the model gave them and within the context. */
  cites: number[];
}

export async function answerFrom(context: string, items: number, question: string, model?: string): Promise<Answered> {
  const a = await chatJson(
    {
      purpose: PURPOSE.answer,
      system: ANSWER_SYSTEM,
      user: `[Context]\n${context || '(nothing was found)'}\n\n[Question]\n${question}`,
      maxTokens: 1200,
      temperature: 0,
      ...(model ? { model } : {}),
    },
    Answer,
  );
  const answer = a.answer.trim();
  return {
    found: a.found && answer.length > 0,
    answer,
    cites: [...new Set(a.cites)].filter((n) => n >= 1 && n <= items),
  };
}

/** How one of set answers is chosen, whatever the context was found by. */
export const CHOOSE_RULES = `- Choose the one option the context supports best. Where the context does not settle it, choose the option most consistent with what the context says: always choose one.
- In "cites", list the numbers of the context items your choice rests on.`;

const CHOOSE_SYSTEM = `You answer a multiple-choice question for people inside an organisation, from the numbered context you are given.
${CHOOSE_RULES}
Reply with JSON only: {"choice": "A", "cites": [1, 2]}`;

const Choice = z.object({ choice: z.string(), cites: z.array(z.number().int()).default([]) });
const LETTERS = 'ABCDEFGH';

/**
 * The option a model chooses for a question with set answers, from one arm's context: as `answerFrom`, but the answer
 * is one of the options, in its own words. A reply that names none of them is no answer.
 */
export async function chooseFrom(
  context: string,
  items: number,
  question: string,
  options: string[],
  model?: string,
): Promise<Answered> {
  const listed = listedOptions(options);
  const a = await chatJson(
    {
      purpose: PURPOSE.answer,
      system: CHOOSE_SYSTEM,
      user: `[Context]\n${context || '(nothing was found)'}\n\n[Question]\n${question}\n\n[Options]\n${listed}`,
      maxTokens: 300,
      temperature: 0,
      ...(model ? { model } : {}),
    },
    Choice,
  );
  const chosen = optionNamed(a.choice, options);
  return {
    found: chosen !== undefined,
    answer: chosen ?? '',
    cites: [...new Set(a.cites)].filter((n) => n >= 1 && n <= items),
  };
}

/** The option a reply names: by its own words, or by its letter standing alone ("B", "(b) …", "the answer is B"). */
export function optionNamed(choice: string, options: string[]): string | undefined {
  const said = choice.replace(/\s+/g, ' ').trim();
  const byWords = options.findIndex((o) => o.replace(/\s+/g, ' ').trim().toLowerCase() === said.toLowerCase());
  const letter = /(?:^|[^A-Za-z])([A-Ha-h])(?![A-Za-z])/.exec(said)?.[1]?.toUpperCase();
  const at = byWords >= 0 ? byWords : letter ? LETTERS.indexOf(letter) : -1;
  return at >= 0 ? options[at] : undefined;
}

/** Options as a question lists them: "(A) …", one to a line. */
export const listedOptions = (options: string[]): string => options.map((o, i) => `(${LETTERS[i]}) ${o}`).join('\n');

const CLOSED_SYSTEM = `You answer a question from what you know, without any documents.
When you do not know, set "found" to false and leave "answer" empty. Do not guess.
Reply with JSON only: {"found": true or false, "answer": "..."}`;

/** The answer a model gives with no context at all: what a question is worth nothing for if it is right. */
export async function answerUnaided(question: string, model?: string): Promise<Answered> {
  const a = await chatJson(
    {
      purpose: PURPOSE.answer,
      system: CLOSED_SYSTEM,
      user: question,
      maxTokens: 400,
      temperature: 0,
      ...(model ? { model } : {}),
    },
    Answer,
  );
  return { found: a.found && a.answer.trim().length > 0, answer: a.answer.trim(), cites: [] };
}

const GRADE_SYSTEM = `You grade one answer to a question against a reference answer that was written from the source documents.
- "correct": the answer states what the reference states: its figures, dates, names and conditions agree with the reference. Other wording, the same amount in another unit, and the same figure rounded to fewer digits (147조원 for 147,216십억원) are fine; a different figure is not.
- "partial": the answer states part of what the reference states and nothing that contradicts it.
- "wrong": the answer contradicts the reference, or does not state its main fact, or answers something else.
What the answer says beyond the reference is not graded: ignore it unless it contradicts the reference. An answer that states all the reference states and says more besides is "correct", not "partial".
Grade against the reference only. Do not use what you know yourself, and do not reward an answer for being long or confident.
Reply with JSON only: {"grade": "correct" | "partial" | "wrong", "why": "one short sentence, at most twenty words"}`;

const GradeReply = z.object({ grade: z.enum(['correct', 'partial', 'wrong']), why: z.string().default('') });

export interface Graded {
  grade: Grade;
  why: string;
}

/**
 * Grades one answer. An answer that says nothing was found is `abstained` and is not put to the
 * judge. Each answer is judged alone: the judge does not see which arm gave it, nor the other arms'
 * answers, so a grade does not depend on what stood beside it.
 */
export async function grade(question: string, reference: string, answer: Answered, model?: string): Promise<Graded> {
  if (!answer.found) return { grade: 'abstained', why: '' };
  const user = `[Question]\n${question}\n\n[Reference answer]\n${reference}\n\n[Answer]\n${answer.answer}`;
  return once(`grade\n${model ?? ''}\n${user}`, () =>
    chatJson(
      {
        purpose: PURPOSE.judge,
        system: GRADE_SYSTEM,
        user,
        maxTokens: 400,
        temperature: 0,
        ...(model ? { model } : {}),
      },
      GradeReply,
    ),
  );
}

/**
 * The same answer to the same question is graded once, and the grade stands wherever that answer comes up again in
 * the run: two arms that say the same thing word for word are not told apart by the judge's mood. (It has one: asked
 * twice about one answer, it has counted three points of five the first time and one the second.)
 */
const judged = new Map<string, Promise<unknown>>();
function once<T>(key: string, judge: () => Promise<T>): Promise<T> {
  const have = judged.get(key) as Promise<T> | undefined;
  if (have) return have;
  const made = judge();
  judged.set(key, made);
  // A judgment that failed is asked for again the next time.
  made.catch(() => judged.delete(key));
  return made;
}

/**
 * What makes a point stated. A summary's points say what each part of a document deals with: naming the
 * subject is stating it. A survey's points say what each document states about one subject: only the
 * statement itself counts, since naming the subject is repeating the question.
 */
const STATED = {
  summary: `A point is stated when the answer names its subject and says nothing about it that differs from the point. The answer need not carry the point's detail. A point that lists several subjects is stated when the answer names at least half of them. A subject the answer does not name is not stated, however near another subject it names.`,
  survey: `A point is stated when the answer says what the point says: the same position, figure, date or rule, in any wording, whether or not the answer names whose it is. Naming the subject alone states nothing. A point whose figure or position the answer gives differently is not stated.`,
} as const;

const pointsSystem = (
  kind: keyof typeof STATED,
) => `You are given a question that asks ${kind === 'summary' ? 'what a document as a whole says' : 'what several documents say about one subject'}, an answer to it, and the numbered points of a reference, each taken from a different ${kind === 'summary' ? 'part of the document' : 'document'}.
For each point, first look in the answer for the words that say it${kind === 'summary' ? `: the point's subject in any wording, said alone or in a list of what the document deals with` : ''}. Quote those words as "phrase"; leave it empty when the answer has none.
${STATED[kind]}
Then decide whether the answer contradicts any point.
Judge by the points only, not by what you know yourself.
Reply with JSON only: {"points": [{"n": 1, "phrase": "...", "stated": true}, {"n": 2, "phrase": "", "stated": false}], "contradicts": false}`;

const PointsReply = z.object({
  points: z.array(z.object({ n: z.number().int(), phrase: z.string().default(''), stated: z.boolean() })),
  contradicts: z.boolean().default(false),
});

/** The share of a summary's points this counts as right from. */
export const SUMMARY_RIGHT = 0.5;
/** One reading: for each point whether the answer states it, and whether the answer contradicts any. */
interface Reading {
  stated: boolean[];
  contradicts: boolean;
}

async function readPoints(kind: 'summary' | 'survey', user: string, points: number, model?: string): Promise<Reading> {
  const res = await chatJson(
    {
      purpose: PURPOSE.judge,
      system: pointsSystem(kind),
      user,
      maxTokens: 900,
      temperature: 0,
      ...(model ? { model } : {}),
    },
    PointsReply,
  );
  const numbers = new Set(res.points.map((p) => p.n));
  if (res.points.length !== points || Array.from({ length: points }, (_, i) => i + 1).some((n) => !numbers.has(n)))
    throw new Error(`the judge answered for ${res.points.length} points of ${points}`);
  // A point is stated only with the words that state it: a "true" beside an empty quotation is not taken.
  const by = new Map(res.points.map((p) => [p.n, p.stated && p.phrase.trim().length > 0]));
  return { stated: Array.from({ length: points }, (_, i) => by.get(i + 1)!), contradicts: res.contradicts };
}

/** What most of the readings say of each point and of the whole, and for how many points they all said the same. Pure. */
export function readingsTogether(readings: Reading[]): { stated: boolean[]; contradicts: boolean; agreed: number } {
  const most = (yes: number) => yes * 2 > readings.length;
  const votes = readings[0]!.stated.map((_, i) => readings.filter((r) => r.stated[i]).length);
  return {
    stated: votes.map(most),
    contradicts: most(readings.filter((r) => r.contradicts).length),
    agreed: votes.filter((v) => v === 0 || v === readings.length).length,
  };
}

export interface PointsGraded extends Graded {
  coverage: number;
  /** Points the judge read, and those all its readings agreed on: how far its count is to be trusted. */
  points: number;
  agreed: number;
}

/**
 * Grades an answer to a question about a whole document, or about what several documents say of one
 * subject: by how many of the reference's points it states. Right when it states at least half of
 * them and contradicts none; in part when it states any; wrong otherwise. The judge quotes the words
 * that state each point before saying so: asked for a count alone, it found one point in six in
 * answers that named five.
 *
 * Whether an answer "states" a point is a closer call than whether a figure agrees, and the judge does
 * not make it the same way twice. So it reads each answer READINGS times, and a point is stated when
 * most readings say so; how often the readings all agreed is kept with the grade. A reading that
 * cannot be read (it answered for the wrong number of points) is left out; with none, there is no grade.
 */
export async function gradePoints(
  kind: 'summary' | 'survey',
  question: string,
  points: string[],
  answer: Answered,
  model?: string,
): Promise<PointsGraded> {
  if (!answer.found) return { grade: 'abstained', why: '', coverage: 0, points: 0, agreed: 0 };
  const user = `[Question]\n${question}\n\n[Answer]\n${answer.answer}\n\n[Points]\n${points.map((p, i) => `${i + 1}. ${p}`).join('\n')}`;
  return once(`points\n${kind}\n${model ?? ''}\n${user}`, async () => {
    const tried = await Promise.allSettled(
      Array.from({ length: READINGS }, () => readPoints(kind, user, points.length, model)),
    );
    const readings = tried.flatMap((t) => (t.status === 'fulfilled' ? [t.value] : []));
    if (readings.length === 0) throw (tried[0] as PromiseRejectedResult).reason;
    const together = readingsTogether(readings);
    const stated = together.stated.filter(Boolean).length;
    const coverage = stated / points.length;
    const grade = together.contradicts
      ? 'wrong'
      : coverage >= SUMMARY_RIGHT
        ? 'correct'
        : stated > 0
          ? 'partial'
          : 'wrong';
    return {
      grade,
      why: `${stated} of ${points.length} points${together.contradicts ? ', and contradicts one' : ''}`,
      coverage,
      points: points.length,
      agreed: together.agreed,
    };
  });
}

const HOLDS_SYSTEM = `You are given a question, a reference answer and a context. Decide whether a careful reader could give the reference answer from this context alone:
- "yes": everything the reference answer states is in the context.
- "partly": some of it is.
- "no": it is not there.
Look only at what the context says, not at what you know.
Reply with JSON only: {"holds": "yes" | "partly" | "no"}`;

const HoldsReply = z.object({ holds: z.enum(['yes', 'partly', 'no']) });

/** Whether a context holds the reference answer: what the retrieval achieved, apart from what the answering model made of it. */
export async function holds(question: string, reference: string, context: string, model?: string): Promise<Holds> {
  if (!context) return 'no';
  const res = await chatJson(
    {
      purpose: PURPOSE.judge,
      system: HOLDS_SYSTEM,
      user: `[Question]\n${question}\n\n[Reference answer]\n${reference}\n\n[Context]\n${context}`,
      maxTokens: 40,
      temperature: 0,
      ...(model ? { model } : {}),
    },
    HoldsReply,
  );
  return res.holds;
}

const ANSWERS_SYSTEM = `You are given a question and several contexts found for it. Decide whether any of them answers the question as asked: states the very thing it asks for, not something near it.
Reply with JSON only: {"answered": true or false}`;

const AnsweredReply = z.object({ answered: z.boolean() });

/** Whether anything found for a question answers it: how a question meant to have no answer is checked to have none. */
export async function anyAnswers(question: string, contexts: string[], model?: string): Promise<boolean> {
  const shownContexts = contexts.filter(Boolean);
  if (shownContexts.length === 0) return false;
  const res = await chatJson(
    {
      purpose: PURPOSE.judge,
      system: ANSWERS_SYSTEM,
      user: `[Question]\n${question}\n\n${shownContexts.map((c, i) => `[Context ${i + 1}]\n${c}`).join('\n\n')}`,
      maxTokens: 40,
      temperature: 0,
      ...(model ? { model } : {}),
    },
    AnsweredReply,
  );
  return res.answered;
}
