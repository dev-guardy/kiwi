import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { profileLines } from '../ingest/profile.ts';
import { chatJson } from '../llm/client.ts';
import { indexArticle } from '../search/indexer.ts';
import { enqueueWrite, MORE_REASONS_KEPT } from '../tasks/schedule.ts';
import { randomId } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { normName } from '../util/text.ts';
import { relink } from './links.ts';
import { subjectsApart } from './mention-gate.ts';

export interface ConceptProposal {
  name: string;
  aliases: string[];
  summary: string;
  segmentIds: string[];
}

const Decisions = z.object({
  decisions: z.array(z.object({ item: z.number().int(), match: z.number().int().nullable() })),
});

/**
 * Attach concept proposals from one document to the global concept registry.
 *
 * Resolution runs with full visibility of every concept regardless of who may
 * read it: an editor that cannot see a restricted page would create a duplicate
 * of it. Only names are compared here, and nothing from this step is shown to
 * readers.
 *
 * A name that is the title of a source of the wiki may be that source, whose page is its overview:
 * a document never makes a concept of its own title, and another's title is a candidate like a
 * concept's name (below), a match leaving the proposal without a page of its own.
 *
 * Order of evidence: an exact name match is taken as is; candidates are put to the model,
 * which is told to answer "different" when unsure; the rest are new. A candidate is a
 * concept with a similar name, or one that already rests on the passages the proposal was
 * taken from: a document read a second time is outlined a second time, and the same clauses
 * come back under another name ("당직근무", then "당직"). Names alone would make that a second
 * concept with the first one's page beside it. Creation races are settled by a unique index,
 * not by locking.
 */

/** How alike two names must be (trigram similarity, 0 to 1) for one to be a candidate for the other. */
export const NAME_NEAR = 0.35;
/**
 * Passages in common that make a concept a candidate whatever it is called: at least two, and
 * at least half of the proposal's. One passage in common says nothing: a definitions clause
 * defines a dozen terms, and each is its own concept.
 */
export const SHARED_PASSAGES_MIN = 2;
export const SHARED_PASSAGES_SHARE = 0.5;
/** How a candidate that is a source of the wiki, not a concept, is told apart: its id is this and the document's. */
const SOURCE = 'source:';
/** Candidates shown to the model for one proposal. */
const CANDIDATES = 4;
/** How much of a passage the model is shown to tell what a name stands for. */
const PASSAGE_SHOWN = 240;

/** Whether a concept that rests on `shared` of a proposal's `of` passages is a candidate for being the same concept. */
export const restsOnSame = (shared: number, of: number): boolean =>
  shared >= SHARED_PASSAGES_MIN && shared >= of * SHARED_PASSAGES_SHARE;
