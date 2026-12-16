/**
 * What the writer does with its text when people asked to see it first.
 *
 * Every page is in one of three modes, decided in this order:
 *
 *   1. the page's own (`articles.ai_mode`), set by an administrator;
 *   2. its collections': a collection may hold what is written from it for review
 *      (`collections.ai_publish`), and a page drawn from several follows the strictest;
 *   3. the wiki's (setting 'ai.publish'): 'auto' unless an administrator changed it.
 *
 * 'auto' publishes what the agents write, as before. 'review' keeps it here as a proposal: the
 * page goes on showing what it showed, and a person approves the proposal (it becomes a
 * revision, compile/approve.ts) or rejects it with a reason. 'locked' (a page only) has the
 * agents write nothing for the page; why they would have is kept on the page and handed back
 * to the writer when it is unlocked.
 *
 * A rejection is remembered two ways. The writer's inputs (`input_hash`: evidence, prompt,
 * model, instructions) of a rejected proposal are not written up again, so the same inputs cost
 * no model call; and a text identical to a rejected one (`fingerprint`) is not stored twice,
 * however it came about. The reviewer's reason is given to the writer whenever it next writes
 * the page (`rejectionNotes`).
 *
 * Nothing here calls a model; the writer (write/task.ts) asks these questions around its own work.
 */
import { prompts } from '../content/index.ts';
import { sql, withLock } from '../db.ts';
import { type AiPublish, aiPublish } from '../settings.ts';
import { randomId, sha256 } from '../util/ids.ts';
import { CLAIMS_KEPT, type Claim, claimChange } from './change.ts';
import { MARK } from './markup.ts';
import type { RevisionDraft } from './write/publish.ts';

export type PageMode = 'auto' | 'review' | 'locked';
export const PAGE_MODES: readonly PageMode[] = ['auto', 'review', 'locked'];

/** The mode in force for a page, and where it comes from: what to tell a person who wonders why. */
export interface Control {
  mode: PageMode;
  from: 'page' | 'collection' | 'global';
}

/**
 * The mode in force. `collections` holds what each collection the page is written from asks
 * for (null: nothing of its own, the wiki's setting stands for it).
 */
export function effectiveMode(
  page: PageMode | null | undefined,
  collections: Array<AiPublish | null | undefined>,
  global: AiPublish,
): Control {
  if (page) return { mode: page, from: 'page' };
  const each = collections.length ? collections.map((c) => c ?? global) : [global];
  const mode: PageMode = each.includes('review') ? 'review' : 'auto';
  return { mode, from: collections.some((c) => c === mode) ? 'collection' : 'global' };
}

/** The mode for a page (null while it does not exist yet) written from these documents. */
export async function modeFor(articleId: string | null, documentIds: string[]): Promise<Control> {
  const [row] = await sql<{ page: PageMode | null; collections: Array<AiPublish | null> }[]>`
    select (select a.ai_mode from articles a where a.id = ${articleId}) as page,
           coalesce((select array_agg(distinct c.ai_publish) from documents d join collections c on c.id = d.collection_id where d.id = any(${documentIds})), '{}') as collections`;
  return effectiveMode(row?.page ?? null, row?.collections ?? [], await aiPublish());
}

/**
 * The text as a person reads it, for telling two proposals apart: the ids of amendment marks
 * are new every time a text is written and say nothing about what it says.
 */
export function fingerprint(t: { title: string; summary: string; body: string }): string {
  const plain = (s: string) => s.replace(MARK, (_, kind: string) => `{{${kind}}}`).trim();
  return sha256(JSON.stringify([t.title.trim(), plain(t.summary), plain(t.body)]));
}

type Reason = Record<string, unknown>;

/** One reason as text for comparing: the same fields in the same order, without the moment it was given. */
const reasonKey = (r: Reason): string =>
  JSON.stringify(
    Object.keys(r)
      .filter((k) => k !== 'at')
      .sort()
      .map((k) => [k, r[k]]),
  );

/**
 * Reasons that put a locked page at odds with its sources: a passage it cites was amended or
 * repealed, or a document it was written from was taken away. Its text may now be wrong, so the
 * agents do not keep quiet about it: they write a proposal, and a person decides. Other news (a
 * new clause, a mention, a search) waits on the page until it is unlocked.
 */
export function conflicting(reasons: Reason[], cited: Set<string>): Reason[] {
  return reasons.filter(
    (r) =>
      r.type === 'source_removed' ||
      ((r.type === 'modified' || r.type === 'removed') && typeof r.from === 'string' && cited.has(r.from)),
  );
}

