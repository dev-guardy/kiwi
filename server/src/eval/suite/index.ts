/**
 * `cli eval suite`: the evaluation suite over the demo corpus. Run it against the demo
 * database after `pnpm demo` (or `pnpm demo:eval`, which sets the demo's environment).
 *
 *   eval suite [--expect file] [--run demo-run.json] [--out dir] [--areas extraction,search,...]
 *
 * Prints a table, writes report.md, report.html and report.json (under DATA_DIR/eval by
 * default) and exits non-zero when any check fails. Checks marked "(model)" judge what the
 * writer wrote and only mean something with a real model.
 *
 * Adding checks. An area is one module exporting `(w: World) => Promise<CheckResult[]>`,
 * registered in AREAS below:
 *   - World (world.ts) is the demo database read once: each corpus file with its version and
 *     document, the segments with their pages, every page with its history and citations,
 *     and the demo run's record (demo-run.json: phases, snapshots, the scripted control steps).
 *     An area may also query the database itself (`sql` from db.ts) for what World lacks.
 *   - CheckResult (types.ts) is one row of the report: area, id ("area.name"), title, status
 *     (pass | fail | not_implemented | skipped), a one-line summary, evidence (label, detail,
 *     ok), optional lines for people to judge with their source, and whether the check means
 *     anything under the stub model ('deterministic') or only with a real one ('model').
 *   - The ground truth is examples/demo/expect.json, typed and checked in expect.ts.
 * A check of a feature the server does not have yet reports not_implemented with its
 * definition as evidence, so the report shows what will be measured.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from '../../config.ts';
import { sql } from '../../db.ts';
import { checkUnderstanding } from '../understanding.ts';
import { checkAttribution } from './attribution.ts';
import { JUDGE_PURPOSE } from './claims.ts';
import { checkCollaboration } from './collaboration.ts';
import { checkContinuous } from './continuous.ts';
import { checkControl } from './control.ts';
import { checkCost } from './cost.ts';
import { checkDiscovery } from './discovery.ts';
import { checkDiversity } from './diversity.ts';
import { loadExpectations } from './expect.ts';
import { checkExtraction } from './extraction.ts';
import { checkPlanning } from './planning.ts';
import { checkRelations } from './relations.ts';
import { html, markdown, type RunInfo, table } from './report.ts';
import { checkSearch } from './search.ts';
import { checkStability } from './stability.ts';
import { checkTime } from './time.ts';
import type { CheckResult } from './types.ts';
import { checkUpdate } from './update.ts';
import { checkUx } from './ux.ts';
import { loadWorld, type World } from './world.ts';
import { checkWriting } from './writing.ts';

export const AREAS: Record<string, (w: World) => Promise<CheckResult[]>> = {
  extraction: checkExtraction,
  planning: checkPlanning,
  relations: checkRelations,
  search: checkSearch,
  writing: checkWriting,
  update: checkUpdate,
  time: checkTime,
  continuous: checkContinuous,
  control: checkControl,
  discovery: checkDiscovery,
  diversity: checkDiversity,
  collaboration: checkCollaboration,
  stability: checkStability,
  ux: checkUx,
  cost: checkCost,
  // Claims and their evidence over every page (compile/claims.ts): contact details, figures, computed values, attribution, citations.
  attribution: () => checkAttribution(),
  // Its own fixtures (test/fixtures/understanding), not the demo corpus: skipped unless they were read in (`cli eval understanding`).
  understanding: () => checkUnderstanding(),
};

export interface SuiteOptions {
  expect?: string;
  run?: string;
  areas?: string[];
}

export async function runSuite(o: SuiteOptions = {}): Promise<{ results: CheckResult[]; info: RunInfo; world: World }> {
  const { expect, filesDir } = await loadExpectations(o.expect);
  const world = await loadWorld(expect, filesDir, o.run);
  const results: CheckResult[] = [];
  for (const [name, check] of Object.entries(AREAS)) {
    if (o.areas && !o.areas.includes(name)) continue;
    results.push(...(await check(world)));
  }
  return { results, info: await runInfo(world), world };
}

async function runInfo(w: World): Promise<RunInfo> {
  // The demo's own spend: not the evaluation's judge, which is reported apart.
  const [all] = await sql<{ calls: number; tokens: number; usd: number; unreported: number }[]>`
    select count(*)::int as calls, coalesce(sum(prompt_tokens + completion_tokens), 0)::int as tokens, coalesce(sum(cost_usd), 0)::float as usd,
           count(*) filter (where cost_usd is null)::int as unreported
    from llm_calls where purpose <> ${JUDGE_PURPOSE}`;
  const [judge] = await sql<{ calls: number; usd: number }[]>`
    select count(*)::int as calls, coalesce(sum(cost_usd), 0)::float as usd from llm_calls where purpose = ${JUDGE_PURPOSE}`;
  const byPhase: RunInfo['cost']['byPhase'] = [];
  for (const p of w.run?.phases ?? []) {
    const [r] = await sql<{ calls: number; tokens: number; usd: number }[]>`
      select count(*)::int as calls, coalesce(sum(prompt_tokens + completion_tokens), 0)::int as tokens, coalesce(sum(cost_usd), 0)::float as usd
      from llm_calls where purpose <> ${JUDGE_PURPOSE} and created_at >= ${p.started_at} and created_at <= ${p.finished_at ?? new Date().toISOString()}`;
    byPhase.push({ name: p.name, ...r!, capped: p.capped });
  }
  return {
    at: new Date().toISOString(),
    database: new URL(config.databaseUrl).pathname.slice(1),
    model: w.run?.models.llm ?? config.llm.model,
    vision: w.vision,
    cost: { ...all!, byPhase, judge: judge! },
    capped: w.run?.capped ? `${w.run.capped.reason} (phase ${w.run.capped.phase})` : undefined,
    complete: w.run?.complete,
  };
}

const option = (args: string[], name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

export async function suiteCommand(args: string[]): Promise<number> {
  const out = option(args, '--out') ?? join(config.dataDir, 'eval');
  const { results, info } = await runSuite({
    expect: option(args, '--expect'),
    run: option(args, '--run'),
    areas: option(args, '--areas')?.split(','),
  });
  console.log(table(results));
  await mkdir(out, { recursive: true });
  await writeFile(join(out, 'report.md'), markdown(results, info));
  await writeFile(join(out, 'report.html'), html(results, info));
  await writeFile(join(out, 'report.json'), JSON.stringify({ info, results }, null, 2));
  console.log(
    `\nmodel cost of the demo run: US$${info.cost.usd.toFixed(4)} (${info.cost.calls} calls, ${info.cost.tokens} tokens${info.cost.unreported ? `; ${info.cost.unreported} calls with no cost reported` : ''})`,
  );
  if (info.cost.judge?.calls)
    console.log(
      `model cost of this evaluation's judge: US$${info.cost.judge.usd.toFixed(4)} (${info.cost.judge.calls} calls)`,
    );
  console.log(`report: ${join(out, 'report.html')}`);
  return results.some((r) => r.status === 'fail') ? 1 : 0;
}
