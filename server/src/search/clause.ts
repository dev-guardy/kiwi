/**
 * A part of a source asked for by the source and the part: its title, then the part's key or its heading.
 *
 * Asked word for word, such a query matches every section of the source by its title, and the part asked for by a
 * word or a number among many: a passage that cites a part by its key holds the key as much as the part itself. So
 * the source is read out of the query (its title, whole or a clear part of it, spaces aside), and then the part:
 * the passage whose key the segmenter gave (a clause's number, an article's, a heading's identity that survives
 * amendment: segment/segmenter.ts) is in the rest of the query, or else the passage whose heading holds the rest. The
 * search puts those passages among its candidates and the source before the pages that only share its title's words
 * (search/query.ts).
 *
 * Nothing is guessed: a query that names no source, or names more than one equally, names nothing here.
 */
import { canSee, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';
import { normName } from '../util/text.ts';

/** A part of a title this long (spaces and marks aside) says which source is meant. */
const TITLE_PART_MIN = 5;
/** A key or a heading is looked for by this much of the query at least. */
const PART_MIN = 2;
/** More sources than this answering to the query: it names none of them. */
const SOURCES_MOST = 2;
/** Parts of one source given for a query at most. */
const PARTS_MOST = 2;

export interface NamedPart {
  document_id: string;
  segment_id: string;
}

/** The longest run of `said` from its start (or, `fromEnd`, to its end) that `title` holds; 0 when shorter than a title part. */
function heldRun(said: string, title: string, fromEnd: boolean): number {
  for (let n = said.length; n >= TITLE_PART_MIN; n--)
    if (title.includes(fromEnd ? said.slice(said.length - n) : said.slice(0, n))) return n;
  return 0;
}

/** The parts of sources the query names, with the source each is of; none when it names no source surely. */
export async function partsNamed(query: string, viewer: Viewer): Promise<NamedPart[]> {
  const said = normName(query);
  if (said.length < TITLE_PART_MIN + PART_MIN) return [];
  // The source: its title wholly in the query, or a clear part of it opening or closing the query.
  const docs = (
    await sql<{ id: string; title_norm: string; audience_id: string; level: number; version: string }[]>`
      select id, title_norm, audience_id, level, current_version_id as version from documents
      where current_version_id is not null and length(title_norm) >= ${TITLE_PART_MIN} and title_norm <> ${said}
        and (strpos(${said}, title_norm) > 0
          or strpos(title_norm, ${said.slice(0, TITLE_PART_MIN)}) > 0
          or strpos(title_norm, ${said.slice(-TITLE_PART_MIN)}) > 0)`
  ).filter((d) => canSee(viewer, { required_audiences: [d.audience_id], level: d.level }));
  const read = docs
    .map((d) => {
      if (said.includes(d.title_norm)) return { d, held: d.title_norm.length, rest: said.replace(d.title_norm, '') };
      const head = heldRun(said, d.title_norm, false);
      const tail = heldRun(said, d.title_norm, true);
      const held = Math.max(head, tail);
      return { d, held, rest: head >= tail ? said.slice(head) : said.slice(0, said.length - tail) };
    })
    .filter((r) => r.held >= TITLE_PART_MIN && r.rest.length >= PART_MIN);
  if (read.length === 0) return [];
  // The source the query holds the most of is the one meant.
  const most = Math.max(...read.map((r) => r.held));
  const meant = read.filter((r) => r.held === most);
  if (meant.length > SOURCES_MOST) return [];
  const out: NamedPart[] = [];
  for (const { d, rest } of meant) {
    const parts = await sql<{ segment_id: string; key: string | null; label: string | null }[]>`
      select segment_id, key, label from version_segments where version_id = ${d.version} order by ordinal`;
    // The part whose key the rest holds, the longest such key first; else the part whose heading holds the rest.
    const keyed = parts
      .map((p) => ({ p, k: normName(p.key ?? '') }))
      .filter((x) => x.k.length >= PART_MIN && rest.includes(x.k))
      .sort((a, b) => b.k.length - a.k.length);
    const found = keyed.length
      ? keyed.filter((x) => x.k.length === keyed[0]!.k.length).map((x) => x.p)
      : parts.filter((p) => normName(p.label ?? '').includes(rest));
    out.push(...found.slice(0, PARTS_MOST).map((p) => ({ document_id: d.id, segment_id: p.segment_id })));
  }
  return out;
}
