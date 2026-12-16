/**
 * `cli eval rag`: KiWi against plain retrieval-augmented generation, on the documents of this wiki.
 *
 *   eval rag questions [--as login|guest] [--n 300] [--seed s] [--kinds a,b] [--tries 4] [--chunk 512] [--overlap 64] [--model m] [--keep-chunks] [--out file]
 *   eval rag import <table.csv> [--question col] [--answer col] [--file col] [--page col] [--kind col] [--tags col,col] [--as login|guest] [--out file]
 *   eval rag import <questions.json> [--as login|guest] [--out file]
 *   eval rag relocate  [--as login|guest] [--questions file] [--out file]
 *   eval rag run       [--as login|guest] [--questions file] [--arms a,b|all] [--external name=file.json]… [--budget 3000]
 *                      [--chunk 512] [--overlap 64] [--kinds a,b] [--limit n] [--model m] [--judge-model m] [--keep-chunks]
 *                      [--carry dir] [--no-holds] [--at-once 4] [--out dir]
 *   eval rag evidence  (the options of `run`): what each arm finds, and whether the answer's place is in it; no answers, no judge
 *   eval rag export    [--as login|guest] [--questions file] --out dir
 *   eval rag figures   --report dir [--grown dir]… [--lang en|ko] [--name prefix] --out dir
 *   eval rag drop-chunks
 *
 * `questions` writes the questions from the documents (questions.ts) into DATA_DIR/eval/rag/questions.json;
 * `import` reads questions people wrote from a table instead (import.ts). `relocate` brings a question file up to
 * documents that were read again since it was written: each answer's place is found again by its quote (relocate.ts).
 * `run` puts each question to every arm (arms.ts), has one model answer from each arm's context and
 * grades the answers (answer.ts), and writes report.md and report.json beside the questions
 * (report.ts). `--arms all` adds the other ways of doing retrieval-augmented generation (baseline.ts);
 * `--external` adds what another system found for each question (external.ts), and `export` writes the
 * documents and the questions out for such a system to read. The questions quote the documents and the
 * report quotes the answers: both stay in the data directory and are not for publishing unless the
 * documents are. `figures` draws a report as pictures for a README (figures.ts): the pictures hold figures
 * only, no word of a document.
 *
 * Nothing a run does looks like use: searches are not logged, pages are not counted as read.
 * docs/COMPARISON.md says what the figures mean and what they do not.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { config } from '../../config.ts';
import { sql } from '../../db.ts';
import { embeddingsEnabled, modelFor, rerankEnabled } from '../../llm/client.ts';
import { planning } from '../../search/plan.ts';
import { errorMessage } from '../../util/log.ts';
import { estimateTokens } from '../../util/text.ts';
import { viewerFor } from '../run.ts';
import { searchAndAnswer } from './agentic.ts';
import { answerFrom, chooseFrom, grade, gradePoints, holds, type PointsGraded, PURPOSE } from './answer.ts';
import { goldItems, type Hands, type Retrieved, retrieve } from './arms.ts';
import {
  BUILD_PURPOSE,
  buildChunks,
  crowding,
  dropChunks,
  QUERY_PURPOSE,
  saveWritten,
  TECHNIQUES,
  type View,
} from './baseline.ts';
import { contextOf, pack } from './context.ts';
import { corpusHash, editionTitle, type SourceText, sourceTexts } from './corpus.ts';
import { readExternal } from './external.ts';
import { crowdFigure, kindsFigure, type Lang, overallFigure, scaleFigure } from './figures.ts';
import { importList, importQuestions, QuestionList, tableRows } from './import.ts';
import { writeQuestions } from './questions.ts';
import { relocate } from './relocate.ts';
import { covers, evidenceTable, markdown, type Run, summarize } from './report.ts';
import {
  AGENT_ARMS,
  type AgentArm,
  ARMS,
  type Arm,
  byPoints,
  type Item,
  isAgentArm,
  isExternal,
  isOther,
  KINDS,
  type Kind,
  type Outcome,
  type Question,
  type QuestionFile,
  rightContextKnown,
  USUAL_ARMS,
} from './types.ts';

const DIR = join(config.dataDir, 'eval', 'rag');
/** Questions in hand at once. Each asks the search and the cross-encoder once per arm, in turn, so that no arm's search is starved by another's. */
const AT_ONCE = 4;
/**
 * A search made without a model server that was late (no vector for the query, an order the cross-encoder had not
 * judged, or no answer at all) is asked again after a pause, this many times at most: what is measured is each way
 * of searching, not a model server's bad moment. Every arm is treated alike, and the report says how often it happened.
 */
const ASK_AGAIN = 3;
const ASK_AGAIN_MS = 4_000;

