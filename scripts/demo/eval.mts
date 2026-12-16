/**
 * `pnpm demo:eval`: the evaluation suite (`cli eval suite`) against the demo database.
 * Writes report.md, report.html and report.json under the demo's data directory and exits
 * non-zero when a check fails. Arguments are passed on (--areas extraction,search …).
 */
import { demoEnv, run, SERVER, tsx } from './lib/env.mts';
import { databaseExists } from './lib/reset.mts';

if (!(await databaseExists())) {
  console.error('no demo database: run pnpm demo first');
  process.exit(2);
}
const [cmd, args] = tsx('src/cli.ts', ['eval', 'suite', ...process.argv.slice(2)]);
process.exit(await run(cmd, args, { cwd: SERVER, env: demoEnv() }));
