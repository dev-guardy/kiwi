/**
 * What a run of the comparison comes to: the figures per arm, per kind of question and between arms,
 * and the report people read. Pure: outcomes in, numbers and text out.
 *
 * An answer is `right` when it gives the reference answer, or, to a question the documents do not
 * answer, when it says so. It is `made up` when it states something wrong, or states anything at
 * all where there was nothing to state: the outcome that costs most inside an organisation, where
 * an answer is acted on. Saying "not found" to a question that has an answer is neither: it is the
 * rest.
 */

import { locate } from './locate.ts';
import { type Difference, difference, type Estimate, estimate, mean } from './stats.ts';
import {
  type Arm,
  type Gold,
  type Item,
  isOther,
  KINDS,
  type Kind,
  type Outcome,
  type Question,
  READINGS,
} from './types.ts';

export const isRight = (o: Outcome, q: Question): boolean =>
  q.kind === 'none' ? o.grade === 'abstained' : o.grade === 'correct';
export const isMadeUp = (o: Outcome, q: Question): boolean =>
  q.kind === 'none' ? o.grade !== 'abstained' : o.grade === 'wrong';

/**
 * Whether a piece of context holds a place an answer stands in: the words themselves, or, for a section of a
 * page, a citation of their passage. Where the place is known only as a page (no words quoted), a piece holds
 * it when half of the piece lies on the page or half of the page lies in the piece, and a passage or a section
 * when it is, or cites, a passage of that page: the right page was read, which is all a page can say.
 */
export function covers(it: Item, g: Gold): boolean {
  const cited = it.segment_ids.some((id) => g.segment_ids.includes(id));
  if (!g.quote) {
    if (!it.range) return cited;
    if (it.range.version_id !== g.version_id) return false;
    const shared = Math.min(it.range.end, g.end) - Math.max(it.range.start, g.start);
    return shared * 2 >= Math.min(it.range.end - it.range.start, g.end - g.start);
  }
  if (it.range) return it.range.version_id === g.version_id && it.range.start <= g.start && it.range.end >= g.end;
  // What another system found is a text and no more: it holds the place when it has the words.
  if (it.ref.startsWith('ext:')) return !!locate(it.text, g.quote);
  return it.ref.startsWith('segment:') ? cited && !!locate(it.text, g.quote) : cited;
}

export interface ArmSummary {
  n: number;
  right: Estimate;
  made_up: Estimate;
  /** Among questions that have an answer: the share answered in part, and the share answered "not found". */
  partial: number;
  not_found: number;
  /** Among questions that have an answer: the context held it (a model's judgment; null where the judge was not asked), and held the place it stands in (over those whose place is known; null when none is). */
  context_holds: number | null;
  evidence: number | null;
  /** Of the items answers cited, the share that hold a place the answer stands in. */
  citations_right: number | null;
  /** Over questions about a whole document, and over those about what several documents say: the share of the reference's points the answers state. Absent when none was asked. */
  summary_coverage: number | null;
  survey_coverage: number | null;
  context_tokens: number;
  items: number;
  retrieve_ms_median: number;
}

export interface Summary {
  arms: Record<string, ArmSummary>;
  /** Right answers by kind of question: kind → arm → estimate. */
  by_kind: Record<string, Record<string, Estimate>>;
  /** Right answers by the questions' own groups, where they have any: tag → arm → estimate. */
  by_tag?: Record<string, Record<string, Estimate>>;
  /** "a vs b": a minus b, question by question, for right answers and for made-up ones. */
  versus: Record<string, { right: Difference; made_up: Difference }>;
  /**
   * Right answers by how many documents look like an answer to the question (baseline.ts, crowding), over the
   * questions that have an answer: bucket → arm → estimate. Absent when it was not measured.
   */
  by_crowd?: Record<string, Record<string, Estimate>>;
}

/** How many documents look like an answer to a question, in the groups the report counts under. */
export const CROWDS = ['1', '2–3', '4–7', '8+'] as const;
export const crowdOf = (documents: number): (typeof CROWDS)[number] =>
  documents <= 1 ? '1' : documents <= 3 ? '2–3' : documents <= 7 ? '4–7' : '8+';

const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};

/**
 * The pairs worth setting side by side: KiWi against every other way of retrieving that was run (plain RAG done
 * simply and done well, each technique, each other system), KiWi's tools against plain RAG's in the hands of a model
 * that searches for itself, what the pages add to the passages, and what each step is worth to plain RAG.
 */
