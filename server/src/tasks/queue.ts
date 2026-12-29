import { hostname } from 'node:os';
import { asAgent, atSeat, logFailure, rest } from '../agents/activity.ts';
import { TaskLimit, taskEnded, taskStarted } from '../agents/current.ts';
import { type Turn, turnsFor } from '../agents/dispatch.ts';
import { isEditorial, type Window } from '../agents/params.ts';
import { EDITORIAL_KINDS } from '../agents/profiles.ts';
import { fairShare, keepSeats, leaveSeats, SEAT_STALE_SECONDS, takeSeats, workerGone } from '../agents/roster.ts';
import { config } from '../config.ts';
import { sql, type Tx } from '../db.ts';
import { writerSet } from '../llm/client.ts';
import { currentPause, Paused, runnableKinds } from '../pause.ts';
import { sleep } from '../util/concurrency.ts';
import { errorMessage, log } from '../util/log.ts';
import { ANY_CLASS, HOUSEKEEPING_MS, LANES, type Lane, type LaneState, laneCaps, laneOf, laneOrder } from './lanes.ts';
import { BAND, budgetState, openUpTo, promoteAged, pullDemanded, releaseHeld } from './schedule.ts';

/**
 * A small durable job queue on PostgreSQL.
 *
 * - `enqueue` coalesces: at most one *queued* task exists per (kind, key), so a
 *   topic that is dirtied ten times while waiting is rebuilt once.
 * - A task is in a lane by its kind (lanes.ts): what it waits on, and so how many of
 *   its sort may run at once. A free agent takes the next task of a lane with room.
 * - `priority` is the class of work and `turn` the place in line inside it; which
 *   work is in which class, and why, is in schedule.ts.
 * - Workers claim with FOR UPDATE SKIP LOCKED and hold a time-limited lease; a
 *   crashed worker's tasks return to the queue when the lease expires.
 * - Two tasks with the same (kind, key) never run at the same time.
 */

export interface TaskRow {
  id: string;
  kind: string;
  key: string;
  payload: Record<string, unknown>;
  priority: number;
  attempts: number;
  max_attempts: number;
  /** The agent this was given to by an administrator, if it was ordered. */
  agent_id: string | null;
  /** Who ordered it. Null for work the system queued by itself. */
  ordered_by: string | null;
  /**
   * The agent the task is done as (agents/dispatch.ts) and why it took it. Unset for the install's
   * own work, for an order given to a runner, and without runners (tests, the command line).
   */
  as?: { id: string; version: number; chosen: Chosen; stored: boolean } | null;
}

/** Why an agent took a task: a person ordered it, it was next in the queue, or the agent prefers that kind of work. */
export type Chosen = { by: 'order' } | { by: 'queue' } | { by: 'preference'; window: Window['name'] };

export interface EnqueueOptions {
  priority?: number;
  delayMs?: number;
  maxAttempts?: number;
  /** Whom this work takes turns with inside its class: a collection, a document. Without one it is served in order of arrival. */
  scope?: string | null;
  /**
   * Wait this long for more of the same before starting, and start the wait again each time
   * more arrives, up to `settleMaxMs` after the task was first queued.
   */
  settleMs?: number;
  settleMaxMs?: number;
  /** An order: the seat that should do it, and who said so. */
  agentId?: string | null;
  orderedBy?: string | null;
  /** The agent whose work this is (a desk's: agents/desks.ts); other agents leave it to it while it works. */
  forProfile?: string | null;
}

