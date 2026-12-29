/**
 * What people decide about the agents' work: approving or turning down a proposal, having it
 * written again, and setting a page's own mode (compile/proposals.ts says what the modes mean).
 *
 * Approving publishes the proposal exactly as the writer would have published it: the same
 * revision in the agent's name, with the links, names, citations and search entry that come
 * with it, and with the person who approved it recorded on it (meta.approved). It is the same
 * power as editing the page by hand, and is given to the same people (api/review.ts).
 *
 * A proposal is written against one revision of the page. If the page has moved on since (a
 * person edited it, a revision was restored), publishing it would quietly undo that, so it is
 * refused. The person is offered to have it written again: the writer then amends the page as
 * it is now, and keeps the lines people wrote, as it always does.
 */
import { sql, withLock } from '../db.ts';
import { indexArticle } from '../search/indexer.ts';
import { BAND, enqueueWrite } from '../tasks/schedule.ts';
import { randomId } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { normName } from '../util/text.ts';
import { changedHunks, claimChange, compose, hunksOf, type PageText } from './change.ts';
import { type HumanLine, type HumanRecord, standing, standingStale } from './human.ts';
import { recountInlinks } from './links.ts';
import { citedIds, extractLinks, markIds } from './markup.ts';
import {
  conflicting,
  fingerprint,
  keptClaims,
  mergeReasons,
  type PageMode,
  type RejectCode,
  type Rejection,
} from './proposals.ts';
import { storeRevision, syncConceptNames } from './write/publish.ts';

type Reason = Record<string, unknown>;
type Person = { id: string | null; name: string | null };

export interface ProposalRow {
  id: string;
  topic_id: string;
  variant_key: string;
  article_id: string | null;
  base_revision_id: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'superseded' | 'outdated';
  title: string;
  summary: string;
  body: string;
  meta: Record<string, unknown>;
  evidence_segment_ids: string[];
  evidence_document_ids: string[];
  required_audiences: string[];
  level: number;
  page_status: string;
  links: Array<{ target: string; topicId?: string | null }>;
  aliases: string[];
  change_kind: string;
  note: string;
  author_id: string | null;
  author_name: string | null;
  model: string | null;
  stats: Record<string, unknown>;
  input_hash: string;
  reasons: Reason[];
  sources: Array<{ document_id: string; version_id: string | null }>;
  created_at: Date;
  decided_by: string | null;
  decided_by_name: string | null;
  decided_at: Date | null;
  decision_note: string;
  revision_id: string | null;
}

export async function loadProposal(id: string): Promise<ProposalRow | undefined> {
  const [p] = await sql<ProposalRow[]>`select * from proposals where id = ${id}`;
  return p;
}

/** The revision the page shows now (null: there is no page yet), and its own mode. */
export async function pageNow(
  topicId: string,
  variantKey: string,
): Promise<{ articleId: string | null; current: string | null; mode: PageMode | null }> {
  const [a] = await sql<{ id: string; current_revision_id: string | null; ai_mode: PageMode | null }[]>`
    select id, current_revision_id, ai_mode from articles where topic_id = ${topicId} and variant_key = ${variantKey}`;
  return { articleId: a?.id ?? null, current: a?.current_revision_id ?? null, mode: a?.ai_mode ?? null };
}

/** A proposal written against a revision the page no longer shows. */
export const isStale = (p: Pick<ProposalRow, 'base_revision_id'>, current: string | null): boolean =>
  (p.base_revision_id ?? null) !== current;

export type Refusal = 'not_found' | 'decided' | 'stale' | 'locked' | 'nothing_taken' | 'evidence_changed';

/**
 * Passages the text cites that the page it replaces did not: their sources must not have moved
 * on under them since the proposal was written. A passage is good when it is in the version of
 * its source in force, or when that version is still the one the proposal was written from: a
 * page of changes, or a clause shown as it was before its amendment, cites an older edition on
 * purpose. A source amended since (and the passage gone from it) or removed would otherwise
 * publish what the source no longer says; the proposal is written again instead.
 */
