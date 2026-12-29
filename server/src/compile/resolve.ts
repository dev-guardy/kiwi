import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { glossedSources } from '../ingest/glossed.ts';
import { profileLines } from '../ingest/profile.ts';
import { chatJson } from '../llm/client.ts';
import { indexArticle } from '../search/indexer.ts';
import { enqueueWrite, MORE_REASONS_KEPT } from '../tasks/schedule.ts';
import { randomId } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { normName } from '../util/text.ts';
import { acrossScripts, keptOf } from './across.ts';
import { relink } from './links.ts';
import { subjectsApart } from './mention-gate.ts';

export interface ConceptProposal {
  name: string;
  aliases: string[];
  summary: string;
  segmentIds: string[];
}

/**
 * The model writes what the item and the candidate it comes closest to each are (a post, a body, a scheme,
 * a document, a licence…), then how the one stands to the other, and only then a match: asked only "same or
 * not?", a small model took a licence for the post it licenses, a table for the scheme it belongs to and an
 * officer for the duty he is charged with. A match is taken only where it called the two one thing (`matchOf`).
 */
const Decisions = z.object({
  decisions: z.array(
    z.object({
      item: z.number().int(),
      // What each of the two is, written before the relation (content/*.ts, resolve): not read here.
      item_is: z.string().optional(),
      candidate_is: z.string().optional(),
      relation: z.string().optional(),
      match: z.number().int().nullable(),
    }),
  ),
});
/**
 * Items put to the model in one call. Few: shown forty pairs, a small model answered "different" to
 * every one, a pair it called the same when shown with a few others; each item is read with what its
 * sources are, and what each of the two is is written out before the answer.
 */
const ASKED_AT_ONCE = 8;
/** The candidate an answer matched, where it called the two the same thing. */
const matchOf = (d: { relation?: string; match: number | null }): number | null =>
  d.relation === undefined || d.relation === 'same' ? d.match : null;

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