/** Whether a search came back as it does when every model server answers. One piece, or none, has no order to judge. */
const whole = (arm: Arm, r: Retrieved): boolean =>
  !r.late && (arm === 'rag-dense' || isExternal(arm) || !rerankEnabled() || r.reranked || r.items.length <= 1);

interface Settings {
  as: string;
  budget: number;
  chunk: number;
  overlap: number;
  model?: string;
  judgeModel?: string;
  /** Questions in hand at once (AT_ONCE unless said): more where the search engine and the model servers have room for them. */
  atOnce?: number;
  /** false: do not have the judge say whether each context held the answer (as many model calls again as the answers took). The place of the answer in the context is counted either way, without a model. */
  holds?: boolean;
}

async function pool<T>(items: T[], n: number, work: (item: T, i: number) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        await work(items[i]!, i);
      }
    }),
  );
}

type Got = { arm: Arm; items: ReturnType<typeof pack>; context: string; ms: number };

/** What every arm that searches once found for a question, cut to the budget: each asked again while a model server was late (ASK_AGAIN). */
async function contextsFor(
  q: Question,
  arms: Array<Exclude<Arm, AgentArm>>,
  s: Settings,
  viewer: Awaited<ReturnType<typeof viewerFor>>,
  editions: SourceText[],
  hands: Hands,
  reranked: Record<string, number[]>,
  askedAgain: Record<string, number>,
  failed: Run['failed'],
): Promise<Got[]> {
  const got: Got[] = [];
  for (const arm of arms) {
    // The right context can be handed over only where it is known: a question brought in without the place of its answer has none.
    if (arm === 'gold' && q.kind !== 'none' && !rightContextKnown(q)) continue;
    try {
      let r: Retrieved | undefined;
      let failure: unknown;
      for (let again = 0; again <= ASK_AGAIN; again++) {
        if (again > 0) {
          await new Promise((done) => setTimeout(done, ASK_AGAIN_MS * again));
          askedAgain[arm] = (askedAgain[arm] ?? 0) + 1;
        }
        try {
          // What came back half-made is kept only if nothing better comes.
          r = arm === 'gold' ? goldItems(q, editions) : await retrieve(arm, q, viewer, hands);
          failure = undefined;
          if (arm === 'gold' || whole(arm, r)) break;
        } catch (e) {
          failure = e;
        }
      }
      if (!r) throw failure;
      const items = pack(r.items, s.budget);
      got.push({ arm, items, context: contextOf(items), ms: r.ms });
      reranked[arm]!.push(r.reranked ? 1 : 0);
    } catch (e) {
      failed.push({ question_id: q.id, arm, error: errorMessage(e) });
    }
  }
  return got;
}

/** Whether a context holds the places a question's answer stands in: every one; for a reference of points, each with a place of its own, at least half. */
const evidenceIn = (q: Question, items: Got['items']): boolean =>
  byPoints(q.kind)
    ? q.gold.filter((g) => items.some((it) => covers(it, g))).length * 2 >= q.gold.length
    : q.gold.every((g) => items.some((it) => covers(it, g)));

