/**
 * The agent a piece of work is done as, and the limits that hold while it is done.
 *
 * A runner takes a task as one of the agents (tasks/queue.ts) and the task runs with that agent
 * in its context (agents/activity.ts). Work outside a runner (the command line, tests) is done as
 * the default agent. Three limits of an agent are checked while its task runs, at the same points
 * where the install's pause is (pause.ts, stopIfPaused: before each model call of a task):
 *
 *   - the agent was paused with "stop now": the task goes back to the queue unharmed, as it does
 *     when the install is paused;
 *   - the task has run longer than the agent's minutes per task, or used more than its tokens per
 *     task: the task stops for good (TaskLimit), and is listed as failed with that reason.
 *
 * Its daily tokens and calls are checked before it takes a task (agents/dispatch.ts): a task
 * under way finishes the page it is on.
 */
import { sql } from '../db.ts';
import { Paused } from '../pause.ts';
import { currentProfile, currentTask } from './activity.ts';
import type { Profile } from './profiles.ts';
import { agentById, allAgents, defaultAgent } from './store.ts';

/** The agent this work is done as. */
export async function workingAs(): Promise<Profile> {
  const p = currentProfile();
  if (p) {
    const listed = (await allAgents()).find((a) => a.id === p.id) ?? (await agentById(p.id));
    if (listed) return listed;
  }
  return defaultAgent();
}

/** A task went past a limit of its agent. It is not tried again: the same task would go past it again. */
export class TaskLimit extends Error {
  constructor(
    readonly limit: 'taskTokens' | 'taskMinutes',
    readonly used: number,
    readonly allowed: number,
  ) {
    super(`the agent's limit per task was reached (${limit}: ${used} of ${allowed})`);
  }
}

/** When each task of this process started, by task id: the clock for minutes per task. */
const started = new Map<string, number>();
export function taskStarted(taskId: string): void {
  started.set(taskId, Date.now());
}
export function taskEnded(taskId: string): void {
  started.delete(taskId);
}

/** Tokens a task has used so far, over all its attempts. */
export async function taskTokens(taskId: string): Promise<number> {
  const [row] = await sql<
    { n: number }[]
  >`select coalesce(sum(prompt_tokens + completion_tokens), 0)::int as n from llm_calls where task_id = ${taskId}`;
  return row?.n ?? 0;
}

/**
 * Throw when the work in hand must stop: the agent was paused with "stop now" (Paused, back to the
 * queue), or the task went past its agent's limits (TaskLimit, for good). Nothing outside a runner.
 */
export async function agentCheckpoint(): Promise<void> {
  const who = currentProfile();
  const taskId = currentTask();
  if (!who || !taskId) return;
  const agent = (await allAgents()).find((a) => a.id === who.id) ?? (await agentById(who.id));
  if (!agent) return;
  if ((agent.status === 'paused' && agent.pause_mode === 'now') || agent.status === 'archived') throw new Paused();
  const { taskMinutes, taskTokens: tokenLimit } = agent.limits;
  const since = started.get(taskId);
  if (taskMinutes > 0 && since !== undefined) {
    const minutes = (Date.now() - since) / 60_000;
    if (minutes > taskMinutes) throw new TaskLimit('taskMinutes', Math.round(minutes), taskMinutes);
  }
  if (tokenLimit > 0) {
    const used = await taskTokens(taskId);
    if (used > tokenLimit) throw new TaskLimit('taskTokens', used, tokenLimit);
  }
}

export interface Spend {
  tokens: number;
  calls: number;
}

const SPEND_TTL_MS = 5000;
let spendCache: { at: number; day: string; spend: Map<string, Spend> } | null = null;

/**
 * What each agent's calls used today, from the hourly totals the calls keep (llm/client.ts
 * record): a handful of rows however many calls there were. "Today" starts at the server's local
 * midnight, as the install's own daily budget does (tasks/schedule.ts dayStart), so an agent's
 * daily limit and the install's turn over together whatever time zone the database keeps.
 */
export async function spendToday(): Promise<Map<string, Spend>> {
  const from = new Date();
  from.setHours(0, 0, 0, 0);
  const day = from.toISOString();
  if (spendCache && spendCache.day === day && Date.now() - spendCache.at < SPEND_TTL_MS) return spendCache.spend;
  const rows = await sql<{ profile_id: string; tokens: string; calls: number }[]>`
    select profile_id, sum(tokens)::text as tokens, sum(calls)::int as calls from profile_spend_hourly
    where hour >= ${from} group by profile_id`;
  const spend = new Map(rows.map((r) => [r.profile_id, { tokens: Number(r.tokens), calls: r.calls }]));
  spendCache = { at: Date.now(), day, spend };
  return spend;
}

/** Whether an agent has used up what it may use today. Pure. */
export function overDaily(p: Pick<Profile, 'limits'>, spent: Spend | undefined): 'tokens' | 'calls' | null {
  if (!spent) return null;
  if (p.limits.tokensPerDay > 0 && spent.tokens >= p.limits.tokensPerDay) return 'tokens';
  if (p.limits.callsPerDay > 0 && spent.calls >= p.limits.callsPerDay) return 'calls';
  return null;
}
