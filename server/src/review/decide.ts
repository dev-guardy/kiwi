/**
 * After a review: who may let the proposal through. The rule is the publishing policy's, kept in
 * one place (settings.ts, agentMayApprove); this module only says why the proposal waits and,
 * when the policy allows, publishes it as the reviewing agent.
 */

import type { Profile } from '../agents/profiles.ts';
import { agentById } from '../agents/store.ts';
import { approveProposal, type ProposalRow } from '../compile/approve.ts';
import { modeFor } from '../compile/proposals.ts';
import { sql } from '../db.ts';
import { agentMayApprove } from '../settings.ts';
import { log } from '../util/log.ts';

export type HeldFor = 'review' | 'important' | 'propose' | 'person';

/** Reasons the writing gave that only a person settles: a review that passed does not answer them. */
const FOR_A_PERSON = new Set(['claims_held']);

/**
 * Why a proposal waits, read now (a person may have changed the page's mode or the author's
 * profile since it was written): the writing sent it to a person, the page or its collection asks
 * for review, the author may only propose, or else it waited only because it is important.
 */
export async function heldFor(
  p: Pick<ProposalRow, 'article_id' | 'evidence_document_ids' | 'reasons'>,
  authorProfileId: string | null,
): Promise<HeldFor> {
  if (p.reasons.some((r) => FOR_A_PERSON.has(String(r.type)))) return 'person';
  const control = await modeFor(p.article_id, p.evidence_document_ids);
  if (control.mode !== 'auto') return 'review';
  const author = authorProfileId ? await agentById(authorProfileId) : undefined;
  if (author?.tools.publish === 'propose') return 'propose';
  return 'important';
}

/** Publish the proposal as the reviewing agent, if the policy allows. Returns the revision published, or why not. */
export async function approveIfAllowed(
  p: ProposalRow,
  o: { authorProfileId: string | null; reviewer: Profile; passed: boolean },
): Promise<{ published: string | null; why: string }> {
  const held = await heldFor(p, o.authorProfileId);
  const may = await agentMayApprove({
    authorProfileId: o.authorProfileId,
    reviewerProfileId: o.reviewer.id,
    reviewPassed: o.passed,
    heldFor: held,
  });
  if (!may) return { published: null, why: o.passed ? `policy:${held}` : 'review' };
  // Recorded as no person: the agent's name, and in the columns kept for it, which agent under which version.
  const done = await approveProposal(p.id, { id: null, name: o.reviewer.name });
  if (!done.ok) {
    log.info('a reviewed proposal was not published', { proposal: p.id, why: done.why });
    return { published: null, why: done.why };
  }
  await sql`update proposals set decided_by_profile = ${o.reviewer.id}, decided_by_profile_version = ${o.reviewer.version} where id = ${p.id}`;
  await sql`
    update revisions set meta = jsonb_set(meta, '{approved,agent}', ${sql.json({ id: o.reviewer.id, name: o.reviewer.name, version: o.reviewer.version } as never)})
    where id = ${done.revisionId}`;
  return { published: done.revisionId, why: 'approved' };
}