export async function evidenceStands(
  text: Pick<PageText, 'summary' | 'body'>,
  base: Pick<PageText, 'summary' | 'body'> | null,
  sources: ProposalRow['sources'],
): Promise<boolean> {
  const had = new Set(base ? citedIds(`${base.summary}\n${base.body}`) : []);
  const fresh = [...new Set(citedIds(`${text.summary}\n${text.body}`).filter((id) => !had.has(id)))];
  if (fresh.length === 0) return true;
  const rows = await sql<{ id: string; document_id: string; current_version_id: string | null; in_force: boolean }[]>`
    select s.id, s.document_id, d.current_version_id,
           exists (select 1 from version_segments v where v.version_id = d.current_version_id and v.segment_id = s.id) as in_force
    from segments s join documents d on d.id = s.document_id where s.id = any(${fresh})`;
  // A passage whose source is gone.
  if (rows.length !== fresh.length) return false;
  const writtenFrom = new Set(sources.map((s) => `${s.document_id}@${s.version_id ?? ''}`));
  return rows.every((r) => r.in_force || writtenFrom.has(`${r.document_id}@${r.current_version_id ?? ''}`));
}
export type Outcome<T> = ({ ok: true } & T) | { ok: false; why: Refusal };

/** The page's revision a proposal is weighed against, with what a partial approval needs of it. */
interface BaseRevision extends PageText {
  meta: (HumanRecord & { amendments?: Array<{ id: string }> } & Record<string, unknown>) | null;
  evidence_segment_ids: string[];
  evidence_document_ids: string[];
}

export async function baseRevision(id: string | null): Promise<BaseRevision | null> {
  if (!id) return null;
  const [r] = await sql<
    BaseRevision[]
  >`select title, summary, body, meta, evidence_segment_ids, evidence_document_ids from revisions where id = ${id}`;
  return r ?? null;
}

/**
 * What a partial approval publishes: the hunks taken from the proposal, the rest as the page is.
 * Everything the text needs comes with it from the side it came from: the amendments its marks
 * point to, the passages it cites, its links, and the record of lines people wrote.
 */
async function partOf(p: ProposalRow, base: BaseRevision | null, take: Set<number>) {
  const text = compose(hunksOf(base, p), take);
  const live = new Set(markIds(text.body));
  const amendments = [
    ...new Map(
      [...(base?.meta?.amendments ?? []), ...((p.meta.amendments as Array<{ id: string }> | undefined) ?? [])].map(
        (m) => [m.id, m],
      ),
    ).values(),
  ].filter((m) => live.has(m.id));
  const pm = p.meta as HumanRecord;
  const lines = [
    ...new Map<string, HumanLine>(
      [...(base?.meta?.human?.lines ?? []), ...(pm.human?.lines ?? [])].map((l) => [l.h, l]),
    ).values(),
  ];
  const summaryBy = base && text.summary === base.summary ? base.meta?.human?.summary : pm.human?.summary;
  const human = standing({ human: { lines, ...(summaryBy ? { summary: summaryBy } : {}) } }, text.body);
  const stale = standingStale([...(base?.meta?.human_stale ?? []), ...(pm.human_stale ?? [])], human);
  const { human: _h, human_stale: _s, ...rest } = p.meta as Record<string, unknown>;
  // Links: the proposal's, then the page's own (as the links table has them), for the names the text still links to.
  const had = base
    ? await sql<
        { target_norm: string; target_text: string; to_topic_id: string | null }[]
      >`select l.target_norm, l.target_text, l.to_topic_id from links l join articles a on a.id = l.from_article_id where a.topic_id = ${p.topic_id} and a.variant_key = ${p.variant_key} and not l.named`
    : [];
  const known = new Map<string, string | null>([
    ...had.map((l) => [l.target_norm, l.to_topic_id] as const),
    ...p.links.map((l) => [normName(l.target), l.topicId ?? null] as const),
  ]);
  const links = [...new Map(extractLinks(text.body).map((l) => [normName(l.target), l])).entries()].map(
    ([norm, l]) => ({ target: l.target, topicId: known.get(norm) ?? null }),
  );
  const cited = new Set(citedIds(`${text.summary}\n${text.body}`));
  return {
    text: { ...text, title: text.title || p.title },
    meta: { ...rest, amendments, ...(human ? { human } : {}), ...(stale.length ? { human_stale: stale } : {}) },
    // What it rests on: both sides' evidence, and at least every passage it cites.
    evidenceIds: [...new Set([...p.evidence_segment_ids, ...(base?.evidence_segment_ids ?? []), ...cited])],
    documentIds: [...new Set([...p.evidence_document_ids, ...(base?.evidence_document_ids ?? [])])],
    links,
  };
}