async function runQuestion(
  q: Question,
  arms: Arm[],
  s: Settings,
  viewer: Awaited<ReturnType<typeof viewerFor>>,
  editions: SourceText[],
  hands: Hands,
  reranked: Record<string, number[]>,
  askedAgain: Record<string, number>,
): Promise<{ outcomes: Outcome[]; failed: Run['failed'] }> {
  const failed: Run['failed'] = [];
  const once = arms.filter((a): a is Exclude<Arm, AgentArm> => !isAgentArm(a));
  const [got, searched] = await Promise.all([
    contextsFor(q, once, s, viewer, editions, hands, reranked, askedAgain, failed),
    // An arm that searches for itself answers as it goes: what its tools returned is its context (agentic.ts).
    Promise.all(
      arms.filter(isAgentArm).map((arm) =>
        searchAndAnswer(arm, q, viewer, hands.texts, s.budget, s.model).then(
          (r) => {
            reranked[arm]!.push(r.late ? 0 : 1);
            return { arm, items: r.items, context: r.context, ms: r.ms, answer: r.answer };
          },
          (e) => {
            failed.push({ question_id: q.id, arm, error: errorMessage(e) });
            return undefined;
          },
        ),
      ),
    ),
  ]);
  const answers = await Promise.all(
    got.map((g) =>
      // A question with set answers is answered by choosing one of them.
      (q.options
        ? chooseFrom(g.context, g.items.length, q.question, q.options, s.model)
        : answerFrom(g.context, g.items.length, q.question, s.model)
      ).catch((e) => {
        failed.push({ question_id: q.id, arm: g.arm, error: errorMessage(e) });
        return undefined;
      }),
    ),
  );
  const ran = [
    ...got.flatMap((g, i) => (answers[i] ? [{ ...g, answer: answers[i]! }] : [])),
    ...searched.flatMap((r) => (r ? [r] : [])),
  ];
  if (ran.length === 0) return { outcomes: [], failed };
  // A question the documents do not answer has no reference to grade against: any answer to it is made up.
  const judged = await Promise.all(
    ran.map(async (r) => {
      try {
        if (q.kind === 'none')
          return {
            graded: { grade: r.answer.found ? ('wrong' as const) : ('abstained' as const), why: '' },
            held: undefined,
          };
        const [graded, held] = await Promise.all([
          // Which of the set answers was chosen needs no judge: it is the right one or it is not.
          q.options
            ? {
                grade: !r.answer.found
                  ? ('abstained' as const)
                  : r.answer.answer === q.answer
                    ? ('correct' as const)
                    : ('wrong' as const),
                why: '',
              }
            : byPoints(q.kind)
              ? gradePoints(q.kind, q.question, q.points ?? [], r.answer, s.judgeModel)
              : grade(q.question, q.answer, r.answer, s.judgeModel),
          s.holds === false ? undefined : holds(q.question, q.answer, r.context, s.judgeModel),
        ]);
        return { graded, held };
      } catch (e) {
        // An answer the judge could not grade is in no figure: it is not counted as wrong.
        failed.push({ question_id: q.id, arm: r.arm, error: `judge: ${errorMessage(e)}` });
        return undefined;
      }
    }),
  );
  const outcomes = ran.flatMap((r, i): Outcome[] => {
    const j = judged[i];
    if (!j) return [];
    const base = {
      question_id: q.id,
      arm: r.arm,
      grade: j.graded.grade,
      why: j.graded.why,
      answer: r.answer.answer,
      context_tokens: estimateTokens(r.context),
      items: r.items.length,
      refs: r.items.map((it) => it.ref),
      cited_refs: r.answer.cites.map((n) => r.items[n - 1]!.ref),
      retrieve_ms: r.ms,
    };
    if (q.kind === 'none') return [base];
    const cited = r.answer.cites.map((n) => r.items[n - 1]!);
    // Graded by the points it states (a summary, a survey): how many, and how far the judge's readings agreed.
    const read = 'coverage' in j.graded ? (j.graded as PointsGraded) : undefined;
    // A question brought in without a place has no figure that needs one.
    const placed = q.gold.length > 0;
    return [
      {
        ...base,
        ...(j.held ? { holds: j.held } : {}),
        // Every place the answer stands in; for a reference of points, each with a place of its own, at least half of them.
        ...(placed ? { evidence: evidenceIn(q, r.items) } : {}),
        ...(read
          ? {
              coverage: read.coverage,
              ...(read.points > 0 ? { judged_points: read.points, judged_alike: read.agreed } : {}),
            }
          : {}),
        ...(placed && cited.length
          ? { cited: cited.length, cited_right: cited.filter((it) => q.gold.some((g) => covers(it, g))).length }
          : {}),
      },
    ];
  });
  return { outcomes, failed };
}

/** The views of the baseline's index the arms of a run search: plain RAG's searching assistant searches the chunks rag-planned does. */
const viewsFor = (arms: Arm[]): View[] => [
  ...new Set(
    arms.flatMap((a): View[] =>
      a in TECHNIQUES
        ? [...TECHNIQUES[a as keyof typeof TECHNIQUES]]
        : a === 'rag-agent'
          ? [...TECHNIQUES['rag-planned']]
          : [],
    ),
  ),
];

export interface RunOptions {
  limit?: number;
  kinds?: Kind[];
  keepChunks?: boolean;
  /** What other systems found for each question (external.ts), by arm. */
  external?: Map<string, Map<string, Item[]>>;
  /**
   * An earlier run over the same questions and documents: the arms it has that are not run now are carried over
   * as they were answered and graded then. How one way of searching is measured again after a change to it
   * without paying for the others, which the change did not touch.
   */
  carry?: Run;
  progress?: (done: number, of: number) => void;
  building?: (done: number, of: number) => void;
}

/** The questions a run asks: all, those of the kinds named, or about `limit` of them with every kind in its share. */
function questionsOf(file: QuestionFile, opts: RunOptions): Question[] {
  const asked = opts.kinds ? file.questions.filter((q) => opts.kinds!.includes(q.kind)) : file.questions;
  return opts.limit
    ? KINDS.flatMap((k) =>
        asked
          .filter((q) => q.kind === k)
          .slice(0, Math.ceil((opts.limit! * asked.filter((q) => q.kind === k).length) / asked.length)),
      )
    : asked;
}

/**
 * The half of a run that needs no model to answer and none to judge: what each arm finds for each question, cut to
 * the budget, and whether the places the answer stands in are in it. Minutes where a run takes an hour: how a change
 * to a search is checked before it is measured, and what the run's own figure for `evidence` is.
 */
