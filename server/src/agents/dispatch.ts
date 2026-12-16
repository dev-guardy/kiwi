/**
 * Which agent a free runner works as.
 *
 * Runners are interchangeable; agents are not, but none of them owns a kind of work. When a runner is free it goes
 * through the agents that may work now, the one served longest ago first, and takes the next task the first of them
 * wants (tasks/queue.ts does the taking). An agent may work now when it is active, inside its working hours, and under
 * its own daily limits. Every agent wants every kind of work its roles allow (all of them, for an agent that is a
 * personality and not a job: agents/leanings.ts), in the order its dispositions prefer (agents/params.ts, claimPlan),
 * with the install's own work (reading files in, linking, indexing, planning, the patrol) and the work meant for it
 * alone (tasks.for_profile: its turn on the blog or in the community, a review asked of it).
 *
 * With one agent and middle dispositions there is one turn, and it is the queue's claim exactly
 * as it was before agents had profiles. When an agent was passed over (paused, off hours, over
 * its limit), a last turn takes the install's own work alone, so files are read and indexed
 * whatever the agents are doing.
 */
import { BAND } from '../tasks/schedule.ts';
import { overDaily, spendToday } from './current.ts';
import { type ClaimPlan, claimPlan, isEditorial } from './params.ts';
import { type Profile, withinHours } from './profiles.ts';
import { allAgents } from './store.ts';

export interface Turn {
  /** The agent this turn is taken as; null for the install's own work. */
  agent: Profile | null;
  /** The kinds of task the turn may take. */
  kinds: string[];
  /** The agent's preferred work and its limit on tasks at once; null in the install's own turn. */
  plan: ClaimPlan | null;
  /**
   * The queue's own claim, unchanged: one agent, nothing preferred, no limit of its own. The task is
   * recorded as the agent's after it is taken (tasks/queue.ts).
   */
  plain: boolean;
  /** Other agents exist, so tasks meant for one of them (tasks.for_profile) are left to it. */
  shared: boolean;
}

/** Why an agent is not taking work now, if it is not. Pure. */
export function restingWhy(
  p: Profile,
  now: Date,
  spent: Parameters<typeof overDaily>[1],
): 'paused' | 'archived' | 'hours' | 'tokens' | 'calls' | null {
  if (p.status !== 'active') return p.status;
  if (!withinHours(p.hours, now)) return 'hours';
  return overDaily(p, spent);
}

/**
 * The turns of one claim, in order. `served` is when this process last gave a task to each agent:
 * an agent never served comes first, so a new agent starts at once.
 */
export async function turnsFor(runnable: string[], served: Map<string, number>, now = new Date()): Promise<Turn[]> {
  const agents = await allAgents();
  const spend = await spendToday();
  const active = agents.filter((a) => a.status === 'active');
  const working = active.filter((a) => restingWhy(a, now, spend.get(a.id)) === null);
  const own = runnable.filter((k) => !isEditorial(k));
  const shared = active.length > 1;
  const turns: Turn[] = working
    .map((agent) => ({ agent, plan: claimPlan(agent, BAND) }))
    .sort(
      (a, b) =>
        (served.get(a.agent.id) ?? 0) - (served.get(b.agent.id) ?? 0) ||
        Number(b.agent.is_default) - Number(a.agent.is_default),
    )
    .map(({ agent, plan }) => ({
      agent,
      kinds: [...own, ...runnable.filter((k) => plan.kinds.includes(k))],
      plan,
      plain: !shared && plan.windows.length === 0 && plan.concurrent === 0,
      shared,
    }));
  // Someone was passed over, or nobody may work: the install's own work still gets a turn.
  if (working.length < active.length || working.length === 0)
    turns.push({ agent: null, kinds: own, plan: null, plain: true, shared });
  return turns.filter((t) => t.kinds.length > 0);
}