/**
 * A proposal published by the publishing policy and not by anyone's approval (review/settle.ts):
 * the state its page takes, and what is recorded of it with the revision (`meta.settled`). Such a
 * revision names nobody as having approved it.
 */
export interface Settlement {
  status: 'published' | 'needs_review';
  record: Record<string, unknown>;
}

/**
 * Publish a proposal, whole or in part (`take`: the numbers of the changed hunks to publish, the
 * rest staying as the page has them; change.ts cuts them). Refused when it was decided already,
 * and when the page moved on since it was written (the check is made again where the revision is
 * stored, so a person saving an edit at the same moment is never written over). A locked page
 * may be published to: the lock keeps the agents from publishing, not the people who review them.
 * With `settled` the policy publishes it and nobody approved it: `by` is then recorded on the
 * proposal as who decided (nobody: the policy), and the caller has checked that the page is not locked.
 */
export async function approveProposal(
  id: string,
  by: Person,
  take?: number[],
  settled?: Settlement,
): Promise<Outcome<{ articleId: string; revisionId: string; seq: number; partial: boolean }>> {
  const p = await loadProposal(id);
  if (!p) return { ok: false, why: 'not_found' };
  if (p.status !== 'pending') return { ok: false, why: 'decided' };
  const page = await pageNow(p.topic_id, p.variant_key);
  if (isStale(p, page.current)) return { ok: false, why: 'stale' };
  const [topic] = await sql<
    { id: string; kind: string; name: string; document_id: string | null }[]
  >`select id, kind, name, document_id from topics where id = ${p.topic_id}`;
  if (!topic) return { ok: false, why: 'not_found' };
  let part: Awaited<ReturnType<typeof partOf>> | null = null;
  let share: { taken: number; of: number } | null = null;
  const base = await baseRevision(p.base_revision_id);
  if (take) {
    const changed = changedHunks(hunksOf(base, p));
    const chosen = new Set(take.filter((i) => changed.includes(i)));
    if (chosen.size === 0) return { ok: false, why: 'nothing_taken' };
    if (chosen.size < changed.length) {
      part = await partOf(p, base, chosen);
      if (!part.text.body.trim()) return { ok: false, why: 'nothing_taken' };
      share = { taken: chosen.size, of: changed.length };
    }
  }
  // Checked last, just before publishing: what the text newly rests on is still what its sources say.
  if (!(await evidenceStands(part?.text ?? p, base, p.sources ?? []))) return { ok: false, why: 'evidence_changed' };

  // Taken first, so that two people approving at once publish it once.
  const at = new Date().toISOString();
  const taken = await sql`
    update proposals set status = 'approved', decided_by = ${by.id}, decided_by_name = ${by.name}, decided_at = ${at}
    where id = ${id} and status = 'pending' returning id`;
  if (taken.length === 0) return { ok: false, why: 'decided' };
  const giveBack = () =>
    sql`update proposals set status = 'pending', decided_by = null, decided_by_name = null, decided_at = null where id = ${id} and status = 'approved' and revision_id is null`;

  const before = page.articleId
    ? (
        await sql<
          { to_topic_id: string | null }[]
        >`select to_topic_id from links where from_article_id = ${page.articleId}`
      ).map((l) => l.to_topic_id)
    : [];
  let stored: Awaited<ReturnType<typeof storeRevision>>;
  try {
    stored = await storeRevision({
      topic: { id: topic.id, kind: topic.kind as never, name: topic.name },
      variant: { variant_key: p.variant_key, required_audiences: p.required_audiences, level: p.level },
      title: part?.text.title ?? p.title,
      summary: part?.text.summary ?? p.summary,
      body: part?.text.body ?? p.body,
      meta: {
        ...(part?.meta ?? p.meta),
        ...(settled
          ? { settled: { at, proposal_id: p.id, ...settled.record } }
          : { approved: { by: by.id, by_name: by.name, at, proposal_id: p.id, ...(share ? { partial: share } : {}) } }),
      },
      evidenceIds: part?.evidenceIds ?? p.evidence_segment_ids,
      documentIds: part?.documentIds ?? p.evidence_document_ids,
      // Taken in part, the page is not what these inputs give: the writer may look at it again.
      inputHash: share ? `${p.input_hash}~part` : p.input_hash,
      changeKind: p.change_kind,
      note: p.note,
      author: { type: 'agent', id: p.author_id, name: p.author_name },
      model: p.model,
      stats: p.stats,
      // A person read it: what the writer doubted about its own draft has been looked at. Published
      // by the policy with nobody having read it, the page keeps the state its writer gave it.
      status: settled ? settled.status : 'published',
      links: part?.links ?? p.links,
      aliases: p.aliases,
      ifCurrent: p.base_revision_id ?? null,
    });
  } catch (e) {
    await giveBack();
    throw e;
  }
  if (!stored) {
    await giveBack();
    return { ok: false, why: 'stale' };
  }
  await sql`update proposals set revision_id = ${stored.revisionId}, article_id = ${stored.articleId} where id = ${id}`;

  // What publishing does besides storing, as the writer does it. The revision stands whatever becomes of these.
  try {
    await recountInlinks([
      ...new Set([...before, ...(part?.links ?? p.links).map((l) => l.topicId)].filter((x): x is string => !!x)),
    ]);
    await indexArticle(stored.articleId);
    const involved =
      topic.kind === 'section' && topic.document_id
        ? [topic.document_id]
        : topic.kind === 'concept'
          ? p.evidence_document_ids
          : [];
    for (const d of involved) await syncConceptNames(d);
  } catch (e) {
    log.warn('an approved proposal was published, but its page is not up to date in search or links', {
      proposal: id,
      error: errorMessage(e),
    });
  }
  log.info('proposal approved', {
    proposal: id,
    article: stored.articleId,
    seq: stored.seq,
    by: by.id,
    ...(share ?? {}),
  });
  return { ok: true, articleId: stored.articleId, revisionId: stored.revisionId, seq: stored.seq, partial: !!share };
}