export async function resolveConcepts(
  documentId: string,
  proposals: ConceptProposal[],
  taskId?: string,
): Promise<{ attached: number; created: number; topicIds: string[] }> {
  let attached = 0;
  let created = 0;
  const touched = new Set<string>();
  const pending: Array<{
    p: ConceptProposal;
    candidates: Array<{ id: string; name: string; descriptor: string; shared: number }>;
  }> = [];
  const resolved = new Map<ConceptProposal, string>();
  // Proposals named like a concept drawn from documents about other subjects: the same name is not
  // the same thing until the resolver, shown both documents, says it is. Not joined, they are left
  // to this document's own pages, and its mentions to the mention gate (compile/mention-gate.ts).
  const apart = new Set<ConceptProposal>();
  // Proposals that name a source of this wiki by its title: that source's page is its overview.
  const sources = new Set<ConceptProposal>();
  // Sources titled as a proposal is named. A document's own title names the document itself, and
  // its overview (a topic of kind 'doc') is the page under that name: a concept page beside it
  // would be a second page under one name. Another source so titled is put to the model with the
  // concepts, since the name may stand for that source or for some other thing called the same.
  const titled = new Map<string, Array<{ id: string; title: string }>>();
  for (const r of await sql<{ id: string; title: string; title_norm: string }[]>`
    select id, title, title_norm from documents where title_norm = any(${[...new Set(proposals.map((p) => normName(p.name)))]}) order by id`) {
    titled.set(r.title_norm, [...(titled.get(r.title_norm) ?? []), { id: r.id, title: r.title }]);
  }

  for (const p of proposals) {
    const norms = [...new Set([p.name, ...p.aliases].map(normName).filter((n) => n.length >= 2))];
    if (norms.length === 0) continue;
    const sameTitle = titled.get(normName(p.name)) ?? [];
    if (sameTitle.some((d) => d.id === documentId)) {
      sources.add(p);
      continue;
    }
    // The proposed name equals the name of a concept: the same thing. An alias in
    // common ("위원회") is only a hint, and goes to adjudication with the near matches.
    const exact = await sql<{ id: string }[]>`
      select id from topics where kind = 'concept' and status = 'active' and name_norm = ${norms[0]!} limit 1`;
    if (exact[0]) {
      const drawn = await sql<
        { document_id: string }[]
      >`select distinct document_id from topic_evidence where topic_id = ${exact[0].id} and origin <> 'retrieval'`;
      if (
        !(await subjectsApart(
          documentId,
          drawn.map((d) => d.document_id),
        ))
      ) {
        resolved.set(p, exact[0].id);
        continue;
      }
      apart.add(p);
    }
    const near = await sql<{ id: string; name: string; descriptor: string; sim: number; shared: number }[]>`
      select t.id, t.name, t.descriptor, max(x.sim)::float as sim, max(x.shared)::int as shared
      from (
        select tn.topic_id, case when tn.norm = any(${norms}) then 1 else similarity(tn.norm, ${norms[0]!}) end as sim, 0 as shared
        from topic_names tn where tn.norm % ${norms[0]!} or tn.norm = any(${norms})
        union all
        select te.topic_id, 0, count(*)::int from topic_evidence te
        where te.segment_id = any(${p.segmentIds}) and te.origin <> 'retrieval' group by te.topic_id
      ) x join topics t on t.id = x.topic_id
      where t.kind = 'concept' and t.status = 'active'
      group by t.id, t.name, t.descriptor`;
    const candidates = [
      ...sameTitle.map((d) => ({
        id: `${SOURCE}${d.id}`,
        name: d.title,
        descriptor: prompts.resolve.source,
        shared: 0,
      })),
      ...near
        .filter((c) => c.sim >= NAME_NEAR || restsOnSame(c.shared, p.segmentIds.length))
        .sort((a, b) => b.shared - a.shared || b.sim - a.sim),
    ].slice(0, CANDIDATES);
    if (candidates.length) pending.push({ p, candidates });
  }

  if (pending.length) {
    // What a name stands for is read from where it was taken: the opening of its first passage.
    const first = pending.map((x) => x.p.segmentIds[0]!);
    const opening = new Map(
      (
        await sql<
          { id: string; head: string }[]
        >`select id, left(text, ${PASSAGE_SHOWN}) as head from segments where id = any(${first})`
      ).map((r) => [r.id, r.head.replace(/\s+/g, ' ').trim()]),
    );
    // What each document is (ingest/profile.ts): the item's, and the first a candidate was drawn from.
    const drawnFrom = new Map(
      (
        await sql<{ topic_id: string; document_id: string }[]>`
          select distinct on (topic_id) topic_id, document_id from topic_evidence
          where topic_id = any(${[...new Set(pending.flatMap((x) => x.candidates.map((c) => c.id)))]}) and origin <> 'retrieval' order by topic_id, document_id`
      ).map((r) => [r.topic_id, r.document_id]),
    );
    for (const c of pending.flatMap((x) => x.candidates))
      if (c.id.startsWith(SOURCE)) drawnFrom.set(c.id, c.id.slice(SOURCE.length));
    const about = await profileLines([documentId, ...drawnFrom.values()]);
    const lines = pending.map(
      (x, i) =>
        `${prompts.resolve.item(i + 1, x.p.name, x.p.summary, opening.get(x.p.segmentIds[0]!) ?? '', about.get(documentId) ?? '')}\n` +
        x.candidates
          .map((c, k) =>
            prompts.resolve.candidate(
              k + 1,
              c.name,
              c.descriptor,
              c.shared,
              about.get(drawnFrom.get(c.id) ?? '') ?? '',
            ),
          )
          .join('\n'),
    );
    try {
      const out = await chatJson(
        {
          purpose: 'compile.resolve',
          taskId,
          maxTokens: 1500,
          system: prompts.resolve.system,
          user: lines.join('\n\n'),
        },
        Decisions,
      );
      for (const d of out.decisions) {
        const item = pending[d.item - 1];
        const cand = d.match ? item?.candidates[d.match - 1] : undefined;
        if (item && cand) {
          if (cand.id.startsWith(SOURCE)) sources.add(item.p);
          else resolved.set(item.p, cand.id);
        }
      }
    } catch (e) {
      // Without a decision the proposals become new concepts; a later merge pass can join them.
      log.warn('concept adjudication failed', { error: errorMessage(e) });
    }
  }

  for (const p of proposals) {
    const nameNorm = normName(p.name);
    if (nameNorm.length < 2 || p.segmentIds.length === 0) continue;
    if (sources.has(p)) continue;
    let topicId = resolved.get(p);
    if (!topicId && apart.has(p)) continue;
    if (!topicId) {
      const id = randomId('top');
      const ins = await sql<{ id: string }[]>`
        insert into topics (id, kind, name, name_norm, descriptor)
        values (${id}, 'concept', ${p.name}, ${nameNorm}, ${p.summary})
        on conflict (name_norm) where kind = 'concept' and status = 'active' do nothing
        returning id`;
      if (ins[0]) {
        topicId = ins[0].id;
        created++;
      } else {
        const [row] = await sql<
          { id: string }[]
        >`select id from topics where kind = 'concept' and status = 'active' and name_norm = ${nameNorm}`;
        topicId = row?.id;
      }
    }
    if (!topicId) continue;
    for (const name of [p.name, ...p.aliases]) {
      const norm = normName(name);
      if (norm.length < 2) continue;
      await sql`insert into topic_names (topic_id, name, norm, document_id) values (${topicId}, ${name}, ${norm}, ${documentId}) on conflict do nothing`;
    }
    const rows = p.segmentIds.map((segment_id) => ({
      topic_id: topicId!,
      segment_id,
      document_id: documentId,
      origin: 'outline',
    }));
    const ins = await sql`insert into topic_evidence ${sql(rows)} on conflict do nothing returning segment_id`;
    if (ins.length) {
      attached += ins.length;
      touched.add(topicId);
      await sql`
        update topics set dirty = true, updated_at = now(),
          dirty_reasons = case when jsonb_array_length(dirty_reasons) < ${MORE_REASONS_KEPT} then dirty_reasons || ${sql.json([{ type: 'evidence_added', document_id: documentId, count: ins.length }] as never)} else dirty_reasons end
        where id = ${topicId}`;
      // Section topics that hold the same segments are where the detail lives.
      await sql`
        insert into topic_relations (topic_id, related_id, relation)
        select distinct ${topicId}, te.topic_id, 'detail'
        from topic_evidence te join topics t on t.id = te.topic_id
        where t.kind = 'section' and te.segment_id = any(${p.segmentIds}) and te.origin <> 'context'
        on conflict do nothing`;
    }
  }
  return { attached, created, topicIds: [...touched] };
}