/** The most reasons a page keeps while locked: past this, more of the same says nothing new. */
export const HELD_MAX = 200;

/** Reasons put together without repeats, the earlier first. */
export function mergeReasons(held: Reason[], more: Reason[], max = HELD_MAX): Reason[] {
  const seen = new Set<string>();
  const out: Reason[] = [];
  for (const r of [...held, ...more]) {
    const k = reasonKey(r);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(r);
  }
  return out.slice(0, max);
}

/**
 * A page is locked: keep why it would have been written. Returns how many changes it holds now.
 * Nothing is written; unlocking gives these back to the writer (approve.ts, setPageMode).
 */
export async function holdChanges(articleId: string, reasons: Reason[]): Promise<number> {
  return withLock(`ai-held:${articleId}`, async (tx) => {
    const [a] = await tx<{ ai_held: Reason[] }[]>`select ai_held from articles where id = ${articleId} for update`;
    const at = new Date().toISOString();
    const held = mergeReasons(
      a?.ai_held ?? [],
      reasons.map((r) => ({ ...r, at })),
    );
    await tx`update articles set ai_held = ${tx.json(held as never)} where id = ${articleId}`;
    return held.length;
  });
}

export interface KnownProposal {
  id: string;
  status: 'pending' | 'rejected';
  base_revision_id: string | null;
}

/**
 * A proposal already made from these very inputs: one rejected (whatever the page has become
 * since, the inputs are what a person said no to), or one waiting that was written against the
 * revision the page has now. Asked before any model is.
 */
export async function knownProposal(
  topicId: string,
  variantKey: string,
  inputHash: string,
  base: string | null,
): Promise<KnownProposal | undefined> {
  const rows = await sql<KnownProposal[]>`
    select id, status, base_revision_id from proposals
    where topic_id = ${topicId} and variant_key = ${variantKey} and status in ('pending', 'rejected')
      and (input_hash = ${inputHash} or ${inputHash} = any(input_hashes))
    order by (status = 'rejected') desc, created_at desc`;
  return rows.find((p) => p.status === 'rejected') ?? rows.find((p) => p.base_revision_id === base);
}

/**
 * The rejections (and reverts) of a page that still stand: those whose sources are at the
 * versions they were judged on. A new version of a source is the condition for a second look, so
 * a change turned down is proposed again only once what it rests on has changed.
 */
async function standingRejections(
  topicId: string,
  variantKey: string,
): Promise<Array<{ id: string; rejected: Rejection | null }>> {
  return sql<{ id: string; rejected: Rejection | null }[]>`
    select x.id, x.stats->'rejected' as rejected from proposals x
    where x.topic_id = ${topicId} and x.variant_key = ${variantKey} and x.status = 'rejected' and x.stats ? 'rejected'
      and not exists (
        select 1 from jsonb_to_recordset(x.sources) s(document_id text, version_id text)
        left join documents d on d.id = s.document_id
        where d.id is null or d.current_version_id is distinct from s.version_id)
    order by x.decided_at desc limit 50`;
}

/**
 * Whether a change brings back any claim a person turned down (or undid) while its sources still
 * stand: then a person decides again, even where the agents would publish at once.
 */
export async function repeatsRejected(
  topicId: string,
  variantKey: string,
  change: { added: Claim[]; removed: Claim[] },
): Promise<boolean> {
  if (change.added.length + change.removed.length === 0) return false;
  const rows = await standingRejections(topicId, variantKey);
  const added = new Set(rows.flatMap((r) => (r.rejected?.added ?? []).map((c) => c.key)));
  const removed = new Set(rows.flatMap((r) => (r.rejected?.removed ?? []).map((c) => c.key)));
  return change.added.some((c) => added.has(c.key)) || change.removed.some((c) => removed.has(c.key));
}

/** The usual reasons for turning a proposal down; 'other' asks for words of the reviewer's own. */
export const REJECT_CODES = ['inaccurate', 'unsupported', 'out_of_scope', 'worse', 'premature', 'other'] as const;
export type RejectCode = (typeof REJECT_CODES)[number];

