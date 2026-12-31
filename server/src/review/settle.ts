/**
 * A change the agents could not settle between themselves is settled by rule, not left waiting.
 *
 * Two kinds of proposal wait for a person although no person asked to see them: one whose review
 * by another perspective ended without passing (a claim still disputed, the same claim disputed
 * again, the text going back and forth, or the review out of rounds, tokens or time), and one whose
 * draft lost too many lines to the verifier (compile/claims.ts, claimsHeld). On a wiki nobody reviews
 * by hand they wait for ever, and the pages they would have made or corrected never appear: of 23
 * pages across sources the agents of one installation proposed, 20 never published.
 *
 * Under 'publish' (setting ai.publish.unsettled, the default) such a proposal is settled here:
 *
 *   1. Every claim a review left disputed is taken out of the text. A sentence another reader
 *      found a real problem with, and no checked fix answered, is not published. A remark its
 *      reviewer called minor holds nothing by itself (review/outcome.ts): it held the review only
 *      because that reviewer leans cautious, and the sentence stays, counted with the revision.
 *      On one wiki nine in ten of the remarks left open were of that kind ("the second citation
 *      adds nothing"), on sentences their first citation supports.
 *   2. What is left has passed the author's verifier line by line; what the review did not reach
 *      has no more against it than a change nobody reviews. It is published as the state its writer
 *      gave it ('needs_review' where the verifier dropped many lines, so the patrol writes it again).
 *   3. The disputed claims are kept with the revision (`meta.settled`), for an administrator to read.
 *
 * Nothing is widened. A page, collection or wiki that asks for review, an agent that may only
 * propose, an important change under 'other' or 'person' (ai.publish.important), a draft the
 * verifier could not be asked about at all, a page or a section a person locked, and a change a
 * person turned down before all wait as they did. A text with too few cited lines left is not a
 * page and waits too.
 *
 * `withoutDisputed` and `standsAsPage` are pure; `settle` reads and writes.
 */

import { agentById } from '../agents/store.ts';
import {
  approveProposal,
  baseRevision,
  loadProposal,
  type ProposalRow,
  pageNow,
  redoProposal,
} from '../compile/approve.ts';
import { claimChange, claimsOf } from '../compile/change.ts';
import { citedIds } from '../compile/markup.ts';
import { fingerprint, repeatsRejected } from '../compile/proposals.ts';
import { leadFromBody, withoutEmptyHeadings } from '../compile/shape.ts';
import { sql } from '../db.ts';
import { importantPublish, unsettledPublish } from '../settings.ts';
import { log } from '../util/log.ts';
import { afterFix } from './after-fix.ts';
import { heldFor } from './decide.ts';
import type { Important } from './importance.ts';
import type { Issue, ItemOutcome } from './outcome.ts';
import { replaceClaim } from './sentences.ts';

/** A claim a review disputed and did not settle, as kept with the revision that was published without it. */
export interface Disputed {
  claim: string;
  issue: Issue;
  outcome: ItemOutcome;
  why: string;
}

/** A review's problem as stored (proposal_reviews.items), as far as settling reads it. */
export interface StoredItem {
  claim: string;
  claim_key: string;
  removed: boolean;
  issue: Issue;
  outcome: ItemOutcome | null;
  resolved: boolean;
  why: string;
  /** Missing on reviews stored before it was kept: read as major, the careful reading. */
  severity?: 'major' | 'minor';
}

type Text = { summary: string; body: string };

/** Left open by a review: neither settled by a fix nor about a sentence the change took out. */
const open = (i: StoredItem) => !i.resolved && !i.removed && (i.outcome === 'held' || i.outcome === 'ask_person');

/** Said of a sentence that holds: it could say more, or a little less. */
const OF_WORDING: ReadonlySet<Issue> = new Set(['missing_condition', 'overstated']);

/**
 * Disputed and not settled: these are what waiting for a person was for. A question the reviewer left to a person, and a
 * problem it called major. A minor remark on how much a sentence says is neither, whoever it was left to.
 */
export const unsettled = (items: StoredItem[]): StoredItem[] =>
  items.filter((i) => open(i) && (i.severity !== 'minor' || (i.outcome === 'ask_person' && !OF_WORDING.has(i.issue))));