/**
 * Join one concept to another: they turned out to be the same thing under two names.
 * Returns false when either is not an active concept (or they are the same one): nothing is done.
 */
export const mergeConcepts = (fromId: string, intoId: string): Promise<boolean> =>
  mergePages(fromId, intoId, 'concept');

/**
 * Join one page across documents to another of its kind: two concepts that are one thing under two
 * names, or two pages of the editors' own that answer the same question (compile/duplicates.ts).
 *
 * Everything the one rests on and answers to goes to the other (its passages, its names, what
 * it is related to, the instructions editors left on it, the links written to it), it is
 * marked as merged into it, its pages are withdrawn and a draft of it still waiting is set aside.
 * The other's page is written again from the passages of both, and answers to both names from then on.
 *
 * Returns false when either is not an active page of that kind (or they are the same one): nothing is done.
 */
export async function mergePages(fromId: string, intoId: string, kind: 'concept' | 'synthesis'): Promise<boolean> {
  if (fromId === intoId) return false;
  const merged = await sql.begin(async (tx) => {
    const rows = await tx<{ id: string; name: string }[]>`
      select id, name from topics where id in ${tx([fromId, intoId])} and kind = ${kind} and status = 'active' order by id for update`;
    const from = rows.find((r) => r.id === fromId);
    if (!from || rows.length !== 2) return null;
    await tx`insert into topic_evidence (topic_id, segment_id, document_id, origin)
             select ${intoId}, segment_id, document_id, origin from topic_evidence where topic_id = ${fromId} on conflict do nothing`;
    await tx`delete from topic_evidence where topic_id = ${fromId}`;
    await tx`insert into topic_names (topic_id, name, norm, document_id)
             select ${intoId}, name, norm, document_id from topic_names where topic_id = ${fromId} on conflict do nothing`;
    await tx`delete from topic_names where topic_id = ${fromId}`;
    await tx`insert into topic_relations (topic_id, related_id, relation)
             select ${intoId}, related_id, relation from topic_relations where topic_id = ${fromId} and related_id <> ${intoId} on conflict do nothing`;
    await tx`insert into topic_relations (topic_id, related_id, relation)
             select topic_id, ${intoId}, relation from topic_relations where related_id = ${fromId} and topic_id <> ${intoId} on conflict do nothing`;
    await tx`delete from topic_relations where topic_id = ${fromId} or related_id = ${fromId}`;
    await tx`update pins set topic_id = ${intoId} where topic_id = ${fromId}`;
    await tx`update links set to_topic_id = ${intoId} where to_topic_id = ${fromId}`;
    await tx`update topics set status = 'merged', merged_into = ${intoId}, dirty = false, dirty_reasons = '[]', held_at = null, updated_at = now() where id = ${fromId}`;
    const pages = await tx<
      { id: string }[]
    >`update articles set status = 'retired', updated_at = now() where topic_id = ${fromId} and status <> 'retired' returning id`;
    await tx`update proposals set status = 'superseded', decided_at = now(), decision_note = 'policy:merged' where topic_id = ${fromId} and status = 'pending'`;
    // Until the other page is written again, it answers to the names of the withdrawn one, so
    // that links and searches by those names reach it at once (the rewrite settles them for good).
    // A name goes only to a page all of whose readers could read the withdrawn page it was a name of
    // (every source it rested on): a name alone tells that a source exists.
    await tx`insert into article_names (article_id, name, norm, kind)
             select distinct on (a.id, n.norm) a.id, n.name, n.norm, 'alias'
             from articles a cross join article_names n join articles x on x.id = n.article_id
             where a.topic_id = ${intoId} and a.status <> 'retired'
               and n.article_id = any(${pages.map((p) => p.id)}) and n.kind in ('title', 'alias')
               and x.level <= a.level
               and not exists (select 1 from unnest(x.required_audiences) r(aud) left join audiences au on au.id = r.aud
                               where not (r.aud = any(a.required_audiences)) and not coalesce('all' = any(au.principals), false))
             on conflict do nothing`;
    await tx`
      update topics set dirty = true, updated_at = now(),
        dirty_reasons = dirty_reasons || ${tx.json([{ type: 'merged', name: from.name }] as never)}
      where id = ${intoId}`;
    return { name: from.name, pages: pages.map((p) => p.id) };
  });
  if (!merged) return false;
  log.info('pages merged', { kind, from: fromId, into: intoId, pages: merged.pages.length });
  // The withdrawn pages leave the search index; a failure there is mended by the next reindex, not by undoing the merge.
  for (const id of merged.pages)
    await indexArticle(id).catch((e) =>
      log.warn('withdrawn page not taken out of the index', { article: id, error: errorMessage(e) }),
    );
  // Links to the name follow the page that has it now (the survivor's, once it is written again).
  await relink({ topicIds: [fromId], norms: [normName(merged.name)] });
  await enqueueWrite(intoId);
  return true;
}