export async function enqueue(
  kind: string,
  key: string,
  payload: Record<string, unknown> = {},
  opts: EnqueueOptions = {},
  tx: Tx | typeof sql = sql,
): Promise<void> {
  const settles = !!opts.settleMs && !opts.orderedBy;
  const runAfter = new Date(Date.now() + (settles ? opts.settleMs! : (opts.delayMs ?? 0)));
  const priority = opts.priority ?? 100;
  const scope = opts.scope ?? null;
  // The turn after this scope's last one, and never before the turn being served now: whoever
  // arrives late joins the round in progress and does not start again from the first.
  await tx`
    insert into tasks (kind, key, payload, priority, run_after, max_attempts, agent_id, ordered_by, ordered_at, scope, for_profile, turn)
    values (${kind}, ${key}, ${tx.json(payload as never)}, ${priority}, ${runAfter}, ${opts.maxAttempts ?? 3}, ${opts.agentId ?? null}, ${opts.orderedBy ?? null},
            ${opts.orderedBy ? sql`now()` : null}, ${scope}, ${opts.forProfile ?? null},
            greatest(coalesce((select max(q.turn) + 1 from tasks q where q.status = 'queued' and q.priority = ${priority} and q.scope = ${scope}), 0),
                     coalesce((select min(q.turn) from tasks q where q.status = 'queued' and q.priority = ${priority}), 0)))
    on conflict (kind, key) where status = 'queued'
    do update set priority = least(tasks.priority, excluded.priority),
                  -- Moved to a sooner class, it takes its place in that class's line.
                  turn = case when excluded.priority < tasks.priority then excluded.turn else tasks.turn end,
                  scope = case when excluded.priority < tasks.priority then coalesce(excluded.scope, tasks.scope) else coalesce(tasks.scope, excluded.scope) end,
                  payload = tasks.payload || excluded.payload,
                  run_after = case when ${settles}
                    then least(greatest(tasks.run_after, excluded.run_after), tasks.created_at + make_interval(secs => ${(opts.settleMaxMs ?? opts.settleMs ?? 0) / 1000}))
                    else least(tasks.run_after, excluded.run_after) end,
                  -- An order for work already waiting makes that work the order.
                  agent_id = coalesce(excluded.agent_id, tasks.agent_id),
                  for_profile = coalesce(excluded.for_profile, tasks.for_profile),
                  ordered_by = coalesce(excluded.ordered_by, tasks.ordered_by),
                  ordered_at = coalesce(excluded.ordered_at, tasks.ordered_at)`;
}

/**
 * Whether a task cannot be put back because the same work is queued already. Any other error says nothing of the task: with
 * the database gone for that moment it stays as it is, and is run again when its lease runs out.
 */
const hasTwin = (e: unknown): boolean => (e as { code?: string }).code === '23505';

export type Handler = (payload: Record<string, unknown>, task: TaskRow) => Promise<unknown>;

/** Thrown by a handler to ask for a later retry without counting it as a failure. */
export class Defer extends Error {
  constructor(
    public readonly delayMs: number,
    reason = 'deferred',
  ) {
    super(reason);
  }
}

export class Worker {
  private readonly id = `${hostname()}:${process.pid}`;
  private running = 0;
  private stopped = false;
  private readonly handlers = new Map<string, Handler>();
  /** Seats this process sits at, and whether a task is running there. Only in seat mode. */
  private readonly seats = new Map<string, boolean>();
  /** Seats switched off while a task was running there: left as soon as it ends. */
  private readonly leaving = new Set<string>();
  private readonly useSeats: boolean;
  /** When this process last gave a task to each agent: the one served longest ago has the next turn. */
  private readonly served = new Map<string, number>();

  /**
   * In seat mode the number of tasks at once is not this process's to decide: it works
   * at the enabled seats it holds, and an administrator changes how many there are
   * while it runs. Without seats (tests, the CLI) `concurrency` is the limit.
   */
  constructor(
    private readonly concurrency = config.worker.concurrency,
    opts: { seats?: boolean } = {},
  ) {
    this.useSeats = opts.seats ?? false;
  }

  on(kind: string, handler: Handler): this {
    this.handlers.set(kind, handler);
    return this;
  }

  /**
   * Stop taking tasks. Without a grace, run() returns once the tasks in hand have finished (tests,
   * the command line). With one, what is still running when it runs out is handed back to the
   * queue (handedBack), for any worker to take at once instead of after its lease: the process
   * must then end without waiting, so that none of those tasks is finished here as well.
   */
  stop(graceMs?: number): void {
    this.stopped = true;
    if (graceMs !== undefined && this.stopBy === undefined) this.stopBy = Date.now() + Math.max(0, graceMs);
  }

