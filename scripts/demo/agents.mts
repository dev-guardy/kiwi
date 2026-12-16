/**
 * `pnpm demo:agents`: one agent against several, on the same corpus under the same cap.
 *
 * The demo pipeline runs twice, each time in a database, index and data directory of its own
 * (kiwi_demo_one, kiwi_demo_several; never the development ones, never pnpm demo's):
 *
 *   one      the default agent alone, as an install starts
 *   several  the default agent and two reviewers from the examples (server/src/demo/agents.ts),
 *            so important changes are reviewed from another perspective before they publish
 *
 * The evaluation suite runs over each, and the two are compared: cost and tokens from the calls
 * each run recorded (llm_calls; a call with no reported cost makes the sum "at least"), what the
 * reviews did, the pages written, and every check whose result differs. Written to
 * DEMO_AGENTS_OUT (default data/demo-agents): compare.md, compare.json, and each run's report.
 * The two databases and their indices are removed at the end unless --keep.
 *
 * DEMO_MAX_USD caps each run (default 0.5): the most both can spend is twice that, plus the
 * suite's judge.
 */
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT } from './lib/env.mts';

const OUT = process.env.DEMO_AGENTS_OUT ?? join(ROOT, 'data/demo-agents');
const VARIANTS = ['one', 'several'] as const;
type Variant = (typeof VARIANTS)[number];
const args = process.argv.slice(2);
const at = args.indexOf('--variant');
const variant = at >= 0 ? (args[at + 1] as Variant) : undefined;

/** Each run gets its own names before lib/env.mts reads them, so this script runs itself once per variant. */
const own = (v: Variant): NodeJS.ProcessEnv => ({
  ...process.env,
  DEMO_DATABASE: `kiwi_demo_${v}`,
  DEMO_INDEX_PREFIX: `kiwi_demo_${v}`,
  DEMO_DATA_DIR: join(OUT, v, 'data'),
});

interface Numbers {
  variant: Variant;
  agents: string[];
  complete: boolean;
  capped: string | null;
  calls: number;
  tokens: number;
  usd: number;
  unpriced: number;
  review: { calls: number; tokens: number; usd: number; unpriced: number; rounds: Record<string, number> };
  pages: number;
  waiting: number;
  checks: Record<string, { status: string; summary: string }>;
}

async function runOne(v: Variant): Promise<void> {
  const { SERVER, demoEnv, postgres, run, tsx } = await import('./lib/env.mts');
  const { createDatabase, removeDemo } = await import('./lib/reset.mts');
  const step = async (script: string, extra: string[] = []) => {
    const [cmd, a] = tsx(script, extra);
    const code = await run(cmd, a, { cwd: SERVER, env: demoEnv() });
    if (code !== 0) throw new Error(`${script} ${extra.join(' ')} exited with ${code}`);
  };
  console.log(`\n══ ${v}: ${v === 'one' ? 'the default agent alone' : 'the default agent and two reviewers'}`);
  await removeDemo();
  await createDatabase();
  if (v === 'several') await step('src/demo/agents.ts');
  await step('src/cli.ts', ['demo', 'run']);
  const reportDir = join(OUT, v, 'eval');
  // The suite exits non-zero when a check fails; its report is what is compared, so that is not an error here.
  const [cmd, a] = tsx('src/cli.ts', ['eval', 'suite', '--out', reportDir]);
  await run(cmd, a, { cwd: SERVER, env: demoEnv() });

  const db = postgres(`kiwi_demo_${v}`);
  try {
    const one = async <T,>(q: string) => ((await db.unsafe(q)) as T[])[0]!;
    const spend = (where: string) =>
      one<{ calls: number; tokens: number; usd: number; unpriced: number }>(`
        select count(*)::int as calls, coalesce(sum(prompt_tokens + completion_tokens), 0)::int as tokens,
               coalesce(sum(cost_usd), 0)::float as usd, count(*) filter (where cost_usd is null)::int as unpriced
        from llm_calls where ${where}`);
    const rounds = (await db.unsafe(
      `select outcome, count(*)::int as n from proposal_reviews where outcome <> 'unreviewed' group by 1`,
    )) as Array<{ outcome: string; n: number }>;
    const report = JSON.parse(await readFile(join(reportDir, 'report.json'), 'utf8')) as {
      results: Array<{ id: string; status: string; summary: string }>;
    };
    const demoRun = JSON.parse(await readFile(join(OUT, v, 'data/demo-run.json'), 'utf8')) as {
      complete: boolean;
      capped?: { reason: string };
    };
    const numbers: Numbers = {
      variant: v,
      agents: (
        (await db.unsafe(`select name from editor_profiles order by created_at`)) as Array<{ name: string }>
      ).map((r) => r.name),
      complete: demoRun.complete,
      capped: demoRun.capped?.reason ?? null,
      ...(await spend(`purpose <> 'eval.judge'`)),
      review: {
        ...(await spend(`purpose = 'review.check'`)),
        rounds: Object.fromEntries(rounds.map((r) => [r.outcome, r.n])),
      },
      pages: (await one<{ n: number }>(`select count(*)::int as n from articles where current_revision_id is not null`))
        .n,
      waiting: (await one<{ n: number }>(`select count(*)::int as n from proposals where status = 'pending'`)).n,
      checks: Object.fromEntries(report.results.map((r) => [r.id, { status: r.status, summary: r.summary }])),
    };
    await writeFile(join(OUT, v, 'numbers.json'), JSON.stringify(numbers, null, 2));
  } finally {
    await db.end();
  }
  if (!args.includes('--keep')) await removeDemo();
}

