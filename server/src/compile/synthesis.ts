/**
 * Pages across documents that the editors proposed themselves (topics.kind = 'synthesis').
 *
 * Such a page is written by the same writer as every other page (write/), from the evidence an
 * editorial decision attached to its topic (editorial.ts), and checked by the same verifier: every
 * line cites a passage, and a page whose evidence changes is written again through the usual
 * machinery. What differs is what the writer is told. Its role (content pack, writer.role.synthesis)
 * keeps opinions and forecasts with their author and date, keeps rules within their scope, never
 * merges figures of different sources, units or dates into one, and puts the page's own comparison
 * of its sources under one fixed heading. Its structure follows the kind of page the editors chose
 * (writer.about.synthesis with synthesis.kinds): outlooks over time, a comparison, a concept across
 * sources, a history of changes, findings across studies, or a kind the editors named. And it is
 * told, for each document, what it is and who issued it when (document-facts.ts), so that who said
 * what and when can be written.
 */
import { canSee, fullest, type Viewer } from '../auth/acl.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { readableWith } from './corrections.ts';
import { factsOf } from './document-facts.ts';

/** Kinds of topic written from several documents: their evidence is shared out by document, and their links follow their evidence. */
export const acrossDocuments = (kind: string): boolean => kind === 'concept' || kind === 'synthesis';

/** The structure a page of this kind is written in. Pure. */
export function structureFor(pageKind: string | null): string {
  return (pageKind && prompts.synthesis.kinds[pageKind]) || prompts.synthesis.other(pageKind ?? 'synthesis');
}

/**
 * What the writer of a page across documents is told under its title: its kind's structure, its
 * subject as the editors stated it, and each document it is written from with who issued it when,
 * oldest first. Part of the page's inputs: a change here writes the page again.
 */
export async function synthesisAbout(topicId: string, documentIds: string[]): Promise<string> {
  const [t] = await sql<
    { descriptor: string; name: string; page_kind: string | null }[]
  >`select descriptor, name, page_kind from topics where id = ${topicId}`;
  const facts = [...(await factsOf(documentIds)).values()].sort(
    (a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999') || a.id.localeCompare(b.id),
  );
  const sources = facts.map((f) => prompts.synthesis.source(f.title, f.line)).join('\n');
  return prompts.writer.about.synthesis(
    structureFor(t?.page_kind ?? null),
    t?.descriptor || t?.name || '',
    documentIds.length,
    sources,
  );
}

/**
 * Of a synthesis page's variants, those whose readers may read every document the editors read
 * when they proposed the page and named it (editorial_decisions.documents; the pages shown to them
 * are as those readers may read them, discover.ts nearPages). The page's name and subject come
 * from that reading: a variant for other readers is not written.
 */
export async function readingWhatWasDecided<V extends { required_audiences: string[]; level: number }>(
  topicId: string,
  variants: V[],
): Promise<V[]> {
  const basis = await sql<{ audience_id: string; level: number; open: boolean }[]>`
    select distinct readers_of(d.audience_id) as audience_id, d.level, ('all' = any(a.principals)) as open
    from editorial_decisions e cross join unnest(e.documents) x(id) join documents d on d.id = x.id join audiences a on a.id = readers_of(d.audience_id)
    where e.topic_id = ${topicId} and e.action = 'new_page'`;
  return variants.filter((v) => basis.every((d) => readableWith(d, v)));
}

/**
 * What the writer of a page across documents (concept or synthesis) is told about sources the
 * editors chose to add as what was said at a later date (editorial.ts, dated_section): those of
 * this variant's documents, with their dates, oldest first. Empty for a page with none, so that
 * the description, and with it the inputs, of every other page stays as it was.
 */
export async function datedAbout(topicId: string, documentIds: string[]): Promise<string> {
  if (documentIds.length === 0) return '';
  const rows = await sql<{ document_id: string }[]>`
    select distinct unnest(chosen_documents) as document_id from editorial_decisions
    where action = 'dated_section' and status = 'applied' and targets @> array[${topicId}]::text[]`;
  const ids = rows.map((r) => r.document_id).filter((d) => documentIds.includes(d));
  if (ids.length === 0) return '';
  const facts = [...(await factsOf(ids)).values()].sort(
    (a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999') || a.id.localeCompare(b.id),
  );
  return `\n${prompts.writer.about.dated(facts.map((f) => prompts.synthesis.source(f.title, f.line)).join('\n'))}`;
}

/**
 * Pages an editorial decision tied to this one as "see also" (editorial.ts, link), as this viewer
 * may open them: the fullest variant of each they may read, and nothing they may not.
 */
export async function seeAlsoPages(
  topicId: string,
  viewer: Viewer,
): Promise<Array<{ id: string; title: string; kind: string }>> {
  const rows = await sql<{ id: string; title: string; kind: string; required_audiences: string[]; level: number }[]>`
    select distinct on (t.id) x.id, x.title, t.kind, x.required_audiences, x.level
    from topic_relations r join topics t on t.id = r.related_id and t.status = 'active'
    join articles x on x.topic_id = t.id and x.status <> 'retired' and x.current_revision_id is not null and ${fullest(viewer, 'x')}
    where r.topic_id = ${topicId} and r.relation = 'see_also'
    order by t.id, cardinality(x.required_audiences) desc, x.level desc`;
  return rows.filter((x) => canSee(viewer, x)).map(({ id, title, kind }) => ({ id, title, kind }));
}

/** The kind of a page across documents, for the label above its title. Null for every other page. */
export async function pageKindOfTopic(topicId: string): Promise<string | null> {
  const [t] = await sql<
    { page_kind: string | null }[]
  >`select page_kind from topics where id = ${topicId} and kind = 'synthesis'`;
  return t?.page_kind ?? null;
}
