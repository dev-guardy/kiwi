/**
 * `pnpm demo:sample`: loads the prepared demo wiki (examples/demo/sample) into this
 * installation, as configured in .env, so it can be read and searched before any model is
 * set up. Only into an empty installation (`cli sample load` refuses one that holds
 * documents); pass --yes to replace the empty tables of an installation that has started.
 */
import { join } from 'node:path';
import { ROOT, run, SERVER, tsx } from './lib/env.mts';

const [cmd, args] = tsx('src/cli.ts', ['sample', 'load', join(ROOT, 'examples/demo/sample'), ...process.argv.slice(2)]);
process.exit(await run(cmd, args, { cwd: SERVER }));
