/**
 * Scoring for the search evaluation. Pure: takes what each query found and says how
 * good that was, and whether it is worse than a saved run.
 */

/** Kinds of query. The hand-written file uses all five; queries made from the wiki itself are questions and known items. */
export type QueryKind = 'known-item' | 'question' | 'typo' | 'chosung' | 'negative';
export const QUERY_KINDS: QueryKind[] = ['known-item', 'question', 'typo', 'chosung', 'negative'];

/** What one query found. Ranks are 1-based positions in the first page of ten. */
export interface Outcome {
  q: string;
  kind: QueryKind;
  source: 'auto' | 'file';
  /** Titles that count as the right answer. Empty for a negative query. */
  expect: string[];
  /** Position of the first right answer among the results, null when none was in the first ten. */
  rank: number | null;
  /** The same after following the "did you mean" line once, when the query itself missed. */
  assisted_rank: number | null;
  /** Whether autocomplete offers a right answer for this text (typed-wrong and initial-consonant queries). */
  suggested?: boolean;
  /** Results in all. */
  total: number;
  /** Titles of the first three results. */
  got: string[];
  did_you_mean?: string;
  searched_for?: string;
  /** What the search actually did for this query: whether passages were found by meaning, and whether the cross-encoder ordered the results. */
  ran?: { vectors: boolean; reranked: boolean };
}

export interface Metrics {
  n: number;
  recall_at_1: number;
  recall_at_3: number;
  recall_at_10: number;
  /** Mean reciprocal rank over the first ten. */
  mrr: number;
  /** nDCG@10. Each query has one right page, so it is 1 / log2(1 + rank) within the first ten. Absent in results saved before it was measured. */
  ndcg_at_10?: number;
  /** Share of queries that came back empty. */
  no_result: number;
  /** recall@10 when following "did you mean" once counts. */
  assisted_recall_at_10: number;
}

export interface Summary {
  /** Every query that has a right answer. */
  overall: Metrics;
  /** By where the query came from and its kind, e.g. "file:typo". */
  groups: Record<string, Metrics>;
  /** Queries that should find nothing: how many there were, and the share that found nothing. */
  negatives: { n: number; correct_empty: number };
  /** Typed-wrong and initial-consonant queries: the share autocomplete offers the right page for. */
  suggest: { n: number; offered: number };
}

const round = (x: number) => Math.round(x * 10000) / 10000;
const share = (n: number, of: number) => (of === 0 ? 0 : round(n / of));

export function measure(rows: Outcome[]): Metrics {
  const n = rows.length;
  const within = (k: number) => rows.filter((r) => r.rank !== null && r.rank <= k).length;
  return {
    n,
    recall_at_1: share(within(1), n),
    recall_at_3: share(within(3), n),
    recall_at_10: share(within(10), n),
    mrr: n === 0 ? 0 : round(rows.reduce((sum, r) => sum + (r.rank !== null && r.rank <= 10 ? 1 / r.rank : 0), 0) / n),
    ndcg_at_10:
      n === 0
        ? 0
        : round(
            rows.reduce((sum, r) => sum + (r.rank !== null && r.rank <= 10 ? 1 / Math.log2(1 + r.rank) : 0), 0) / n,
          ),
    no_result: share(rows.filter((r) => r.total === 0).length, n),
    assisted_recall_at_10: share(rows.filter((r) => (r.rank ?? r.assisted_rank) !== null).length, n),
  };
}

export function summarize(rows: Outcome[]): Summary {
  const positive = rows.filter((r) => r.kind !== 'negative');
  const negative = rows.filter((r) => r.kind === 'negative');
  const groups: Record<string, Metrics> = {};
  for (const source of ['file', 'auto'] as const) {
    for (const kind of QUERY_KINDS) {
      if (kind === 'negative') continue;
      const of = positive.filter((r) => r.source === source && r.kind === kind);
      if (of.length) groups[`${source}:${kind}`] = measure(of);
    }
  }
  const typed = positive.filter((r) => r.suggested !== undefined);
  return {
    overall: measure(positive),
    groups,
    negatives: {
      n: negative.length,
      correct_empty: share(negative.filter((r) => r.total === 0).length, negative.length),
    },
    suggest: { n: typed.length, offered: share(typed.filter((r) => r.suggested).length, typed.length) },
  };
}

export interface Regression {
  where: string;
  metric: string;
  was: number;
  now: number;
}

/** Metrics where higher is better, and the one where lower is. */
const HIGHER = ['recall_at_1', 'recall_at_3', 'recall_at_10', 'mrr', 'assisted_recall_at_10'] as const;

/**
 * Where this run is worse than the saved one by more than `tolerance` (absolute, on a
 * 0..1 scale). Groups too small to mean anything on their own (under `minGroup` queries)
 * are compared only through the overall numbers.
 */
export function regressions(now: Summary, base: Summary, tolerance: number, minGroup = 8): Regression[] {
  const out: Regression[] = [];
  const check = (where: string, a: Metrics | undefined, b: Metrics | undefined) => {
    if (!a || !b) return;
    for (const m of HIGHER) if (b[m] - a[m] > tolerance) out.push({ where, metric: m, was: b[m], now: a[m] });
    if (a.no_result - b.no_result > tolerance)
      out.push({ where, metric: 'no_result', was: b.no_result, now: a.no_result });
  };
  check('overall', now.overall, base.overall);
  for (const [name, b] of Object.entries(base.groups)) if (b.n >= minGroup) check(name, now.groups[name], b);
  if (
    base.negatives.n > 0 &&
    now.negatives.n > 0 &&
    base.negatives.correct_empty - now.negatives.correct_empty > tolerance
  ) {
    out.push({
      where: 'negative',
      metric: 'correct_empty',
      was: base.negatives.correct_empty,
      now: now.negatives.correct_empty,
    });
  }
  if (base.suggest.n >= minGroup && now.suggest.n > 0 && base.suggest.offered - now.suggest.offered > tolerance) {
    out.push({ where: 'typed', metric: 'suggest_offered', was: base.suggest.offered, now: now.suggest.offered });
  }
  return out;
}