/** Minor remarks left open: they stay in the text, and the revision says how many (by claim, once each). */
export const minorRemarks = (items: StoredItem[]): number => {
  const disputed = new Set(unsettled(items).map((i) => i.claim_key));
  return new Set(items.filter((i) => open(i) && !disputed.has(i.claim_key)).map((i) => i.claim_key)).size;
};

/**
 * The text with the disputed claims taken out, each once however many rounds named it. A claim
 * that is no longer in the text (a later round replaced it) is not counted as taken. No heading is
 * left over nothing, and a lead taken out whole is made again from the body's opening.
 */
export function withoutDisputed(text: Text, items: StoredItem[]): { text: Text; taken: Disputed[] } {
  let now = { summary: text.summary, body: text.body };
  const taken: Disputed[] = [];
  const seen = new Set<string>();
  for (const item of unsettled(items)) {
    if (seen.has(item.claim_key)) continue;
    seen.add(item.claim_key);
    const next = replaceClaim(now, item.claim_key, null);
    if (!next) continue;
    now = { summary: next.summary, body: next.body };
    taken.push({ claim: item.claim, issue: item.issue, outcome: item.outcome as ItemOutcome, why: item.why });
  }
  if (taken.length === 0) return { text: now, taken };
  const body = withoutEmptyHeadings(now.body);
  return { text: { summary: now.summary.trim() || leadFromBody(body), body }, taken };
}

/** Fewer cited statements than this is not a page: a title over a line or two tells a reader nothing was found. */
export const PAGE_MIN_CLAIMS = 3;

/** Whether what is left can be published as a page: a lead, and enough statements that cite a passage. */
export function standsAsPage(text: Text): boolean {
  if (!text.summary.trim() && !text.body.trim()) return false;
  return claimsOf(text).filter((c) => c.cites.length > 0).length >= PAGE_MIN_CLAIMS;
}

/**
 * A draft that lost lines to the verifier, written only because the patrol keeps pages up (a new
 * recipe, a second try at a doubted page, more coverage), and left with fewer cited statements
 * than the page it would replace. Nothing in the sources asks for it, and the page says more.
 * A draft owed to its sources (an amendment, a correction, a source removed) or to a person's
 * order is never this: the page it replaces may be wrong.
 */
export function thinnerUpkeep(base: Text | null, text: Text, reasons: Array<Record<string, unknown>>): boolean {
  if (!base) return false;
  if (!reasons.every((r) => r.type === 'patrol' || r.type === 'claims_held')) return false;
  const cited = (t: Text) => claimsOf(t).filter((c) => c.cites.length > 0).length;
  return cited(text) < cited(base);
}

export type NotSettled =
  | 'decided'
  | 'in_review'
  | 'policy'
  | 'unverifiable'
  | 'locked'
  | 'nothing_left'
  | 'thinner'
  | 'withdrawn'
  | 'stale'
  | 'evidence_changed'
  | 'not_found'
  | 'nothing_taken';

export interface SettleResult {
  published: string | null;
  /** Why it was left as it is, when it was. */
  why?: NotSettled;
  /** Disputed claims taken out. */
  taken: number;
}

/**
 * Settle one waiting proposal, if the policy lets the agents do so. Safe to call for any proposal
 * at any time: it publishes at most once (approveProposal takes the proposal first), and leaves
 * alone whatever people asked to see.
 */
