/**
 * What the editors need to know about a document before they put it beside another: what it is,
 * who speaks in it and when, and whether it is a source of its own or a copy of another.
 *
 * Discovery (discover.ts), the editorial decision (editorial.ts) and the synthesis writer
 * (synthesis.ts) read these facts through this one module. They come from the profile of the
 * document's current edition when it has one (ingest/profile.ts: kinds, issuer, authors, stance,
 * the date its content is as of), and otherwise from what the ingest card recorded on the
 * document and its edition (type, issuer, issued or effective date). Which documents are one
 * source comes from their relations (document_relations, kept by the ingest: duplicate, edition
 * of, translation of) and, for documents not related yet, from the passages they share.
 */

import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { contentDate, profileLine, profilesOf } from '../ingest/profile.ts';

export interface DocumentFacts {
  id: string;
  title: string;
  collectionId: string;
  /** One line for a model: what the document is, who issued or wrote it, when. */
  line: string;
  /** Who speaks in it: the issuer or the authors. A view of theirs is attributed to these names. */
  voices: string[];
  /** The date its content speaks as of (as of, in force, or issued), as the source gives it; null when unknown. */
  date: string | null;
  /**
   * Where it lies in its collection's folders ("Rules › Personnel"), as the librarian or a person placed it
   * (drive/): whose material it is and what it is about, in the collection's own order. Empty when it waits to be
   * filed or lies at the top. Said to the editors beside the line; not part of what a page is written from, so that
   * a reorganised tree writes no page again.
   */
  place: string;
}

/** Who speaks in a profiled document: its issuer, its authors, and whose opinions it says it holds. Pure. */
export function voicesOf(p: {
  issuer?: { value: string };
  authors?: { value: string[] };
  stance: Array<{ kind: string; whose: string | null }>;
}): string[] {
  const all = [
    p.issuer?.value,
    ...(p.authors?.value ?? []),
    ...p.stance.filter((s) => s.kind === 'opinions').map((s) => s.whose),
  ];
  return [...new Set(all.map((v) => (v ?? '').trim()).filter(Boolean))];
}

/** What the ingest card recorded: the document's type, issuer and issued or effective date. */
async function cardFactsOf(documentIds: string[]): Promise<Map<string, DocumentFacts>> {
  if (documentIds.length === 0) return new Map();
  const rows = await sql<
    {
      id: string;
      title: string;
      collection_id: string;
      doc_type: string;
      issuer: string | null;
      date: string | null;
      place: string | null;
    }[]
  >`
    select d.id, d.title, d.collection_id, d.doc_type, coalesce(d.issuer, v.meta->'header'->>'issuer') as issuer,
           coalesce(v.issued_date, v.effective_date)::text as date,
           (with recursive up as (
              select f.id, f.parent_id, f.name, 1 as lv from folders f where f.id = d.folder_id
              union all select p.id, p.parent_id, p.name, up.lv + 1 from folders p join up on p.id = up.parent_id
            ) select string_agg(name, ' › ' order by lv desc) from up) as place
    from documents d left join document_versions v on v.id = d.current_version_id
    where d.id = any(${documentIds})`;
  return new Map(
    rows.map((r) => [
      r.id,
      {
        id: r.id,
        title: r.title,
        collectionId: r.collection_id,
        line: prompts.editorial.sourceLine(r.doc_type, r.issuer, r.date),
        voices: r.issuer ? [r.issuer] : [],
        date: r.date,
        place: r.place ?? '',
      },
    ]),
  );
}

/** Facts of each document asked for that exists: from its profile when it has one, from its card otherwise. */
export async function factsOf(documentIds: string[]): Promise<Map<string, DocumentFacts>> {
  const out = await cardFactsOf(documentIds);
  if (out.size === 0) return out;
  for (const [id, p] of await profilesOf([...out.keys()])) {
    const card = out.get(id)!;
    const voices = voicesOf(p);
    out.set(id, {
      ...card,
      line: profileLine(p) || card.line,
      voices: voices.length ? voices : card.voices,
      date: contentDate(p)?.date ?? card.date,
    });
  }
  return out;
}

/**
 * Two documents whose current text is mostly the same passages are one source: the same
 * report uploaded twice, a file and its reprint. Passages are compared by their normal form
 * (segments.norm_hash), so a copy in another format counts too.
 */
export const DUPLICATE_SHARE = 0.8;

/**
 * The documents grouped into independent sources: each group is one source however many copies
 * it has. Evidence from two documents of one group is evidence from one source.
 *
 * Stricter than ingest/relations.ts (independentSources), which joins only confirmed relations:
 * this decides whether there is enough evidence to write a page, so an uncertain relation joins
 * too, and so does mostly shared text the ingest has not related yet. A person's word wins over
 * the text (as ingest/relations.ts, keptApartByPerson): two sources a person kept apart are two.
 */
export async function independentGroups(documentIds: string[]): Promise<string[][]> {
  const ids = [...new Set(documentIds)].sort();
  if (ids.length < 2) return ids.map((id) => [id]);
  const pairs = await sql<{ a: string; b: string }[]>`
    with cur as (
      select s.document_id, s.norm_hash
      from documents d join version_segments vs on vs.version_id = d.current_version_id
      join segments s on s.id = vs.segment_id
      where d.id = any(${ids}) and s.material
      group by s.document_id, s.norm_hash
    ), size as (select document_id, count(*)::float8 as n from cur group by document_id)
    select x.document_id as a, y.document_id as b
    from cur x join cur y on y.norm_hash = x.norm_hash and y.document_id > x.document_id
    group by x.document_id, y.document_id
    having count(*) >= ${DUPLICATE_SHARE} * least((select n from size where document_id = x.document_id), (select n from size where document_id = y.document_id))
      and not exists (
        select 1 from document_relations r
        where r.decided_by = 'person'
          and ((r.from_document_id = x.document_id and r.to_document_id = y.document_id) or (r.from_document_id = y.document_id and r.to_document_id = x.document_id))
          and not (r.status = 'confirmed' and r.kind in ('duplicate', 'revision_of', 'translation_of')))
    union
    -- Documents the ingest found to be one document in another file, edition or language. An
    -- uncertain relation counts too: two sources are not counted as independent on a guess.
    select from_document_id as a, to_document_id as b from document_relations
    where kind in ('duplicate', 'revision_of', 'translation_of') and status <> 'rejected'
      and from_document_id = any(${ids}) and to_document_id = any(${ids})`;
  return groupPairs(ids, pairs);
}

/** Join ids connected by pairs into groups (a union-find), each group and the list sorted. Pure. */
export function groupPairs(ids: string[], pairs: Array<{ a: string; b: string }>): string[][] {
  const parent = new Map(ids.map((id) => [id, id]));
  const root = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  for (const { a, b } of pairs) {
    if (!parent.has(a) || !parent.has(b)) continue;
    const [ra, rb] = [root(a), root(b)];
    if (ra === rb) continue;
    // The later root in text order joins the earlier one.
    const [low, high] = ra < rb ? [ra, rb] : [rb, ra];
    parent.set(high, low);
  }
  const groups = new Map<string, string[]>();
  for (const id of ids) groups.set(root(id), [...(groups.get(root(id)) ?? []), id]);
  return [...groups.values()].map((g) => g.sort()).sort((x, y) => (x[0]! < y[0]! ? -1 : 1));
}

/** How many independent sources these documents are. */
export const independentCount = async (documentIds: string[]): Promise<number> =>
  (await independentGroups(documentIds)).length;
