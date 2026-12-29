/**
 * Section pages that the rule for pages (page-rule.ts) would not make now, and folding them into
 * their document's overview.
 *
 * Pages planned under an earlier rule stay as they are: nothing is retired or removed by the
 * agents. `reviewSections` plans each document again from scratch (plan.ts, planAgain), without
 * changing anything, and finds the section pages the new plan would not have made: those no page
 * of the new plan covers for the most part. With `propose`, each becomes a proposal to fold it
 * into the overview (editorial_decisions, action 'fold'), for an administrator to accept or
 * dismiss as a merge of concepts is (editorial.ts). Accepted, `foldIntoOverview`:
 *
 *   - gives the overview the page's own passages, as passages it holds (origin 'outline'), and
 *     records the page as a block the overview holds under the page's name (plan_decisions), so
 *     that the overview, written again, has a part with that heading;
 *   - withdraws the page (topics.status 'merged', merged_into the overview), so that its address
 *     leads to the overview at that part, and links to it follow;
 *   - takes it out of the search index. Nothing is deleted: its history stays with it.
 *
 * Dismissed, the proposal stays as a record, and the same page is not proposed again until its
 * passages change or the rule does (the fingerprint). One proposal waits per page: a page planned
 * again while its proposal waits has that proposal brought up to date, not a second one.
 */
import { words } from '../content/index.ts';
import { sql } from '../db.ts';
import { writerModel } from '../llm/client.ts';
import { indexArticle } from '../search/indexer.ts';
import { onlyNamed } from '../segment/annex.ts';
import { enqueueWrite } from '../tasks/schedule.ts';
import { randomId, sha256 } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { normName } from '../util/text.ts';
import { recountInlinks, relink } from './links.ts';
import { type Decision, PAGE_RULE_VERSION, type Why } from './page-rule.ts';
import { planAgain } from './plan.ts';

/** A page of the new plan covering at least this share of a section page's own text keeps the section. */
export const KEPT_SHARE = 0.5;

export interface SectionReview {
  topic_id: string;
  name: string;
  tokens: number;
  /** Whether the new plan would make a page of most of it, and which. */
  kept: boolean;
  by?: string;
  /** Otherwise why not: the decision on the block that holds most of it, or 'unplaced' when no block does. */
  why?: Why | 'unplaced';
  reason?: string;
}

export interface DocumentReview {
  document_id: string;
  title: string;
  sections: SectionReview[];
  /** What the new plan would make. */
  pages: string[];
  blocks: number;
  held_by_overview: number;
}

export interface Own {
  id: string;
  name: string;
  segments: string[];
}

/**
 * Which of these section pages the new plan keeps. Pure: `tokens` gives a passage's length;
 * `pages` and `decisions` are what planAgain returned.
 */
export function compareSections(
  own: Own[],
  pages: Array<{ title: string; segments: string[] }>,
  decisions: Decision[],
  tokens: (id: string) => number,
): SectionReview[] {
  const sum = (ids: Iterable<string>) => [...ids].reduce((n, id) => n + tokens(id), 0);
  return own.map((s) => {
    const total = sum(s.segments);
    const mine = new Set(s.segments);
    const best = <T extends { segments: string[] }>(list: T[]) =>
      list
        .map((x) => ({ x, share: total ? sum(x.segments.filter((id) => mine.has(id))) / total : 0 }))
        .sort((a, b) => b.share - a.share)[0];
    const page = best(pages);
    if (page && page.share >= KEPT_SHARE)
      return { topic_id: s.id, name: s.name, tokens: total, kept: true, by: page.x.title };
    const block = best(decisions.map((d) => ({ segments: d.block.passages.map((p) => p.id), d })));
    if (!block || block.share === 0)
      return { topic_id: s.id, name: s.name, tokens: total, kept: false, why: 'unplaced' as const };
    const { d } = block.x;
    return {
      topic_id: s.id,
      name: s.name,
      tokens: total,
      kept: false,
      why: d.why,
      reason: d.block.reason || d.block.title,
    };
  });
}

/**
 * Plan each document again and compare (one model call per window of each document, and a memo
 * for a version that has none). With `propose`, record a fold proposal for each section page the
 * new plan would not make; a proposal already asked under the same fingerprint is not repeated.
 */