  /** When a stop with a grace gives up on the tasks still running. */
  private stopBy: number | undefined;
  /** How many running tasks the last stop handed back to the queue. */
  handedBack = 0;

  /** The kinds of work this process may start now (pause.ts). */
  private async runnable(): Promise<string[]> {
    return runnableKinds([...this.handlers.keys()], { paused: !!(await currentPause()), writer: writerSet() });
  }

  /**
   * Take the next task. `seats` are the free seats of this process.
   *
   * First what an administrator gave to one of these seats. Then the lanes, in the order
   * `laneOrder` puts them: each attempt reads the head of one lane's line through its index,
   * so a claim costs the same with ten tasks waiting or six hundred thousand.
   */
  private async claim(seats: string[] = []): Promise<TaskRow | undefined> {
    // While the agents are paused, work that calls a model waits where it is, orders included (pause.ts).
    const kinds = await this.runnable();
    if (kinds.length === 0) return undefined;
    if (seats.length) {
      const mine = await this.take(sql`q.agent_id = any(${seats})`, kinds, seats);
      if (mine) return mine;
    }
    // Without runners (tests, the command line) nobody takes turns: the queue's own claim.
    if (!this.useSeats) return this.claimIn(kinds, seats);
    // A runner works as one of the agents, the one served longest ago first (agents/dispatch.ts).
    for (const turn of await turnsFor(kinds, this.served)) {
      const task = turn.plain ? await this.claimIn(turn.kinds, seats) : await this.claimAs(turn, seats);
      if (!task) continue;
      if (turn.agent) this.served.set(turn.agent.id, Date.now());
      if (turn.agent && !task.as && isEditorial(task.kind))
        task.as = {
          id: turn.agent.id,
          version: turn.agent.version,
          chosen: { by: task.ordered_by ? 'order' : 'queue' },
          stored: false,
        };
      return task;
    }
    return undefined;
  }

  /** The queue's own claim over `kinds`: the lanes in the order `laneOrder` puts them. */
  private async claimIn(kinds: string[], seats: string[]): Promise<TaskRow | undefined> {
    // The day's budget closes the model-using work from the bottom up; what a person ordered starts regardless.
    const ceiling = openUpTo((await budgetState()).open);
    const caps = laneCaps();
    const lanes = LANES.filter((lane) => kinds.some((kind) => laneOf(kind) === lane));
    const states = await sql<{ lane: Lane; running: number; head: number | null }[]>`
      select l.lane,
             (select count(*)::int from tasks r where r.status = 'running' and r.lane = l.lane) as running,
             (select q.priority from tasks q
              where q.status = 'queued' and q.lane = l.lane and q.run_after <= now() and q.kind = any(${kinds})
                and q.priority <= case when l.lane = 'model' then ${ceiling}::int else ${ANY_CLASS}::int end
              order by q.priority, q.turn, q.id limit 1) as head
      from unnest(${lanes}::text[]) as l(lane)`;
    const order = laneOrder(
      states.map((s): LaneState => ({ ...s, cap: caps[s.lane] })),
      BAND.order,
      BAND.correct,
    );
    for (const attempt of order) {
      const upTo = attempt.lane === 'model' ? Math.min(attempt.upTo, ceiling) : attempt.upTo;
      const task = await this.takeIn(attempt.lane, upTo, caps[attempt.lane], kinds, seats);
      if (task) return task;
    }
    return undefined;
  }

