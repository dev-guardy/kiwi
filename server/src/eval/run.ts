/**
 * The search evaluation: put queries through the real search as one viewer and say how
 * often the right page came first, in the first three, in the first ten.
 *
 * It reads and does not write: searches are not logged (they would look like demand to
 * the patrol and to autocomplete), nothing is clicked. With an embedding model
 * configured, query vectors are cached as for any search.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { guestViewer, loadViewer, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';
import { embeddingsEnabled, rerankEnabled } from '../llm/client.ts';
import { search } from '../search/query.ts';
import type { SearchHit } from '../search/results.ts';
import { suggest } from '../search/suggest.ts';
import { sha256 } from '../util/ids.ts';
import { type Outcome, type Regression, regressions, type Summary, summarize } from './metrics.ts';
import { autoQueries, type EvalQuery, fileQueries } from './queries.ts';

export interface EvalOptions {
  /** A login name, or "guest". */
  as: string;
  /** The hand-written file; undefined runs without one. */
  queriesFile?: string | undefined;
  /** How many queries to draw from the wiki itself; 0 for none. */
  auto: number;
  seed: string;
  /** false: keyword retrieval only, whatever is configured. */
  vectors: boolean;
}

export interface EvalReport {
  at: string;
  viewer: string;
  /** hybrid: keyword and vector retrieval. keyword: keyword only. Runs in different modes are not compared. */
  mode: 'hybrid' | 'keyword';
  reranker: boolean;
  /** The share of searches in which passages were found by meaning, and in which the cross-encoder ordered the results. Absent in results saved before it was recorded. */
  ran?: { vectors: number; reranked: number };
  corpus: { articles: number; documents: number };
  queries: {
    file: number;
    auto: number;
    unresolved: Array<{ q: string; missing: string[] }>;
    auto_pool?: { questions: number; names: number; skipped_deictic: number };
  };
  /** Changes when the set of queries does; numbers from different sets are not the same measurement. */
  queries_hash: string;
  summary: Summary;
  /** Queries with a right answer that was not first, worst first; and negative queries that found something. */
  misses: Outcome[];
  ms: number;
}

/** The reader a measurement is made as: a login, or a guest. */
export async function viewerFor(as: string): Promise<Viewer> {
  if (as === 'guest') return guestViewer();
  const [u] = await sql<{ id: string }[]>`select id from users where login = ${as} and not disabled`;
  const viewer = u ? await loadViewer(u.id) : undefined;
  if (!viewer) throw new Error(`no user "${as}" to search as (use --as <login> or --as guest)`);
  return viewer;
}

const rankIn = (hits: SearchHit[], e: EvalQuery): number | null => {
  const i = hits.findIndex((h) => (h.type === 'article' ? e.articles.has(h.id) : e.documents.has(h.id)));
  return i === -1 ? null : i + 1;
};

async function runOne(e: EvalQuery, viewer: Viewer, vectors: boolean): Promise<Outcome> {
  const res = await search({ q: e.q, viewer, size: 10, record: false, vectors });
  const out: Outcome = {
    q: e.q,
    kind: e.kind,
    source: e.source,
    expect: e.expect,
    rank: e.kind === 'negative' ? null : rankIn(res.hits, e),
    assisted_rank: null,
    total: res.total,
    got: res.hits.slice(0, 3).map((h) => h.title),
    ran: { vectors: res.stages.vectors > 0, reranked: res.stages.reranked },
    ...(res.did_you_mean ? { did_you_mean: res.did_you_mean } : {}),
    ...(res.searched_for ? { searched_for: res.searched_for } : {}),
  };
  if (e.kind === 'negative') return out;
  // What a person does next when the list is wrong and a correction is offered: click it.
  if (out.rank === null && res.did_you_mean) {
    const again = await search({ q: res.did_you_mean, viewer, size: 10, record: false, vectors });
    out.assisted_rank = rankIn(again.hits, e);
  }
  // Mistyped names and initial consonants are what autocomplete is for.
  if (e.kind === 'typo' || e.kind === 'chosung')
    out.suggested = (await suggest(e.q, viewer)).some((s) => e.articles.has(s.article_id));
  return out;
}