/** The fewest letters a shortened name keeps: two ("기조", "UN") stand for too many things to be worth asking about. */
const SHORTENED_MIN = 3;
/** Letters that each stand for a syllable: a name written in them is shortened by keeping some of its syllables. */
const SYLLABIC = /^[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+$/u;
/** Whether every letter of `short` is found in `long`, in the same order. */
const keptInOrder = (short: string[], long: string[]): boolean => {
  let i = 0;
  for (const ch of long) if (ch === short[i]) i++;
  return i === short.length;
};

/**
 * Whether `short` may be a shortening of `long`, which trigrams cannot see: they share too few
 * letters. In a script whose letters are syllables, some of its syllables kept in order from the
 * first, with something left out between them ("기조실장" of "기획조정실장"; "가람시" is a part of
 * "가람시장", not a shortening of it). In one that spells words, the initials of some of its words
 * from the first ("CISA" of "Cybersecurity and Infrastructure Security Agency"). Only a reason to
 * ask: whether the two are one thing is for the model to say, shown what each stands for.
 */
export function mayShorten(short: string, long: string): boolean {
  const s = [...normName(short)];
  const l = [...normName(long)];
  if (s.length < SHORTENED_MIN || s.length >= l.length || s[0] !== l[0]) return false;
  if (SYLLABIC.test(s.join(''))) return !l.join('').includes(s.join('')) && keptInOrder(s, l);
  if (!/^[\p{L}\p{N}]+$/u.test(s.join(''))) return false;
  const initials = long
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((w) => [...w][0]!);
  return initials.length >= s.length && keptInOrder(s, initials);
}

/** Of `names`, the pairs of ids where one name may be a shortening of the other (mayShorten), each pair once. */
export function shortenedPairs(names: Array<{ id: string; name: string }>): Array<[string, string]> {
  // A shortening keeps the first letter, so only names that begin alike are compared.
  const byFirst = new Map<string, Array<{ id: string; name: string }>>();
  for (const n of names) {
    const first = [...normName(n.name)][0];
    if (first) byFirst.set(first, [...(byFirst.get(first) ?? []), n]);
  }
  const out = new Map<string, [string, string]>();
  for (const group of byFirst.values())
    for (const x of group)
      for (const y of group)
        if (x.id !== y.id && mayShorten(x.name, y.name)) {
          const pair: [string, string] = x.id < y.id ? [x.id, y.id] : [y.id, x.id];
          out.set(pair.join(' '), pair);
        }
  return [...out.values()];
}

/** Whether a concept that rests on `shared` of a proposal's `of` passages is a candidate for being the same concept. */
export const restsOnSame = (shared: number, of: number): boolean =>
  shared >= SHARED_PASSAGES_MIN && shared >= of * SHARED_PASSAGES_SHARE;
/**
 * The words around where a concept is named in a passage it rests on, as SQL over the concept `t`:
 * the passage that names it soonest, where a sentence is likeliest to be about it ("X는 …"), not
 * the first by id, which may only list it among others. A passage that never names it (it goes by
 * another name there) is taken when none does.
 */
const namedIn = (t: ReturnType<typeof sql>) => sql`
  select substr(s.text, greatest(1, strpos(s.text, ${t}.name) - ${PASSAGE_SHOWN / 4}), ${PASSAGE_SHOWN})
  from topic_evidence e join segments s on s.id = e.segment_id
  where e.topic_id = ${t}.id and e.origin <> 'retrieval'
  order by strpos(s.text, ${t}.name) = 0, strpos(s.text, ${t}.name), s.id limit 1`;
/** A concept's descriptor, as SQL over the concept `t`: where it has none, the words around where it is named. */
const described = (t: ReturnType<typeof sql>) => sql`coalesce(nullif(${t}.descriptor, ''), (${namedIn(t)}), '')`;

/** Every name of every concept of the wiki, or of a space, the newest concepts first. */
const namesOfConcepts = (space: string | null) => sql<{ id: string; name: string }[]>`
  select t.id, n.name from topics t
  cross join lateral (select t.name union select tn.name from topic_names tn where tn.topic_id = t.id) n
  where t.kind = 'concept' and t.status = 'active' and t.space_id is not distinct from ${space} order by t.created_at desc, t.id`;
/** Before the number of a proposal, where it is held against concepts: below every id of a concept. */
const PROPOSED = '#';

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
  // Only among the sources and concepts of the wiki, or the space, this document is of.
  const [home] = await sql<{ space_id: string | null }[]>`select space_id from documents where id = ${documentId}`;
  const space = home?.space_id ?? null;
  for (const r of await sql<{ id: string; title: string; title_norm: string }[]>`
    select id, title, title_norm from documents
    where title_norm = any(${[...new Set(proposals.map((p) => normName(p.name)))]}) and space_id is not distinct from ${space} order by id`) {
    titled.set(r.title_norm, [...(titled.get(r.title_norm) ?? []), { id: r.id, title: r.title }]);
  }
  // One shown by what its title says in the wiki's language goes by that, and by the title itself.
  const glossed = (await glossedSources())
    .filter((s) => s.space_id === space)
    .map((s) => ({ id: s.id, title: s.title, norms: s.names.map(unaccented) }));

  // Concepts going by a name that may be a shortening of a proposal's, or that it may shorten: a name
  // only begins like another when one shortens the other, so those are the names read.
  const firsts = [...new Set(proposals.flatMap((p) => [p.name, ...p.aliases].map((n) => [...normName(n)][0] ?? '')))];
  const begunAlike = await sql<{ topic_id: string; name: string; norm: string }[]>`
    select tn.topic_id, tn.name, tn.norm from topic_names tn join topics t on t.id = tn.topic_id
    where t.kind = 'concept' and t.status = 'active' and t.space_id is not distinct from ${space}
      and left(tn.norm, 1) = any(${firsts}) and char_length(tn.norm) >= ${SHORTENED_MIN}`;

  // And those that may be a proposal under its name in another script.
  const names = await namesOfConcepts(space);
  const across = await acrossScripts(
    proposals.flatMap((p, i) => [p.name, ...p.aliases].map((name) => ({ id: `${PROPOSED}${i}`, name }))),
    names,
  );

  for (const [i, p] of proposals.entries()) {
    const norms = [...new Set([p.name, ...p.aliases].map(normName).filter((n) => n.length >= 2))];
    if (norms.length === 0) continue;
    const sameTitle = [...(titled.get(normName(p.name)) ?? [])];
    const bare = [p.name, ...p.aliases].map(unaccented);
    for (const s of glossed)
      if (s.norms.some((n) => bare.includes(n)) && !sameTitle.some((d) => d.id === s.id)) sameTitle.push(s);
    if (sameTitle.some((d) => d.id === documentId)) {
      sources.add(p);
      continue;
    }
    // The proposed name equals the name of a concept: the same thing. An alias in
    // common ("위원회") is only a hint, and goes to adjudication with the near matches.
    const exact = await sql<{ id: string }[]>`
      select id from topics
      where kind = 'concept' and status = 'active' and name_norm = ${norms[0]!} and space_id is not distinct from ${space} limit 1`;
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
      select t.id, t.name, ${described(sql`t`)} as descriptor, max(x.sim)::float as sim, max(x.shared)::int as shared
      from (
        select tn.topic_id, case when tn.norm = any(${norms}) then 1 else similarity(tn.norm, ${norms[0]!}) end as sim, 0 as shared
        from topic_names tn where tn.norm % ${norms[0]!} or tn.norm = any(${norms})
        union all
        select te.topic_id, 0, count(*)::int from topic_evidence te
        where te.segment_id = any(${p.segmentIds}) and te.origin <> 'retrieval' group by te.topic_id
      ) x join topics t on t.id = x.topic_id
      where t.kind = 'concept' and t.status = 'active' and t.space_id is not distinct from ${space}
      group by t.id, t.name, t.descriptor`;
    const said = [p.name, ...p.aliases];
    const shortened = new Set(
      begunAlike.filter((n) => said.some((x) => mayShorten(x, n.name) || mayShorten(n.name, x))).map((n) => n.topic_id),
    );
    for (const pair of across) if (pair[0] === `${PROPOSED}${i}`) shortened.add(pair[1]);
    const known = new Set(near.map((c) => c.id));
    const more = [...shortened].filter((id) => !known.has(id));
    if (more.length)
      near.push(
        ...(await sql<{ id: string; name: string; descriptor: string; sim: number; shared: number }[]>`
          select t.id, t.name, ${described(sql`t`)} as descriptor, 0::float as sim, 0 as shared from topics t where t.id = any(${more})`),
      );
    const candidates = [
      ...sameTitle.map((d) => ({
        id: `${SOURCE}${d.id}`,
        name: d.title,
        descriptor: prompts.resolve.source,
        shared: 0,
      })),
      ...near
        .filter((c) => c.sim >= NAME_NEAR || restsOnSame(c.shared, p.segmentIds.length) || shortened.has(c.id))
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
    for (let i = 0; i < pending.length; i += ASKED_AT_ONCE) {
      const batch = pending.slice(i, i + ASKED_AT_ONCE);
      const lines = batch.map(
        (x, k) =>
          `${prompts.resolve.item(k + 1, x.p.name, x.p.summary, opening.get(x.p.segmentIds[0]!) ?? '', about.get(documentId) ?? '')}\n` +
          x.candidates
            .map((c, n) =>
              prompts.resolve.candidate(
                n + 1,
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
          const item = batch[d.item - 1];
          const match = matchOf(d);
          const cand = match ? item?.candidates[match - 1] : undefined;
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
        insert into topics (id, kind, name, name_norm, descriptor, space_id)
        values (${id}, 'concept', ${p.name}, ${nameNorm}, ${p.summary}, ${space})
        on conflict (name_norm, coalesce(space_id, '')) where kind = 'concept' and status = 'active' do nothing
        returning id`;
      if (ins[0]) {
        topicId = ins[0].id;
        created++;
      } else {
        const [row] = await sql<{ id: string }[]>`select id from topics
          where kind = 'concept' and status = 'active' and name_norm = ${nameNorm} and space_id is not distinct from ${space}`;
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

/** A name without its accents: "Kaikyō" is "Kaikyo" to whoever spells the title out. (Not the vowels of Thai or Hindi, marks too.) */
const unaccented = (name: string): string =>
  normName(name)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]+/g, '');

/**
 * A concept made before a source of the same title came in: the name may stand for that source,
 * whose overview is then its page (resolveConcepts asks the same question the other way round).
 * Each active concept named as the source is titled is put to the model with the source as its one
 * candidate; one it calls that source is folded into the overview (foldIntoOverview). Returns the
 * concepts folded. Without an answer, nothing is folded.
 */
export async function namedAfterSource(documentId: string, taskId?: string): Promise<string[]> {
  const [doc] = await sql<{ title: string; title_norm: string; space_id: string | null; overview: string | null }[]>`
    select d.title, d.title_norm, d.space_id, (select t.id from topics t where t.kind = 'doc' and t.document_id = d.id and t.status = 'active' limit 1) as overview
    from documents d where d.id = ${documentId}`;
  if (!doc?.overview || doc.title_norm.length < 2) return [];
  const glossed = (await glossedSources()).find((s) => s.id === documentId);
  const names = [...new Set([doc.title_norm, ...(glossed?.names ?? []).map(normName)])];
  const concepts = await sql<
    { id: string; name: string; descriptor: string; first: string | null; drawn: string | null }[]
  >`
    select t.id, t.name, t.descriptor,
      (select te.segment_id from topic_evidence te where te.topic_id = t.id and te.origin <> 'retrieval' order by te.segment_id limit 1) as first,
      (select te.document_id from topic_evidence te where te.topic_id = t.id and te.origin <> 'retrieval' order by te.document_id limit 1) as drawn
    from topics t where t.kind = 'concept' and t.status = 'active'
      and (t.name_norm = any(${names}) or regexp_replace(normalize(t.name_norm, NFD), '[\u0300-\u036f]+', '', 'g') = any(${names.map(unaccented)}))
      and t.space_id is not distinct from ${doc.space_id} order by t.id`;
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
 * the same passages, or go by similar names or by one name in two scripts, each put to the model
 * as a new proposal would be. For a wiki built before proposals were compared by their passages,
 * and after an adjudication that failed. `merge` joins the pairs found to be the same (`keptOf`).
 * Read by `cli twins`, and by an organising agent (review/organise.ts), which may ask for pairs
 * more or less alike than these defaults, fewer of them, and none it has decided.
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
  // Names one of which may be a shortening of the other, or the other in another script: trigrams do not bring those
  // together.
  const names = await namesOfConcepts(null);
  const shortened = [...shortenedPairs(names), ...(await acrossScripts(names))];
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
      a_named: string;
      b_named: string;
      a_doc: string | null;
      b_doc: string | null;
    }[]
  >`
    with own as (
      select te.topic_id, te.segment_id from topic_evidence te join topics t on t.id = te.topic_id
      where t.kind = 'concept' and t.status = 'active' and t.space_id is null and te.origin <> 'retrieval'
    ), n as (select topic_id, count(*)::int as n from own group by topic_id),
    common as (
      select x.topic_id as a, y.topic_id as b, count(*)::int as shared, min(x.segment_id) as segment_id
      from own x join own y on y.segment_id = x.segment_id and y.topic_id > x.topic_id group by 1, 2
    ), named as (
      -- By any of their names, not their titles alone: "JADC2 개념" is near the other's alias "JADC2", not its title.
      select a, b, max(sim)::float as sim from (
        select x.id as a, y.id as b, similarity(x.name_norm, y.name_norm) as sim
        from topics x join topics y on y.id > x.id and y.name_norm % x.name_norm
        where x.kind = 'concept' and x.status = 'active' and x.space_id is null and y.kind = 'concept' and y.status = 'active' and y.space_id is null
        union all
        select x.topic_id, y.topic_id, similarity(x.norm, y.norm)
        from topic_names x join topic_names y on y.topic_id > x.topic_id and y.norm % x.norm
        join topics tx on tx.id = x.topic_id and tx.kind = 'concept' and tx.status = 'active' and tx.space_id is null
        join topics ty on ty.id = y.topic_id and ty.kind = 'concept' and ty.status = 'active' and ty.space_id is null
      ) s group by a, b
    )
    select ta.id as a, ta.name as a_name, ta.descriptor as a_summary, tb.id as b, tb.name as b_name, tb.descriptor as b_summary,
           coalesce(na.n, 0) as a_n, coalesce(nb.n, 0) as b_n, coalesce(c.shared, 0) as shared, coalesce(m.sim, 0) as sim,
           (select count(distinct document_id)::int from topic_evidence where topic_id = ta.id) as a_docs,
           (select count(distinct document_id)::int from topic_evidence where topic_id = tb.id) as b_docs,
           coalesce((select left(s.text, ${PASSAGE_SHOWN}) from segments s where s.id = c.segment_id), '') as passage,
           coalesce((${namedIn(sql`ta`)}), '') as a_named, coalesce((${namedIn(sql`tb`)}), '') as b_named,
           (select min(e.document_id) from topic_evidence e where e.topic_id = ta.id and e.origin <> 'retrieval') as a_doc,
           (select min(e.document_id) from topic_evidence e where e.topic_id = tb.id and e.origin <> 'retrieval') as b_doc
    from (
      select a, b from common union select a, b from named
      union select least(a, b), greatest(a, b) from unnest(${shortened.map((x) => x[0])}::text[], ${shortened.map((x) => x[1])}::text[]) as s(a, b)
    ) p
    join topics ta on ta.id = p.a join topics tb on tb.id = p.b
    left join common c on c.a = p.a and c.b = p.b left join named m on m.a = p.a and m.b = p.b
    left join n na on na.topic_id = p.a left join n nb on nb.topic_id = p.b
    order by shared desc, sim desc`;
  const near = o.nameNear ?? NAME_NEAR;
  const same = (shared: number, of: number) =>
    o.sharedMin === undefined && o.sharedShare === undefined
      ? restsOnSame(shared, of)
      : shared >= (o.sharedMin ?? SHARED_PASSAGES_MIN) && shared >= of * (o.sharedShare ?? SHARED_PASSAGES_SHARE);
  const short = new Set(shortened.flatMap(([a, b]) => [`${a} ${b}`, `${b} ${a}`]));
  const asked = pairs
    .filter(
      (p) =>
        (p.sim >= near || same(p.shared, Math.min(p.a_n, p.b_n)) || short.has(`${p.a} ${p.b}`)) && !o.skip?.(p.a, p.b),
    )
    .slice(0, o.pairs ?? Infinity);
  // Each is shown as a new proposal is (resolveConcepts): where it is named, and what the document it was drawn from is.
  const about = await profileLines([...new Set(asked.flatMap((p) => [p.a_doc, p.b_doc]).filter((d) => d !== null))]);
  const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
  const out: Twin[] = [];
  for (let i = 0; i < asked.length; i += ASKED_AT_ONCE) {
    const batch = asked.slice(i, i + ASKED_AT_ONCE);
    const lines = batch.map(
      (p, k) =>
        `${prompts.resolve.item(k + 1, p.a_name, p.a_summary, flat(p.passage || p.a_named), about.get(p.a_doc ?? '') ?? '')}\n${prompts.resolve.candidate(1, p.b_name, p.b_summary || flat(p.b_named), p.shared, about.get(p.b_doc ?? '') ?? '')}`,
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
    const matched = new Set(decided.decisions.filter((d) => matchOf(d) === 1).map((d) => d.item));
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
      const [into, from] = keptOf(t.a, t.b);
      if (gone.has(into.id) || gone.has(from.id)) continue;
      if (await mergeConcepts(from.id, into.id)) gone.add(from.id);
    }
  }
  return out;
}