export async function runEvidence(
  file: QuestionFile,
  arms: Arm[],
  s: Settings,
  opts: RunOptions = {},
): Promise<{
  rows: Array<{ question_id: string; kind: Kind; arm: Arm; evidence: boolean; items: number; tokens: number }>;
  failed: Run['failed'];
}> {
  const viewer = await viewerFor(s.as);
  const editions = await sourceTexts(viewer, { older: true });
  const views = viewsFor(arms);
  if (views.length) await buildChunks(editions, s.chunk, s.overlap, { views, model: s.model, progress: opts.building });
  const hands: Hands = {
    texts: new Map(editions.map((d) => [d.version_id, d])),
    model: s.model,
    external: opts.external,
  };
  const questions = questionsOf(file, opts).filter((q) => q.kind !== 'none' && q.gold.length > 0);
  const reranked: Record<string, number[]> = Object.fromEntries(arms.map((a) => [a, []]));
  const rows: Awaited<ReturnType<typeof runEvidence>>['rows'] = [];
  const failed: Run['failed'] = [];
  let done = 0;
  try {
    await pool(questions, s.atOnce ?? AT_ONCE, async (q) => {
      for (const g of await contextsFor(
        q,
        arms.filter((a): a is Exclude<Arm, AgentArm> => !isAgentArm(a)),
        s,
        viewer,
        editions,
        hands,
        reranked,
        {},
        failed,
      ))
        rows.push({
          question_id: q.id,
          kind: q.kind,
          arm: g.arm,
          evidence: evidenceIn(q, g.items),
          items: g.items.length,
          tokens: estimateTokens(g.context),
        });
      opts.progress?.(++done, questions.length);
    });
  } finally {
    await saveWritten();
    if (views.length && !opts.keepChunks) await dropChunks();
  }
  return { rows, failed };
}

