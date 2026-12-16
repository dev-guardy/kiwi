/**
 * A trial: what several agents would do with the same sample, side by side, published nowhere.
 *
 * An administrator picks a sample and up to TRIAL_MAX_AGENTS agents (api/editors.ts):
 *
 *   - a proposal waiting for review: each agent that reviews reads it as it would in a real
 *     review (review/task.ts, runReview, dry): the same passages, searches and checks, and
 *     nothing is stored, changed, remembered or published;
 *   - a round of looking for topics, with one seed for all: each agent looks as its dispositions
 *     say (agents/params.ts, discoveryChoice) and the candidates it would weigh are listed. No
 *     model is asked, and nothing is recorded as looked at (compile/discover.ts, record: false).
 *
 * Before it runs, its tokens are estimated (and its cost, where calls of that model have reported
 * one), and the estimate is shown as one. It runs as a task in the writing model's lane, so it
 * waits for the install's pause and budget like any work, and its real use is read from its calls
 * afterwards (llm_calls by task). Calls made for a trial count against the install's budget, not
 * any agent's own daily limits.
 */
import { baseRevision, loadProposal } from '../compile/approve.ts';
import { claimChange } from '../compile/change.ts';
import { findCandidates } from '../compile/discover.ts';
import { discoveryParams } from '../compile/discovery-params.ts';
import { sql } from '../db.ts';
import { modelFor } from '../llm/client.ts';
import { runReview } from '../review/task.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND, budgetState } from '../tasks/schedule.ts';
import { randomId } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { estimateTokens } from '../util/text.ts';
import { taskTokens } from './current.ts';
import { discoveryChoice } from './params.ts';
import { AgentRefusal, agentById, type By } from './store.ts';

export const TRIAL_MAX_AGENTS = 4;

export type TrialSample = { kind: 'proposal'; proposal_id: string } | { kind: 'discovery'; seed: string };

export interface Estimate {
  tokens: number;
  /** In US dollars, from what calls of this model cost lately per token; null when no call of it reported a cost. Always an estimate. */
  usd: number | null;
  basis: 'recent_calls' | 'unknown';
}

/** What reviewing a proposal reads and writes, per reviewing agent, before it is run: an estimate. */
async function estimateFor(sample: TrialSample, reviewers: number): Promise<Estimate> {
  if (sample.kind === 'discovery' || reviewers === 0) return { tokens: 0, usd: 0, basis: 'recent_calls' };
  const p = await loadProposal(sample.proposal_id);
  if (!p) return { tokens: 0, usd: null, basis: 'unknown' };
  const change = claimChange(await baseRevision(p.base_revision_id), p);
  const cites = [...new Set([...change.added, ...change.removed].flatMap((c) => c.cites))];
  const [r] = await sql<
    { n: number }[]
  >`select coalesce(sum(tokens), 0)::int as n from segments where id = any(${cites})`;
  // The passages cited, about as many found by search, the sentences, the instructions, and a reply; a check of the fixes about as much again.
  const per = 2 * (r?.n ?? 0) + estimateTokens(change.added.map((c) => c.text).join('\n')) + 2500 + 3000;
  const tokens = Math.round(per * 1.5) * reviewers;
  const model = modelFor('verify');
  const [rate] = await sql<{ usd_per_token: number | null }[]>`
    select sum(cost_usd) / nullif(sum(prompt_tokens + completion_tokens), 0) as usd_per_token
    from llm_calls where model = ${model} and cost_usd is not null and created_at > now() - interval '30 days'`;
  const perToken = rate?.usd_per_token ?? null;
  return perToken === null
    ? { tokens, usd: null, basis: 'unknown' }
    : { tokens, usd: Number((perToken * tokens).toFixed(4)), basis: 'recent_calls' };
}

export async function startTrial(o: {
  sample: TrialSample;
  profileIds: string[];
  by: By;
  required_audiences: string[];
  level: number;
}): Promise<{ id: string; estimate: Estimate }> {
  const ids = [...new Set(o.profileIds)].slice(0, TRIAL_MAX_AGENTS);
  const agents = await Promise.all(ids.map((id) => agentById(id)));
  if (ids.length === 0 || agents.some((a) => !a || a.status === 'archived')) throw new AgentRefusal('missing');
  const [running] = await sql<
    { n: number }[]
  >`select count(*)::int as n from agent_trials where status in ('queued', 'running')`;
  if ((running?.n ?? 0) > 0) throw new AgentRefusal('trialRunning');
  const estimate = await estimateFor(o.sample, agents.filter((a) => a!.roles.includes('review')).length);
  const budget = await budgetState(true);
  if (budget.tokensPerDay > 0 && budget.spent + estimate.tokens > budget.tokensPerDay)
    throw new AgentRefusal('trialBudget');
  const id = randomId('trl');
  await sql`
    insert into agent_trials (id, sample, profile_ids, estimate, required_audiences, level, by_user)
    values (${id}, ${sql.json(o.sample as never)}, ${ids}, ${sql.json(estimate as never)}, ${o.required_audiences}, ${o.level}, ${o.by.id})`;
  // Asked by a person: it runs ahead of the bulk, as an order does.
  await enqueue('trial', id, { trial: id }, { priority: BAND.order, orderedBy: o.by.id, maxAttempts: 1 });
  return { id, estimate };
}