/**
 * A concept made before a source of the same title came in: the name may stand for that source,
 * whose overview is then its page (resolveConcepts asks the same question the other way round).
 * Each active concept named as the source is titled is put to the model with the source as its one
 * candidate; one it calls that source is folded into the overview (foldIntoOverview). Returns the
 * concepts folded. Without an answer, nothing is folded.
 */
export async function namedAfterSource(documentId: string, taskId?: string): Promise<string[]> {
  const [doc] = await sql<{ title: string; title_norm: string; overview: string | null }[]>`
    select d.title, d.title_norm, (select t.id from topics t where t.kind = 'doc' and t.document_id = d.id and t.status = 'active' limit 1) as overview
    from documents d where d.id = ${documentId}`;
  if (!doc?.overview || doc.title_norm.length < 2) return [];
  const concepts = await sql<
    { id: string; name: string; descriptor: string; first: string | null; drawn: string | null }[]
  >`
    select t.id, t.name, t.descriptor,
      (select te.segment_id from topic_evidence te where te.topic_id = t.id and te.origin <> 'retrieval' order by te.segment_id limit 1) as first,
      (select te.document_id from topic_evidence te where te.topic_id = t.id and te.origin <> 'retrieval' order by te.document_id limit 1) as drawn
    from topics t where t.kind = 'concept' and t.status = 'active' and t.name_norm = ${doc.title_norm} order by t.id`;
  if (concepts.length === 0) return [];
  const opening = new Map(
    (
      await sql<
        { id: string; head: string }[]
      >`select id, left(text, ${PASSAGE_SHOWN}) as head from segments where id = any(${concepts.flatMap((c) => (c.first ? [c.first] : []))})`
    ).map((r) => [r.id, r.head.replace(/\s+/g, ' ').trim()]),
  );
  const about = await profileLines([documentId, ...concepts.flatMap((c) => (c.drawn ? [c.drawn] : []))]);
  const lines = concepts.map(
    (c, i) =>
      `${prompts.resolve.item(i + 1, c.name, c.descriptor, opening.get(c.first ?? '') ?? '', about.get(c.drawn ?? '') ?? '')}\n` +
      prompts.resolve.candidate(1, doc.title, prompts.resolve.source, 0, about.get(documentId) ?? ''),
  );
  let out: z.infer<typeof Decisions>;
  try {
    out = await chatJson(
      { purpose: 'compile.resolve', taskId, maxTokens: 400, system: prompts.resolve.system, user: lines.join('\n\n') },
      Decisions,
    );
  } catch (e) {
    log.warn('could not ask whether a concept is the source of its name', {
      document: documentId,
      error: errorMessage(e),
    });
    return [];
  }
  const folded: string[] = [];
  for (const d of out.decisions) {
    const c = d.match === 1 ? concepts[d.item - 1] : undefined;
    if (c && (await foldIntoOverview(c.id, doc.overview))) folded.push(c.id);
  }
  return folded;
}