export async function runEval(o: EvalOptions): Promise<EvalReport> {
  const started = Date.now();
  const viewer = await viewerFor(o.as);
  const fromFile = o.queriesFile ? await fileQueries(o.queriesFile, viewer) : { queries: [], unresolved: [] };
  const fromWiki = o.auto > 0 ? await autoQueries(viewer, o.auto, o.seed) : undefined;
  const queries = [...fromFile.queries, ...(fromWiki?.queries ?? [])];

  const outcomes: Outcome[] = new Array(queries.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (next < queries.length) {
        const i = next++;
        outcomes[i] = await runOne(queries[i]!, viewer, o.vectors);
      }
    }),
  );

  const [counts] = await sql<{ articles: number; documents: number }[]>`
    select (select count(*)::int from articles where status = 'published') as articles, (select count(*)::int from documents) as documents`;
  const misses = outcomes
    .filter((r) => (r.kind === 'negative' ? r.total > 0 : r.rank !== 1))
    .sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99))
    .reverse();
  return {
    at: new Date().toISOString(),
    viewer: o.as,
    mode: o.vectors && embeddingsEnabled() ? 'hybrid' : 'keyword',
    reranker: rerankEnabled(),
    // What is configured is not what ran: a model server that is down leaves the search to do without it.
    ran: {
      vectors: share(outcomes.map((r) => r.ran?.vectors === true)),
      reranked: share(outcomes.map((r) => r.ran?.reranked === true)),
    },
    corpus: counts!,
    queries: {
      file: fromFile.queries.length,
      auto: fromWiki?.queries.length ?? 0,
      unresolved: fromFile.unresolved,
      ...(fromWiki ? { auto_pool: fromWiki.pool } : {}),
    },
    queries_hash: sha256(
      queries.map((e) => `${e.kind}|${e.q}|${[...e.articles, ...e.documents].sort().join(',')}`).join('\n'),
    ).slice(0, 16),
    summary: summarize(outcomes),
    misses,
    ms: Date.now() - started,
  };
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`.padStart(7);
const share = (xs: boolean[]): number => (xs.length ? xs.filter(Boolean).length / xs.length : 0);

export function formatReport(r: EvalReport, missCount = 15): string {
  const lines: string[] = [];
  lines.push(
    `search evaluation · viewer ${r.viewer} · ${r.mode}${r.reranker ? ' + reranker' : ''} · ${r.corpus.articles} pages, ${r.corpus.documents} documents · ${r.queries.file} written + ${r.queries.auto} from the wiki · ${(r.ms / 1000).toFixed(1)}s`,
  );
  // Said only when it differs from what the first line says: every figure below is of the search that ran, not of the one configured.
  const short = r.ran && ((r.mode === 'hybrid' && r.ran.vectors < 0.9) || (r.reranker && r.ran.reranked < 0.9));
  if (short)
    lines.push(
      `NOTE: passages were found by meaning in ${pct(r.ran!.vectors).trim()} of the searches and the cross-encoder ordered ${pct(r.ran!.reranked).trim()}: a model server did not answer. These figures are not those of the configured search.`,
    );
  lines.push('');
  lines.push(
    `${'group'.padEnd(18)}${'n'.padStart(5)}${'R@1'.padStart(8)}${'R@3'.padStart(8)}${'R@10'.padStart(8)}${'MRR'.padStart(8)}${'empty'.padStart(8)}${'R@10+dym'.padStart(10)}`,
  );
  const row = (name: string, m: Summary['overall']) =>
    `${name.padEnd(18)}${String(m.n).padStart(5)} ${pct(m.recall_at_1)} ${pct(m.recall_at_3)} ${pct(m.recall_at_10)} ${m.mrr.toFixed(3).padStart(7)} ${pct(m.no_result)} ${pct(m.assisted_recall_at_10).padStart(9)}`;
  lines.push(row('overall', r.summary.overall));
  for (const [name, m] of Object.entries(r.summary.groups)) lines.push(row(name, m));
  lines.push('');
  lines.push(
    `negative queries: ${r.summary.negatives.n}, correctly empty ${pct(r.summary.negatives.correct_empty).trim()}`,
  );
  lines.push(
    `typed-wrong / initial-consonant queries: ${r.summary.suggest.n}, autocomplete offers the page for ${pct(r.summary.suggest.offered).trim()}`,
  );
  if (r.queries.auto_pool)
    lines.push(
      `wiki pool: ${r.queries.auto_pool.questions} questions, ${r.queries.auto_pool.names} names (${r.queries.auto_pool.skipped_deictic} "this regulation…" questions left out)`,
    );
  for (const u of r.queries.unresolved)
    lines.push(`not run (no such title for this viewer): ${u.q}  ← ${u.missing.join(' | ')}`);
  if (r.misses.length && missCount > 0) {
    lines.push('');
    lines.push(
      `worst ${Math.min(missCount, r.misses.length)} of ${r.misses.length} queries whose right answer was not first:`,
    );
    for (const m of r.misses.slice(0, missCount)) {
      const where =
        m.kind === 'negative'
          ? `found ${m.total}`
          : m.rank === null
            ? m.total === 0
              ? 'nothing found'
              : 'not in 10'
            : `rank ${m.rank}`;
      lines.push(
        `  [${m.source}:${m.kind}] ${m.q}  → ${where}${m.did_you_mean ? ` (did you mean: ${m.did_you_mean}${m.assisted_rank ? ', which finds it' : ''})` : ''}`,
      );
      if (m.expect.length) lines.push(`      want: ${m.expect.slice(0, 2).join(' | ')}`);
      if (m.got.length) lines.push(`      got:  ${m.got.join(' | ')}`);
    }
  }
  return lines.join('\n');
}

export interface Comparison {
  comparable: boolean;
  note?: string;
  regressions: Regression[];
}

/** Compare with a saved run. Different modes measure different systems and are not compared. */
export function compareWith(now: EvalReport, base: EvalReport, tolerance: number): Comparison {
  if (now.mode !== base.mode)
    return { comparable: false, note: `the saved run was ${base.mode}, this one is ${now.mode}`, regressions: [] };
  return {
    comparable: true,
    ...(now.queries_hash !== base.queries_hash
      ? {
          note: 'the set of queries or the pages they expect have changed since the saved run; the numbers are close relatives, not the same measurement',
        }
      : {}),
    regressions: regressions(now.summary, base.summary, tolerance),
  };
}

/** The command line: `cli eval [--as login|guest] [--queries file] [--auto n] [--keyword-only] [--out file] [--baseline file] [--tolerance x] [--misses n]`. Returns the exit code. */
export async function evalCommand(args: string[]): Promise<number> {
  const value = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const number = (name: string, fallback: number) => {
    const v = value(name);
    if (v === undefined) return fallback;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${name} needs a number`);
    return n;
  };
  const queries = value('--queries');
  const report = await runEval({
    as: value('--as') ?? 'guest',
    queriesFile: queries === undefined || queries === 'none' ? undefined : queries,
    auto: number('--auto', 250),
    seed: value('--seed') ?? 'kiwi',
    vectors: !args.includes('--keyword-only'),
  });
  console.log(formatReport(report, number('--misses', 15)));
  const out = value('--out');
  if (out) {
    await writeFile(out, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`\nwritten to ${out}`);
  }
  const baseline = value('--baseline');
  if (!baseline) return 0;
  const tolerance = number('--tolerance', 0.03);
  const cmp = compareWith(report, JSON.parse(await readFile(baseline, 'utf8')) as EvalReport, tolerance);
  console.log('');
  if (cmp.note) console.log(`note: ${cmp.note}`);
  if (!cmp.comparable) {
    console.log('not compared with the saved run');
    return 2;
  }
  if (cmp.regressions.length === 0) {
    console.log(`no worse than ${baseline} (tolerance ${tolerance})`);
    return 0;
  }
  console.log(`worse than ${baseline} by more than ${tolerance}:`);
  for (const r of cmp.regressions) console.log(`  ${r.where} ${r.metric}: ${r.was} → ${r.now}`);
  return 1;
}
