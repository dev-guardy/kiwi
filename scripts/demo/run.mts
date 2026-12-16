/**
 * `pnpm demo`: the whole demo in one command.
 *
 *   1. starts the development infrastructure (PostgreSQL, OpenSearch) if it is not running;
 *   2. makes the demo's own database (kiwi_demo), index prefix and data directory;
 *   3. runs the demo pipeline (`cli demo run`): the corpus in examples/demo/files is read,
 *      written up, amended, patrolled twice, edited, and has its readers changed and a source
 *      deleted, within the cost cap (DEMO_MAX_USD);
 *   4. serves the result: the API on 127.0.0.1:4200, one worker, and the web app on
 *      127.0.0.1:3200.
 *
 * Options: --fresh starts over; --no-serve stops after the pipeline; --no-worker serves
 * without the worker (nothing added through the web app is then read or written up); --eval
 * runs the evaluation suite after the pipeline. A finished demo (or one stopped at its cost
 * cap) is not run again: the next `pnpm demo` serves it.
 */
import { existsSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { DEMO, demoEnv, reachable, run, SERVER, start, tsx, WEB } from './lib/env.mts';
import { createDatabase, databaseExists, removeDemo } from './lib/reset.mts';

const args = process.argv.slice(2);
const fresh = args.includes('--fresh');
const serve = !args.includes('--no-serve');
const evaluate = args.includes('--eval');
const worker = !args.includes('--no-worker');

/** Something listens on this port of this machine. */
const listening = (port: number) =>
  new Promise<boolean>((resolve) => {
    const s = connect({ host: '127.0.0.1', port }, () => {
      s.end();
      resolve(true);
    });
    s.on('error', () => resolve(false));
    s.setTimeout(2000, () => {
      s.destroy();
      resolve(false);
    });
  });

/**
 * PostgreSQL and OpenSearch, started only when nothing answers on their ports. A container that
 * is running is never recreated (--no-recreate): other work may be using it.
 */
async function infrastructure(): Promise<void> {
  const pgPort = Number(new URL(DEMO.pg).port || 5432);
  if ((await listening(pgPort)) && (await reachable(DEMO.opensearch))) return;
  console.log('starting PostgreSQL and OpenSearch (docker compose -f compose.dev.yaml up -d --wait --no-recreate)');
  const code = await run('docker', ['compose', '-f', 'compose.dev.yaml', 'up', '-d', '--wait', '--no-recreate']);
  if (code !== 0) throw new Error('could not start the development infrastructure; is Docker running?');
}

function recorded(): { complete: boolean; capped?: unknown } | undefined {
  const file = join(DEMO.dataDir, 'demo-run.json');
  if (!existsSync(file)) return undefined;
  return JSON.parse(readFileSync(file, 'utf8')) as { complete: boolean; capped?: unknown };
}
/** Finished, or stopped at the cost cap on purpose: either way not to be paid for again. */
const done = (r: ReturnType<typeof recorded>) => !!r && (r.complete || !!r.capped);

await infrastructure();
const before = (await databaseExists()) ? recorded() : undefined;
if (fresh || (before && !done(before)) || (!before && (await databaseExists()))) {
  if (!fresh) console.log('an unfinished demo was found: starting over');
  await removeDemo();
}
if (!(await databaseExists())) await createDatabase();

if (!done(recorded())) {
  const [cmd, cmdArgs] = tsx('src/cli.ts', ['demo', 'run']);
  const code = await run(cmd, cmdArgs, { cwd: SERVER, env: demoEnv() });
  if (code !== 0) process.exit(code);
} else {
  console.log(`the demo has run already (pnpm demo --fresh runs it again); summary:`);
  const [cmd, cmdArgs] = tsx('src/cli.ts', ['demo', 'summary']);
  await run(cmd, cmdArgs, { cwd: SERVER, env: demoEnv() });
}

if (evaluate) {
  const [cmd, cmdArgs] = tsx('src/cli.ts', ['eval', 'suite']);
  await run(cmd, cmdArgs, { cwd: SERVER, env: demoEnv() });
}

if (serve) {
  const [cmd, cmdArgs] = tsx('src/main-api.ts');
  const api = start('api', cmd, cmdArgs, { cwd: SERVER, env: demoEnv() });
  // What a visitor adds (a new source, a page ordered written again) is done by this worker.
  const [wcmd, wargs] = tsx('src/main-worker.ts');
  const agents = worker
    ? start('worker', wcmd, wargs, { cwd: SERVER, env: { ...demoEnv(), LOG_LEVEL: process.env.LOG_LEVEL || 'warn' } })
    : undefined;
  const web = start(
    'web',
    join(WEB, 'node_modules/.bin/vite'),
    ['--port', String(DEMO.webPort), '--strictPort', '--host', '127.0.0.1'],
    {
      cwd: WEB,
      env: { ...process.env, KIWI_API: `http://127.0.0.1:${DEMO.apiPort}` },
    },
  );
  const stop = () => {
    api.kill('SIGTERM');
    agents?.kill('SIGTERM');
    web.kill('SIGTERM');
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  for (let i = 0; i < 60 && !(await reachable(`http://127.0.0.1:${DEMO.apiPort}/api/health`)); i++)
    await new Promise((r) => setTimeout(r, 500));
  console.log(`
The demo wiki: http://127.0.0.1:${DEMO.webPort}/
  read as a guest, or sign in as  admin / kiwi-admin  (administrator; KIWI_ADMIN_PASSWORD if .env sets one)
                               or  demo-member / kiwi-demo  (sees the members-only minutes)
  the evaluation report:  pnpm demo:eval  (writes ${join(DEMO.dataDir, 'eval/report.html')})
  remove everything:      pnpm demo:down
${
  worker
    ? `A worker is running: sources you add are read and written up with the model in .env, and are paid for
(the demo's cost cap applied to the scripted run only; Admin → AI → Pause stops the agents).`
    : 'No worker (--no-worker): sources you add wait unread.'
}
Ctrl-C stops the servers; the demo stays for the next pnpm demo.`);
  await Promise.all([api, web, ...(agents ? [agents] : [])].map((p) => new Promise((r) => p.on('exit', r))));
}