/**
 * Turn a proposal down: one of the usual reasons (`code`), words of the reviewer's own, or both.
 * The reason is kept with it, shown in the history, and given to the writer next time; so are the
 * claims it would have added and removed, by which the same change is known again in other words
 * (proposals.ts, similarRejected).
 */
export async function rejectProposal(
  id: string,
  by: Person,
  reason: string,
  code: RejectCode | null = null,
): Promise<Outcome<object>> {
  const p = await loadProposal(id);
  if (!p) return { ok: false, why: 'not_found' };
  const rejected: Rejection = { code, ...keptClaims(claimChange(await baseRevision(p.base_revision_id), p)) };
  const done = await sql`
    update proposals set status = 'rejected', decided_by = ${by.id}, decided_by_name = ${by.name}, decided_at = now(), decision_note = ${reason},
                         stats = stats || ${sql.json({ rejected } as never)}
    where id = ${id} and status = 'pending' returning id`;
  if (done.length === 0) return { ok: false, why: 'decided' };
  log.info('proposal rejected', { proposal: id, by: by.id });
  return { ok: true };
}

/**
 * A person undid revisions the agents published (restored an earlier one). The change undone is
 * kept as a rejected proposal: its inputs are not written up again, its claims are not brought
 * back while its sources stand (proposals.ts), and the person's reason is told to the writer.
 * Returns the id kept, or null when there was nothing of the agents' to remember.
 */