export async function settle(proposalId: string): Promise<SettleResult> {
  const p = await loadProposal(proposalId);
  if (!p) return { published: null, why: 'not_found', taken: 0 };
  if (p.status !== 'pending') return { published: null, why: 'decided', taken: 0 };
  const [meta] = await sql<
    {
      review_stage: string;
      author_profile_id: string | null;
      importance: Important[];
      page_status: string;
      topic_status: string;
    }[]
  >`select p.review_stage, p.author_profile_id, p.importance, p.page_status, t.status as topic_status
    from proposals p join topics t on t.id = p.topic_id where p.id = ${proposalId}`;
  // Its topic was withdrawn or merged into another since: there is no page for it to become.
  if (meta && meta.topic_status !== 'active') {
    await setAside(proposalId, 'policy:withdrawn');
    return { published: null, why: 'withdrawn', taken: 0 };
  }
  // A review is still to come or under way: its result is settled when it ends.
  if (meta?.review_stage === 'in_review') return { published: null, why: 'in_review', taken: 0 };
  if ((await unsettledPublish()) !== 'publish') return { published: null, why: 'policy', taken: 0 };

  const held = await heldFor(p, meta?.author_profile_id ?? null);
  // People asked to see it (the page, its collection or the wiki is in review), or its author may only propose.
  if (held === 'review' || held === 'propose') return { published: null, why: 'policy', taken: 0 };
  // An important change publishes on the author's own checks only where the policy says so.
  if ((meta?.importance ?? []).length > 0 && (await importantPublish()) !== 'self')
    return { published: null, why: 'policy', taken: 0 };
  // The verifier could not be asked: nothing vouches for any line.
  if ((p.stats as { verify?: { failed?: boolean } }).verify?.failed)
    return { published: null, why: 'unverifiable', taken: 0 };
  // A person locked the page, or sections of it the draft would change: theirs to decide.
  if ((await pageNow(p.topic_id, p.variant_key)).mode === 'locked') return { published: null, why: 'locked', taken: 0 };
  if (p.reasons.some((r) => r.type === 'section_locked')) return { published: null, why: 'locked', taken: 0 };
  // A person turned part of this change down before, and its sources are as they were: a person decides again.
  const base = await baseRevision(p.base_revision_id);
  if (await repeatsRejected(p.topic_id, p.variant_key, claimChange(base, p)))
    return { published: null, why: 'policy', taken: 0 };

  const rounds = await sql<{ items: StoredItem[] }[]>`
    select items from proposal_reviews where proposal_id = ${proposalId} order by round`;
  const items = rounds.flatMap((r) => r.items ?? []);
  const { text, taken } = withoutDisputed({ summary: p.summary, body: p.body }, items);
  const noted = minorRemarks(items);
  if (!standsAsPage(text)) return { published: null, why: 'nothing_left', taken: taken.length };
  // Upkeep that came out saying less than the page it would replace: the page stays, and the draft is set aside.
  if (held === 'person' && thinnerUpkeep(base, text, p.reasons)) {
    await setAside(proposalId, 'policy:thinner');
    return { published: null, why: 'thinner', taken: taken.length };
  }

  if (taken.length > 0) await rewrite(p, text);
  await rebaseOverLinks(p);
  const author = meta?.author_profile_id ? await agentById(meta.author_profile_id) : undefined;
  const done = await approveProposal(proposalId, { id: null, name: null }, undefined, {
    status: meta?.page_status === 'needs_review' ? 'needs_review' : 'published',
    record: {
      policy: 'unsettled',
      held_for: held,
      review: (p.stats as { review?: { outcome?: string; stopped?: string | null } }).review ?? null,
      ...(taken.length ? { taken: taken.length, disputed: taken.slice(0, DISPUTED_KEPT) } : {}),
      ...(noted ? { noted } : {}),
    },
  });
  if (!done.ok) {
    // The page or its sources moved on under it: what it answered goes back to the writer, to be written against what is there now.
    if (done.why === 'stale' || done.why === 'evidence_changed') await redoProposal(proposalId);
    return { published: null, why: done.why, taken: taken.length };
  }
  await sql`update proposals set decision_note = 'policy:unsettled' where id = ${proposalId}`;
  log.info('a waiting proposal was settled by policy', {
    proposal: proposalId,
    article: done.articleId,
    seq: done.seq,
    author: author?.id ?? null,
    held_for: held,
    taken: taken.length,
  });
  return { published: done.revisionId, taken: taken.length };
}

/** Set a waiting proposal aside by rule, with the rule as its note. Nothing is published and nothing is asked of the writer. */
async function setAside(proposalId: string, note: string): Promise<void> {
  await sql`
    update proposals set status = 'superseded', decided_at = now(), decision_note = ${note}
    where id = ${proposalId} and status = 'pending'`;
}

