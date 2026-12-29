/**
 * Tables put where a query can be run over them (reckoner.ts): a process of its own for each question, stopped when it
 * is done or its time is up, whatever it is doing.
 */
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withoutSecrets } from '../util/env.ts';
import type { Reckoned, ReckonerJob, ReckonerReply } from './reckoner.ts';
import type { WholeTable } from './whole.ts';

const ENTRY = fileURLToPath(new URL('./reckoner.ts', import.meta.url));
const OWN_FLAGS = /^--(?:experimental-transform-types|disable-warning=ExperimentalWarning|max-.*|inspect.*|debug.*)$/;
/** A query over tens of thousands of rows takes a fraction of a second; one that takes longer than this is a wrong one. */
const RUN_MS = 3000;

export interface Reckoner {
  /** `most`: rows to be given of what comes out, where they are not for a reader's eyes. */
  run(sql: string, most?: number): Promise<Reckoned>;
  close(): void;
}

export function openReckoner(tables: Array<{ name: string; table: WholeTable }>): Reckoner {
  const child = fork(ENTRY, [], {
    execArgv: [
      ...process.execArgv.filter((a) => !OWN_FLAGS.test(a)),
      '--experimental-transform-types',
      '--disable-warning=ExperimentalWarning',
      '--max-old-space-size=512',
    ],
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    env: withoutSecrets(),
  });
  const waiting = new Map<number, { done: (r: Reckoned) => void; failed: (e: Error) => void }>();
  let seq = 0;
  let gone: Error | undefined;
  const end = (why: Error) => {
    gone ??= why;
    for (const w of waiting.values()) w.failed(gone);
    waiting.clear();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  };
  const send = (job: ReckonerJob) =>
    child.send(job, (e) => {
      if (e) end(e);
    });
  child.on('message', (r: ReckonerReply) => {
    const w = waiting.get(r.id);
    waiting.delete(r.id);
    if ('error' in r) w?.failed(new Error(r.error));
    else w?.done(r.result);
  });
  child.once('error', end);
  child.once('exit', (code, signal) => end(new Error(`the process ended (${signal ?? `exit ${code}`})`)));
  send({
    op: 'load',
    tables: tables.map(({ name, table }) => ({
      name,
      columns: table.columns.map(({ name, type }) => ({ name, type })),
      rows: table.rows,
    })),
  });
  return {
    run: (sql, most) =>
      new Promise((done, failed) => {
        if (gone) return failed(gone);
        const id = ++seq;
        const timer = setTimeout(() => end(new Error(`it took longer than ${RUN_MS / 1000} seconds`)), RUN_MS);
        const settle =
          <T>(then: (x: T) => void) =>
          (x: T) => {
            clearTimeout(timer);
            then(x);
          };
        waiting.set(id, { done: settle(done), failed: settle(failed) });
        send({ op: 'run', id, sql, most });
      }),
    close: () => end(new Error('closed')),
  };
}