/** What is kept with a rejected proposal (in its stats): the reason picked, and the claims it would have added and removed. 'reverted': a person undid a revision the agents published. */
export interface Rejection {
  code: RejectCode | 'reverted' | null;
  added: Array<Pick<Claim, 'key' | 'text'>>;
  removed: Array<Pick<Claim, 'key' | 'text'>>;
  /** A revert's reason, picked from the usual ones (api/edit.ts); `code` stays 'reverted'. */
  because?: RejectCode | null;
  /** The revision that reverted it: where the history shows the memory. */
  revert_id?: string;
  /** The writing instructions the undone text was written under (prompts.ts promptVersion). */
  recipe?: string | null;
}

/** The claims of a change, as a rejection keeps them. */
export const keptClaims = (change: { added: Claim[]; removed: Claim[] }) => ({
  added: change.added.slice(0, CLAIMS_KEPT).map(({ key, text }) => ({ key, text })),
  removed: change.removed.slice(0, CLAIMS_KEPT).map(({ key, text }) => ({ key, text })),
});

/** The reason as the writer is told it: the one picked, in the content language, then the reviewer's words. */
export const reasonText = (code: string | null | undefined, note: string, because?: string | null): string =>
  [code ? prompts.writer.rejectedWhy[code] : '', because ? prompts.writer.rejectedWhy[because] : '', note]
    .filter(Boolean)
    .join(' — ');

/** The most sentences of one rejection told to the writer: enough to recognise the change, not the page again. */
const CLAIMS_TOLD = 6;

/**
 * What people said when they turned down this page's proposals, the latest first: said to the writer
 * when it next writes the page. With each reason go the sentences that proposal would have added or
 * removed, so the writer does not bring the same claim back in other words of its own.
 */
export async function rejectionNotes(topicId: string, variantKey: string, max = 5): Promise<string[]> {
  const rows = await sql<{ note: string; rejected: Rejection | null }[]>`
    select decision_note as note, stats->'rejected' as rejected from proposals
    where topic_id = ${topicId} and variant_key = ${variantKey} and status = 'rejected'
    order by decided_at desc limit ${max}`;
  const notes = rows.flatMap((r) => {
    const reason = reasonText(r.rejected?.code, r.note, r.rejected?.because);
    const claims = [...(r.rejected?.added ?? []), ...(r.rejected?.removed ?? [])]
      .map((c) => c.text)
      .slice(0, CLAIMS_TOLD);
    return reason || claims.length ? [prompts.writer.rejected(reason || '—', claims)] : [];
  });
  return [...new Set(notes)];
}

/**
 * A rejected proposal this change repeats: one that added (and removed) the very claims this one
 * adds and removes, and nothing this one does not. Wording, citations and order do not count, so
 * the same change written another way is known again. A change with a claim nobody turned down is
 * new, and is proposed; the claims that were turned down before are pointed out to its reviewer.
 */
export async function similarRejected(
  topicId: string,
  variantKey: string,
  change: { added: Claim[]; removed: Claim[] },
): Promise<string | undefined> {
  if (change.added.length + change.removed.length === 0) return undefined;
  const rows = await standingRejections(topicId, variantKey);
  const added = new Set(rows.flatMap((r) => (r.rejected?.added ?? []).map((c) => c.key)));
  const removed = new Set(rows.flatMap((r) => (r.rejected?.removed ?? []).map((c) => c.key)));
  if (!change.added.every((c) => added.has(c.key)) || !change.removed.every((c) => removed.has(c.key)))
    return undefined;
  // The latest rejection that shares a claim with it: the one a person would recognise.
  const mine = new Set([...change.added, ...change.removed].map((c) => c.key));
  return (
    rows.find((r) => [...(r.rejected?.added ?? []), ...(r.rejected?.removed ?? [])].some((c) => mine.has(c.key)))?.id ??
    rows[0]?.id
  );
}

/** The agents published a revision of this page: a proposal still waiting there was written against what is gone. */
export async function supersedeWaiting(topicId: string, variantKey: string): Promise<number> {
  const rows =
    await sql`update proposals set status = 'superseded', decided_at = now() where topic_id = ${topicId} and variant_key = ${variantKey} and status = 'pending' returning id`;
  return rows.length;
}

/** Reasons that describe one draft, not why the page is being written: they end with that draft. */
const OF_ITS_DRAFT = new Set(['claims_held', 'section_locked']);

export type ProposeOutcome = 'proposed' | 'same as waiting' | 'rejected before' | 'similar to rejected';

/**
 * Keep what the writer would have published as a proposal. A text identical to one a person
 * rejected is not kept again, nor one identical to the proposal already waiting; either way the
 * inputs that led to it are remembered with it. A different text takes the place of the one
 * waiting, and carries its reasons on, so that the newer proposal says everything it answers.
 */
