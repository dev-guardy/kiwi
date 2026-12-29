/**
 * The agents' share of the patrol (compile/patrol.ts, duty 'agents'): reviews that cannot go on
 * as they are, memories past their keeping, and the organisers' rounds.
 *
 *   - A review waiting for an agent that has been paused or archived, or no longer reviews, is
 *     handed to another agent of another perspective than the author's; with none, the proposal
 *     waits for a person (review_stage 'held'). One whose task ended without a review (it failed
 *     for good) waits for a person too: a change never slips through because a review failed.
 *   - Proposals that wait although nobody asked to see them (a review that held, lines the verifier
 *     dropped) are settled by the publishing policy, a bounded number a round (review/settle.ts).
 *   - Memory: each agent's entries past its retention or count are deleted; entries waiting for a
 *     source are marked when that source changes.
 *   - An organising round is queued every ORGANISE_EVERY_HOURS while an organising agent works.
 */

import { trimMemory } from '../agents/memory.ts';
import { allAgents } from '../agents/store.ts';
import { sql } from '../db.ts';
import { queueFiling } from '../drive/librarian.ts';
import { expireTrash } from '../drive/trash.ts';
import { endOldSpaces } from '../spaces/remove.ts';
import { log } from '../util/log.ts';
import { type Important, reviewNeed } from './importance.ts';
import { queueOrganise } from './organise.ts';
import { chooseReviewer } from './route.ts';
import { settleRound } from './settle.ts';

export async function agentsRound(): Promise<Record<string, unknown>> {
  const agents = await allAgents();
  const able = new Set(agents.filter((a) => a.status === 'active' && a.roles.includes('review')).map((a) => a.id));

  // Reviews waiting for someone who will not take them.
  const stuck = await sql<
    {
      id: string;
      key: string;
      for_profile: string;
      author_profile_id: string | null;
      importance: Important[];
      documents: string[];
    }[]
  >`
    select t.id::text, t.key, t.for_profile, p.author_profile_id, p.importance, p.evidence_document_ids as documents
    from tasks t join proposals p on p.id = t.key
    where t.kind = 'review' and t.status = 'queued' and t.for_profile is not null and not (t.for_profile = any(${[...able]}))`;
  let handed = 0;
  let toPeople = 0;
  for (const s of stuck) {
    const next = await chooseReviewer({
      authorId: s.author_profile_id,
      need: reviewNeed(s.importance ?? []),
      documentIds: s.documents,
      exclude: [s.for_profile],
    });
    if (next) {
      await sql`update tasks set for_profile = ${next.id} where id = ${s.id} and status = 'queued'`;
      handed++;
    } else {
      await sql`delete from tasks where id = ${s.id} and status = 'queued'`;
      await sql`update proposals set review_stage = 'held' where id = ${s.key} and review_stage = 'in_review'`;
      toPeople++;
    }
  }

  // Reviews whose task is gone without a review: a person decides.
  const orphaned = await sql`
    update proposals p set review_stage = 'held'
    where p.review_stage = 'in_review' and p.status = 'pending' and p.created_at < now() - interval '10 minutes'
      and not exists (select 1 from tasks t where t.kind = 'review' and t.key = p.id and t.status in ('queued', 'running'))
    returning p.id`;
  if (orphaned.length) log.warn('reviews ended without a result: left to people', { proposals: orphaned.length });

  let trimmed = 0;
  for (const a of agents) trimmed += await trimMemory(a.id, a.memory);
  const rechecked = await sql`
    update agent_memory m set resolved_at = now()
    where m.kind = 'recheck' and m.resolved_at is null
      and exists (select 1 from documents d where d.id = any(m.document_ids) and d.updated_at > m.created_at)
    returning m.id`;

  // After the two above: a review that just ended without a result is settled in the same round.
  const settled = await settleRound();

  return {
    handed,
    to_people: toPeople + orphaned.length,
    ...(settled.settled || settled.aside || settled.left
      ? { settled: settled.settled, set_aside: settled.aside, left_waiting: settled.left }
      : {}),
    trimmed,
    rechecked: rechecked.length,
    organise: await queueOrganise(),
    // Sources still waiting for a place (the agents were paused, or the budget was spent, when they arrived), and
    // what has been in the trash for its days.
    filing: await queueFiling(),
    ...(await emptied()),
  };
}

/** Sources dropped from the trash for good this round, and spaces taken away as long ago, said only when there were any. */
async function emptied(): Promise<{ trash_emptied?: number; spaces_ended?: number }> {
  const n = await expireTrash();
  const spaces = await endOldSpaces();
  return { ...(n ? { trash_emptied: n } : {}), ...(spaces ? { spaces_ended: spaces } : {}) };
}
