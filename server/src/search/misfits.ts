/**
 * Citations that do not fit the text they name: an article that was deleted, one the source does not have, a second
 * paragraph of an article that has one.
 *
 * Rules cite one another by number, and numbers move. A directive goes on citing the paragraph an amendment of the act
 * took away; a ruling prints one article's number for another's. Whoever follows such a citation reads the wrong rule,
 * or finds none, and nothing in the citing text says so. Both ends are here (search/linked.ts), so it can be told: to
 * the reader at the passage, to an assistant beside what it cites, and to whoever keeps the rules, as a list.
 *
 * It is told of the edition in force. A citation may have been right when it was written, so what is said is what is
 * there now and not that anyone erred. Only what the text shows is claimed (segment/within.ts): appendices are left out,
 * since a file often comes without them, and so is an addendum, which speaks of the text as it was.
 */
import { canSee, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';
import { ruleKey, ruleOf, withoutRule } from '../segment/rules.ts';
import { isDeleted, partAt, partOf } from '../segment/within.ts';
import { tag } from './linked.ts';

export interface Misfit {
  /** The passage that cites, and the words that do. */
  segment_id: string;
  document_id: string;
  title: string;
  label: string;
  said: string;
  /** The source cited, and the article itself where there is one. */
  of: { document_id: string; title: string; segment_id?: string };
  /** The article is not in it; its text is only that it was deleted; or it lacks the part cited. */
  why: 'gone' | 'deleted' | 'part';
  /** What is not there: "제28조", "제2항". */
  lacks: string;
}

interface Cited {
  segment_id: string;
  document_id: string;
  title: string;
  label: string;
  audience_id: string;
  level: number;
  said: string;
  place: string;
  of_document: string;
  of_title: string;
  of_version: string;
  of_audience: string;
  of_level: number;
}

/** The part cited, off the words that cite: "도서관법 제28조 제2항". */
const partCited = (said: string) => partAt(/^.*제\s*\d+\s*조(?:\s*의\s*\d+)?(.*)$/s.exec(said)?.[1] ?? '')?.part;
const key = (version: string, place: string) => `${version} ${place}`;
/** The first article of the rule a place is of: "제1조 [2]" of "제9조 [2]". */
const firstOf = (place: string) => ruleKey('제1조', ruleOf(place));

/** The citations that do not fit, of the passages given, or of every source this reader may read, in the order of the citing sources. */
export async function misfits(viewer: Viewer, ids?: readonly string[]): Promise<Misfit[]> {
  if (ids?.length === 0) return [];
  const cited = (
    await sql<Cited[]>`
      with named as (
        select r.segment_id, r.n, r.said, r.place || ${tag} as place, r.document_id, coalesce(dn.document_id, r.document_id) as of_document,
               count(*) over (partition by r.segment_id, r.n)::int as sources
        from passage_refs r left join document_names dn on dn.name = r.name
        where r.place ~ '^제[0-9]+조' and (r.name is null or dn.document_id is not null)
          ${ids ? sql`and r.segment_id = any(${ids as string[]})` : sql``}
      )
      select n.segment_id, n.said, n.place, d.id as document_id, d.title, d.audience_id, d.level, vs.label,
             o.id as of_document, o.title as of_title, o.current_version_id as of_version, o.audience_id as of_audience, o.level as of_level
      from named n join documents d on d.id = n.document_id join segments s on s.id = n.segment_id
      join version_segments vs on vs.version_id = d.current_version_id and vs.segment_id = n.segment_id
      join documents o on o.id = n.of_document
      where n.sources = 1 and o.current_version_id is not null
        and s.kind in ('article', 'appendix', 'section') and vs.key not like '부칙%'
      order by d.title, d.id, vs.ordinal, n.n`
  ).filter(
    (r) =>
      canSee(viewer, { required_audiences: [r.audience_id], level: r.level }) &&
      canSee(viewer, { required_audiences: [r.of_audience], level: r.of_level }),
  );
  if (cited.length === 0) return [];
  const held = await sql<{ version_id: string; place: string; segment_id: string; text: string }[]>`
    select vs.version_id, regexp_replace(vs.key, '(#[0-9]+| [(][0-9]+[)])$', '') as place, vs.segment_id, s.text
    from version_segments vs join segments s on s.id = vs.segment_id
    where vs.version_id = any(${[...new Set(cited.map((c) => c.of_version))]}) and s.kind = 'article'
      and regexp_replace(vs.key, '(#[0-9]+| [(][0-9]+[)])$', '') = any(${[...new Set(cited.flatMap((c) => [c.place, firstOf(c.place)]))]})
    order by vs.version_id, vs.ordinal`;
  const articles = new Map<string, { segment_id: string; text: string }>();
  for (const h of held) {
    const k = key(h.version_id, h.place);
    const before = articles.get(k);
    if (before) before.text += `\n${h.text}`;
    else articles.set(k, { segment_id: h.segment_id, text: h.text });
  }
  const out = new Map<string, Misfit>();
  for (const c of cited) {
    // A source that is not laid down in articles lacks none.
    if (!articles.has(key(c.of_version, firstOf(c.place)))) continue;
    const article = articles.get(key(c.of_version, c.place));
    const part = article ? partCited(c.said) : undefined;
    const read = article && part ? partOf(article.text, part) : undefined;
    const why = !article ? 'gone' : isDeleted(article.text) ? 'deleted' : read && 'lacks' in read ? 'part' : undefined;
    if (!why) continue;
    const m: Misfit = {
      segment_id: c.segment_id,
      document_id: c.document_id,
      title: c.title,
      label: c.label,
      said: c.said,
      of: {
        document_id: c.of_document,
        title: c.of_title,
        ...(article ? { segment_id: article.segment_id } : {}),
      },
      why,
      lacks: why === 'part' && read && 'lacks' in read ? read.lacks : withoutRule(c.place),
    };
    // In the list of all, an article cut in several parts says it once.
    out.set(`${ids ? c.segment_id : `${c.document_id} ${c.label}`} ${c.of_document} ${c.said}`, m);
  }
  return [...out.values()];
}