export async function propose(
  p: { draft: RevisionDraft; articleId: string | null; baseRevisionId: string | null; reasons: Reason[] },
  /** The agent that wrote it, and whether another perspective is to review it first (review/gate.ts). Stored with a new proposal only. */
  review: { author: { id: string; version: number } | null; important: unknown[] } = { author: null, important: [] },
): Promise<{ id: string; outcome: ProposeOutcome }> {
  const d = p.draft;
  const fp = fingerprint(d);
  return withLock(`proposal:${d.topic.id}:${d.variant.variant_key}`, async (tx) => {
    const remember = (id: string) => tx`
      update proposals set input_hashes = array_append(input_hashes, ${d.inputHash})
      where id = ${id} and input_hash <> ${d.inputHash} and not (${d.inputHash} = any(input_hashes))`;
    const same = await tx<{ id: string; status: string; base_revision_id: string | null; reasons: Reason[] }[]>`
      select id, status, base_revision_id, reasons from proposals
      where topic_id = ${d.topic.id} and variant_key = ${d.variant.variant_key} and fingerprint = ${fp} and status in ('pending', 'rejected')
      order by (status = 'rejected') desc, created_at desc`;
    const rejected = same.find((x) => x.status === 'rejected');
    if (rejected) {
      await remember(rejected.id);
      return { id: rejected.id, outcome: 'rejected before' as const };
    }
    // The same change in other words: the claims it adds and removes were all turned down before.
    const [base] = p.baseRevisionId
      ? await tx<
          { summary: string; body: string }[]
        >`select summary, body from revisions where id = ${p.baseRevisionId}`
      : [];
    const similar = await similarRejected(d.topic.id, d.variant.variant_key, claimChange(base ?? null, d));
    if (similar) {
      await remember(similar);
      return { id: similar, outcome: 'similar to rejected' as const };
    }
    const waiting = same.find((x) => x.status === 'pending' && x.base_revision_id === p.baseRevisionId);
    if (waiting) {
      await remember(waiting.id);
      await tx`update proposals set reasons = ${tx.json(mergeReasons(waiting.reasons, p.reasons) as never)} where id = ${waiting.id}`;
      return { id: waiting.id, outcome: 'same as waiting' as const };
    }
    const replaced = await tx<{ reasons: Reason[] }[]>`
      update proposals set status = 'superseded', decided_at = now()
      where topic_id = ${d.topic.id} and variant_key = ${d.variant.variant_key} and status = 'pending' returning reasons`;
    // What a reason says of the draft it came with (which of its lines failed, which locked sections it
    // would change) is not true of the draft that replaces it: carried on, a clean draft waited for a
    // person because an earlier one had lost lines to the verifier.
    const reasons = mergeReasons(
      replaced.flatMap((r) => r.reasons).filter((r) => !OF_ITS_DRAFT.has(String(r.type))),
      p.reasons,
    );
    const documentIds = [...new Set(d.documentIds)].sort();
    // The edition of each document that was in force when this was written: what a reviewer checks it against.
    const sources = await tx<{ document_id: string; version_id: string | null }[]>`
      select id as document_id, current_version_id as version_id from documents where id = any(${documentIds}) order by title`;
    const id = randomId('prp');
    await tx`
      insert into proposals (id, topic_id, variant_key, article_id, base_revision_id, title, summary, body, meta, evidence_segment_ids, evidence_document_ids,
                             required_audiences, level, page_status, links, aliases, change_kind, note, author_id, author_name, model, stats,
                             input_hash, fingerprint, reasons, sources, author_profile_id, author_profile_version, importance)
      values (${id}, ${d.topic.id}, ${d.variant.variant_key}, ${p.articleId}, ${p.baseRevisionId}, ${d.title}, ${d.summary}, ${d.body}, ${tx.json(d.meta as never)},
              ${d.evidenceIds}, ${documentIds}, ${d.variant.required_audiences}, ${d.variant.level}, ${d.status ?? 'published'},
              ${tx.json(d.links as never)}, ${d.aliases}, ${d.changeKind}, ${d.note}, ${d.author.id}, ${d.author.name}, ${d.model}, ${tx.json(d.stats as never)},
              ${d.inputHash}, ${fp}, ${tx.json(reasons as never)}, ${tx.json(sources as never)},
              ${review.author?.id ?? null}, ${review.author?.version ?? null}, ${tx.json(review.important as never)})`;
    return { id, outcome: 'proposed' as const };
  });
}