export async function rememberUndone(p: {
  articleId: string;
  undoneId: string;
  restoredSeq: number;
  by: Person;
  reason: string;
  code?: RejectCode | null;
  revertId?: string;
}): Promise<string | null> {
  const [a] = await sql<{ topic_id: string; variant_key: string; required_audiences: string[]; level: number }[]>`
    select topic_id, variant_key, required_audiences, level from articles where id = ${p.articleId}`;
  const [undone] = await sql<
    Array<
      PageText & {
        id: string;
        seq: number;
        meta: Record<string, unknown>;
        evidence_segment_ids: string[];
        evidence_document_ids: string[];
        change_kind: string;
        note: string;
        author_id: string | null;
        author_name: string | null;
        model: string | null;
        stats: Record<string, unknown>;
        input_hash: string;
      }
    >
  >`
    select id, seq, title, summary, body, meta, evidence_segment_ids, evidence_document_ids, change_kind, note, author_id, author_name, model, stats, input_hash
    from revisions where id = ${p.undoneId}`;
  const [restored] = await sql<
    Array<PageText & { id: string }>
  >`select id, title, summary, body from revisions where article_id = ${p.articleId} and seq = ${p.restoredSeq}`;
  if (!a || !undone || !restored) return null;
  const [agents] = await sql<{ n: number }[]>`
    select count(*)::int as n from revisions where article_id = ${p.articleId} and seq > ${p.restoredSeq} and seq <= ${undone.seq} and author_type = 'agent'`;
  if (!agents?.n) return null;
  const change = claimChange(restored, undone);
  if (change.added.length + change.removed.length === 0) return null;
  // Why, as picked from the usual reasons; the revision that reverted it; the instructions the undone text was written under.
  // Its sources at their editions are the condition for a second look (proposals.ts standingRejections).
  const recipe = typeof undone.stats?.prompt_version === 'string' ? undone.stats.prompt_version : null;
  const rejected: Rejection = {
    code: 'reverted',
    ...keptClaims(change),
    because: p.code ?? null,
    ...(p.revertId ? { revert_id: p.revertId } : {}),
    recipe,
  };
  const sources = await sql<{ document_id: string; version_id: string | null }[]>`
    select id as document_id, current_version_id as version_id from documents where id = any(${undone.evidence_document_ids}) order by title`;
  const id = randomId('prp');
  await sql`
    insert into proposals (id, topic_id, variant_key, article_id, base_revision_id, title, summary, body, meta, evidence_segment_ids, evidence_document_ids,
                           required_audiences, level, page_status, links, aliases, change_kind, note, author_id, author_name, model, stats,
                           input_hash, fingerprint, reasons, sources, status, decided_by, decided_by_name, decided_at, decision_note)
    values (${id}, ${a.topic_id}, ${a.variant_key}, ${p.articleId}, ${restored.id}, ${undone.title}, ${undone.summary}, ${undone.body}, ${sql.json(undone.meta as never)},
            ${undone.evidence_segment_ids}, ${undone.evidence_document_ids}, ${a.required_audiences}, ${a.level}, 'published', '[]', '{}',
            ${undone.change_kind}, ${undone.note}, ${undone.author_id}, ${undone.author_name}, ${undone.model}, ${sql.json({ ...undone.stats, rejected } as never)},
            ${undone.input_hash}, ${fingerprint(undone)}, '[]', ${sql.json(sources as never)}, 'rejected', ${p.by.id}, ${p.by.name}, now(), ${p.reason})`;
  log.info('an undone revision is remembered', { article: p.articleId, revision: undone.id, proposal: id });
  return id;
}

/**
 * A revert undone: what it had undone is back on the page, by a person's choice, so the memory it
 * left the agents (rememberUndone) no longer holds. Lifted are the memories of the reverts now undone
 * (after `restoredSeq`) whose restored text is older than the text restored now, that is, the
 * restored text has (some of) what they had undone again. Kept as 'outdated', with who lifted it.
 */
export async function liftUndone(p: {
  articleId: string;
  restoredSeq: number;
  by: Person;
  revisionId: string;
}): Promise<number> {
  const lifted = { by: p.by.id, by_name: p.by.name, at: new Date().toISOString(), revision_id: p.revisionId };
  const done = await sql<{ id: string }[]>`
    update proposals x set status = 'outdated', stats = x.stats || ${sql.json({ lifted } as never)}
    from revisions undoing, revisions restored
    where x.article_id = ${p.articleId} and x.status = 'rejected' and x.stats->'rejected'->>'code' = 'reverted'
      and undoing.article_id = ${p.articleId} and undoing.id = x.stats->'rejected'->>'revert_id' and undoing.seq > ${p.restoredSeq}
      and restored.id = x.base_revision_id and restored.seq < ${p.restoredSeq}
    returning x.id`;
  if (done.length) log.info("a revert's memory is lifted", { article: p.articleId, proposals: done.map((r) => r.id) });
  return done.length;
}

/**
 * Put a waiting proposal aside to decide later, with a note (null: take it up again). It stays
 * waiting, and still gives way to a newer proposal or a revision as any waiting proposal does.
 */
export async function holdProposal(id: string, by: Person, note: string | null): Promise<Outcome<object>> {
  const hold = note === null ? null : { by: by.id, by_name: by.name, at: new Date().toISOString(), note };
  const done = await sql`
    update proposals set stats = ${hold ? sql`stats || ${sql.json({ hold } as never)}` : sql`stats - 'hold'`}
    where id = ${id} and status = 'pending' returning id`;
  if (done.length === 0) return { ok: false, why: (await loadProposal(id)) ? 'decided' : 'not_found' };
  log.info(hold ? 'proposal held' : 'proposal taken up again', { proposal: id, by: by.id });
  return { ok: true };
}

