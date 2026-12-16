/**
 * Cost: what the demo cost, from the calls the server recorded (llm_calls), per phase and per
 * page, against its cap. A call whose endpoint reported no cost is counted as unknown, never as
 * free: the sum is then a lower bound and says so.
 *
 * cost.single_vs_several looks at what reviews by another agent added to this run: their calls,
 * tokens and cost, and what they changed. The same corpus run once with one agent and once with
 * several (scripts/demo/agents.mts) puts two of these reports side by side.
 */
import { sql } from '../../db.ts';
import { JUDGE_PURPOSE } from './claims.ts';
import { type CheckResult, type Evidence, fromEvidence, result } from './types.ts';
import { readable, type World } from './world.ts';

interface Spent {
  usd: number;
  calls: number;
  tokens: number;
  unpriced: number;
}

/** US dollars as far as they are known: "at least" when some calls reported no cost, "unknown" when none did. */
export function usdText(s: Pick<Spent, 'usd' | 'calls' | 'unpriced'>): string {
  if (s.calls > 0 && s.unpriced === s.calls) return 'cost unknown';
  return `${s.unpriced > 0 ? 'at least ' : ''}US$${s.usd.toFixed(4)}`;
}

export async function checkCost(w: World): Promise<CheckResult[]> {
  const [all] = await sql<Spent[]>`
    select coalesce(sum(cost_usd), 0)::float as usd, count(*)::int as calls, coalesce(sum(prompt_tokens + completion_tokens), 0)::int as tokens,
           count(*) filter (where cost_usd is null)::int as unpriced
    from llm_calls where purpose <> ${JUDGE_PURPOSE}`;
  const purposes = await sql<(Spent & { purpose: string | null })[]>`
    select purpose, coalesce(sum(cost_usd), 0)::float as usd, count(*)::int as calls, 0 as tokens, count(*) filter (where cost_usd is null)::int as unpriced
    from llm_calls where purpose <> ${JUDGE_PURPOSE} group by 1 order by 2 desc limit 12`;
  const pages = readable(w).length;
  const evidence: Evidence[] = [
    {
      label: 'per page',
      detail: pages ? `${usdText({ ...all!, usd: all!.usd / pages })} for each of ${pages} pages` : 'no pages',
    },
    ...purposes.map((p) => ({ label: p.purpose ?? 'unnamed', detail: `${p.calls} calls, ${usdText(p)}` })),
  ];
  const cap = w.run?.cap.usd;
  return [
    result({
      area: 'cost',
      id: 'cost.within_cap',
      title: 'The demo finished within its cost cap',
      status: !w.run ? 'skipped' : w.run.capped ? 'fail' : 'pass',
      summary: `${usdText(all!)} for ${all!.calls} calls and ${all!.tokens} tokens${cap !== undefined ? `; cap US$${cap}` : ''}${all!.unpriced > 0 ? ` (${all!.unpriced} calls reported no cost: tokens are the measure for them)` : ''}${w.run?.capped ? `; stopped: ${w.run.capped.reason}` : ''}`,
      evidence,
      meaning: 'model',
    }),
    await reviewsByOthers(all!),
  ];
}

/**
 * What reviews by another agent added: their model calls, tokens and cost, what share of the run
 * that is, and what the reviews changed. In order when no agent reviewed its own work and no
 * review went past its rounds. With no such review the run is the one-agent baseline, and the
 * check is skipped rather than passed.
 */
async function reviewsByOthers(all: Spent): Promise<CheckResult> {
  const base = {
    area: 'cost',
    id: 'cost.single_vs_several',
    title: 'Several agents against one: what reviews by another agent cost and changed',
    meaning: 'model',
  } as const;
  // Who did the work: a task records its agent only at a runner (the demo has none), so the
  // agents named on what was written and reviewed count too.
  const [agents] = await sql<{ n: number; names: string[] | null }[]>`
    select count(*)::int as n, array_agg(p.name order by p.name) as names
    from editor_profiles p
    where p.id in (select profile_id from tasks where profile_id is not null
                   union select author_profile_id from proposals where author_profile_id is not null
                   union select reviewer_profile_id from proposal_reviews
                   union select meta->'agent'->>'id' from revisions where meta ? 'agent')`;
  const [spent] = await sql<Spent[]>`
    select count(*)::int as calls, coalesce(sum(prompt_tokens + completion_tokens), 0)::int as tokens, coalesce(sum(cost_usd), 0)::float as usd,
           count(*) filter (where cost_usd is null)::int as unpriced
    from llm_calls where purpose = 'review.check'`;
  const rounds = await sql<{ outcome: string; n: number; proposals: number }[]>`
    select outcome, count(*)::int as n, count(distinct proposal_id)::int as proposals
    from proposal_reviews where outcome <> 'unreviewed' group by 1 order by 2 desc`;
  const [rules] = await sql<{ own: number; over: number }[]>`
    select count(*) filter (where r.reviewer_profile_id = r.author_profile_id)::int as own,
           count(*) filter (where r.round > coalesce((p.limits->>'reviewRounds')::int, 2))::int as over
    from proposal_reviews r left join editor_profiles p on p.id = r.reviewer_profile_id
    where r.outcome <> 'unreviewed'`;
  const s = spent!;
  const total = rounds.reduce((n, r) => n + r.n, 0);
  const names = agents!.names?.filter(Boolean) ?? [];
  const who = `${agents!.n} ${agents!.n === 1 ? 'agent' : 'agents'} did the work${names.length ? ` (${names.join(', ')})` : ''}`;
  if (total === 0)
    return result({
      ...base,
      status: 'skipped',
      summary: `no review by another agent: ${who}; this run is the one-agent baseline`,
      evidence: [{ label: 'agents', detail: who }],
    });
  const share = all.tokens > 0 ? `${((100 * s.tokens) / all.tokens).toFixed(1)}%` : '-';
  const changed = rounds.filter((r) => r.outcome !== 'passed').reduce((n, r) => n + r.n, 0);
  const evidence: Evidence[] = [
    { label: 'agents', detail: who },
    {
      label: 'review calls',
      detail: `${s.calls} calls, ${s.tokens} tokens (${share} of the run's tokens), ${usdText(s)}`,
    },
    ...rounds.map((r) => ({ label: `outcome ${r.outcome}`, detail: `${r.n} rounds on ${r.proposals} proposals` })),
    { label: 'own work', detail: `${rules!.own} rounds where an agent reviewed its own work`, ok: rules!.own === 0 },
    { label: 'rounds', detail: `${rules!.over} rounds past the reviewer's limit`, ok: rules!.over === 0 },
  ];
  return fromEvidence(
    base,
    evidence,
    (good, n) =>
      `${total} review rounds by another agent, ${s.tokens} tokens (${share} of the run), ${usdText(s)}; ${changed} corrected, held or sent to a person; ${good}/${n} rules kept`,
  );
}
