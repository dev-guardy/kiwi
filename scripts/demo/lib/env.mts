/**
 * Where the demo lives: its own database, search index, data directory and ports, next to
 * (never inside) the development ones. Everything else (the model endpoints and keys) comes
 * from the repository's .env, which the server processes read themselves: values set here
 * take precedence over the file, so the demo can never write into the development database.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
export const SERVER = join(ROOT, 'server');
export const WEB = join(ROOT, 'web');

const PG = process.env.DEMO_PG ?? 'postgres://kiwi:kiwi@127.0.0.1:54329';
export const DEMO = {
  database: process.env.DEMO_DATABASE ?? 'kiwi_demo',
  indexPrefix: process.env.DEMO_INDEX_PREFIX ?? 'kiwi_demo',
  dataDir: process.env.DEMO_DATA_DIR ?? join(ROOT, 'data/demo'),
  apiPort: Number(process.env.DEMO_API_PORT ?? 4200),
  webPort: Number(process.env.DEMO_WEB_PORT ?? 3200),
  opensearch: process.env.OPENSEARCH_URL ?? 'http://127.0.0.1:9209',
  pg: PG,
};

/** The development names; nothing here may ever point at them. */
export function assertNotDevelopment(database = DEMO.database, prefix = DEMO.indexPrefix): void {
  if (database === 'kiwi' || prefix === 'kiwi')
    throw new Error(`refusing to use the development database or index ("${database}", "${prefix}")`);
}

/** The environment of every server process the demo starts. */
export function demoEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  assertNotDevelopment();
  return {
    ...process.env,
    DATABASE_URL: `${DEMO.pg}/${DEMO.database}`,
    INDEX_PREFIX: DEMO.indexPrefix,
    DATA_DIR: DEMO.dataDir,
    OPENSEARCH_URL: DEMO.opensearch,
    PORT: String(DEMO.apiPort),
    // The demo reads only its corpus: no watched folder, and patrol rounds only when the demo runs one.
    WATCH_DIR: '',
    PATROL_MINUTES: '0',
    // One patrol round looks at every page for disagreements, so the second round has none left to look at.
    PATROL_CONFLICTS_PER_ROUND: '100',
    GUEST_ACCESS: 'on',
    WEB_SHELL_URL: `http://127.0.0.1:${DEMO.webPort}/index.html`,
    PUBLIC_URL: `http://127.0.0.1:${DEMO.webPort}`,
    ...extra,
  };
}

/** The server's postgres client, for the few statements the scripts run themselves. */
export function postgres(database = 'postgres') {
  type Pg = (
    url: string,
    opts?: Record<string, unknown>,
  ) => {
    unsafe(q: string): Promise<Array<Record<string, unknown>>>;
    end(): Promise<void>;
  };
  // An ES module loaded through require: the function is its default export (postgres 4), or the module itself (3).
  const mod = createRequire(join(SERVER, 'package.json'))('postgres') as Pg | { default: Pg };
  const pg = typeof mod === 'function' ? mod : mod.default;
  return pg(`${DEMO.pg}/${database}`, { onnotice: () => {} });
}

export async function reachable(url: string): Promise<boolean> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(2000) });
    return r.ok;
  } catch {
    return false;
  }
}

/** Run a command to the end with the terminal attached; reject on a non-zero exit. */
export function run(
  cmd: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: opts.cwd ?? ROOT, env: opts.env ?? process.env, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code) => resolve(code ?? 1));
  });
}

/** Start a long-running process (the API, the web server) with its output prefixed. */
export function start(
  name: string,
  cmd: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): ChildProcess {
  const child = spawn(cmd, args, {
    cwd: opts.cwd ?? ROOT,
    env: opts.env ?? process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const prefix = (chunk: Buffer) => process.stdout.write(chunk.toString().replace(/^(?=.)/gm, `[${name}] `));
  child.stdout?.on('data', prefix);
  child.stderr?.on('data', prefix);
  return child;
}

/** The server's own tsx, with the repository's .env for what the demo does not set. */
export const tsx = (script: string, args: string[] = []): [string, string[]] => [
  join(SERVER, 'node_modules/.bin/tsx'),
  ['--env-file-if-exists=../.env', script, ...args],
];