/** Reasons put back on a topic: as they were given, without who sent the pass or when it was held. */
const asTopicReasons = (reasons: Reason[]): Reason[] =>
  reasons.filter((r) => r.type !== 'ordered' && r.type !== 'patrol').map(({ at: _at, ...r }) => r);

/**
 * Give these reasons back to the writer of a topic, and have it written. A person is waiting for
 * it: it is queued with the corrections, and a concept is not held back to gather more news.
 */
async function askAgain(topicId: string, reasons: Reason[]): Promise<void> {
  const back = asTopicReasons(reasons);
  await sql`update topics set dirty = true, updated_at = now(), dirty_reasons = dirty_reasons || ${sql.json(back as never)} where id = ${topicId}`;
  await enqueueWrite(topicId, {}, { band: BAND.correct });
}

/**
 * Have a waiting proposal written again against the page as it is now: the answer to a proposal
 * the page moved on from. It is set aside, and what it answered goes back to the writer.
 */
export async function redoProposal(id: string): Promise<Outcome<object>> {
  const p = await loadProposal(id);
  if (!p) return { ok: false, why: 'not_found' };
  const page = await pageNow(p.topic_id, p.variant_key);
  // A locked page is written again only for what put it at odds with its sources: anything else the writer would only hold.
  if (page.mode === 'locked') {
    const now = await baseRevision(page.current);
    if (conflicting(p.reasons, new Set(citedIds(`${now?.summary ?? ''}\n${now?.body ?? ''}`))).length === 0)
      return { ok: false, why: 'locked' };
  }
  const done =
    await sql`update proposals set status = 'outdated', decided_at = now() where id = ${id} and status = 'pending' returning id`;
  if (done.length === 0) return { ok: false, why: 'decided' };
  await askAgain(p.topic_id, p.reasons);
  return { ok: true };
}

/**
 * Set a page's own mode (null: follow its collections and the wiki). Locking sets aside what
 * waits for review and keeps why it was written, except a proposal answering a source that
 * changed under the page (a review request: the lock does not silence it); unlocking gives
 * everything kept back to the writer, which then writes the page (and publishes or proposes, as
 * the page's mode now says). Returns how many changes went back to the writer.
 */
export async function setPageMode(
  articleId: string,
  mode: PageMode | null,
  by: Person,
): Promise<Outcome<{ released: number }>> {
  const result = await withLock(`ai-held:${articleId}`, async (tx) => {
    const [a] = await tx<{ topic_id: string; variant_key: string; ai_mode: PageMode | null; ai_held: Reason[] }[]>`
      select topic_id, variant_key, ai_mode, ai_held from articles where id = ${articleId} for update`;
    if (!a) return undefined;
    await tx`update articles set ai_mode = ${mode}, ai_mode_by = ${by.id}, ai_mode_at = now() where id = ${articleId}`;
    if (mode === 'locked' && a.ai_mode !== 'locked') {
      const [cur] = await tx<
        { summary: string; body: string }[]
      >`select r.summary, r.body from articles x join revisions r on r.id = x.current_revision_id where x.id = ${articleId}`;
      const cited = new Set(citedIds(`${cur?.summary ?? ''}\n${cur?.body ?? ''}`));
      const pending = await tx<{ id: string; reasons: Reason[] }[]>`
        select id, reasons from proposals where topic_id = ${a.topic_id} and variant_key = ${a.variant_key} and status = 'pending'`;
      const aside = pending.filter((w) => conflicting(w.reasons, cited).length === 0);
      if (aside.length)
        await tx`update proposals set status = 'outdated', decided_at = now() where id = any(${aside.map((w) => w.id)})`;
      const held = mergeReasons(
        a.ai_held,
        aside.flatMap((w) => w.reasons),
      );
      await tx`update articles set ai_held = ${tx.json(held as never)} where id = ${articleId}`;
      return { topicId: a.topic_id, release: null };
    }
    if (a.ai_mode === 'locked' && mode !== 'locked') {
      await tx`update articles set ai_held = '[]' where id = ${articleId}`;
      return { topicId: a.topic_id, release: a.ai_held };
    }
    return { topicId: a.topic_id, release: null };
  });
  if (!result) return { ok: false, why: 'not_found' };
  // Unlocked: the writer looks at the page again even when nothing was kept, since what it
  // writes from may have changed in ways no reason records (a new model, a new recipe).
  if (result.release) await askAgain(result.topicId, result.release);
  log.info('page mode set', { article: articleId, mode, by: by.id });
  return { ok: true, released: result.release?.length ?? 0 };
}