export async function reviewSections(
  documentIds: string[],
  o: { propose?: boolean; taskId?: string } = {},
): Promise<{ documents: DocumentReview[]; proposed: number }> {
  const documents: DocumentReview[] = [];
  let proposed = 0;
  for (const documentId of documentIds) {
    const [doc] = await sql<{ title: string }[]>`select title from documents where id = ${documentId}`;
    if (!doc) continue;
    const rows = await sql<{ id: string; name: string; segments: string[] }[]>`
      select t.id, t.name, coalesce(array_agg(te.segment_id order by te.segment_id) filter (where te.origin <> 'context'), '{}') as segments
      from topics t left join topic_evidence te on te.topic_id = t.id
      where t.kind = 'section' and t.status = 'active' and t.document_id = ${documentId} group by t.id, t.name order by t.created_at, t.id`;
    let plan: Awaited<ReturnType<typeof planAgain>>;
    try {
      plan = await planAgain(documentId, o.taskId);
    } catch (e) {
      log.warn('document not planned again for the review', { document: documentId, error: errorMessage(e) });
      continue;
    }
    if (!plan) continue;
    const ids = [
      ...new Set([
        ...rows.flatMap((r) => r.segments),
        ...plan.decisions.flatMap((d) => d.block.passages.map((p) => p.id)),
      ]),
    ];
    const length = new Map(
      (await sql<{ id: string; tokens: number }[]>`select id, tokens from segments where id = any(${ids})`).map((r) => [
        r.id,
        r.tokens,
      ]),
    );
    const sections = compareSections(rows, plan.pages, plan.decisions, (id) => length.get(id) ?? 0);
    documents.push({
      document_id: documentId,
      title: doc.title,
      sections,
      pages: plan.pages.map((p) => p.title),
      blocks: plan.decisions.length,
      held_by_overview: plan.held.length,
    });
    if (o.propose) {
      for (const s of sections.filter((x) => !x.kept)) {
        if (await proposeFold(documentId, plan.versionId, rows.find((r) => r.id === s.topic_id)!, s)) proposed++;
      }
    }
  }
  return { documents, proposed };
}

/**
 * Record one fold proposal. False when the overview is missing, when the same proposal was asked
 * before, or when one already waits for the page: that one is brought up to this reading (rule,
 * passages, reason) instead, keeping its place, so the administrator is never asked twice.
 */
export async function proposeFold(
  documentId: string,
  versionId: string,
  own: Own,
  review: SectionReview,
): Promise<boolean> {
  const [overview] = await sql<
    { id: string }[]
  >`select id from topics where kind = 'doc' and document_id = ${documentId} and status = 'active'`;
  if (!overview) return false;
  const [revision] = await sql<
    { id: string }[]
  >`select current_revision_id as id from articles where topic_id = ${own.id} and status <> 'retired' and current_revision_id is not null limit 1`;
  const key = `fold:${own.id}`;
  const fingerprint = sha256(JSON.stringify(['fold', own.id, [...own.segments].sort(), PAGE_RULE_VERSION]));
  const raised = sql.json([{ start: 'page_rule', topic_id: own.id, document_id: documentId }] as never);
  const params = sql.json({ rule: PAGE_RULE_VERSION } as never);
  const answers = sql.json({ why: review.why } as never);
  const reason = (review.reason ?? '').slice(0, 400);
  const revisions = revision ? [revision.id] : [];
  // The fingerprint is unique: another record already holding it (this reading, answered before) leaves the waiting one as it is.
  const waiting = await sql`
    with open as (
      select id from editorial_decisions where action = 'fold' and candidate_key = ${key} and status = 'proposed' order by created_at desc, id limit 1)
    update editorial_decisions
    set fingerprint = ${fingerprint}, raised = ${raised}, params = ${params}, answers = ${answers}, documents = ${[documentId]}, segments = ${own.segments},
        pages = ${[own.id, overview.id]}, versions = ${[versionId]}, revisions = ${revisions}, title = ${own.name}, reason = ${reason},
        targets = ${[own.id, overview.id]}, model = ${writerModel() || null}
    where id = (select id from open)
      and not exists (select 1 from editorial_decisions o where o.fingerprint = ${fingerprint} and o.id <> (select id from open))
    returning id`;
  if (waiting.length) return false;
  if (
    (
      await sql`select 1 from editorial_decisions where action = 'fold' and candidate_key = ${key} and status = 'proposed' limit 1`
    ).length
  )
    return false;
  const rows = await sql`
    insert into editorial_decisions (id, candidate_key, fingerprint, raised, params, answers, documents, segments, pages, versions, revisions, action, title, subject, reason, targets, status, model)
    values (${randomId('edd')}, ${key}, ${fingerprint}, ${raised}, ${params}, ${answers}, ${[documentId]}, ${own.segments}, ${[own.id, overview.id]}, ${[versionId]}, ${revisions},
            'fold', ${own.name}, '', ${reason}, ${[own.id, overview.id]}, 'proposed', ${writerModel() || null})
    on conflict (fingerprint) do nothing returning id`;
  return rows.length > 0;
}

