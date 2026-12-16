/**
 * Finished tasks do not stay for ever.
 *
 * A task that is done is kept only for what still asks about it: the patrol, which counts
 * recent attempts at a page before trying again; the estimate of what waiting work will cost,
 * from the most recent tasks; and an administrator looking at what just happened. After that
 * it is a row every count and every lookup has to step over. On a wiki of ten thousand
 * documents the patrol alone leaves fifty thousand rounds a year behind.
 *
 * What is kept:
 *   - failed tasks, until someone retries or dismisses them (the queue drops them itself once
 *     the same work succeeds);
 *   - the plan of each document: that it is done is how the pipeline page knows a document
 *     has been planned, and there is about one per edition;
 *   - everything else for `KEEP_DAYS`, patrol rounds for `KEEP_PATROL_DAYS`.
 *
 * What a deleted task leaves behind is a count per kind (task_totals), so the number of tasks
 * ever finished stays true. What the tasks cost stays in llm_calls, which is not touched.
 */
import { sql, type Tx } from '../db.ts';
import { errorMessage, log } from '../util/log.ts';
import { readState, writeState } from './state.ts';

/** The patrol counts second attempts at a page over thirty days (compile/patrol.ts); a few days more than that. */
export const KEEP_DAYS = 35;
/** A patrol round says what it queued; a week of them is enough to see what it has been doing. */
export const KEEP_PATROL_DAYS = 7;
/** The patrol's own key (compile/patrol.ts, PATROL_KEY). Written out here: the queue does not depend on what it carries. */
const PATROL_KIND = 'patrol';
/** Rows deleted per statement: short transactions, however much has piled up. */
const BATCH = 10_000;
/** How often a long-running worker clears finished tasks. */
export const TRIM_EVERY_MS = 3600_000;

const TRIM_STATE = 'tasks.trimmed';
interface Trimmed {
  /** Everything finished before this is gone, bar what is kept for ever; and the same for patrol rounds. */
  upTo?: string;
  patrolUpTo?: string;
}

/**
 * Delete one batch and add it to the totals, in one transaction. One process at a time: null
 * when another holds the lock. Returns how many went and the newest of them.
 */
async function trimBatch(where: (tx: Tx) => ReturnType<Tx>): Promise<{ n: number; newest: Date | null } | null> {
  return sql.begin(async (tx) => {
    const [lock] = await tx<
      { ok: boolean }[]
    >`select pg_try_advisory_xact_lock(hashtextextended('kiwi:trim-tasks', 0)) as ok`;
    if (!lock?.ok) return null;
    const [row] = await tx<{ n: number; newest: Date | null }[]>`
      with old as (
        select k.id from tasks k where k.status = 'done' and ${where(tx)} order by k.finished_at limit ${BATCH}
      ), gone as (
        delete from tasks k using old where k.id = old.id returning k.kind, k.finished_at
      ), counted as (
        insert into task_totals (kind, done) select kind, count(*) from gone group by kind
        on conflict (kind) do update set done = task_totals.done + excluded.done
      )
      select count(*)::int as n, max(finished_at) as newest from gone`;
    return { n: row?.n ?? 0, newest: row?.newest ?? null };
  }) as Promise<{ n: number; newest: Date | null } | null>;
}

/**
 * Delete the finished tasks that are past keeping. Any worker may call it; one at a time does
 * the work. Returns how many were deleted.
 */
export async function trimTasks(): Promise<number> {
  let deleted = 0;
  try {
    const state = (await readState<Trimmed>(TRIM_STATE)) ?? {};
    const [clock] = await sql<{ rest: Date; patrol: Date }[]>`
      select now() - make_interval(days => ${KEEP_DAYS}) as rest, now() - make_interval(days => ${KEEP_PATROL_DAYS}) as patrol`;
    // Each kind of keeping walks the finished tasks oldest first from where its last pass
    // stopped: what is kept for ever lies at the old end and would otherwise be read every pass.
    const passes: Array<{ field: keyof Trimmed; until: Date; which: (tx: Tx) => ReturnType<Tx> }> = [
      { field: 'patrolUpTo', until: clock!.patrol, which: (tx) => tx`k.kind = ${PATROL_KIND}` },
      { field: 'upTo', until: clock!.rest, which: (tx) => tx`k.kind not in ('plan', ${PATROL_KIND})` },
    ];
    for (const pass of passes) {
      let from = new Date(state[pass.field] ?? 0);
      for (;;) {
        const batch = await trimBatch(
          (tx) => tx`k.finished_at >= ${from} and k.finished_at < ${pass.until} and ${pass.which(tx)}`,
        );
        if (!batch) return deleted;
        deleted += batch.n;
        if (batch.n < BATCH) break;
        // Not past `newest`: tasks finished in the same instant may be in the next batch.
        if (batch.newest) from = batch.newest;
      }
      state[pass.field] = pass.until.toISOString();
      await writeState(TRIM_STATE, state);
    }
    if (deleted)
      log.info('finished tasks cleared', { deleted, keep_days: KEEP_DAYS, keep_patrol_days: KEEP_PATROL_DAYS });
  } catch (e) {
    log.warn('clearing finished tasks failed', { error: errorMessage(e) });
  }
  return deleted;
}

/**
 * How many tasks of each kind are in each state, counting as done those that were finished and
 * have since been deleted.
 */
export async function taskCounts(): Promise<Array<{ kind: string; status: string; n: number }>> {
  const rows = await sql<{ kind: string; status: string; n: number }[]>`
    select kind, status, sum(n)::int as n from (
      select kind, status, count(*) as n from tasks group by kind, status
      union all
      select kind, 'done', done from task_totals
    ) c group by kind, status order by kind, status`;
  return rows;
}
