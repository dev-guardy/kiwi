/**
 * Stability: the same files imported twice change nothing; two people editing one page do
 * not overwrite each other; work that fails is retried and then reported, not lost.
 * The first two were done by the demo run (demo-run.json); the third reads the task queue.
 */
import { sql } from '../../db.ts';
import { type CheckResult, result } from './types.ts';
import type { World } from './world.ts';

export async function checkStability(w: World): Promise<CheckResult[]> {
  const again = w.run?.control.again;
  const stale = w.run?.control.stale_edit;
  const failed = await sql<{ kind: string; n: number; error: string | null }[]>`
    select kind, count(*)::int as n, max(last_error) as error from tasks where status = 'failed' group by kind`;
  return [
    again
      ? result({
          area: 'stability',
          id: 'stability.duplicate_run',
          title: 'Importing the same files again changes nothing',
          status: again.error ? 'fail' : again.duplicates === again.files && again.new_tasks === 0 ? 'pass' : 'fail',
          summary: again.error
            ? `the second import failed: ${again.error}`
            : `${again.duplicates}/${again.files} recognised as already there; ${again.new_tasks} task(s) queued by it`,
          meaning: 'deterministic',
        })
      : result({
          area: 'stability',
          id: 'stability.duplicate_run',
          title: 'Importing the same files again changes nothing',
          status: 'skipped',
          summary: 'the demo run did not import the files a second time',
          meaning: 'deterministic',
        }),
    stale
      ? result({
          area: 'stability',
          id: 'stability.concurrent_edit',
          title: 'An edit over a revision the editor did not see is refused',
          status: stale.status === 409 ? 'pass' : 'fail',
          summary: `a save from the revision before the last two answered HTTP ${stale.status} (409 expected: a conflict shown to the editor)`,
          meaning: 'deterministic',
        })
      : result({
          area: 'stability',
          id: 'stability.concurrent_edit',
          title: 'An edit over a revision the editor did not see is refused',
          status: 'skipped',
          summary: 'the demo run did not try a stale edit',
          meaning: 'deterministic',
        }),
    result({
      area: 'stability',
      id: 'stability.failure_recovery',
      title: 'Work interrupted or failed is retried, then reported',
      status: 'not_implemented',
      summary: `not exercised by the demo; ${failed.reduce((n, f) => n + f.n, 0)} task(s) failed for good in this run`,
      evidence: [
        {
          label: 'definition',
          detail:
            'stop a worker in the middle of a write: its lease runs out, another worker takes the task, the page is written once and never half; a task failing for good is shown to administrators with its error',
        },
        ...failed.map((f) => ({ label: `${f.kind}: ${f.n} failed`, detail: (f.error ?? '').slice(0, 160) })),
      ],
      meaning: 'deterministic',
    }),
  ];
}
