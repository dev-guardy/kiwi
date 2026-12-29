/**
 * Publishing what was built: the revision stored with its citations, links and readers, pages that are no longer
 * written retired, and the names of concepts kept in step with their documents.
 */

import { currentAgent } from '../../agents/activity.ts';
import { workingAs } from '../../agents/current.ts';
import { sql, withLock } from '../../db.ts';
import { writerModel } from '../../llm/client.ts';
import { indexArticle, plainText } from '../../search/indexer.ts';
import { randomId } from '../../util/ids.ts';
import { normName } from '../../util/text.ts';
import { type ClaimStats, hasContact, withoutContactLines } from '../claims.ts';
import { type HumanRecord, lineKey, standing } from '../human.ts';
import { relink } from '../links.ts';
import { keepLocked } from '../section-locks.ts';
import { withWhole } from '../whole.ts';
import type { Built, Ev, Topic, Variant } from './types.ts';

/** A revision ready to be stored, whoever wrote it. */
export interface RevisionDraft {
  /** A wiki page's topic, or a post's (social/blog.ts). */
  topic: { id: string; kind: Topic['kind'] | 'post'; name: string };
  variant: Pick<Variant, 'variant_key' | 'required_audiences' | 'level'>;
  title: string;
  summary: string;
  body: string;
  meta: Record<string, unknown>;
  /** The segments the text rests on. A citation of anything else is not recorded. */
  evidenceIds: string[];
  documentIds: string[];
  inputHash: string;
  changeKind: string;
  note: string;
  author: { type: 'agent' | 'user' | 'system'; id: string | null; name: string | null };
  model: string | null;
  stats: Record<string, unknown>;
  /** The page's standing; left as it is when not given (a person's edit does not re-judge the page). */
  status?: string;
  links: Array<{ target: string; topicId?: string | null }>;
  aliases: string[];
  /** Store only if this is still the page's current revision (null: the page does not exist yet): the text was written against it. */
  ifCurrent?: string | null;
}

/**
 * A body with the rows and lists it speaks of (compile/whole.ts), the lines people wrote and the sections they locked
 * left as they are. The passages are read only where some line of it has lost what it led to.
 */
export async function madeWhole(d: {
  body: string;
  meta: Record<string, unknown>;
  topic: { id: string };
  variant: { variant_key: string };
}): Promise<string> {
  const asked = new Set<string>();
  const human = new Set((standing(d.meta as HumanRecord, d.body)?.lines ?? []).map((l) => l.h));
  const theirs = (line: string) => human.has(lineKey(line));
  const look = withWhole(d.body, {
    textOf: (id) => {
      asked.add(id);
      return undefined;
    },
    theirs,
  });
  if (look.body === d.body && asked.size === 0) return d.body;
  const passages = await sql<
    { id: string; text: string }[]
  >`select id, text from segments where id = any(${[...asked]})`;
  // A list the gate took a telephone number out of is not given it back.
  const texts = new Map(passages.map((p) => [p.id, withoutContactLines(p.text)]));
  const withNumbers = new Set(passages.filter((p) => hasContact(p.text)).map((p) => p.id));
  const { body } = withWhole(d.body, { textOf: (id) => texts.get(id), shows: (id) => !withNumbers.has(id), theirs });
  if (body === d.body) return body;
  const [page] = await sql<{ id: string }[]>`
    select id from articles where topic_id = ${d.topic.id} and variant_key = ${d.variant.variant_key}`;
  return page ? keepLocked(page.id, d.body, body) : body;
}

/**
 * Store a revision and make it the page's current one: the text, what it cites, the
 * links it makes, the names it answers to, and the entry in recent changes. The one
 * place a revision is written, for the writer and for people alike. A text no person wrote is stored with every table
 * and list it speaks of (madeWhole), whichever step took their lines out.
 *
 * Returns null when `ifCurrent` was given and the page has moved on since.
 */