/**
 * Fold a concept into the overview of the source it turned out to be. Unlike two concepts joined,
 * its passages and names do not go with it: the overview reads its own source, and the passages
 * stay on the pages of the documents they come from. What answers to it (what it is related to,
 * the instructions editors left on it, the links written to it) goes to the overview, it is
 * marked as merged into it, and its pages are withdrawn; their addresses lead to the overview.
 *
 * Returns false when it is not an active concept or the other not an active overview: nothing is done.
 */
export async function foldIntoOverview(conceptId: string, overviewId: string): Promise<boolean> {
  const folded = await sql.begin(async (tx) => {
    const rows = await tx<{ id: string; kind: string; name: string }[]>`
      select id, kind, name from topics where id in ${tx([conceptId, overviewId])} and status = 'active' order by id for update`;
    const from = rows.find((r) => r.id === conceptId && r.kind === 'concept');
    if (!from || !rows.some((r) => r.id === overviewId && r.kind === 'doc')) return null;
    await tx`delete from topic_evidence where topic_id = ${conceptId}`;
    await tx`delete from topic_names where topic_id = ${conceptId}`;
    await tx`insert into topic_relations (topic_id, related_id, relation)
             select ${overviewId}, related_id, relation from topic_relations where topic_id = ${conceptId} and related_id <> ${overviewId} on conflict do nothing`;
    await tx`insert into topic_relations (topic_id, related_id, relation)
             select topic_id, ${overviewId}, relation from topic_relations where related_id = ${conceptId} and topic_id <> ${overviewId} on conflict do nothing`;
    await tx`delete from topic_relations where topic_id = ${conceptId} or related_id = ${conceptId}`;
    await tx`update pins set topic_id = ${overviewId} where topic_id = ${conceptId}`;
    await tx`update links set to_topic_id = ${overviewId} where to_topic_id = ${conceptId}`;
    await tx`update topics set status = 'merged', merged_into = ${overviewId}, dirty = false, dirty_reasons = '[]', held_at = null, updated_at = now() where id = ${conceptId}`;
    const pages = await tx<
      { id: string }[]
    >`update articles set status = 'retired', updated_at = now() where topic_id = ${conceptId} and status <> 'retired' returning id`;
    return { name: from.name, pages: pages.map((p) => p.id) };
  });
  if (!folded) return false;
  log.info('concept folded into the overview of its source', {
    from: conceptId,
    into: overviewId,
    pages: folded.pages.length,
  });
  for (const id of folded.pages)
    await indexArticle(id).catch((e) =>
      log.warn('withdrawn page not taken out of the index', { article: id, error: errorMessage(e) }),
    );
  await relink({ topicIds: [conceptId], norms: [normName(folded.name)] });
  return true;
}

