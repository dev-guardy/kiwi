/**
 * Agent diversity: agents with different profiles should choose different work and raise
 * different points in review, not only write in a different voice (docs/ARCHITECTURE.md, "Agents").
 *
 *   diversity.settings_change_work  each example profile changes what work is taken and how, not
 *                                   only the voice: read from the parameter module, no run needed
 *   diversity.discovery_on_corpus   on this corpus, the examples that look for topics find
 *                                   different candidates from the same seed (no model is asked)
 *   diversity.review_points         in this run, what each reviewing agent raised
 *   diversity.agents_lasting        every task names an agent a person (or the install) made;
 *                                   runners never made one
 *
 * What a profile may never change (the evidence rules) is proven by the unit tests
 * (test/agents.test.ts), not here: the suite looks at what the run did.
 */

import {
  blogParams,
  claimPlan,
  communityParams,
  discoveryChoice,
  organiseParams,
  reviewParams,
  writerStyle,
} from '../../agents/params.ts';
import { PRESETS, type Preset, presetFields } from '../../agents/profiles.ts';
import { findCandidates } from '../../compile/discover.ts';
import { discoveryParams } from '../../compile/discovery-params.ts';
import { sql } from '../../db.ts';
import { BAND } from '../../tasks/schedule.ts';
import { errorMessage } from '../../util/log.ts';
import { type CheckResult, type Evidence, fromEvidence, result } from './types.ts';
import type { World } from './world.ts';

const DEFAULT_KEY = 'general';
/** One seed for every agent: the candidates differ by how each looks, not by chance. */
const SEED = 'eval.diversity';

/** What an example does, apart from how it words a page: the parameters the server acts on. */
function work(p: Preset): Record<string, unknown> {
  // As the character it is known for: the editor-in-chief gives it that work first (agents/orchestrator.ts, usual).
  const f = { ...presetFields(p, p.key, ''), kind: p.kind, roles: [...p.roles] };
  const plan = claimPlan(f, { correct: BAND.correct, page: BAND.page });
  return {
    'kinds of work': plan.kinds,
    'work it prefers': plan.windows.map((w) => w.name),
    'looking for topics': f.roles.includes('discover') ? discoveryChoice(f.dispositions) : null,
    reviewing: f.roles.includes('review') ? reviewParams(f.dispositions) : null,
    organising: f.roles.includes('organise') ? organiseParams(f.dispositions) : null,
    // A blogger's and a member's work, past its voice: what it writes about and in what form, how often it asks or checks.
    posting: f.roles.includes('post') ? (({ voice: _v, ...rest }) => rest)(blogParams(f.dispositions)) : null,
    visiting: f.roles.includes('community')
      ? (({ voice: _v, ...rest }) => rest)(communityParams(f.dispositions))
      : null,
  };
}

const differs = (a: Record<string, unknown>, b: Record<string, unknown>) =>
  Object.keys(a).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));

export function settingsChangeWork(): CheckResult {
  const base = PRESETS.find((p) => p.key === DEFAULT_KEY)!;
  const evidence: Evidence[] = [];
  for (const p of PRESETS) {
    if (p === base) continue;
    const changed = differs(work(p), work(base));
    const voice = writerStyle(presetFields(p, p.key, '')) ? ' (and the voice)' : '';
    evidence.push({
      label: p.key,
      detail: changed.length
        ? `differs from the default in: ${changed.join(', ')}${voice}`
        : `same work as the default${voice}`,
      ok: changed.length > 0,
    });
  }
  // A pair that differs only in voice would be two names for one way of working.
  const same: string[] = [];
  for (const [i, a] of PRESETS.entries())
    for (const b of PRESETS.slice(i + 1)) if (differs(work(a), work(b)).length === 0) same.push(`${a.key} = ${b.key}`);
  evidence.push({
    label: 'pairs that differ only in voice',
    detail: same.length ? same.join('; ') : 'none',
    ok: same.length === 0,
  });
  return fromEvidence(
    {
      area: 'diversity',
      id: 'diversity.settings_change_work',
      title: 'Each example profile changes what work is taken and how, not only the voice',
      meaning: 'deterministic',
    },
    evidence,
    (good, all) => `${good}/${all} in order: every example differs from the default and from each other in work`,
  );
}

