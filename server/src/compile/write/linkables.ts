/**
 * The pages a page may link to, offered to the writer by their titles, and the writer's links turned into their
 * addresses.
 */

import { sql } from '../../db.ts';
import { examplesAsCode, outsideCode } from '../../util/code.ts';
import { normName } from '../../util/text.ts';
import { acrossDocuments } from '../synthesis.ts';
import { pageTitle } from './evidence.ts';
import type { DocInfo, Linkable, Topic } from './types.ts';

export async function linkables(
  topic: Topic,
  docIds: string[],
  docs: Map<string, DocInfo>,
  selfTitle: string,
): Promise<Linkable[]> {
  const out: Linkable[] = [];
  const docTopics = await sql<{ id: string; document_id: string }[]>`
    select id, document_id from topics where kind = 'doc' and status = 'active' and document_id = any(${docIds})`;
  for (const t of docTopics)
    out.push({
      title: pageTitle(docs.get(t.document_id)),
      offer: pageTitle(docs.get(t.document_id)),
      topicId: t.id,
    });
  const sectionTopics = acrossDocuments(topic.kind)
    ? await sql<{ id: string; name: string; document_id: string }[]>`
          select distinct st.id, st.name, st.document_id
          from topic_evidence ce join topic_evidence se on se.segment_id = ce.segment_id and se.origin <> 'context'
          join topics st on st.id = se.topic_id and st.kind = 'section' and st.status = 'active'
          where ce.topic_id = ${topic.id} and ce.document_id = any(${docIds})`
    : await sql<{ id: string; name: string; document_id: string }[]>`
          select id, name, document_id from topics where kind = 'section' and status = 'active' and document_id = any(${docIds}) order by created_at, id`;
  const shortCount = new Map<string, number>();
  for (const s of sectionTopics) shortCount.set(normName(s.name), (shortCount.get(normName(s.name)) ?? 0) + 1);
  for (const s of sectionTopics) {
    const title = `${pageTitle(docs.get(s.document_id))}/${s.name}`;
    // Within one document the short name is enough for the writer.
    const short = !acrossDocuments(topic.kind) && shortCount.get(normName(s.name)) === 1;
    out.push({ title, offer: short ? s.name : title, topicId: s.id });
  }
  const concepts = await sql<{ id: string; name: string }[]>`
    select distinct on (t.id) t.id, tn.name
    from topic_names tn join topics t on t.id = tn.topic_id
    where t.kind = 'concept' and t.status = 'active' and tn.document_id = any(${docIds}) and t.id <> ${topic.id}
    order by t.id, (tn.norm = t.name_norm) desc, length(tn.name)
    limit 80`;
  // A concept with no page of its own is found at the section that covers it best (syncConceptNames).
  // From that section itself a link to it would lead back to the page it is on.
  const here = new Set(
    topic.kind === 'section' && topic.document_id
      ? (
          await sql<{ concept_id: string }[]>`
            with overlap as (
              select c.topic_id as concept_id, s.topic_id as section_id, count(*) as n
              from topic_evidence c
              join topics ct on ct.id = c.topic_id and ct.kind = 'concept' and ct.status = 'active'
              join topic_evidence s on s.segment_id = c.segment_id and s.origin <> 'context'
              join topics st on st.id = s.topic_id and st.kind = 'section' and st.status = 'active' and st.document_id = ${topic.document_id}
              where c.document_id = ${topic.document_id} and c.origin <> 'retrieval'
              group by 1, 2
            ), best as (
              select distinct on (concept_id) concept_id, section_id from overlap order by concept_id, n desc, section_id
            )
            select b.concept_id from best b
            where b.section_id = ${topic.id}
              and not exists (select 1 from articles a where a.topic_id = b.concept_id and a.status <> 'retired' and a.current_revision_id is not null)`
        ).map((r) => r.concept_id)
      : [],
  );
  for (const c of concepts) if (!here.has(c.id)) out.push({ title: c.name, offer: c.name, topicId: c.id });
  const self = normName(selfTitle);
  const seen = new Set<string>();
  return out.filter((l) => {
    const k = normName(l.offer);
    if (!l.title || k === self || normName(l.title) === self || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Keep links whose target was offered, in canonical form; unwrap the rest, but for one a source shows as an example. */
export function rewriteLinks(text: string, offered: Linkable[], sources: readonly string[] = []): string {
  const byNorm = new Map<string, Linkable>();
  for (const l of offered) {
    byNorm.set(normName(l.offer), l);
    if (!byNorm.has(normName(l.title))) byNorm.set(normName(l.title), l);
  }
  return outsideCode(examplesAsCode(text, sources), (words) =>
    words.replace(/\[\[([^\]|]+?)(?:\|([^\]]+?))?\]\]/g, (_, target: string, display?: string) => {
      const shown = (display ?? target).trim();
      const hit = byNorm.get(normName(target));
      if (!hit) return shown;
      return hit.title === shown ? `[[${hit.title}]]` : `[[${hit.title}|${shown}]]`;
    }),
  );
}

/** Name and aliases of a concept as the documents of one variant call it. */
export async function conceptNames(topic: Topic, docIds: string[]): Promise<{ title: string; aliases: string[] }> {
  const rows = await sql<{ name: string; norm: string; n: number }[]>`
    select min(name) as name, norm, count(distinct document_id)::int as n from topic_names
    where topic_id = ${topic.id} and document_id = any(${docIds}) group by norm`;
  if (rows.length === 0) return { title: '', aliases: [] };
  rows.sort(
    (a, b) =>
      Number(b.norm === topic.name_norm) - Number(a.norm === topic.name_norm) ||
      b.n - a.n ||
      a.name.length - b.name.length,
  );
  return { title: rows[0]!.name, aliases: rows.slice(1).map((r) => r.name) };
}