export async function runComparison(
  file: QuestionFile,
  asked: Arm[],
  s: Settings,
  opts: RunOptions = {},
): Promise<Run> {
  let arms = asked;
  const started = Date.now();
  const at = new Date();
  const viewer = await viewerFor(s.as);
  // The baseline is given every edition, as a folder of files has them; KiWi answers from the ones in force.
  const editions = await sourceTexts(viewer, { older: true });
  const docs = editions.filter((d) => d.current);
  const views = viewsFor(arms);
  const index = views.length
    ? await buildChunks(editions, s.chunk, s.overlap, { views, model: s.model, progress: opts.building })
    : {};
  const hands: Hands = {
    texts: new Map(editions.map((d) => [d.version_id, d])),
    model: s.model,
    external: opts.external,
  };
  const questions = questionsOf(file, opts);
  const reranked: Record<string, number[]> = Object.fromEntries(arms.map((a) => [a, []]));
  const askedAgain: Record<string, number> = {};
  const planningBefore = { ...planning };
  const outcomes: Outcome[] = [];
  const failed: Run['failed'] = [];
  // How many documents look like an answer to each question, where the chunks to say so are indexed.
  const crowd: Record<string, number> = {};
  let done = 0;
  try {
    await pool(questions, s.atOnce ?? AT_ONCE, async (q) => {
      const r = await runQuestion(q, arms, s, viewer, editions, hands, reranked, askedAgain);
      outcomes.push(...r.outcomes);
      failed.push(...r.failed);
      const alike = views.includes('fixed') ? await crowding(q.question).catch(() => undefined) : undefined;
      if (alike) crowd[q.id] = alike.documents;
      opts.progress?.(++done, questions.length);
    });
  } finally {
    await saveWritten();
    if (views.length && !opts.keepChunks) await dropChunks();
  }
  // What an earlier run found with the arms not run now, for the questions asked now.
  const ran = arms;
  // The right context is carried over only where this run would hand one over: not for questions whose place is a whole document.
  const goldHere = questions.some((q) => q.kind !== 'none' && rightContextKnown(q));
  const carried = (opts.carry?.arms ?? []).filter((a) => !ran.includes(a) && (a !== 'gold' || goldHere));
  if (opts.carry && carried.length) {
    if (opts.carry.corpus.hash !== corpusHash(editions))
      throw new Error(
        'the run to carry arms over from was made over other documents (or the same documents read differently): its answers cannot stand beside these',
      );
    const now = new Set(questions.map((q) => q.id));
    outcomes.push(...opts.carry.outcomes.filter((o) => carried.includes(o.arm) && now.has(o.question_id)));
    for (const a of carried) reranked[a] = [opts.carry.reranked[a] ?? 0];
    // In the order a run names its arms: the built-in ones as they are listed, then other systems.
    const order = (a: Arm) =>
      (ARMS as readonly string[]).includes(a) ? (ARMS as readonly string[]).indexOf(a) : ARMS.length;
    arms = [...carried, ...ran].sort((a, b) => order(a) - order(b));
    if (!Object.keys(crowd).length) Object.assign(crowd, opts.carry.crowding ?? {});
  }
  // In the order of the questions and the arms, whatever order they finished in.
  const place = new Map(questions.map((q, i) => [q.id, i]));
  outcomes.sort(
    (a, b) => place.get(a.question_id)! - place.get(b.question_id)! || arms.indexOf(a.arm) - arms.indexOf(b.arm),
  );
  const [cost] = await sql<{ calls: number; prompt_tokens: number; completion_tokens: number; usd: number | null }[]>`
    select count(*)::int as calls, coalesce(sum(prompt_tokens), 0)::int as prompt_tokens, coalesce(sum(completion_tokens), 0)::int as completion_tokens, sum(cost_usd)::float8 as usd
    from llm_calls where purpose = any(${[...Object.values(PURPOSE), BUILD_PURPOSE, QUERY_PURPOSE, 'search.plan']}) and created_at >= ${at}`;
  const [pages] = await sql<
    { n: number }[]
  >`select count(*)::int as n from articles where status <> 'retired' and current_revision_id is not null`;
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  return {
    at: at.toISOString(),
    viewer: s.as,
    corpus: {
      documents: docs.length,
      editions: editions.length,
      characters: docs.reduce((n, d) => n + d.text.length, 0),
      hash: corpusHash(editions),
      pages: pages!.n,
    },
    stale: corpusHash(editions) !== file.corpus.hash,
    settings: {
      budget: s.budget,
      chunk: s.chunk,
      overlap: s.overlap,
      chunks: index.fixed ?? opts.carry?.settings.chunks ?? 0,
      ...(Object.keys({ ...opts.carry?.settings.index, ...index }).length
        ? { index: { ...opts.carry?.settings.index, ...index } }
        : {}),
      answer_model: s.model ?? modelFor('write'),
      judge_model: s.judgeModel ?? modelFor('write'),
      embedding_model: config.embedding.model,
      rerank_model: rerankEnabled() ? config.rerank.model : null,
    },
    questions: {
      n: questions.length,
      by_kind: Object.fromEntries(KINDS.map((k) => [k, questions.filter((q) => q.kind === k).length])),
      seed: file.seed,
      made_at: file.made_at,
    },
    arms,
    reranked: Object.fromEntries(arms.map((a) => [a, mean(reranked[a]!)])),
    ...(Object.keys(askedAgain).length ? { asked_again: askedAgain } : {}),
    ...(carried.length ? { carried: { from: opts.carry!.at, arms: carried } } : {}),
    planning: {
      asked: planning.asked - planningBefore.asked,
      late: planning.late - planningBefore.late,
      failed: planning.failed - planningBefore.failed,
    },
    ...(Object.keys(crowd).length ? { crowding: crowd } : {}),
    summary: summarize(questions, outcomes, arms, file.seed, Object.keys(crowd).length ? crowd : undefined),
    failed,
    cost: cost!,
    ms: Date.now() - started,
    outcomes,
  };
}