/**
 * Section pages written from the titles of appendices whose text their file does not have (segment/annex.ts), each
 * proposed to be folded: planned before such a title was told from an appendix, they say of a table only that there
 * is one. No document is planned again for it. Returns how many were proposed.
 */
export async function proposeUntold(): Promise<number> {
  const rows = await sql<
    {
      id: string;
      name: string;
      document_id: string;
      version_id: string;
      segments: string[];
      texts: string[];
      tokens: number;
    }[]
  >`
    select t.id, t.name, t.document_id, d.current_version_id as version_id, array_agg(s.id) as segments, array_agg(s.text) as texts,
           sum(s.tokens)::int as tokens
    from topics t join documents d on d.id = t.document_id join topic_evidence te on te.topic_id = t.id and te.origin <> 'context'
    join segments s on s.id = te.segment_id
    where t.kind = 'section' and t.status = 'active' and d.current_version_id is not null and t.space_id is null
    group by t.id, d.current_version_id having bool_and(s.kind = 'appendix')`;
  let proposed = 0;
  for (const r of rows.filter((x) => x.texts.every(onlyNamed)))
    if (
      await proposeFold(r.document_id, r.version_id, r, {
        topic_id: r.id,
        name: r.name,
        tokens: r.tokens,
        kept: false,
        why: 'aside',
        reason: words.note.titleOnly,
      })
    )
      proposed++;
  return proposed;
}

/**
 * Fold a section page into its document's overview (see above). Undefined when the page is no
 * longer an active section, or its document has no overview.
 */
