/**
 * `cli eval understanding`: the understanding checks (eval/understanding.ts) with the real model,
 * in a database and search index of their own, never the development wiki's.
 *
 *   eval understanding [--keep] [--out file]
 *
 * The command makes a database kiwi_eval_<random> on the same server, runs itself again inside
 * it (the configuration is read when the server's modules load, so the database cannot be switched
 * in the same process), and drops the database and its indices when done; --keep leaves them for
 * a look. Inside, the fixtures are read in and worked through to the end, then checked.
 *
 * The model's context is set small for the run (EVAL_CONTEXT_TOKENS, 6,000 tokens), so that the
 * fixtures, a few pages long, are read in several windows as a document of a hundred pages would
 * be, at the cost of a few cents.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { config } from '../config.ts';
import { migrate, sql } from '../db.ts';
import { registerUpload } from '../ingest/upload.ts';
import { dropIndices } from '../search/schema.ts';
import { seed } from '../seed.ts';
import { buildWorker } from '../tasks/handlers.ts';
import { table } from './suite/report.ts';
import type { CheckResult } from './suite/types.ts';
import { checkUnderstanding, UNDERSTANDING_DIR } from './understanding.ts';

const PREFIX = 'kiwi_eval_';
const CONTEXT_TOKENS = process.env.EVAL_CONTEXT_TOKENS || '6000';

const option = (args: string[], name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

/** Read the fixtures into the wiki of the current database. */
export async function readFixtures(collectionId: string, dir = UNDERSTANDING_DIR): Promise<string[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.md')).sort();
  for (const f of files)
    await registerUpload({ collectionId, filename: f, data: new Uint8Array(await readFile(join(dir, f))) });
  return files;
}

async function spent(): Promise<{ calls: number; tokens: number; usd: number }> {
  const [r] = await sql<{ calls: number; tokens: number; usd: number }[]>`
    select count(*)::int as calls, coalesce(sum(prompt_tokens + completion_tokens), 0)::int as tokens, coalesce(sum(cost_usd), 0)::float as usd from llm_calls`;
  return r!;
}

/** The run inside the database of its own. */
async function inside(args: string[]): Promise<number> {
  const name = new URL(config.databaseUrl).pathname.slice(1);
  if (!name.startsWith(PREFIX) || !config.indexPrefix.startsWith(PREFIX))
    throw new Error(`refusing to read the fixtures into "${name}" / index prefix "${config.indexPrefix}"`);
  if (!config.llm.model) throw new Error('no writer model: set LLM_BASE_URL and LLM_MODEL');
  await migrate();
  const { collectionId } = await seed();
  const files = await readFixtures(collectionId);
  console.log(`read in: ${files.join(', ')}; working through the queue`);
  await buildWorker().drain();
  const results: CheckResult[] = await checkUnderstanding();
  const cost = await spent();
  console.log(table(results));
  console.log(`\nmodel cost: US$${cost.usd.toFixed(4)} (${cost.calls} calls, ${cost.tokens} tokens)`);
  const out = option(args, '--out');
  if (out)
    await writeFile(
      out,
      JSON.stringify({ at: new Date().toISOString(), model: config.llm.model, cost, results }, null, 2),
    );
  if (!args.includes('--keep'))
    await dropIndices().catch((e) =>
      console.warn(`indices not dropped: ${e instanceof Error ? e.message : String(e)}`),
    );
  return results.some((r) => r.status === 'fail') ? 1 : 0;
}

export async function understandingCommand(args: string[]): Promise<number> {
  if (args.includes('--inside')) return inside(args);
  const name = `${PREFIX}${randomBytes(5).toString('hex')}`;
  const server = new URL(config.databaseUrl);
  server.pathname = '/postgres';
  const admin = postgres(server.toString(), { max: 1, onnotice: () => {} });
  await admin.unsafe(`create database ${name}`);
  const url = new URL(config.databaseUrl);
  url.pathname = `/${name}`;
  const dataDir = await mkdtemp(join(tmpdir(), 'kiwi-eval-'));
  const keep = args.includes('--keep');
  try {
    // The same program, with the same loader flags (tsx), in the new database.
    const code = await new Promise<number>((done, fail) => {
      const child = spawn(
        process.execPath,
        [...process.execArgv, process.argv[1]!, 'eval', 'understanding', '--inside', ...args],
        {
          stdio: 'inherit',
          env: {
            ...process.env,
            DATABASE_URL: url.toString(),
            INDEX_PREFIX: name,
            DATA_DIR: dataDir,
            PATROL_MINUTES: '0',
            LLM_CONTEXT_TOKENS: CONTEXT_TOKENS,
          },
        },
      );
      child.on('error', fail);
      child.on('exit', (c) => done(c ?? 1));
    });
    if (keep) console.log(`kept: database ${name}, index prefix ${name}, data ${dataDir}`);
    return code;
  } finally {
    if (!keep) {
      await admin.unsafe(`drop database if exists ${name} with (force)`).catch(() => {});
      await rm(dataDir, { recursive: true, force: true });
    }
    await admin.end({ timeout: 1 });
  }
}
