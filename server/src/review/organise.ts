/**
 * An organising agent's round (task kind 'organise'): concepts that may be one thing under two
 * names, put to the model as `cli twins` puts them (compile/resolve.ts, findTwins), at the
 * closeness the agent's `merge` disposition asks for (agents/params.ts, organiseParams); and
 * pages across documents that may be one page made twice (compile/duplicates.ts, findSamePages).
 *
 * Its tools decide what follows: 'suggest' (the default) keeps each pair found to be the same in
 * concept_twins for a person, 'apply' merges them as findTwins does. A pair once decided, either
 * way, is not asked about again. Only pages its scope reaches are looked at.
 *
 * One case needs no person whatever the tools say: a page across documents that readers do not
 * have yet (decided on, its draft unwritten or waiting) goes into the page it repeats. Nothing a
 * reader could open is withdrawn, and the draft is written again from the passages of both.
 */

import { workingAs } from '../agents/current.ts';
import { organiseParams } from '../agents/params.ts';
import { inScope, unscoped } from '../agents/scope.ts';
import { allAgents } from '../agents/store.ts';
import { findSamePages, keeps } from '../compile/duplicates.ts';
import { findTwins, mergeConcepts, mergePages } from '../compile/resolve.ts';
import { sql } from '../db.ts';
import { currentPause } from '../pause.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND, budgetState } from '../tasks/schedule.ts';

/** How often a round is queued while an organising agent is at work. */
export const ORGANISE_EVERY_HOURS = 6;
const pair = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

export async function organiseTask(_payload: Record<string, unknown>, task: { id: string }): Promise<unknown> {
  const agent = await workingAs();
  if (!agent.roles.includes('organise')) return { skipped: 'not an organiser' };
  const decided = new Set(
    (await sql<{ a_id: string; b_id: string }[]>`select a_id, b_id from concept_twins`).map((r) =>
      pair(r.a_id, r.b_id),
    ),
  );
  let reach: Set<string> | null = null;
  if (!unscoped(agent.scope)) {
    const rows = await sql<{ topic_id: string }[]>`
      select distinct te.topic_id from topic_evidence te join documents d on d.id = te.document_id where true ${inScope(agent.scope)}`;
    reach = new Set(rows.map((r) => r.topic_id));
  }
  const params = organiseParams(agent.dispositions);
  const twins = await findTwins(false, {
    ...params,
    taskId: task.id,
    skip: (a, b) => decided.has(pair(a, b)) || (!!reach && !(reach.has(a) && reach.has(b))),
  });
  let suggested = 0;
  let merged = 0;
  for (const t of twins) {
    const [a, b] = t.a.id < t.b.id ? [t.a, t.b] : [t.b, t.a];
    let status: 'suggested' | 'merged' | 'dismissed' = t.same ? 'suggested' : 'dismissed';
    if (t.same && agent.tools.merge === 'apply') {
      // The one more documents speak of keeps its name, as findTwins merges.
      const [into, from] = t.b.documents > t.a.documents ? [t.b, t.a] : [t.a, t.b];
      if (await mergeConcepts(from.id, into.id)) {
        status = 'merged';
        merged++;
      }
    }
    if (status === 'suggested') suggested++;
    await sql`
      insert into concept_twins (a_id, b_id, shared, name_similarity, status, profile_id, profile_version, task_id, decided_at, decided_by)
      values (${a.id}, ${b.id}, ${t.shared}, ${t.similarity}, ${status}, ${agent.id}, ${agent.version}, ${task.id},
              ${status === 'suggested' ? null : sql`now()`}, ${status === 'suggested' ? null : agent.id})
      on conflict (a_id, b_id) do nothing`;
  }
  const pages = await findSamePages({
    pairs: params.pairs,
    taskId: task.id,
    skip: (a, b) => decided.has(pair(a, b)) || (!!reach && !(reach.has(a) && reach.has(b))),
  });
  const gone = new Set<string>();
  let folded = 0;
  for (const t of pages) {
    const [a, b] = t.a.id < t.b.id ? [t.a, t.b] : [t.b, t.a];
    // One of the pair went into another page earlier in this round: asked again next round, as what it is then.
    if (gone.has(a.id) || gone.has(b.id)) continue;
    let status: 'suggested' | 'merged' | 'dismissed' = t.same ? 'suggested' : 'dismissed';
    if (t.same) {
      const [into, from] = keeps(t.a, t.b);
      if ((!from.published || agent.tools.merge === 'apply') && (await mergePages(from.id, into.id, 'synthesis'))) {
        status = 'merged';
        gone.add(from.id);
        if (from.published) merged++;
        else folded++;
      }
    }
    if (status === 'suggested') suggested++;
    await sql`
      insert into concept_twins (a_id, b_id, shared, name_similarity, status, profile_id, profile_version, task_id, decided_at, decided_by)
      values (${a.id}, ${b.id}, ${t.shared}, ${t.similarity}, ${status}, ${agent.id}, ${agent.version}, ${task.id},
              ${status === 'suggested' ? null : sql`now()`}, ${status === 'suggested' ? null : agent.id})
      on conflict (a_id, b_id) do nothing`;
  }
  return { asked: twins.length + pages.length, suggested, merged, folded };
}

