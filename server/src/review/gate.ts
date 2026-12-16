/**
 * Before the writer publishes: is this change to be reviewed by another perspective first?
 *
 * Called by the writer (compile/write/task.ts) where it would publish. A change the importance rules
 * catch (review/importance.ts) is kept as a proposal and a review task is queued for an agent of
 * another perspective (review/route.ts); when that review passes, the publishing policy decides
 * whether an agent may publish it (settings.ts, agentMayApprove) or a person does. With nobody to
 * review it, an important change is published as before only when the policy lets the author's
 * own checks suffice ('self'); otherwise it waits for a person. An agent whose profile publishes
 * nothing by itself (tools.publish 'propose') always proposes.
 *
 * Nothing here relaxes a check: a change that the policy or the page's mode holds for people is
 * held whatever this says. This can only hold more.
 */

import { workingAs } from '../agents/current.ts';
import type { Profile } from '../agents/profiles.ts';
import { claimsOf, type PageText } from '../compile/change.ts';
import type { PageMode } from '../compile/proposals.ts';
import { acrossDocuments } from '../compile/synthesis.ts';
import { sql } from '../db.ts';
import { importantPublish } from '../settings.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND } from '../tasks/schedule.ts';
import { type Important, importance, reviewNeed } from './importance.ts';
import { chooseReviewer } from './route.ts';

export interface Gate {
  /** Kept as a proposal instead of published. */
  propose: boolean;
  /** Reviewed first by this agent; null when no other perspective reviews it. */
  reviewer: Profile | null;
  important: Important[];
  author: Profile;
}

/** The document of each passage a text cites: the draft's own, and those only the text before cited. */
async function documentsOf(
  draft: { evidenceIds: string[]; documentIds: string[] },
  before: Pick<PageText, 'summary' | 'body'> | null,
): Promise<Map<string, string>> {
  const of = new Map(draft.evidenceIds.map((id, i) => [id, draft.documentIds[i]!]));
  const missing = before ? [...new Set(claimsOf(before).flatMap((c) => c.cites))].filter((id) => !of.has(id)) : [];
  if (missing.length)
    for (const r of await sql<
      { id: string; document_id: string }[]
    >`select id, document_id from segments where id = any(${missing})`)
      of.set(r.id, r.document_id);
  return of;
}

export async function gateFor(o: {
  mode: PageMode;
  topicKind: string;
  before: (Pick<PageText, 'summary' | 'body'> & { meta?: Record<string, unknown> | null }) | null;
  draft: { summary: string; body: string; evidenceIds: string[]; documentIds: string[] };
  /** Held for a person already (locked, or repeating what a person turned down): no agent review is asked for. */
  forPerson: boolean;
}): Promise<Gate> {
  const author = await workingAs();
  const docOf = await documentsOf(o.draft, o.before);
  const conflicts = (
    (
      o.before?.meta?.conflicts as
        | { items?: Array<{ a?: { segment_id?: string }; b?: { segment_id?: string } }> }
        | undefined
    )?.items ?? []
  )
    .map((c) => ({ a: c.a?.segment_id ?? '', b: c.b?.segment_id ?? '' }))
    .filter((c) => c.a && c.b);
  const important = importance({
    isNew: !o.before,
    acrossDocuments: acrossDocuments(o.topicKind),
    documents: new Set(o.draft.documentIds).size,
    before: o.before ? claimsOf(o.before) : [],
    after: claimsOf(o.draft),
    docOf: (id) => docOf.get(id),
    conflicts,
  });
  const proposes = author.tools.publish === 'propose';
  if (important.length === 0 || o.forPerson) return { propose: proposes, reviewer: null, important, author };
  const reviewer = await chooseReviewer({
    authorId: author.id,
    need: reviewNeed(important),
    documentIds: [...new Set(o.draft.documentIds)],
  });
  if (reviewer) return { propose: true, reviewer, important, author };
  // Nobody of another perspective: as before agents reviewed one another, unless the policy asks for more.
  const policy = await importantPublish();
  return { propose: proposes || o.mode !== 'auto' || policy !== 'self', reviewer: null, important, author };
}

/**
 * The review task of a proposal, meant for the chosen reviewer (others leave it alone: tasks.for_profile).
 *
 * One transaction: a runner polls the queue all the time, and a task it could see before it was
 * meant for the reviewer would be taken by whoever came first, perhaps the author itself. Until
 * this commits the new task is invisible, and a waiting one being re-queued stays locked, so
 * claims (`for update skip locked`) pass it by.
 */
export async function queueReview(proposalId: string, reviewer: Profile): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`update proposals set review_stage = 'in_review' where id = ${proposalId} and status = 'pending'`;
    await enqueue('review', proposalId, { proposal: proposalId }, { priority: BAND.page }, tx);
    await tx`update tasks set for_profile = ${reviewer.id} where kind = 'review' and key = ${proposalId} and status = 'queued'`;
  });
}