  /** Start the first task that `which` selects, in the order of the line. */
  private async take(
    which: ReturnType<typeof sql>,
    kinds: string[],
    seats: string[],
    tx: Tx | typeof sql = sql,
  ): Promise<TaskRow | undefined> {
    const rows = await tx<TaskRow[]>`
      update tasks t set status = 'running', locked_by = ${this.id}, locked_at = now(),
                         started_at = coalesce(started_at, now()), attempts = attempts + 1
      where t.id = (
        select q.id from tasks q
        where q.status = 'queued' and ${which} and q.run_after <= now() and q.kind = any(${kinds})
          and not exists (select 1 from tasks r where r.status = 'running' and r.kind = q.kind and r.key = q.key)
          -- Given to an agent: for that agent's seat only, unless that agent is not at work.
          and (q.agent_id is null or q.agent_id = any(${seats})
               or not exists (select 1 from agents a where a.id = q.agent_id and a.enabled and a.worker is not null
                                and a.beat > now() - make_interval(secs => ${SEAT_STALE_SECONDS})))
        order by q.priority, q.turn, q.id
        for update skip locked
        limit 1)
      returning t.id::text as id, t.kind, t.key, t.payload, t.priority, t.attempts, t.max_attempts, t.agent_id, t.ordered_by`;
    return rows[0];
  }