/**
 * The lines that lead from a page to its detail are kept up by the patrol, each change a revision
 * of its own in the system's name (compile/detail.ts, change_kind 'links'). Such a revision changes
 * no statement, yet it made every proposal waiting on the page stale: 49 of 440 on one wiki. A
 * proposal whose page has moved on by nothing else is weighed against the page as it is now. The
 * links it carries are its own, of when it was written; the patrol ties them again.
 */
async function rebaseOverLinks(p: ProposalRow): Promise<void> {
  if (!p.base_revision_id) return;
  const page = await pageNow(p.topic_id, p.variant_key);
  if (!page.articleId || !page.current || page.current === p.base_revision_id) return;
  const [base] = await sql<{ seq: number }[]>`
    select seq from revisions where id = ${p.base_revision_id} and article_id = ${page.articleId}`;
  if (!base) return;
  const [since] = await sql<{ other: number }[]>`
    select count(*) filter (where change_kind <> 'links')::int as other
    from revisions where article_id = ${page.articleId} and seq > ${base.seq}`;
  if (!since || since.other > 0) return;
  await sql`update proposals set base_revision_id = ${page.current} where id = ${p.id} and status = 'pending'`;
}

/** The most disputed claims kept with a revision: past this a list is not read, and the reviews keep them all. */
const DISPUTED_KEPT = 20;

/** The proposal as the settled text has it: what it cites, links to and records about its lines follow the words. */
async function rewrite(p: ProposalRow, text: Text): Promise<void> {
  const cited = new Set(citedIds(`${text.summary}\n${text.body}`));
  const segs = p.evidence_segment_ids.filter((s) => cited.has(s));
  const rows = await sql<
    { id: string; document_id: string }[]
  >`select id, document_id from segments where id = any(${segs})`;
  const docs = [...new Set(rows.map((r) => r.document_id))].sort();
  const sources = p.sources.filter((s) => docs.includes(s.document_id));
  const { links, meta } = afterFix(p, text);
  await sql`
    update proposals set summary = ${text.summary}, body = ${text.body}, evidence_segment_ids = ${segs}, evidence_document_ids = ${docs},
                         fingerprint = ${fingerprint({ title: p.title, summary: text.summary, body: text.body })}, sources = ${sql.json(sources as never)},
                         links = ${sql.json(links as never)}, meta = ${sql.json(meta as never)}
    where id = ${p.id} and status = 'pending'`;
}

/** How many waiting proposals one patrol round settles: each is a publication and an index write, none a model call. */
export const SETTLE_PER_ROUND = 40;

/**
 * The patrol's share: proposals that wait although nobody asked to see them, the oldest first.
 * One that is stale (its page moved on) or whose sources moved under it is not settled; the writer
 * replaces those when it next writes the page. Tried once a day each, so that a proposal the policy
 * holds does not take the round's places from those it would let through.
 */
export async function settleRound(
  limit = SETTLE_PER_ROUND,
): Promise<{ settled: number; aside: number; left: number; taken: number }> {
  if ((await unsettledPublish()) !== 'publish') return { settled: 0, aside: 0, left: 0, taken: 0 };
  const waiting = await sql<{ id: string }[]>`
    select p.id from proposals p
    where p.status = 'pending' and p.review_stage <> 'in_review'
      and (p.meta->>'settle_tried' is null or (p.meta->>'settle_tried')::timestamptz < now() - interval '1 day')
    order by p.created_at
    limit ${limit}`;
  let settled = 0;
  let aside = 0;
  let taken = 0;
  for (const w of waiting) {
    const r = await settle(w.id).catch((e) => {
      log.warn('a waiting proposal could not be settled', { proposal: w.id, error: String(e) });
      return { published: null, taken: 0 } as SettleResult;
    });
    if (r.published) {
      settled++;
      taken += r.taken;
    } else {
      // Still pending: the policy leaves it to a person, or a reviewer has it. No longer pending: set aside by rule, or
      // sent back to the writer because its page or its sources moved on.
      const still = await sql`
        update proposals set meta = jsonb_set(meta, '{settle_tried}', to_jsonb(now()::text))
        where id = ${w.id} and status = 'pending'`;
      if (still.count === 0) aside++;
    }
  }
  return { settled, aside, left: waiting.length - settled - aside, taken };
}