export async function foldIntoOverview(
  sectionId: string,
  opts: { write?: boolean } = {},
): Promise<{ into: string } | undefined> {
  const folded = await sql.begin(async (tx) => {
    const [section] = await tx<{ id: string; name: string; document_id: string }[]>`
      select id, name, document_id from topics where id = ${sectionId} and kind = 'section' and status = 'active' for update`;
    if (!section) return null;
    const [overview] = await tx<{ id: string; version_id: string | null }[]>`
      select t.id, d.current_version_id as version_id from topics t join documents d on d.id = t.document_id
      where t.kind = 'doc' and t.document_id = ${section.document_id} and t.status = 'active' for update of t`;
    if (!overview) return null;
    const own = await tx<{ segment_id: string; tokens: number }[]>`
      select te.segment_id, s.tokens from topic_evidence te join segments s on s.id = te.segment_id
      where te.topic_id = ${section.id} and te.origin <> 'context' order by te.segment_id`;
    await tx`insert into topic_evidence (topic_id, segment_id, document_id, origin)
             select ${overview.id}, segment_id, document_id, 'outline' from topic_evidence where topic_id = ${section.id} and origin <> 'context' on conflict do nothing`;
    await tx`delete from topic_evidence where topic_id = ${section.id}`;
    // The overview, written again, gives the page's passages a part under the page's name: where its address now leads.
    await tx`
      insert into plan_decisions (document_id, version_id, rule, title, segments, tokens, page, why, reason)
      values (${section.document_id}, ${overview.version_id ?? ''}, ${PAGE_RULE_VERSION}, ${section.name}, ${own.map((r) => r.segment_id)},
              ${own.reduce((n, r) => n + r.tokens, 0)}, false, 'overview', 'folded')`;
    await tx`delete from topic_relations where topic_id = ${section.id} or related_id = ${section.id}`;
    await tx`update pins set topic_id = ${overview.id} where topic_id = ${section.id}`;
    await tx`update links set to_topic_id = ${overview.id} where to_topic_id = ${section.id}`;
    await tx`update topics set status = 'merged', merged_into = ${overview.id}, dirty = false, dirty_reasons = '[]', held_at = null, updated_at = now() where id = ${section.id}`;
    const pages = await tx<
      { id: string }[]
    >`update articles set status = 'retired', updated_at = now() where topic_id = ${section.id} and status <> 'retired' returning id`;
    // Until the overview is written again, it answers to the page's names too, so that links and searches by them reach it at once.
    // A name goes only to a page all of whose readers could read the withdrawn page it was a name of
    // (every source it rested on): a name alone tells that a source exists.
    await tx`insert into article_names (article_id, name, norm, kind)
             select distinct on (a.id, n.norm) a.id, n.name, n.norm, 'alias'
             from articles a cross join article_names n join articles x on x.id = n.article_id
             where a.topic_id = ${overview.id} and a.status <> 'retired'
               and n.article_id = any(${pages.map((p) => p.id)}) and n.kind in ('title', 'alias')
               and x.level <= a.level
               and not exists (select 1 from unnest(x.required_audiences) r(aud) left join audiences au on au.id = r.aud
                               where not (r.aud = any(a.required_audiences)) and not coalesce('all' = any(au.principals), false))
             on conflict do nothing`;
    await tx`
      update topics set dirty = true, updated_at = now(),
        dirty_reasons = dirty_reasons || ${tx.json([{ type: 'folded', name: section.name, from: section.id }] as never)}
      where id = ${overview.id}`;
    return { name: section.name, into: overview.id, pages: pages.map((p) => p.id) };
  });
  if (!folded) return undefined;
  log.info('section page folded into the overview', {
    section: sectionId,
    into: folded.into,
    pages: folded.pages.length,
  });
  for (const id of folded.pages)
    await indexArticle(id).catch((e) =>
      log.warn('withdrawn page not taken out of the index', { article: id, error: errorMessage(e) }),
    );
  // Links by the page's names follow the page that answers to them now; those repointed above are counted again.
  await relink({ topicIds: [sectionId], norms: [normName(folded.name)] });
  await recountInlinks([sectionId, folded.into]);
  // Several folds into one overview at once write it once, after the last (opts.write false; the caller queues it).
  if (opts.write !== false) await enqueueWrite(folded.into);
  return { into: folded.into };
}

export type FoldAnswer = 'accepted' | 'dismissed' | 'missing' | 'decided' | 'gone';

/**
 * A person's answer to a fold proposal, as to a merge (editorial.ts, decideMerge): claimed first,
 * so that two people answering at once do not both act on it. `gone`: the page is no longer an
 * active section, or its document has no overview any more; nothing was done.
 */
export async function decideFold(
  decisionId: string,
  accept: boolean,
  by: string,
  opts: { write?: boolean } = {},
): Promise<FoldAnswer> {
  const [d] = await sql<
    { action: string; targets: string[] }[]
  >`select action, targets from editorial_decisions where id = ${decisionId}`;
  if (d?.action !== 'fold') return 'missing';
  const claimed = await sql`
    update editorial_decisions set status = ${accept ? 'accepted' : 'dismissed'}, decided_by = ${by}, decided_at = now()
    where id = ${decisionId} and status = 'proposed' returning id`;
  if (claimed.length === 0) return 'decided';
  if (!accept) return 'dismissed';
  const done = d.targets[0] ? await foldIntoOverview(d.targets[0], opts) : undefined;
  if (!done) {
    await sql`update editorial_decisions set status = 'refused', refusal = 'gone' where id = ${decisionId}`;
    return 'gone';
  }
  await sql`update editorial_decisions set topic_id = ${done.into} where id = ${decisionId}`;
  return 'accepted';
}