export interface Twin {
  a: { id: string; name: string; documents: number };
  b: { id: string; name: string; documents: number };
  /** Passages both rest on, by the outline of a document (not by search). */
  shared: number;
  /** How alike their names are (trigram similarity). */
  similarity: number;
  /** Whether the model, shown both, called them the same thing. */
  same: boolean;
}

/**
 * Concepts that stand twice: pairs that already exist as two concepts although they rest on
 * the same passages or go by similar names, each put to the model as a new proposal would be.
 * For a wiki built before proposals were compared by their passages, and after an adjudication
 * that failed. `merge` joins the pairs found to be the same, the one fewer documents speak of
 * into the other. Read by `cli twins`, and by an organising agent (review/organise.ts), which
 * may ask for pairs more or less alike than these defaults, fewer of them, and none it has decided.
 */
export async function findTwins(
  merge: boolean,
  o: {
    nameNear?: number;
    sharedMin?: number;
    sharedShare?: number;
    pairs?: number;
    skip?: (a: string, b: string) => boolean;
    taskId?: string;
  } = {},
): Promise<Twin[]> {
  const pairs = await sql<
    {
      a: string;
      a_name: string;
      a_summary: string;
      a_docs: number;
      a_n: number;
      b: string;
      b_name: string;
      b_summary: string;
      b_docs: number;
      b_n: number;
      shared: number;
      sim: number;
      passage: string;
    }[]
  >`
    with own as (
      select te.topic_id, te.segment_id from topic_evidence te join topics t on t.id = te.topic_id
      where t.kind = 'concept' and t.status = 'active' and te.origin <> 'retrieval'
    ), n as (select topic_id, count(*)::int as n from own group by topic_id),
    common as (
      select x.topic_id as a, y.topic_id as b, count(*)::int as shared, min(x.segment_id) as segment_id
      from own x join own y on y.segment_id = x.segment_id and y.topic_id > x.topic_id group by 1, 2
    ), named as (
      select x.id as a, y.id as b, similarity(x.name_norm, y.name_norm)::float as sim
      from topics x join topics y on y.id > x.id and y.name_norm % x.name_norm
      where x.kind = 'concept' and x.status = 'active' and y.kind = 'concept' and y.status = 'active'
    )
    select ta.id as a, ta.name as a_name, ta.descriptor as a_summary, tb.id as b, tb.name as b_name, tb.descriptor as b_summary,
           coalesce(na.n, 0) as a_n, coalesce(nb.n, 0) as b_n, coalesce(c.shared, 0) as shared, coalesce(m.sim, 0) as sim,
           (select count(distinct document_id)::int from topic_evidence where topic_id = ta.id) as a_docs,
           (select count(distinct document_id)::int from topic_evidence where topic_id = tb.id) as b_docs,
           coalesce((select left(s.text, ${PASSAGE_SHOWN}) from segments s where s.id = coalesce(c.segment_id, (select min(segment_id) from own where topic_id = ta.id))), '') as passage
    from (select a, b from common union select a, b from named) p
    join topics ta on ta.id = p.a join topics tb on tb.id = p.b
    left join common c on c.a = p.a and c.b = p.b left join named m on m.a = p.a and m.b = p.b
    left join n na on na.topic_id = p.a left join n nb on nb.topic_id = p.b
    order by shared desc, sim desc`;
  const near = o.nameNear ?? NAME_NEAR;
  const same = (shared: number, of: number) =>
    o.sharedMin === undefined && o.sharedShare === undefined
      ? restsOnSame(shared, of)
      : shared >= (o.sharedMin ?? SHARED_PASSAGES_MIN) && shared >= of * (o.sharedShare ?? SHARED_PASSAGES_SHARE);
  const asked = pairs
    .filter((p) => (p.sim >= near || same(p.shared, Math.min(p.a_n, p.b_n))) && !o.skip?.(p.a, p.b))
    .slice(0, o.pairs ?? Infinity);
  const out: Twin[] = [];
  /** Pairs to a call: each is two short lines, and a reply of a few dozen decisions stays well inside one answer. */
  const BATCH = 40;
  for (let i = 0; i < asked.length; i += BATCH) {
    const batch = asked.slice(i, i + BATCH);
    const lines = batch.map(
      (p, k) =>
        `${prompts.resolve.item(k + 1, p.a_name, p.a_summary, p.passage.replace(/\s+/g, ' ').trim())}\n${prompts.resolve.candidate(1, p.b_name, p.b_summary, p.shared)}`,
    );
    const decided = await chatJson(
      {
        purpose: 'compile.resolve',
        taskId: o.taskId,
        maxTokens: 1500,
        system: prompts.resolve.system,
        user: lines.join('\n\n'),
      },
      Decisions,
    );
    const matched = new Set(decided.decisions.filter((d) => d.match === 1).map((d) => d.item));
    for (const [k, p] of batch.entries()) {
      out.push({
        a: { id: p.a, name: p.a_name, documents: p.a_docs },
        b: { id: p.b, name: p.b_name, documents: p.b_docs },
        shared: p.shared,
        similarity: p.sim,
        same: matched.has(k + 1),
      });
    }
  }
  if (merge) {
    const gone = new Set<string>();
    for (const t of out.filter((x) => x.same)) {
      // The one more documents speak of keeps its name; the older one when they are level.
      const [into, from] = t.b.documents > t.a.documents ? [t.b, t.a] : [t.a, t.b];
      if (gone.has(into.id) || gone.has(from.id)) continue;
      if (await mergeConcepts(from.id, into.id)) gone.add(from.id);
    }
  }
  return out;
}
