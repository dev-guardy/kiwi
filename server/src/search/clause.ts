/**
 * A part of a source asked for by the source and the part: "국방 기록관리 훈령 제23조", "기록관리 훈령 제23조의2",
 * "국방 기록관리 훈령 기록물의 회수".
 *
 * Asked word for word, such a query matches every section of the source by its title, and the clause asked for by
 * one number among many: a clause that cites "제23조에 따라" holds the number as much as 제23조 itself. So the source
 * is read out of the query (its title, whole or a clear part of it, spaces aside) and then the part: the clause of
 * that number (a statute's clauses keep their number as their identity, segment/segmenter.ts) or, with no number,
 * the passage whose heading holds the rest of the query. The search puts those passages among its candidates and
 * the source before the pages that only share its title's words (search/query.ts).
 *
 * Nothing is guessed: a query that names no source, or names several equally, names nothing here.
 */
import { canSee, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';
import { normName } from '../util/text.ts';

/** A clause by its number, as people write it: 제23조, 제 23 조, 제23조의2. */
const CLAUSE = /제\s*(\d+)\s*조(?:\s*의\s*(\d+))?/;
/** A part of a title this long (spaces and marks aside) says which source is meant: "기록관리훈령". */
const TITLE_PART_MIN = 5;
/** A heading is looked for by this much of the query at least. */
const HEADING_MIN = 2;
/** More sources than this answering to the query: it names none of them. */
const SOURCES_MOST = 2;

export interface NamedPart {
  document_id: string;
  segment_id: string;
}

/** The clause a query names by number, as the segmenter keys it, and the query without it. */
export function clauseIn(query: string): { clause: string; rest: string } | undefined {
  const m = query.match(CLAUSE);
  if (!m) return undefined;
  const clause = m[2] ? `제${m[1]}조의${m[2]}` : `제${m[1]}조`;
  return {
    clause,
    rest: `${query.slice(0, m.index)} ${query.slice(m.index! + m[0].length)}`.replace(/\s+/g, ' ').trim(),
  };
}

/** The parts of sources the query names, with the source each is of; none when it names no source surely. */
export async function partsNamed(query: string, viewer: Viewer): Promise<NamedPart[]> {
  const byNumber = clauseIn(query);
  const said = normName(byNumber ? byNumber.rest : query);
  if (said.length < TITLE_PART_MIN) return [];
  // The source: its whole title in the query (with the part's heading after it), or the query a clear part of it.
  const docs = (
    await sql<{ id: string; title_norm: string; audience_id: string; level: number; version: string }[]>`
      select id, title_norm, audience_id, level, current_version_id as version from documents
      where current_version_id is not null and length(title_norm) >= ${TITLE_PART_MIN}
        and (strpos(${said}, title_norm) > 0 or strpos(title_norm, ${said}) > 0)`
  ).filter((d) => canSee(viewer, { required_audiences: [d.audience_id], level: d.level }));
  if (docs.length === 0) return [];
  // The longest title wholly in the query is the one meant; failing that, the query is part of a title.
  const whole = docs
    .filter((d) => said.includes(d.title_norm))
    .sort((a, b) => b.title_norm.length - a.title_norm.length);
  const meant = whole.length ? whole.filter((d) => d.title_norm.length === whole[0]!.title_norm.length) : docs;
  if (meant.length > SOURCES_MOST) return [];
  const out: NamedPart[] = [];
  for (const d of meant) {
    if (byNumber) {
      const rows = await sql<{ segment_id: string }[]>`
        select segment_id from version_segments
        where version_id = ${d.version} and (key = ${byNumber.clause} or label = ${byNumber.clause}
          or label like ${`${byNumber.clause}(%`} or label like ${`${byNumber.clause} %`})
        order by ordinal limit 2`;
      out.push(...rows.map((r) => ({ document_id: d.id, segment_id: r.segment_id })));
      continue;
    }
    // No number: the rest of the query, past the title, is the heading of the part.
    const heading = whole.length ? said.replace(d.title_norm, '') : '';
    if (heading.length < HEADING_MIN) continue;
    const rows = await sql<{ segment_id: string }[]>`
      select segment_id from version_segments
      where version_id = ${d.version}
        and strpos(regexp_replace(lower(coalesce(label, '')), '[^가-힣a-z0-9]', '', 'g'), ${heading}) > 0
      order by ordinal limit 2`;
    out.push(...rows.map((r) => ({ document_id: d.id, segment_id: r.segment_id })));
  }
  return out;
}