  /**
   * Start the next task of one lane, if the lane has room. One process at a time per lane
   * (the lock is held for this one statement), so two workers cannot both take the last place.
   */
  private takeIn(
    lane: Lane,
    upTo: number,
    cap: number,
    kinds: string[],
    seats: string[],
  ): Promise<TaskRow | undefined> {
    return sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext('kiwi:lane'), ${LANES.indexOf(lane)})`;
      return this.take(
        sql`q.lane = ${lane} and q.priority <= ${upTo}
            and (q.priority <= ${BAND.order} or (select count(*) from tasks r where r.status = 'running' and r.lane = ${lane}) < ${cap})`,
        kinds,
        seats,
        tx,
      );
    }) as Promise<TaskRow | undefined>;
  }

  /**
   * The claim of an agent that is not alone or prefers some work. The lanes are looked at in the
   * same order; in the writing model's lane the agent first takes what a person ordered and pages
   * that are wrong until rewritten, then the work it prefers (agents/params.ts, claimPlan), each
   * read from the head of the index of its kind, then whatever else its roles allow.
   */
  private async claimAs(turn: Turn, seats: string[]): Promise<TaskRow | undefined> {
    const kinds = turn.kinds;
    const ceiling = openUpTo((await budgetState()).open);
    const caps = laneCaps();
    const lanes = LANES.filter((lane) => kinds.some((kind) => laneOf(kind) === lane));
    const states = await sql<{ lane: Lane; running: number; head: number | null }[]>`
      select l.lane,
             (select count(*)::int from tasks r where r.status = 'running' and r.lane = l.lane) as running,
             (select q.priority from tasks q
              where q.status = 'queued' and q.lane = l.lane and q.run_after <= now() and q.kind = any(${kinds})
                and q.priority <= case when l.lane = 'model' then ${ceiling}::int else ${ANY_CLASS}::int end
              order by q.priority, q.turn, q.id limit 1) as head
      from unnest(${lanes}::text[]) as l(lane)`;
    const order = laneOrder(
      states.map((s): LaneState => ({ ...s, cap: caps[s.lane] })),
      BAND.order,
      BAND.correct,
    );
    const windows = turn.plan?.windows ?? [];
    for (const attempt of order) {
      const upTo = attempt.lane === 'model' ? Math.min(attempt.upTo, ceiling) : attempt.upTo;
      if (attempt.lane === 'model' && windows.length && upTo > BAND.correct) {
        const urgent = await this.takeAs(turn, attempt.lane, BAND.correct, caps.model, kinds, seats, null);
        if (urgent) return urgent;
        for (const w of windows) {
          if (!kinds.includes(w.kind) || w.from > upTo) continue;
          const preferred = await this.takeAs(turn, attempt.lane, upTo, caps.model, kinds, seats, w);
          if (preferred) return preferred;
        }
      }
      const task = await this.takeAs(turn, attempt.lane, upTo, caps[attempt.lane], kinds, seats, null);
      if (task) return task;
    }
    return undefined;
  }

  /**
   * `takeIn` for an agent: the same line and the same limits, and besides them the work meant for
   * another agent is left to it (tasks.for_profile), the agent's own limit on tasks at once holds,
   * and the task is recorded as the agent's, with why it took it, in the same statement.
   */
  private takeAs(
    turn: Turn,
    lane: Lane,
    upTo: number,
    cap: number,
    kinds: string[],
    seats: string[],
    w: Window | null,
  ): Promise<TaskRow | undefined> {
    const agent = turn.agent;
    // In an agent's turn every editorial task taken is its own: what its duties take, and what is meant for it.
    const editorial = agent ? [...EDITORIAL_KINDS] : kinds.filter(isEditorial);
    const chosen: Chosen = w ? { by: 'preference', window: w.name } : { by: 'queue' };
    const limit = agent && turn.plan?.concurrent ? turn.plan.concurrent : 0;
    return sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext('kiwi:lane'), ${LANES.indexOf(lane)})`;
      const rows = await tx<
        Array<
          Omit<TaskRow, 'as'> & { profile_id: string | null; profile_version: number | null; chosen: Chosen | null }
        >
      >`
        update tasks t set status = 'running', locked_by = ${this.id}, locked_at = now(),
                           started_at = coalesce(started_at, now()), attempts = attempts + 1,
                           profile_id = case when t.kind = any(${editorial}) then ${agent?.id ?? null}::text end,
                           profile_version = case when t.kind = any(${editorial}) then ${agent?.version ?? null}::int end,
                           chosen = case when t.kind = any(${editorial}) then (case when t.ordered_by is not null then '{"by":"order"}'::jsonb else ${sql.json(chosen as never)}::jsonb end) end
        where t.id = (
          select q.id from tasks q
          where q.status = 'queued' and q.lane = ${lane} and q.priority <= ${upTo}
            ${w ? tx`and q.kind = ${w.kind} and q.priority >= ${w.from} and q.priority <= ${Math.min(w.to, upTo)}` : tx``}
            and (q.priority <= ${BAND.order} or (select count(*) from tasks r where r.status = 'running' and r.lane = ${lane}) < ${cap})
            and q.run_after <= now()
            and (q.kind = any(${kinds}) ${agent ? tx`or (q.for_profile = ${agent.id} and q.kind = any(${editorial}))` : tx``})
            and not exists (select 1 from tasks r where r.status = 'running' and r.kind = q.kind and r.key = q.key)
            and (q.agent_id is null or q.agent_id = any(${seats})
                 or not exists (select 1 from agents a where a.id = q.agent_id and a.enabled and a.worker is not null
                                  and a.beat > now() - make_interval(secs => ${SEAT_STALE_SECONDS})))
            ${turn.shared ? tx`and (q.for_profile is null or q.for_profile = ${agent?.id ?? ''})` : tx``}
            ${limit ? tx`and (q.kind <> all(${editorial}) or (select count(*) from tasks r where r.status = 'running' and r.profile_id = ${agent!.id}) < ${limit})` : tx``}
          order by q.priority, q.turn, q.id
          for update skip locked
          limit 1)
        returning t.id::text as id, t.kind, t.key, t.payload, t.priority, t.attempts, t.max_attempts, t.agent_id, t.ordered_by, t.profile_id, t.profile_version, t.chosen`;
      const r = rows[0];
      if (!r) return undefined;
      const { profile_id, profile_version, chosen: why, ...task } = r;
      return {
        ...task,
        as: profile_id ? { id: profile_id, version: profile_version ?? 1, chosen: why ?? chosen, stored: true } : null,
      };
    }) as Promise<TaskRow | undefined>;
  }

  private freeSeats(): string[] {
    return [...this.seats].filter(([id, busy]) => !busy && !this.leaving.has(id)).map(([id]) => id);
  }

  /**
   * Tasks whose worker went away without a word (killed, or the machine went down) wait again. One whose
   * work has since been queued anew under the same key is ended instead: a kind and key wait only once
   * (tasks_queued_unique), and the task that waits does its work. Queuing both in one statement failed on
   * that rule and left every abandoned task running, which filled its lane and stopped the lane for good.
   */
  private async reclaimExpired(): Promise<void> {
    const expired = sql`r.status = 'running' and r.locked_at < now() - make_interval(secs => ${config.worker.leaseSeconds})`;
    await sql.begin(async (tx) => {
      await tx`
        update tasks r set status = 'cancelled', finished_at = now(), locked_by = null, locked_at = null,
                           last_error = 'lease expired; its work waits as another task'
        where ${expired} and exists (select 1 from tasks q where q.status = 'queued' and q.kind = r.kind and q.key = r.key)`;
      await tx`
        update tasks r set status = 'queued', locked_by = null, locked_at = null, last_error = 'lease expired'
        where ${expired}`;
    });
  }

  /** Keep my seats, give up the ones switched off, sit down at free ones. */
  private async tendSeats(): Promise<void> {
    const held = [...this.seats.keys()];
    const { lost, disabled } = await keepSeats(this.id, held);
    for (const id of lost) {
      // Someone else sat down (this process was silent too long). A task still running here finishes unseen.
      this.seats.delete(id);
      this.leaving.delete(id);
    }
    const free: string[] = [];
    for (const id of disabled) {
      if (!this.seats.has(id)) continue;
      if (this.seats.get(id)) this.leaving.add(id);
      else {
        this.seats.delete(id);
        free.push(id);
      }
    }
    // Seats are shared out among the worker processes that are alive. One that holds more than
    // its share (it was alone when it sat down) gives up idle seats for the others to take.
    const share = Math.min(config.agents.perWorker, await fairShare(this.id));
    let excess = this.seats.size - this.leaving.size - share;
    for (const busyOnes of [false, true]) {
      for (const [id, busy] of this.seats) {
        if (excess <= 0) break;
        if (busy !== busyOnes || this.leaving.has(id)) continue;
        // An idle seat is left now; one with a task running, when the task ends.
        if (busy) this.leaving.add(id);
        else {
          this.seats.delete(id);
          free.push(id);
        }
        excess--;
      }
    }
    await leaveSeats(this.id, free);
    for (const id of await takeSeats(this.id, share - this.seats.size)) this.seats.set(id, false);
  }

  /**
   * Without runners (the command line, the demo pipeline, tests) work is done as the default agent,
   * except a review meant for one agent (tasks.for_profile, review/gate.ts): that is done as the
   * agent it was meant for, as a runner would, so that it is never taken for the author's own
   * review. The claim is the queue's own either way; only who the review is done as differs.
   */
  private async executeOutsideSeat(task: TaskRow): Promise<void> {
    if (task.kind !== 'review') return this.execute(task);
    const [meant] = await sql<{ id: string; version: number }[]>`
      select p.id, p.version from tasks t join editor_profiles p on p.id = t.for_profile where t.id = ${task.id}`.catch(
      () => [],
    );
    if (!meant) return this.execute(task);
    await sql`update tasks set profile_id = ${meant.id}, profile_version = ${meant.version}, chosen = ${sql.json({ by: 'queue' } as never)} where id = ${task.id}`.catch(
      (e) => log.warn('task not recorded as its agent', { task: task.id, agent: meant.id, error: errorMessage(e) }),
    );
    return asAgent(meant, () => this.execute(task));
  }

  private async atSeatDo(seat: string, task: TaskRow): Promise<void> {
    this.seats.set(seat, true);
    try {
      // Taken by the queue's own claim for the only agent: recorded as its work now.
      if (task.as && !task.as.stored)
        await sql`update tasks set profile_id = ${task.as.id}, profile_version = ${task.as.version}, chosen = ${sql.json(task.as.chosen as never)} where id = ${task.id}`.catch(
          (e) =>
            log.warn('task not recorded as its agent', { task: task.id, agent: task.as!.id, error: errorMessage(e) }),
        );
      await atSeat(
        seat,
        task.id,
        () => this.execute(task),
        task.as ? { id: task.as.id, version: task.as.version } : null,
      );
    } finally {
      // With the database gone this fails; the seat is still free here, and the next round of
      // tendSeats says so to the database again.
      await rest(seat).catch((e) => log.warn('seat not set at rest', { seat, error: errorMessage(e) }));
      if (this.leaving.delete(seat)) {
        this.seats.delete(seat);
        await leaveSeats(this.id, [seat]).catch(() => {});
      } else if (this.seats.has(seat)) this.seats.set(seat, false);
    }
  }

  private async execute(task: TaskRow): Promise<void> {
    const handler = this.handlers.get(task.kind);
    const started = Date.now();
    // Hold the lease for as long as the work is alive. Without this a task that outlasts the lease
    // (a long document on a slow in-house model) is handed to a second worker while the first still runs.
    const beat = setInterval(
      () =>
        void sql`update tasks set locked_at = now() where id = ${task.id} and status = 'running' and locked_by = ${this.id}`.catch(
          () => {},
        ),
      Math.max(5, Math.floor(config.worker.leaseSeconds / 3)) * 1000,
    );
    beat.unref();
    taskStarted(task.id);
    try {
      if (!handler) throw new Error(`no handler for task kind ${task.kind}`);
      const result = await handler(task.payload, task);
      await sql`update tasks set status = 'done', finished_at = now(), locked_by = null,
                  result = ${sql.json((result ?? null) as never)} where id = ${task.id}`;
      // An earlier failure of the same work has been overcome; it is no longer something to look into.
      await sql`delete from tasks where kind = ${task.kind} and key = ${task.key} and status = 'failed' and id <> ${task.id}`;
      // The reading in may just have gone quiet: concepts whose mentions were waiting are written now.
      if (laneOf(task.kind) === 'intake' || task.kind === 'plan')
        await releaseHeld().catch((e) => log.warn('releasing held concepts failed', { error: errorMessage(e) }));
      log.info('task done', { kind: task.kind, key: task.key, ms: Date.now() - started });
    } catch (e) {
      if (e instanceof Defer || e instanceof Paused) {
        // Put it back without consuming an attempt. (Paused: it starts again when the agents are resumed.)
        const delayMs = e instanceof Defer ? e.delayMs : 0;
        await sql`update tasks set status = 'queued', locked_by = null, locked_at = null,
                    attempts = greatest(attempts - 1, 0),
                    run_after = now() + make_interval(secs => ${delayMs / 1000})
                  where id = ${task.id}`.catch(async (e) => {
          if (!hasTwin(e)) throw e;
          // This run is redundant.
          await sql`update tasks set status = 'cancelled', finished_at = now() where id = ${task.id}`;
        });
        return;
      }
      const message = errorMessage(e);
      // Past an agent's limit per task: the same task would only go past it again.
      const final = task.attempts >= task.max_attempts || e instanceof TaskLimit;
      log.warn('task failed', { kind: task.kind, key: task.key, attempt: task.attempts, final, error: message });
      if (final) logFailure();
      if (final) {
        await sql`update tasks set status = 'failed', finished_at = now(), locked_by = null, last_error = ${message} where id = ${task.id}`;
      } else {
        const backoff = Math.min(300, 5 * 2 ** task.attempts);
        await sql`update tasks set status = 'queued', locked_by = null, locked_at = null, last_error = ${message},
                    run_after = now() + make_interval(secs => ${backoff}) where id = ${task.id}`.catch(async (e) => {
          if (!hasTwin(e)) throw e;
          await sql`update tasks set status = 'failed', finished_at = now(), last_error = ${message} where id = ${task.id}`;
        });
      }
    } finally {
      clearInterval(beat);
      taskEnded(task.id);
    }
  }

  async run(): Promise<void> {
    let lastReclaim = 0;
    let lastSeats = 0;
    while (!this.stopped) {
      if (Date.now() - lastReclaim > HOUSEKEEPING_MS) {
        await this.reclaimExpired().catch((e) => log.warn('reclaim failed', { error: errorMessage(e) }));
        // Work for documents somebody is using moves ahead of the bulk.
        if (this.useSeats)
          await pullDemanded().catch((e) => log.warn('demand pull failed', { error: errorMessage(e) }));
        await promoteAged().catch((e) => log.warn('moving up what has waited failed', { error: errorMessage(e) }));
        await releaseHeld().catch((e) => log.warn('releasing held concepts failed', { error: errorMessage(e) }));
        lastReclaim = Date.now();
      }
      if (this.useSeats && Date.now() - lastSeats > 2000) {
        await this.tendSeats().catch((e) => log.warn('seats failed', { error: errorMessage(e) }));
        lastSeats = Date.now();
      }
      const free = this.useSeats ? this.freeSeats() : [];
      if (this.useSeats ? free.length === 0 : this.running >= this.concurrency) {
        await sleep(50);
        continue;
      }
      let task: TaskRow | undefined;
      try {
        task = await this.claim(free);
      } catch (e) {
        log.error('claim failed', { error: errorMessage(e) });
        await sleep(2000);
        continue;
      }
      if (!task) {
        await sleep(config.worker.pollMs);
        continue;
      }
      this.running++;
      // An ordered task sits where it was sent; everything else takes the first free chair.
      const seat = task.agent_id && free.includes(task.agent_id) ? task.agent_id : free[0];
      // A task whose ending cannot be written (the database went away as it finished) stays
      // 'running' until its lease runs out, and is then queued again (reclaimExpired). Nothing
      // more is to be done here, and nothing may escape: an unhandled rejection ends the process.
      void (seat ? this.atSeatDo(seat, task) : this.executeOutsideSeat(task))
        .catch((e) =>
          log.error('task outcome not recorded', { kind: task.kind, key: task.key, error: errorMessage(e) }),
        )
        .finally(() => this.running--);
    }
    // Tasks in flight finish, within the stop's grace if it has one; meanwhile the seats stay held so nobody sees them as abandoned.
    let lastBeat = Date.now();
    while (this.running > 0 && (this.stopBy === undefined || Date.now() < this.stopBy)) {
      await sleep(100);
      if (this.useSeats && Date.now() - lastBeat > 5000) {
        await keepSeats(this.id, [...this.seats.keys()]).catch(() => {});
        lastBeat = Date.now();
      }
    }
    if (this.running > 0) {
      // Not finished in time: back to the queue as it was before it was taken, the try not counted.
      const back = await sql<{ id: string }[]>`
        update tasks set status = 'queued', locked_by = null, locked_at = null, attempts = greatest(attempts - 1, 0)
        where status = 'running' and locked_by = ${this.id} returning id::text as id`.catch((e) => {
        log.warn('tasks not handed back at stop; they are taken again when their lease runs out', {
          error: errorMessage(e),
        });
        return [];
      });
      this.handedBack = back.length;
      if (back.length) log.info('tasks handed back at stop', { tasks: back.length });
    }
    if (this.useSeats) {
      await leaveSeats(this.id, [...this.seats.keys()]).catch(() => {});
      await workerGone(this.id).catch(() => {});
    }
    this.seats.clear();
  }

  /**
   * Run until the queue has nothing runnable and nothing in flight. For tests and the CLI. With `due`, work queued for
   * later (a concept page settling for more mentions, an edition read a minute after it arrives) is not waited for:
   * the caller decides when its time has come.
   */
  async drain(idleMs = 1500, opts: { due?: boolean } = {}): Promise<void> {
    const loop = this.run();
    let idleSince = 0;
    for (;;) {
      await sleep(250);
      // Only kinds this worker handles count: other kinds are someone else's work. What a pause
      // holds back is not waited for either: it would be waited for until someone resumes.
      const kinds = await this.runnable();
      // What the day's budget holds back is not waited for: it would be waited for until tomorrow.
      const cap = openUpTo((await budgetState()).open);
      const [row] = await sql<{ n: number }[]>`
        select count(*)::int as n from tasks
        where status in ('queued','running') and kind = any(${kinds})
          and (status = 'running' or priority <= ${cap} or ordered_by is not null or kind not in ('plan', 'write'))
          and (status = 'running' or not ${!!opts.due} or run_after <= now())`;
      if ((row?.n ?? 0) === 0 && this.running === 0) {
        // Nothing is being read in any more: what was held for that is queued, and is waited for.
        if ((await releaseHeld().catch(() => 0)) > 0) continue;
        if (!idleSince) idleSince = Date.now();
        if (Date.now() - idleSince >= idleMs) break;
      } else idleSince = 0;
    }
    this.stop();
    await loop;
  }
}