export async function storeRevision(
  given: RevisionDraft,
): Promise<{ articleId: string; revisionId: string; seq: number } | null> {
  const d = given.author.type === 'user' ? given : { ...given, body: await madeWhole(given) };
  const titleNorm = normName(d.title);
  const counts = new Map<string, number>();
  for (const m of `${d.summary}\n${d.body}`.matchAll(/\[@([a-z0-9_]+)\]|\{\{원문:([a-z0-9_]+)\}\}/g)) {
    const id = (m[1] ?? m[2])!;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const known = new Set(d.evidenceIds);
  const docIds = [...new Set(d.documentIds)].sort();
  const actor =
    d.author.type === 'user' ? `user:${d.author.id}` : d.author.type === 'agent' ? 'agent:writer' : 'system';

  return withLock(`article:${d.topic.id}:${d.variant.variant_key}`, async (tx) => {
    let [a] = await tx<{ id: string; title: string; current_revision_id: string | null }[]>`
      select id, title, current_revision_id from articles where topic_id = ${d.topic.id} and variant_key = ${d.variant.variant_key}`;
    // A page that does not exist yet has no current revision: null, as a proposal for a new page records it.
    if (d.ifCurrent !== undefined && (a?.current_revision_id ?? null) !== d.ifCurrent) return null;
    const isNew = !a;
    if (!a) {
      a = { id: randomId('art'), title: d.title, current_revision_id: null };
      await tx`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm)
               values (${a.id}, ${d.topic.id}, ${d.variant.variant_key}, ${d.variant.required_audiences}, ${d.variant.level}, ${d.title}, ${titleNorm})`;
    }
    const [{ seq } = { seq: 1 }] = await tx<
      { seq: number }[]
    >`select coalesce(max(seq), 0) + 1 as seq from revisions where article_id = ${a.id}`;
    const revisionId = randomId('rev');
    await tx`
      insert into revisions (id, article_id, seq, title, summary, body, meta, evidence_segment_ids, evidence_document_ids,
                             required_audiences, level, input_hash, change_kind, note, author, author_type, author_id, author_name, model, stats)
      values (${revisionId}, ${a.id}, ${seq}, ${d.title}, ${d.summary}, ${d.body}, ${tx.json(d.meta as never)},
              ${d.evidenceIds}, ${docIds}, ${d.variant.required_audiences}, ${d.variant.level}, ${d.inputHash},
              ${d.changeKind}, ${d.note}, ${actor}, ${d.author.type}, ${d.author.id}, ${d.author.name}, ${d.model}, ${tx.json(d.stats as never)})`;
    const cites = [...counts]
      .filter(([id]) => known.has(id))
      .map(([segment_id, uses]) => ({ revision_id: revisionId, segment_id, uses }));
    if (cites.length) await tx`insert into citations ${tx(cites)}`;
    await tx`
      update articles set current_revision_id = ${revisionId}, title = ${d.title}, title_norm = ${titleNorm},
        summary = ${plainText(d.summary)}, required_audiences = ${d.variant.required_audiences}, level = ${d.variant.level},
        status = coalesce(${d.status ?? null}, status), quality = ${tx.json(d.stats as never)}, updated_at = now()
      where id = ${a.id}`;
    // The pages the text only names stay with it until its names are read again (compile/named.ts, keepNamed).
    await tx`delete from links where from_article_id = ${a.id} and not named`;
    const links = d.links.map((l) => ({
      from_article_id: a!.id,
      target_norm: normName(l.target),
      target_text: l.target,
      to_topic_id: l.topicId ?? null,
    }));
    if (links.length)
      await tx`
        insert into links ${tx([...new Map(links.map((l) => [l.target_norm, l])).values()])}
        on conflict (from_article_id, target_norm) do update set target_text = excluded.target_text, to_topic_id = excluded.to_topic_id, named = false`;
    await tx`delete from article_names where article_id = ${a.id} and kind in ('title', 'alias')`;
    const names = [{ name: d.title, kind: 'title' }, ...d.aliases.map((name) => ({ name, kind: 'alias' }))];
    if (!isNew && normName(a.title) !== titleNorm) names.push({ name: a.title, kind: 'former' });
    // A section is also reachable by its short name.
    if (d.topic.kind === 'section') names.push({ name: d.topic.name, kind: 'alias' });
    for (const n of names) {
      const norm = normName(n.name);
      if (norm.length < 2) continue;
      await tx`insert into article_names (article_id, name, norm, kind) values (${a.id}, ${n.name}, ${norm}, ${n.kind})
               on conflict (article_id, norm) do update set kind = case when article_names.kind = 'concept' then excluded.kind else article_names.kind end`;
    }
    await tx`
      insert into events (kind, actor, subject_type, subject_id, title, data, required_audiences, level)
      values (${isNew ? 'article.created' : 'article.updated'}, ${actor}, 'article', ${a.id}, ${d.title},
              ${tx.json({ revision_id: revisionId, seq, change_kind: d.changeKind, note: d.note, topic_kind: d.topic.kind, document_ids: docIds, author_type: d.author.type, author_name: d.author.name } as never)},
              ${d.variant.required_audiences}, ${d.variant.level})`;
    return { articleId: a.id, revisionId, seq };
  });
}

/** What the writer built, as the revision it would publish in the name of the agent that built it. */
export async function draftOf(
  topic: Topic,
  variant: Variant,
  built: Built,
  ev: Ev[],
  inputHash: string,
  changeKind: string,
  note: string,
): Promise<RevisionDraft> {
  const stats = built.stats as {
    coverage?: number;
    units?: number;
    verify?: Partial<ClaimStats>;
    claims?: { untrusted?: number; dropped?: number };
    dropped_uncited?: number;
    dropped_numbers?: number;
    dropped_off_picture?: number;
  };
  const lost =
    (stats.verify?.drop ?? 0) +
    (stats.verify?.unverified ?? 0) +
    (stats.verify?.unquoted ?? 0) +
    (stats.claims?.untrusted ?? 0) +
    (stats.claims?.dropped ?? 0) +
    (stats.dropped_uncited ?? 0) +
    (stats.dropped_numbers ?? 0) +
    (stats.dropped_off_picture ?? 0);
  // Many removed lines mean the draft was poor: publish what survived, and flag it.
  const status = lost > Math.max(4, (stats.units ?? 0) * 0.35) || stats.verify?.failed ? 'needs_review' : 'published';
  const agentId = currentAgent();
  // Signed by the agent that wrote it (its profile's name: "위키 편집자"), not by the runner it ran on.
  const profile = await workingAs().catch(() => null);
  const [agent] = profile
    ? [{ name: profile.name }]
    : agentId
      ? await sql<{ name: string }[]>`select name from agents where id = ${agentId}`
      : [];
  return {
    topic,
    variant,
    title: built.title,
    summary: built.summary,
    body: built.body,
    meta: {
      aliases: built.aliases,
      ...(built.aliasSources?.length
        ? { alias_sources: built.aliasSources.filter((n) => built.aliases.includes(n.name)) }
        : {}),
      ...(built.earlier?.length ? { earlier: built.earlier } : {}),
      questions: built.questions,
      categories: built.categories,
      amendments: built.amendments,
      ...(built.human ? { human: built.human } : {}),
      ...(built.humanStale?.length ? { human_stale: built.humanStale } : {}),
    },
    evidenceIds: ev.map((e) => e.id),
    documentIds: ev.map((e) => e.document_id),
    inputHash,
    changeKind,
    note,
    author: { type: 'agent', id: agentId, name: agent?.name ?? null },
    model: writerModel(),
    stats: built.stats,
    status,
    links: built.links,
    aliases: built.aliases,
  };
}

export async function retire(articleIds: string[]): Promise<void> {
  for (const id of articleIds) {
    await sql`update articles set status = 'retired', updated_at = now() where id = ${id} and status <> 'retired'`;
    await indexArticle(id);
  }
}

/**
 * Point the names of concepts at the section article that covers them best.
 * A concept that has its own article is found there first; a reader who may not
 * read that article, or a concept known to one document only, lands on the section.
 */
export async function syncConceptNames(documentId: string): Promise<void> {
  const changed = await withLock(`concept-names:${documentId}`, async (tx) => {
    const before = await tx<{ article_id: string; norm: string }[]>`
      select an.article_id, an.norm from article_names an join articles a on a.id = an.article_id join topics t on t.id = a.topic_id
      where t.kind = 'section' and t.document_id = ${documentId} and an.kind = 'concept'`;
    const rows = await tx<{ article_id: string; name: string; norm: string }[]>`
      with overlap as (
        select c.topic_id as concept_id, s.topic_id as section_id, count(*) as n
        from topic_evidence c
        join topics ct on ct.id = c.topic_id and ct.kind = 'concept' and ct.status = 'active'
        join topic_evidence s on s.segment_id = c.segment_id and s.origin <> 'context'
        join topics st on st.id = s.topic_id and st.kind = 'section' and st.status = 'active' and st.document_id = ${documentId}
        where c.document_id = ${documentId} and c.origin <> 'retrieval'
        group by 1, 2
      ), best as (
        select distinct on (concept_id) concept_id, section_id from overlap order by concept_id, n desc, section_id
      )
      select distinct a.id as article_id, tn.name, tn.norm
      from best b
      join articles a on a.topic_id = b.section_id and a.status <> 'retired'
      join topic_names tn on tn.topic_id = b.concept_id and tn.document_id = ${documentId}`;
    await tx`
      delete from article_names an using articles a, topics t
      where an.article_id = a.id and a.topic_id = t.id and t.kind = 'section' and t.document_id = ${documentId} and an.kind = 'concept'`;
    for (const r of rows) {
      await tx`insert into article_names (article_id, name, norm, kind) values (${r.article_id}, ${r.name}, ${r.norm}, 'concept') on conflict do nothing`;
    }
    // Articles whose set of names changed must be found under the new names.
    const sig = (list: Array<{ article_id: string; norm: string }>) => {
      const m = new Map<string, string[]>();
      for (const x of list) m.set(x.article_id, [...(m.get(x.article_id) ?? []), x.norm]);
      return new Map([...m].map(([k, v]) => [k, v.sort().join('|')]));
    };
    const a = sig(before);
    const b = sig(rows);
    const articles = [...new Set([...a.keys(), ...b.keys()])].filter((id) => a.get(id) !== b.get(id));
    // The names themselves, for the links written to them: a page gaining or losing a name is
    // not a change to the page, so nothing else tells the link upkeep about it.
    const key = (x: { article_id: string; norm: string }) => `${x.article_id}\n${x.norm}`;
    const had = new Set(before.map(key));
    const has = new Set(rows.map(key));
    const norms = [
      ...new Set(
        [...before.filter((x) => !has.has(key(x))), ...rows.filter((x) => !had.has(key(x)))].map((x) => x.norm),
      ),
    ];
    return { articles, norms };
  });
  for (const id of changed.articles) await indexArticle(id);
  await relink({ norms: changed.norms });
}