export async function trialTask(payload: Record<string, unknown>, task: { id: string }): Promise<unknown> {
  const id = String(payload.trial ?? '');
  const [t] = await sql<{ sample: TrialSample; profile_ids: string[] }[]>`
    update agent_trials set status = 'running', task_id = ${task.id} where id = ${id} and status in ('queued', 'running') returning sample, profile_ids`;
  if (!t) return { skipped: 'no trial' };
  const results: Array<Record<string, unknown>> = [];
  try {
    for (const pid of t.profile_ids) {
      const agent = await agentById(pid);
      if (!agent) continue;
      const before = await taskTokens(task.id);
      const head = { profile_id: agent.id, version: agent.version, name: agent.name };
      if (t.sample.kind === 'proposal') {
        if (!agent.roles.includes('review')) {
          results.push({ ...head, skipped: 'not_a_reviewer' });
          continue;
        }
        const p = await loadProposal(t.sample.proposal_id);
        if (!p) throw new Error('the proposal is gone');
        const [m] = await sql<
          { author_profile_id: string | null }[]
        >`select author_profile_id from proposals where id = ${p.id}`;
        if (agent.id === m?.author_profile_id) {
          results.push({ ...head, skipped: 'own_work' });
          continue;
        }
        const r = await runReview(p, agent, task, {
          authorProfileId: m?.author_profile_id ?? null,
          roundsBefore: 0,
          dry: true,
        });
        results.push({
          ...head,
          outcome: r.outcome,
          rounds: r.round,
          stopped: r.stopped,
          totals: r.totals,
          items: r.all.map((i) => ({
            claim: i.claim,
            issue: i.issue,
            severity: i.severity,
            outcome: i.outcome,
            resolved: i.resolved,
            fix: i.fix.applied ? i.fix.text : null,
            why: i.why,
            counter: i.counter,
            evidence: i.evidence,
          })),
          tokens: (await taskTokens(task.id)) - before,
        });
      } else {
        const choice = discoveryChoice(agent.dispositions);
        const round = await findCandidates({
          params: await discoveryParams(choice.params),
          starts: choice.starts,
          seed: t.sample.seed,
          record: false,
        });
        results.push({
          ...head,
          looked: round.looked,
          candidates: round.candidates
            .slice(0, 12)
            .map((c) => ({ key: c.key, starts: [...new Set(c.raised.map((r) => r.start))], documents: c.documents })),
          total: round.candidates.length,
          tokens: 0,
        });
      }
    }
    await sql`update agent_trials set status = 'done', results = ${sql.json(results as never)}, finished_at = now() where id = ${id}`;
  } catch (e) {
    log.warn('trial failed', { trial: id, error: errorMessage(e) });
    await sql`update agent_trials set status = 'failed', results = ${sql.json(results as never)}, error = ${errorMessage(e).slice(0, 300)}, finished_at = now() where id = ${id}`;
  }
  return { trial: id, agents: results.length };
}

/** What a trial used, from its calls: tokens, and its cost where reported (calls that reported none are counted apart, never as 0). */
export async function trialUse(
  taskId: string | null,
): Promise<{ tokens: number; calls: number; usd: number | null; unreported: number }> {
  if (!taskId) return { tokens: 0, calls: 0, usd: 0, unreported: 0 };
  const [r] = await sql<{ tokens: number; calls: number; usd: number | null; unreported: number }[]>`
    select coalesce(sum(prompt_tokens + completion_tokens), 0)::int as tokens, count(*)::int as calls,
           sum(cost_usd)::float8 as usd, count(*) filter (where cost_usd is null)::int as unreported
    from llm_calls where task_id = ${taskId}`;
  return {
    tokens: r?.tokens ?? 0,
    calls: r?.calls ?? 0,
    usd: r && r.calls > r.unreported ? r.usd : r?.calls ? null : 0,
    unreported: r?.unreported ?? 0,
  };
}