/** Queue a round when an organising agent is at work and none ran lately. A patrol duty (review/sweep.ts). */
export async function queueOrganise(): Promise<{ queued: boolean; why?: string }> {
  if (!(await allAgents()).some((a) => a.status === 'active' && a.roles.includes('organise')))
    return { queued: false, why: 'no agent' };
  if (await currentPause()) return { queued: false, why: 'paused' };
  if ((await budgetState()).open !== 'all') return { queued: false, why: 'budget' };
  const [last] = await sql<{ at: Date | null; waiting: number }[]>`
    select max(coalesce(finished_at, started_at, created_at)) as at, count(*) filter (where status in ('queued', 'running'))::int as waiting
    from tasks where kind = 'organise'`;
  if ((last?.waiting ?? 0) > 0) return { queued: false, why: 'waiting' };
  if (last?.at && Date.now() - last.at.getTime() < ORGANISE_EVERY_HOURS * 3600_000)
    return { queued: false, why: 'not due' };
  await enqueue('organise', 'round', {}, { priority: BAND.upkeep, maxAttempts: 2 });
  return { queued: true };
}

/**
 * A person's answer to a pair an organiser suggested: merge them (the concept more documents speak
 * of keeps its name, as an organiser merges) or keep them apart. Either way the pair is not asked
 * about again. Returns false when the pair is not waiting, or a merge could not be made (one of
 * them is no longer an active concept): nothing is changed then.
 */
export async function decideTwin(a: string, b: string, merge: boolean, byUser: string | null): Promise<boolean> {
  const [lo, hi] = a < b ? [a, b] : [b, a];
  const [waiting] = await sql<
    { a_id: string }[]
  >`select a_id from concept_twins where a_id = ${lo} and b_id = ${hi} and status = 'suggested'`;
  if (!waiting) return false;
  if (merge) {
    const docs = await sql<{ id: string; kind: string; n: number; published: boolean; created_at: Date }[]>`
      select t.id, t.kind, t.created_at, (select count(distinct document_id)::int from topic_evidence where topic_id = t.id) as n,
             exists (select 1 from articles x where x.topic_id = t.id and x.status <> 'retired' and x.current_revision_id is not null) as published
      from topics t where t.id in ${sql([lo, hi])}`;
    const of = (id: string) => docs.find((d) => d.id === id);
    if (of(lo)?.kind === 'synthesis' && of(hi)?.kind === 'synthesis') {
      // Two pages of the editors' own: the one readers have stays (compile/duplicates.ts, keeps).
      const page = (id: string) => ({
        id,
        name: '',
        documents: of(id)!.n,
        published: of(id)!.published,
        created_at: of(id)!.created_at,
      });
      const [into, from] = keeps(page(lo), page(hi));
      if (!(await mergePages(from.id, into.id, 'synthesis'))) return false;
    } else {
      const n = (id: string) => of(id)?.n ?? 0;
      const [into, from] = n(hi) > n(lo) ? [hi, lo] : [lo, hi];
      if (!(await mergeConcepts(from, into))) return false;
    }
  }
  const done = await sql`
    update concept_twins set status = ${merge ? 'merged' : 'dismissed'}, decided_at = now(), decided_by = ${byUser}
    where a_id = ${lo} and b_id = ${hi} and status = 'suggested'`;
  return done.count > 0;
}