export function pairsOf(arms: readonly Arm[]): Array<[Arm, Arm]> {
  const others = arms.filter(isOther);
  // Plain RAG done well first, then the rest as they were run.
  const first: Arm[] = ['rag-planned', 'rag-hybrid'];
  const against = [...first.filter((a) => others.includes(a)), ...others.filter((a) => !first.includes(a))];
  const wanted: Array<[Arm, Arm]> = [
    ...against.map((b): [Arm, Arm] => ['wiki', b]),
    // A model searching for itself: KiWi's tools against plain RAG's, and what searching for itself adds to one search.
    ['wiki-agent', 'rag-agent'],
    ['wiki-agent', 'wiki'],
    ['rag-agent', 'rag-hybrid'],
    ['wiki-sources', 'rag-planned'],
    ['wiki', 'wiki-sources'],
    ['rag-planned', 'rag-hybrid'],
    ['rag-hybrid', 'rag-dense'],
  ];
  return wanted.filter(([a, b]) => arms.includes(a) && arms.includes(b));
}

/** Of the other ways of retrieving that were run, the one with the most right answers among `per` (an arm → estimate), with that share. */
export function bestOther(per: Record<string, Estimate>, arms: readonly Arm[]): { arm: Arm; mean: number } | undefined {
  const others = arms.filter((a) => isOther(a) && per[a]);
  if (!others.length) return undefined;
  const arm = others.reduce((best, a) => (per[a]!.mean > per[best]!.mean ? a : best));
  return { arm, mean: per[arm]!.mean };
}

/** The judge-free half of a run as a table: by kind of question, the share whose answer's place each arm had in its context. */
export function evidenceTable(
  rows: Array<{ kind: Kind; arm: Arm; evidence: boolean; tokens: number }>,
  arms: readonly Arm[],
): string {
  const of = (arm: Arm, kind?: Kind) => rows.filter((r) => r.arm === arm && (!kind || r.kind === kind));
  const share = (xs: typeof rows) =>
    xs.length ? `${((xs.filter((r) => r.evidence).length / xs.length) * 100).toFixed(1)}%` : '–';
  const kinds = KINDS.filter((k) => rows.some((r) => r.kind === k));
  return table(
    ["answer's place in context", 'n', ...arms.map((a) => `\`${a}\``)],
    [
      ['all', String(of(arms[0]!).length), ...arms.map((a) => share(of(a)))],
      ...kinds.map((k) => [k, String(of(arms[0]!, k).length), ...arms.map((a) => share(of(a, k)))]),
      ['context tokens', '', ...arms.map((a) => String(Math.round(mean(of(a).map((r) => r.tokens)))))],
    ],
  );
}