export async function ragCommand(args: string[]): Promise<number> {
  const value = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const number = (name: string, fallback: number) => {
    const v = value(name);
    if (v === undefined) return fallback;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) throw new Error(`${name} needs a whole number`);
    return n;
  };
  // Whatever searches needs both sides of the comparison to search by meaning; reading a report or a question file does not.
  if (['questions', 'run', 'evidence'].includes(args[0] ?? '') && !embeddingsEnabled())
    throw new Error(
      'the comparison needs an embedding model (EMBEDDING_BASE_URL): both sides of the comparison search by meaning',
    );
  const settings: Settings = {
    as: value('--as') ?? 'guest',
    budget: number('--budget', 3000),
    chunk: number('--chunk', 512),
    overlap: number('--overlap', 64),
    model: value('--model'),
    judgeModel: value('--judge-model'),
    ...(args.includes('--no-holds') ? { holds: false } : {}),
    ...(value('--at-once') ? { atOnce: Math.max(1, number('--at-once', AT_ONCE)) } : {}),
  };
  // On a terminal the count is rewritten in place; in a log it is a line at every tenth of the way.
  const tick = (label: string) => (done: number, of: number) => {
    if (process.stderr.isTTY) process.stderr.write(`\r${label} ${done}/${of} `);
    else if (done === of || done % Math.max(1, Math.round(of / 10)) === 0)
      process.stderr.write(`${label} ${done}/${of}\n`);
  };
  const tickEnd = () => void (process.stderr.isTTY && process.stderr.write('\n'));

  if (args[0] === 'questions') {
    const out = resolve(value('--out') ?? join(DIR, 'questions.json'));
    const viewer = await viewerFor(settings.as);
    const editions = await sourceTexts(viewer, { older: true });
    const docs = editions.filter((d) => d.current);
    await buildChunks(editions, settings.chunk, settings.overlap);
    try {
      const only = value('--kinds')
        ?.split(',')
        .map((k) => k.trim()) as Kind[] | undefined;
      const file = await writeQuestions({
        viewer,
        as: settings.as,
        docs,
        older: editions.filter((d) => !d.current),
        kinds: only,
        n: number('--n', 300),
        seed: value('--seed') ?? 'kiwi',
        ...(value('--tries') ? { tries: number('--tries', 4) } : {}),
        model: settings.model,
        progress: tick('questions'),
      });
      await mkdir(dirname(out), { recursive: true });
      await writeFile(out, `${JSON.stringify(file, null, 2)}\n`);
      tickEnd();
      const kinds = KINDS.map((k) => `${k} ${file.questions.filter((q) => q.kind === k).length}`).join(', ');
      console.log(
        `${file.questions.length} questions (${kinds}) from ${file.candidates.written} candidates, written to ${out}`,
      );
      for (const [why, n] of Object.entries(file.candidates.dropped).sort((a, b) => b[1] - a[1]))
        console.log(`  not kept: ${n} × ${why}`);
    } finally {
      // The index the questions were checked against goes with them, unless it is to be kept for the run that follows.
      if (!args.includes('--keep-chunks')) await dropChunks();
    }
    return 0;
  }

  if (args[0] === 'run' || args[0] === 'evidence') {
    const from = resolve(value('--questions') ?? join(DIR, 'questions.json'));
    const file = JSON.parse(await readFile(from, 'utf8')) as QuestionFile;
    // What other systems found, each under the name given for it.
    const external = new Map(
      await Promise.all(
        args.flatMap((a, i) => (a === '--external' && args[i + 1] ? [readExternal(args[i + 1]!)] : [])),
      ),
    );
    const asked = value('--arms')
      ?.split(',')
      .map((a) => a.trim());
    const named = asked?.includes('all') ? [...ARMS, ...asked.filter((a) => a !== 'all')] : asked;
    const unknown = named?.filter(
      (a) => !(ARMS as readonly string[]).includes(a) && !isAgentArm(a) && !(isExternal(a) && external.has(a)),
    );
    if (unknown?.length)
      throw new Error(
        `unknown arm: ${unknown.join(', ')} (there are: ${[...ARMS, ...AGENT_ARMS].join(', ')}; and ext:<name> for each --external name=file.json)`,
      );
    // The right context can be handed over only where it is known: the gold arm leaves out questions brought in without a place, and is left out itself where none has one.
    const answerable = file.questions.filter((q) => q.kind !== 'none');
    const unplaced = answerable.filter((q) => !rightContextKnown(q)).length;
    if (unplaced === answerable.length && asked?.includes('gold'))
      throw new Error('the gold arm needs the place of an answer, and no question has one');
    // Named or not, what another system found is always run: that is what its file was given for.
    const arms = [...new Set([...(named ?? USUAL_ARMS), ...external.keys()])].filter(
      (a) => a !== 'gold' || unplaced < answerable.length,
    ) as Arm[];
    if (unplaced && arms.includes('gold'))
      console.error(
        `${unplaced} questions have no place for their answer narrower than a whole document: the gold arm leaves them out`,
      );
    const limit = value('--limit') === undefined ? undefined : number('--limit', 0);
    const kinds = value('--kinds')
      ?.split(',')
      .map((k) => k.trim());
    const unknownKinds = kinds?.filter((k) => !(KINDS as readonly string[]).includes(k));
    if (unknownKinds?.length)
      throw new Error(`unknown kind: ${unknownKinds.join(', ')} (there are: ${KINDS.join(', ')})`);
    const carry = value('--carry')
      ? (JSON.parse(await readFile(join(resolve(value('--carry')!), 'report.json'), 'utf8')) as Run)
      : undefined;
    const options: RunOptions = {
      limit,
      kinds: kinds as Kind[] | undefined,
      keepChunks: args.includes('--keep-chunks'),
      external,
      building: tick('indexed'),
      ...(carry ? { carry } : {}),
    };
    const dir = resolve(value('--out') ?? DIR);
    if (args[0] === 'evidence') {
      // An arm that searches for itself needs the model to decide what to search: it has no context without answering.
      if (arms.some(isAgentArm))
        console.error(
          `${arms.filter(isAgentArm).join(', ')}: searched by the answering model as it goes, so measured by \`run\` only`,
        );
      const searching = arms.filter((a): a is Exclude<Arm, AgentArm | 'gold'> => a !== 'gold' && !isAgentArm(a));
      const got = await runEvidence(file, searching, settings, { ...options, progress: tick('searched') });
      tickEnd();
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, 'evidence.json'),
        `${JSON.stringify({ at: new Date().toISOString(), budget: settings.budget, arms: searching, ...got }, null, 2)}\n`,
      );
      console.log(evidenceTable(got.rows, searching));
      if (got.failed.length) console.log(`${got.failed.length} searches failed (listed in the JSON)`);
      console.log(`written to ${join(dir, 'evidence.json')}`);
      return 0;
    }
    const run = await runComparison(file, arms, settings, { ...options, progress: tick('answered') });
    tickEnd();
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'report.json'), `${JSON.stringify(run, null, 2)}\n`);
    await writeFile(join(dir, 'report.md'), markdown(run, file.questions));
    // The figures alone on the terminal; the answers stay in the files.
    console.log(markdown({ ...run, outcomes: [] }));
    console.log(`written to ${join(dir, 'report.md')} and report.json`);
    return 0;
  }
  if (args[0] === 'drop-chunks') {
    // The indexes `--keep-chunks` left behind, one for each set of documents measured: all of them go.
    await dropChunks(true);
    console.log('the kept chunk indexes of this installation were dropped');
    return 0;
  }
  if (args[0] === 'figures') {
    const [from, out] = [value('--report'), value('--out')];
    if (!from || !out)
      throw new Error(
        'usage: cli eval rag figures --report dir [--grown dir]… [--lang en|ko] [--name prefix] --out dir',
      );
    const read = async (dir: string) => JSON.parse(await readFile(join(resolve(dir), 'report.json'), 'utf8')) as Run;
    const run = await read(from);
    // The same questions asked again over a larger index, smallest first: each such report is one more place on the line.
    const grown = await Promise.all(
      args.flatMap((a, i) => (a === '--grown' && args[i + 1] ? [read(args[i + 1]!)] : [])),
    );
    const lang: Lang = value('--lang') === 'ko' ? 'ko' : 'en';
    const name = value('--name') ?? 'comparison';
    const dir = resolve(out);
    await mkdir(dir, { recursive: true });
    const written: string[] = [];
    for (const mode of ['light', 'dark'] as const) {
      const figures: Array<[string, string | undefined]> = [
        ['right-answers', overallFigure(run, mode, lang)],
        ['by-kind', run.arms.includes('wiki') && run.arms.some(isOther) ? kindsFigure(run, mode, lang) : undefined],
        ['look-alikes', crowdFigure(run, mode, lang)],
        ['index-size', grown.length ? scaleFigure([run, ...grown], mode, lang) : undefined],
      ];
      for (const [what, svg] of figures) {
        if (!svg) continue;
        const file = `${name}-${what}${lang === 'en' ? '' : `.${lang}`}-${mode}.svg`;
        await writeFile(join(dir, file), svg);
        written.push(file);
      }
    }
    console.log(`${written.length} figures written to ${dir}: ${written.join(', ')}`);
    return 0;
  }
  if (args[0] === 'export') {
    const out = value('--out');
    if (!out) throw new Error('usage: cli eval rag export [--as login|guest] [--questions file] --out dir');
    const dir = resolve(out);
    const editions = await sourceTexts(await viewerFor(settings.as), { older: true });
    await mkdir(join(dir, 'documents'), { recursive: true });
    // Each edition as a text file under a name of its own, and a list that says what each is: what any other system needs to index the same documents.
    const listed = editions.map((d, i) => ({
      file: `documents/${String(i + 1).padStart(4, '0')}.txt`,
      title: editionTitle(d, editions),
      document_id: d.id,
      version_id: d.version_id,
      current: d.current,
      issuer: d.issuer,
      issued: d.issued,
      doc_type: d.doc_type,
      characters: d.text.length,
    }));
    await Promise.all(editions.map((d, i) => writeFile(join(dir, listed[i]!.file), d.text)));
    await writeFile(join(dir, 'documents.json'), `${JSON.stringify(listed, null, 2)}\n`);
    const from = value('--questions');
    if (from) {
      const file = JSON.parse(await readFile(resolve(from), 'utf8')) as QuestionFile;
      // The questions alone: a system that is being compared is not shown the answers.
      await writeFile(
        join(dir, 'questions.json'),
        `${JSON.stringify(
          file.questions.map((q) => ({ id: q.id, question: q.question })),
          null,
          2,
        )}\n`,
      );
    }
    console.log(`${editions.length} editions${from ? ' and the questions' : ''} written to ${dir}`);
    return 0;
  }
  if (args[0] === 'relocate') {
    const from = resolve(value('--questions') ?? join(DIR, 'questions.json'));
    const out = resolve(value('--out') ?? from);
    const file = JSON.parse(await readFile(from, 'utf8')) as QuestionFile;
    const editions = await sourceTexts(await viewerFor(settings.as), { older: true });
    const got = relocate(file, editions);
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, `${JSON.stringify(got.file, null, 2)}\n`);
    console.log(
      `${got.moved} places stand elsewhere than the file said and were brought up to date; ${got.lost.length} have lost their words; written to ${out}`,
    );
    for (const l of got.lost.slice(0, 20)) console.log(`  ${l.question_id}: ${l.quote.slice(0, 80)}`);
    return 0;
  }
  if (args[0] === 'import') {
    const from = args[1];
    if (!from || from.startsWith('--'))
      throw new Error(
        'usage: cli eval rag import <table.csv> [--question col] [--answer col] [--file col] [--page col] [--kind col] [--tags col,col] [--as login|guest] [--out file]',
      );
    const out = resolve(value('--out') ?? join(DIR, 'questions.json'));
    const viewer = await viewerFor(settings.as);
    const editions = await sourceTexts(viewer, { older: true });
    const docs = editions.filter((d) => d.current);
    if (/\.json$/i.test(from)) {
      // A list of questions, each with as many places as its answer rests on (import.ts, QuestionList).
      const got = importList(QuestionList.parse(JSON.parse(await readFile(resolve(from), 'utf8'))), docs);
      const file: QuestionFile = {
        made_at: new Date().toISOString(),
        seed: `import:${basename(from)}`,
        viewer: settings.as,
        model: '',
        corpus: {
          documents: docs.length,
          editions: editions.length,
          characters: docs.reduce((n, d) => n + d.text.length, 0),
          hash: corpusHash(editions),
        },
        candidates: { written: got.rows, kept: got.questions.length, dropped: got.dropped },
        questions: got.questions,
      };
      await mkdir(dirname(out), { recursive: true });
      await writeFile(out, `${JSON.stringify(file, null, 2)}\n`);
      const placed = got.questions.filter((q) => q.gold.length > 0).length;
      console.log(
        `${got.questions.length} questions from ${got.rows} in the list (${placed} with the place of their answer), written to ${out}`,
      );
      for (const [why, n] of Object.entries(got.dropped).sort((a, b) => b[1] - a[1])) console.log(`  ${n} × ${why}`);
      if (got.unknown_files.length)
        console.log(
          `  no document is named: ${got.unknown_files.slice(0, 12).join(' | ')}${got.unknown_files.length > 12 ? ` … (${got.unknown_files.length} in all)` : ''}`,
        );
      return 0;
    }
    const rows = tableRows(await readFile(resolve(from), 'utf8'));
    const columns = {
      question: value('--question') ?? 'question',
      answer: value('--answer') ?? 'answer',
      file: value('--file') ?? 'file',
      page: value('--page') ?? 'page',
      kind: value('--kind') ?? 'kind',
      tags: (value('--tags') ?? 'tags')
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
    };
    const known = new Set(Object.keys(rows[0] ?? {}));
    for (const name of [columns.question, columns.answer])
      if (!known.has(name)) throw new Error(`the table has no column "${name}" (it has: ${[...known].join(', ')})`);
    const got = importQuestions(rows, docs, {
      ...columns,
      file: known.has(columns.file) ? columns.file : undefined,
      page: known.has(columns.page) ? columns.page : undefined,
      kind: known.has(columns.kind) ? columns.kind : undefined,
      tags: columns.tags.filter((t) => known.has(t)),
    });
    const file: QuestionFile = {
      made_at: new Date().toISOString(),
      seed: `import:${basename(from)}`,
      viewer: settings.as,
      model: '',
      corpus: {
        documents: docs.length,
        editions: editions.length,
        characters: docs.reduce((n, d) => n + d.text.length, 0),
        hash: corpusHash(editions),
      },
      candidates: { written: got.rows, kept: got.questions.length, dropped: got.dropped },
      questions: got.questions,
    };
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, `${JSON.stringify(file, null, 2)}\n`);
    const placed = got.questions.filter((q) => q.gold.length > 0).length;
    console.log(
      `${got.questions.length} questions from ${got.rows} rows (${placed} with the place of their answer), written to ${out}`,
    );
    for (const [why, n] of Object.entries(got.dropped).sort((a, b) => b[1] - a[1])) console.log(`  ${n} × ${why}`);
    if (got.unknown_files.length)
      console.log(
        `  no document is named: ${got.unknown_files.slice(0, 12).join(' | ')}${got.unknown_files.length > 12 ? ` … (${got.unknown_files.length} in all)` : ''}`,
      );
    return 0;
  }

  console.log(
    'usage: cli eval rag <questions|import|relocate|run|evidence|export|figures|drop-chunks> [options]  (see docs/COMPARISON.md)',
  );
  return 2;
}
