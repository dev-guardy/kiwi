/**
 * A proposal's review as a reader of the proposal sees it (api/review.ts, the `review` field).
 *
 * The rounds of the latest review, put together: the outcome the review came to, who reviewed it
 * under which version of its profile and on which model, whether it was an independent reading
 * (another model, other passages than the author's), why it stopped if it did, and each problem
 * with the passages it rests on. Passages are named only to a viewer who may read their document;
 * a review row the viewer may not read is not shown at all.
 */

import { agentById } from '../agents/store.ts';
import { canSee, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';
import type { ReviewItem } from './task.ts';
import { REVIEW_MAX_ROUNDS } from './task.ts';

export interface ReviewSlot {
  outcome: 'passed' | 'changes_applied' | 'held' | 'ask_person' | 'in_review' | 'unreviewed';
  rounds?: number;
  max_rounds?: number;
  reviewer?: { profile: string; version: number; model: string | null };
  independence?: { same_model: boolean; same_sources: boolean };
  stopped?: string | null;
  items: Array<{
    id: string;
    claim: string;
    evidence?: PassageRef[];
    counter?: string;
    counter_evidence?: PassageRef[];
    missing_condition?: string;
    suggestion?: string;
    resolved: boolean;
    outcome?: string;
    why?: string;
    perspective?: string;
  }>;
}

interface PassageRef {
  segment_id: string;
  label: string;
  document_title: string;
}

const CITE = /\s*\[@[a-z0-9_]+\]/g;

export async function reviewFor(viewer: Viewer, proposalId: string): Promise<ReviewSlot | null> {
  const [p] = await sql<
    { review_stage: string; stats: { review?: { outcome?: ReviewSlot['outcome']; stopped?: string | null } } }[]
  >`
    select review_stage, stats from proposals where id = ${proposalId}`;
  if (!p) return null;
  const rows = await sql<
    {
      round: number;
      task_id: string | null;
      reviewer_profile_id: string | null;
      reviewer_version: number | null;
      reviewer_model: string | null;
      same_model: boolean;
      same_sources: boolean;
      outcome: string;
      stopped: string | null;
      items: ReviewItem[];
      required_audiences: string[];
      level: number;
    }[]
  >`
    select round, task_id::text, reviewer_profile_id, reviewer_version, reviewer_model, same_model, same_sources, outcome, stopped, items, required_audiences, level
    from proposal_reviews where proposal_id = ${proposalId}
      and task_id is not distinct from (select task_id from proposal_reviews where proposal_id = ${proposalId} order by created_at desc limit 1)
    order by round`;
  const visible = rows.filter((r) => canSee(viewer, r));
  if (visible.length === 0) return p.review_stage === 'in_review' ? { outcome: 'in_review', items: [] } : null;
  const last = visible[visible.length - 1]!;
  const agent = last.reviewer_profile_id ? await agentById(last.reviewer_profile_id) : undefined;
  const name = agent?.name ?? last.reviewer_profile_id ?? '';
  const items = visible.flatMap((r) => r.items);
  const refs = await passageRefs(viewer, [...new Set(items.flatMap((i) => [...i.evidence, ...i.counter]))]);
  const pick = (ids: string[]) => ids.map((id) => refs.get(id)).filter((x): x is PassageRef => !!x);
  /** The words of a source are shown to whoever may open it. */
  const mayQuote = (i: ReviewItem) => i.counter.length === 0 || i.counter.some((id) => refs.has(id));
  return {
    outcome:
      p.review_stage === 'in_review'
        ? 'in_review'
        : (p.stats.review?.outcome ?? (last.outcome as ReviewSlot['outcome'])),
    rounds: visible.length,
    max_rounds: Math.min(REVIEW_MAX_ROUNDS, agent?.limits.reviewRounds ?? REVIEW_MAX_ROUNDS),
    reviewer: { profile: name, version: last.reviewer_version ?? 1, model: last.reviewer_model },
    // Independent only if neither the model nor every passage was the author's own.
    independence: { same_model: visible.some((r) => r.same_model), same_sources: visible.every((r) => r.same_sources) },
    stopped: p.stats.review?.stopped ?? last.stopped,
    items: items.map((i) => ({
      id: i.id,
      claim: i.claim,
      evidence: pick(i.evidence),
      ...(i.quote && mayQuote(i) ? { counter: i.quote } : {}),
      counter_evidence: pick(i.counter),
      ...(i.missing_condition ? { missing_condition: i.missing_condition } : {}),
      ...(i.fix.text ? { suggestion: i.fix.text.replace(CITE, '').trim() } : {}),
      resolved: i.resolved,
      ...(i.outcome ? { outcome: i.outcome } : {}),
      ...(i.why ? { why: i.why } : {}),
      perspective: name,
    })),
  };
}

/** Labels and document titles of passages, for those whose document the viewer may read. */
async function passageRefs(viewer: Viewer, ids: string[]): Promise<Map<string, PassageRef>> {
  if (ids.length === 0) return new Map();
  const rows = await sql<
    { segment_id: string; label: string; document_title: string; audience_id: string; level: number }[]
  >`
    select distinct on (c.id) c.id as segment_id, coalesce(vs.label, '') as label, d.title as document_title, d.audience_id, d.level
    from segments c join segments s on s.id = passage_now(c.id) join documents d on d.id = s.document_id left join version_segments vs on vs.segment_id = s.id
    where c.id = any(${ids}) order by c.id, (vs.version_id = d.current_version_id) desc nulls last`;
  return new Map(
    rows
      .filter((r) => canSee(viewer, { required_audiences: [r.audience_id], level: r.level }))
      .map((r) => [r.segment_id, { segment_id: r.segment_id, label: r.label, document_title: r.document_title }]),
  );
}