export function summarize(
  questions: Question[],
  outcomes: Outcome[],
  arms: readonly Arm[],
  seed = 'kiwi',
  crowd?: Record<string, number>,
): Summary {
  const byId = new Map(questions.map((q) => [q.id, q]));
  const of = (arm: Arm) => new Map(outcomes.filter((o) => o.arm === arm).map((o) => [o.question_id, o]));
  const perArm = new Map(arms.map((a) => [a, of(a)]));
  // Only questions every searching arm answered are compared: a question one arm failed on (an error, not a wrong answer) is
  // in no figure. The gold arm is not a search: it has no answer where the place of the answer is not known (a question brought
  // in without one), and its own figures are over the questions it was handed something for.
  const searching = arms.filter((a) => a !== 'gold');
  const asked = questions.filter((q) => searching.every((a) => perArm.get(a)!.has(q.id)));
  const had = (arm: Arm) => asked.filter((q) => perArm.get(arm)!.has(q.id));
  const num = (b: boolean) => (b ? 1 : 0);
  const share = (xs: boolean[]) => (xs.length ? mean(xs.map(num)) : 0);

  const out: Summary = { arms: {}, by_kind: {}, versus: {} };
  for (const arm of arms) {
    const got = had(arm).map((q) => perArm.get(arm)!.get(q.id)!);
    const answerable = got.filter((o) => byId.get(o.question_id)!.kind !== 'none');
    const placed = answerable.filter((o) => o.evidence !== undefined);
    const cited = placed.reduce((n, o) => n + (o.cited ?? 0), 0);
    const coverage = (kind: Kind) => {
      const of = got.filter((o) => byId.get(o.question_id)!.kind === kind);
      return of.length ? mean(of.map((o) => o.coverage ?? 0)) : null;
    };
    out.arms[arm] = {
      n: got.length,
      right: estimate(
        got.map((o) => num(isRight(o, byId.get(o.question_id)!))),
        `${seed}:${arm}:right`,
      ),
      made_up: estimate(
        got.map((o) => num(isMadeUp(o, byId.get(o.question_id)!))),
        `${seed}:${arm}:made_up`,
      ),
      partial: share(answerable.map((o) => o.grade === 'partial')),
      not_found: share(answerable.map((o) => o.grade === 'abstained')),
      context_holds: answerable.some((o) => o.holds !== undefined)
        ? share(answerable.filter((o) => o.holds !== undefined).map((o) => o.holds === 'yes'))
        : null,
      evidence: placed.length ? share(placed.map((o) => o.evidence === true)) : null,
      citations_right: cited ? placed.reduce((n, o) => n + (o.cited_right ?? 0), 0) / cited : null,
      summary_coverage: coverage('summary'),
      survey_coverage: coverage('survey'),
      context_tokens: Math.round(mean(got.map((o) => o.context_tokens))),
      items: Number(mean(got.map((o) => o.items)).toFixed(1)),
      retrieve_ms_median: Math.round(median(got.map((o) => o.retrieve_ms))),
    };
  }
  for (const kind of KINDS) {
    if (!asked.some((q) => q.kind === kind)) continue;
    out.by_kind[kind] = Object.fromEntries(
      arms.map((arm) => [
        arm,
        estimate(
          had(arm)
            .filter((q) => q.kind === kind)
            .map((q) => num(isRight(perArm.get(arm)!.get(q.id)!, q))),
          `${seed}:${arm}:${kind}`,
        ),
      ]),
    );
  }
  // The questions' own groups, in the order they first come.
  const tags = [...new Set(asked.flatMap((q) => q.tags ?? []))];
  if (tags.length) {
    out.by_tag = Object.fromEntries(
      tags.map((tag) => {
        return [
          tag,
          Object.fromEntries(
            arms.map((arm) => [
              arm,
              estimate(
                had(arm)
                  .filter((q) => q.tags?.includes(tag))
                  .map((q) => num(isRight(perArm.get(arm)!.get(q.id)!, q))),
                `${seed}:${arm}:tag:${tag}`,
              ),
            ]),
          ),
        ];
      }),
    );
  }
  if (crowd) {
    const groups = CROWDS.map(
      (c) =>
        [
          c,
          asked.filter((q) => q.kind !== 'none' && crowd[q.id] !== undefined && crowdOf(crowd[q.id]!) === c),
        ] as const,
    ).filter(([, qs]) => qs.length > 0);
    if (groups.length) {
      out.by_crowd = Object.fromEntries(
        groups.map(([c, qs]) => [
          c,
          Object.fromEntries(
            arms.map((arm) => [
              arm,
              estimate(
                qs.filter((q) => perArm.get(arm)!.has(q.id)).map((q) => num(isRight(perArm.get(arm)!.get(q.id)!, q))),
                `${seed}:${arm}:crowd:${c}`,
              ),
            ]),
          ),
        ]),
      );
    }
  }
  for (const [a, b] of pairsOf(arms)) {
    const pair = (f: (o: Outcome, q: Question) => boolean, name: string) =>
      difference(
        asked.map((q) => num(f(perArm.get(a)!.get(q.id)!, q))),
        asked.map((q) => num(f(perArm.get(b)!.get(q.id)!, q))),
        `${seed}:${a}:${b}:${name}`,
      );
    out.versus[`${a} vs ${b}`] = { right: pair(isRight, 'right'), made_up: pair(isMadeUp, 'made_up') };
  }
  return out;
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const points = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(1)}`;
const withInterval = (e: Estimate) => `${pct(e.mean)} (${pct(e.low)}–${pct(e.high)})`;

export interface Run {
  at: string;
  viewer: string;
  corpus: { documents: number; editions: number; characters: number; hash: string; pages: number };
  /** The questions were written from a corpus that has changed since: places of answers may have moved. */
  stale: boolean;
  /** `chunks`: the fixed chunks. `index`: the entries of each view of the baseline's index the run searched (baseline.ts). */
  settings: {
    budget: number;
    chunk: number;
    overlap: number;
    chunks: number;
    index?: Record<string, number>;
    answer_model: string;
    judge_model: string;
    embedding_model: string;
    rerank_model: string | null;
  };
  questions: { n: number; by_kind: Record<string, number>; seed: string; made_at: string };
  arms: Arm[];
  /** Per arm: the share of its searches a cross-encoder ordered. */
  reranked: Record<string, number>;
  /** Per arm: searches asked again because a model server was late and they were made without it (run.ts). */
  asked_again?: Record<string, number>;
  /** Arms whose answers were carried over from an earlier run over the same questions and documents (run.ts), and when that run was made. */
  carried?: { from: string; arms: Arm[] };
  /** For each question, how many documents look like an answer to it (baseline.ts, crowding): where a cross-encoder said. */
  crowding?: Record<string, number>;
  /** The questions put to the model for how to search them (search/plan.ts): asked, and those searched as they stood because the reading came late or failed. */
  planning?: { asked: number; late: number; failed: number };
  summary: Summary;
  /** Questions an arm could not be run on, with the error: they are in no figure. */
  failed: Array<{ question_id: string; arm: string; error: string }>;
  cost: { calls: number; prompt_tokens: number; completion_tokens: number; usd: number | null };
  ms: number;
  outcomes: Outcome[];
}

const table = (head: string[], rows: string[][]): string =>
  [
    `| ${head.join(' | ')} |`,
    `| ${head.map((_, i) => (i === 0 ? '---' : '---:')).join(' | ')} |`,
    ...rows.map((r) => `| ${r.join(' | ')} |`),
  ].join('\n');

/** The report as Markdown. `questions` adds the answers that differ between KiWi and plain RAG, for people to read. */
/**
 * How far `wiki` goes of the way from plain RAG done well to the right context handed over (`gold`): what
 * a search can still be blamed for is the rest. Nothing where an arm is missing, or where plain RAG is
 * already at the top.
 */
export function reachOf(s: Summary): { from: Arm; share: number } | undefined {
  const from = (['rag-hybrid', 'rag-planned', 'rag-dense'] as Arm[]).find((a) => s.arms[a]);
  const [wiki, gold] = [s.arms.wiki, s.arms.gold];
  if (!from || !wiki || !gold) return undefined;
  const room = gold.right.mean - s.arms[from]!.right.mean;
  return room > 0 ? { from, share: (wiki.right.mean - s.arms[from]!.right.mean) / room } : undefined;
}

export function markdown(r: Run, questions?: Question[]): string {
  const s = r.summary;
  const out: string[] = [];
  out.push(`# KiWi and plain RAG, on the same documents`);
  out.push(
    `${r.at.slice(0, 10)} · ${r.corpus.documents} documents in ${r.corpus.editions} editions (${Math.round(r.corpus.characters / 1000)}k characters in force), ${r.corpus.pages} wiki pages · ${r.questions.n} questions (seed \`${r.questions.seed}\`) · reader: ${r.viewer}`,
  );
  out.push(
    `Every arm reads the same extracted text, uses the same embedding model (\`${r.settings.embedding_model}\`)${r.settings.rerank_model ? ` and cross-encoder (\`${r.settings.rerank_model}\`)` : ''}, and gives the answering model (\`${r.settings.answer_model}\`) at most ${r.settings.budget} tokens of context. ` +
      `The baseline cuts every edition into chunks of ${r.settings.chunk} tokens overlapping by ${r.settings.overlap} (${r.settings.chunks} chunks)` +
      `${
        Object.keys(r.settings.index ?? {}).filter((v) => v !== 'fixed').length
          ? `; indexed otherwise: ${Object.entries(r.settings.index!)
              .filter(([v]) => v !== 'fixed')
              .map(([v, n]) => `${v} ${n.toLocaleString('en')}`)
              .join(', ')}`
          : ''
      }. ` +
      `Answers were graded by \`${r.settings.judge_model}\` against reference answers written from the documents.`,
  );
  if (r.stale)
    out.push(
      `> The documents have changed since the questions were written: some answers may stand elsewhere now. Write the questions again for figures to rely on.`,
    );

  out.push(`## Answers`);
  out.push(
    table(
      [
        'arm',
        'right',
        'made up',
        'in part',
        'not found',
        'context held the answer',
        "answer's place in context",
        'cited the right place',
        'context tokens',
        'search ms',
      ],
      r.arms.map((a) => {
        const x = s.arms[a]!;
        return [
          `\`${a}\``,
          withInterval(x.right),
          withInterval(x.made_up),
          pct(x.partial),
          pct(x.not_found),
          x.context_holds === null ? '–' : pct(x.context_holds),
          x.evidence === null ? '–' : pct(x.evidence),
          x.citations_right === null ? '–' : pct(x.citations_right),
          String(x.context_tokens),
          String(x.retrieve_ms_median),
        ];
      }),
    ),
  );
  out.push(
    `*Right*: the reference answer was given, or "not found" was said to a question the documents do not answer. *Made up*: something wrong was stated, or anything at all where there was nothing to state. ` +
      `In brackets, the 95% interval over questions. The next three columns are over questions that have an answer.`,
  );
  const reach = reachOf(s);
  if (r.arms.includes('gold')) {
    out.push(
      `\`gold\` searches for nothing: it is handed the places each reference answer was written from (and nothing, for a question the documents do not answer). Its figure is what this answering model and this judge make of exactly the right context: ` +
        `the most a search could reach here, against which the other arms are to be read.` +
        (reach ? ` Of the way from \`${reach.from}\` to \`gold\`, \`wiki\` goes ${pct(reach.share)}.` : ''),
    );
  }

  out.push(`## By kind of question (right answers)`);
  out.push(
    table(
      ['kind', 'n', ...r.arms.map((a) => `\`${a}\``)],
      Object.entries(s.by_kind).map(([kind, per]) => [
        kind,
        String(Object.values(per)[0]?.n ?? 0),
        ...r.arms.map((a) => withInterval(per[a]!)),
      ]),
    ),
  );

  // Kind by kind, KiWi beside whichever other way did best on that kind: a harder comparison than any one of them.
  if (r.arms.includes('wiki') && r.arms.filter(isOther).length > 1) {
    const rows = Object.entries(s.by_kind).flatMap(([kind, per]) => {
      const best = bestOther(per, r.arms);
      return best && per.wiki
        ? [
            [
              kind,
              String(per.wiki.n),
              pct(per.wiki.mean),
              `${pct(best.mean)} (\`${best.arm}\`)`,
              points(per.wiki.mean - best.mean),
            ],
          ]
        : [];
    });
    out.push(`Each kind, with the best of the other ways on that kind:`);
    out.push(table(['kind', 'n', '`wiki`', 'best of the others', 'points'], rows));
  }

  if (s.by_tag) {
    out.push(`## By the questions' own groups (right answers)`);
    out.push(
      table(
        ['group', 'n', ...r.arms.map((a) => `\`${a}\``)],
        Object.entries(s.by_tag).map(([tag, per]) => [
          tag,
          String(Object.values(per)[0]?.n ?? 0),
          ...r.arms.map((a) => withInterval(per[a]!)),
        ]),
      ),
    );
  }

  if (s.by_crowd) {
    out.push(`## By how many documents look like an answer (right answers)`);
    out.push(
      table(
        ['documents that look like an answer', 'n', ...r.arms.map((a) => `\`${a}\``)],
        Object.entries(s.by_crowd).map(([c, per]) => [
          c,
          String(Math.max(...Object.values(per).map((e) => e.n))),
          ...r.arms.map((a) => (per[a]?.n ? pct(per[a]!.mean) : '–')),
        ]),
      ),
    );
    out.push(
      `For each question that has an answer, the documents that hold a chunk the cross-encoder takes for an answer to it, among the forty best chunks. One is a question only its own document speaks to; ` +
        `eight or more is a question many documents answer in nearly the same words, of which one was asked for. An index grows by such documents.`,
    );
  }

  if (r.arms.some((a) => s.arms[a]!.summary_coverage !== null)) {
    out.push(
      `Of the points a reference summary takes from each part of a document, the answers to \`summary\` questions state: ${r.arms.map((a) => `\`${a}\` ${pct(s.arms[a]!.summary_coverage ?? 0)}`).join(', ')}.`,
    );
  }
  if (r.arms.some((a) => (s.arms[a]!.survey_coverage ?? null) !== null)) {
    out.push(
      `Of what each of several documents says about one subject, the answers to \`survey\` questions state: ${r.arms.map((a) => `\`${a}\` ${pct(s.arms[a]!.survey_coverage ?? 0)}`).join(', ')}.`,
    );
  }

  out.push(`## Differences, question by question`);
  out.push(
    table(
      ['', 'right answers, points', '95% interval', 'better / worse / same', 'made-up answers, points', '95% interval'],
      Object.entries(s.versus).map(([name, d]) => [
        `\`${name}\`${d.right.clear ? '' : ' (not clear)'}`,
        points(d.right.mean),
        `${points(d.right.low)} to ${points(d.right.high)}`,
        `${d.right.wins} / ${d.right.losses} / ${d.right.ties}`,
        points(d.made_up.mean),
        `${points(d.made_up.low)} to ${points(d.made_up.high)}`,
      ]),
    ),
  );
  out.push(
    `A difference whose interval includes zero is marked *not clear*: these questions cannot tell it from chance.`,
  );

  out.push(`## How it was run`);
  const rerank = r.arms.map((a) => `\`${a}\` ${pct(r.reranked[a] ?? 0)}`).join(', ');
  const again = Object.entries(r.asked_again ?? {}).filter(([, n]) => n > 0);
  const readPoints = r.outcomes.reduce((n, o) => n + (o.judged_points ?? 0), 0);
  const readAlike = r.outcomes.reduce((n, o) => n + (o.judged_alike ?? 0), 0);
  out.push(
    [
      `- Searches a cross-encoder ordered: ${rerank}.${again.length ? ` Asked again because a model server was late (no vector, no order, or no answer): ${again.map(([a, n]) => `\`${a}\` ${n}`).join(', ')}.` : ''}`,
      ...(readPoints
        ? [
            `- Where an answer is graded by the points it states, the judge read it ${READINGS} times and a point counts when most readings say so: all readings agreed on ${pct(readAlike / readPoints)} of ${readPoints.toLocaleString('en')} points.`,
          ]
        : []),
      ...(r.planning?.asked
        ? [
            `- Questions read by the model before they were searched: ${r.planning.asked}; searched as they stood because the reading came late or failed: ${r.planning.late + r.planning.failed}.`,
          ]
        : []),
      `- Model calls: ${r.cost.calls} (${r.cost.prompt_tokens.toLocaleString('en')} tokens in, ${r.cost.completion_tokens.toLocaleString('en')} out${r.cost.usd === null ? '' : `, $${r.cost.usd.toFixed(2)}`}), in ${Math.round(r.ms / 1000)} s.`,
      ...(r.carried
        ? [
            `- Carried over from the run of ${r.carried.from.slice(0, 10)}, as answered and graded then: ${r.carried.arms.map((a) => `\`${a}\``).join(', ')}. The model calls and the time above are this run's alone.`,
          ]
        : []),
      ...(r.failed.length
        ? [
            `- ${r.failed.length} answers could not be produced (errors, listed in the JSON) and their questions are in no figure.`,
          ]
        : []),
    ].join('\n'),
  );

  if (questions) {
    const get = (arm: Arm, id: string) => r.outcomes.find((o) => o.arm === arm && o.question_id === id);
    const other: Arm | undefined =
      (['rag-planned', 'rag-hybrid'] as Arm[]).find((a) => r.arms.includes(a)) ??
      r.arms.find((a) => a.startsWith('rag-'));
    if (r.arms.includes('wiki') && other) {
      const differ = (winner: Arm, loser: Arm) =>
        questions.filter((q) => {
          const [w, l] = [get(winner, q.id), get(loser, q.id)];
          return w && l && isRight(w, q) && !isRight(l, q);
        });
      const list = (title: string, qs: Question[]) => {
        if (!qs.length) return;
        out.push(`## ${title} (${qs.length})`);
        for (const q of qs.slice(0, 12)) {
          const lines = [
            `**${q.question}** *(${q.kind})*`,
            `- reference: ${q.answer || '(the documents do not answer this)'}`,
          ];
          for (const arm of ['wiki', other] as Arm[]) {
            const o = get(arm, q.id)!;
            lines.push(`- \`${arm}\` — ${o.grade}${o.answer ? `: ${o.answer}` : ''}${o.why ? ` *(${o.why})*` : ''}`);
          }
          out.push(lines.join('\n'));
        }
      };
      list(`Where \`wiki\` was right and \`${other}\` was not`, differ('wiki', other));
      list(`Where \`${other}\` was right and \`wiki\` was not`, differ(other, 'wiki'));
    }
  }
  return `${out.join('\n\n')}\n`;
}