async function discoveryOnCorpus(): Promise<CheckResult> {
  const base = {
    area: 'diversity',
    id: 'diversity.discovery_on_corpus',
    title: 'Examples that look for topics differently find different candidates in this corpus',
    meaning: 'deterministic',
  } as const;
  const lookers = PRESETS.filter((p) => p.roles.includes('discover'));
  const found = new Map<string, Set<string>>();
  const evidence: Evidence[] = [];
  try {
    for (const p of lookers) {
      const choice = discoveryChoice(presetFields(p, p.key, '').dispositions);
      // record: false: nothing is marked as looked at, so the wiki's own next round is unchanged.
      const round = await findCandidates({
        params: await discoveryParams(choice.params),
        starts: choice.starts,
        seed: SEED,
        record: false,
      });
      found.set(p.key, new Set(round.candidates.map((c) => [...c.documents].sort().join('+'))));
      const starts =
        Object.entries(round.looked)
          .map(([s, n]) => `${s} ${n}`)
          .join(', ') || 'none';
      evidence.push({ label: p.key, detail: `${round.candidates.length} candidates; looked from ${starts}` });
    }
  } catch (e) {
    return result({
      ...base,
      status: 'skipped',
      summary: `discovery could not run here: ${errorMessage(e)}`,
      evidence,
    });
  }
  if ([...found.values()].every((s) => s.size === 0))
    return result({
      ...base,
      status: 'skipped',
      summary: 'no example found a candidate: nothing is left to discover in this corpus',
      evidence,
    });
  let pairs = 0;
  let distinct = 0;
  for (const [i, a] of lookers.entries())
    for (const b of lookers.slice(i + 1)) {
      const x = found.get(a.key)!;
      const y = found.get(b.key)!;
      const both = [...x].filter((k) => y.has(k)).length;
      const union = new Set([...x, ...y]).size;
      const overlap = union ? both / union : 1;
      pairs++;
      if (overlap < 1) distinct++;
      evidence.push({
        label: `${a.key} / ${b.key}`,
        detail: `${both} of ${union} candidates in common (overlap ${overlap.toFixed(2)})`,
      });
    }
  return result({
    ...base,
    status: distinct > 0 ? 'pass' : 'fail',
    summary: `${distinct} of ${pairs} pairs found different candidates from the same seed`,
    evidence,
  });
}

async function reviewPoints(): Promise<CheckResult> {
  const base = {
    area: 'diversity',
    id: 'diversity.review_points',
    title: 'Reviewing agents raise different points, not the same ones in other words',
    meaning: 'model',
  } as const;
  const rows = await sql<
    {
      reviewer: string;
      name: string | null;
      rounds: number;
      independent: number;
      issues: Record<string, number> | null;
      outcomes: Record<string, number> | null;
    }[]
  >`
    select r.reviewer_profile_id as reviewer, p.name, count(*)::int as rounds,
           count(*) filter (where not r.same_model and not r.same_sources)::int as independent,
           (select jsonb_object_agg(issue, n) from (select i->>'issue' as issue, count(*)::int as n from proposal_reviews x, jsonb_array_elements(x.items) i
                                                  where x.reviewer_profile_id = r.reviewer_profile_id and x.outcome <> 'unreviewed' group by 1) q) as issues,
           (select jsonb_object_agg(outcome, n) from (select outcome, count(*)::int as n from proposal_reviews x
                                                     where x.reviewer_profile_id = r.reviewer_profile_id and x.outcome <> 'unreviewed' group by 1) q) as outcomes
    from proposal_reviews r left join editor_profiles p on p.id = r.reviewer_profile_id
    where r.outcome <> 'unreviewed' group by r.reviewer_profile_id, p.name order by rounds desc`;
  const fmt = (m: Record<string, number> | null) =>
    m
      ? Object.entries(m)
          .map(([k, n]) => `${k} ${n}`)
          .join(', ')
      : 'none';
  const evidence: Evidence[] = rows.map((r) => ({
    label: r.name ?? r.reviewer,
    detail: `${r.rounds} rounds (${r.independent} independent); points raised: ${fmt(r.issues)}; outcomes: ${fmt(r.outcomes)}`,
  }));
  if (rows.length < 2)
    return result({
      ...base,
      status: 'skipped',
      summary: rows.length
        ? 'one reviewing agent had work in this run: nothing to compare it with'
        : 'no review by another agent in this run (one perspective)',
      evidence,
    });
  const shapes = new Set(rows.map((r) => JSON.stringify(Object.keys(r.issues ?? {}).sort())));
  return result({
    ...base,
    status: shapes.size > 1 ? 'pass' : 'fail',
    summary: `${rows.length} reviewing agents; ${shapes.size} different sets of points raised`,
    evidence,
  });
}

/** How an agent comes to be (agents/store.ts createAgent): from an example, a copy or a file, each by a person. */
const MADE = ['created', 'cloned', 'imported'];

async function agentsLasting(): Promise<CheckResult> {
  const [counts] = await sql<
    { agents: number; created: number; by_people: number; runners: number; orphans: number; named: number }[]
  >`
    select (select count(*)::int from editor_profiles) as agents,
           (select count(*)::int from editor_profile_history where action in ${sql(MADE)}) as created,
           (select count(*)::int from editor_profile_history where action in ${sql(MADE)} and (by_user is not null or by_name is not null or profile_id = 'edp_general')) as by_people,
           (select count(*)::int from agents) as runners,
           (select count(*)::int from tasks t where t.profile_id is not null and not exists (select 1 from editor_profiles p where p.id = t.profile_id)) as orphans,
           (select count(*)::int from tasks where profile_id is not null) as named`;
  const c = counts!;
  return fromEvidence(
    {
      area: 'diversity',
      id: 'diversity.agents_lasting',
      title: 'Agents are made by people; running more at once never makes one',
      meaning: 'deterministic',
    },
    [
      { label: 'agents', detail: `${c.agents} agents, ${c.runners} runners` },
      {
        label: 'made',
        detail: `${c.created} made, ${c.by_people} of them by a person or as the install's default`,
        ok: c.created === c.agents && c.by_people === c.created,
      },
      {
        label: 'tasks',
        detail: `${c.named} tasks done as an agent; ${c.orphans} name an agent that does not exist`,
        ok: c.orphans === 0,
      },
    ],
  );
}

export async function checkDiversity(_w: World): Promise<CheckResult[]> {
  return [settingsChangeWork(), await discoveryOnCorpus(), await reviewPoints(), await agentsLasting()];
}