const usd = (s: { usd: number; calls: number; unpriced: number }) =>
  s.calls > 0 && s.unpriced === s.calls ? 'unknown' : `${s.unpriced ? 'at least ' : ''}US$${s.usd.toFixed(4)}`;

function compare(one: Numbers, several: Numbers): string {
  /** How many checks of the suite ended in each status. */
  const tally = (n: Numbers) => {
    const counts: Record<string, number> = {};
    for (const c of Object.values(n.checks)) counts[c.status] = (counts[c.status] ?? 0) + 1;
    return counts;
  };
  const fmt = (t: Record<string, number>) =>
    Object.entries(t)
      .map(([k, n]) => `${k} ${n}`)
      .join(', ');
  const rounds = (n: Numbers) => fmt(n.review.rounds) || 'none';
  const differ = Object.keys({ ...one.checks, ...several.checks }).filter(
    (id) => one.checks[id]?.status !== several.checks[id]?.status,
  );
  return [
    '# One agent against several',
    '',
    '| | one | several |',
    '|---|---|---|',
    `| agents | ${one.agents.join(', ')} | ${several.agents.join(', ')} |`,
    `| run | ${one.complete ? 'complete' : 'not complete'}${one.capped ? ` (capped: ${one.capped})` : ''} | ${several.complete ? 'complete' : 'not complete'}${several.capped ? ` (capped: ${several.capped})` : ''} |`,
    `| model calls | ${one.calls} | ${several.calls} |`,
    `| tokens | ${one.tokens} | ${several.tokens} |`,
    `| cost | ${usd(one)} | ${usd(several)} |`,
    `| review calls | ${one.review.calls} (${one.review.tokens} tokens, ${usd(one.review)}) | ${several.review.calls} (${several.review.tokens} tokens, ${usd(several.review)}) |`,
    `| review rounds | ${rounds(one)} | ${rounds(several)} |`,
    `| pages | ${one.pages} | ${several.pages} |`,
    `| proposals waiting for a person | ${one.waiting} | ${several.waiting} |`,
    `| suite | ${fmt(tally(one))} | ${fmt(tally(several))} |`,
    '',
    differ.length ? '## Checks whose result differs' : 'Every check has the same result in both runs.',
    '',
    ...differ.flatMap((id) => [
      `- **${id}**`,
      `  - one: ${one.checks[id]?.status ?? 'absent'}: ${one.checks[id]?.summary ?? ''}`,
      `  - several: ${several.checks[id]?.status ?? 'absent'}: ${several.checks[id]?.summary ?? ''}`,
    ]),
    '',
    'A model writes differently from one run to the next: a check that differs once is not yet a difference between one agent and several.',
    '',
  ].join('\n');
}

if (variant) {
  await runOne(variant);
} else {
  await mkdir(OUT, { recursive: true });
  for (const v of VARIANTS) {
    const code = await new Promise<number>((done) => {
      const child = spawn(join(ROOT, 'server/node_modules/.bin/tsx'), [process.argv[1]!, '--variant', v, ...args], {
        env: own(v),
        stdio: 'inherit',
      });
      child.on('exit', (c) => done(c ?? 1));
    });
    if (code !== 0) process.exit(code);
  }
  const [one, several] = await Promise.all(
    VARIANTS.map(async (v) => JSON.parse(await readFile(join(OUT, v, 'numbers.json'), 'utf8')) as Numbers),
  );
  const md = compare(one!, several!);
  await writeFile(join(OUT, 'compare.md'), md);
  await writeFile(join(OUT, 'compare.json'), JSON.stringify({ one, several }, null, 2));
  console.log(`\n${md}\nwritten to ${OUT}`);
}
