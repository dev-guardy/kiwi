/**
 * What stands with an article and is not in its words: the table it prints as a picture.
 *
 * The national law database exports an act with its tables drawn: "the least time in each rank is as follows", and then
 * an image. The picture is kept and read as a passage of its own, and whoever is given the article alone is given a
 * sentence that breaks off where its content begins. So the pictures of an article go with it, to a reader and to an
 * assistant.
 */
import { canSee, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';
import { figureForReader } from '../segment/segmenter.ts';

export interface Picture {
  segment_id: string;
  label: string;
  /** What it was read to show, with the letters in it. */
  text: string;
  width: number;
  height: number;
}

/** Pictures given with one passage, at the most. */
const PICTURES_MOST = 3;
/** A line that promises something after it: "…은 다음과 같다.", "…as follows:". */
const PROMISES = /(?:(?:다음|아래)[^\n]{0,24}?같(?:다|음)[^\n]{0,90}|(?:as follows|the following)[^\n]{0,60})$/i;
/** A line that is what was promised: a row, an item, a paragraph's own list. */
const LISTS =
  /^\s*(?:\||\d{1,3}(?:\s*의\s*\d+)?\s*[.)]|[가나다라마바사아자차카타파하]\s*[.)]|[a-z]\s*[.)]|[-*•·○●◦▪■□◇◆▶▷※☞]|[(（](?:\d+|[가나다라마바사아자차카타파하])[)）]|[㉠-㉻➀-➓]|\{\{)/;

/** Where, in an article's text, what it promises is not there: the end of the line that promises. Undefined where nothing is missing. Pure. */
export function brokenOff(text: string): number | undefined {
  const lines = text.split('\n');
  let at = 0;
  for (const [i, line] of lines.entries()) {
    at += line.length + 1;
    if (!PROMISES.test(line.trim())) continue;
    const next = lines.slice(i + 1).find((l) => l.trim());
    if (next === undefined || !LISTS.test(next)) return at - 1;
  }
  return undefined;
}

/** An article or an appendix, by its label; prose promises things loosely, and is not held to them. */
const RULE = /^\s*(?:제\s*\d+\s*조|[[［【〔<〈]?\s*별\s*[표지])/;
/** "제12조(…) (1/3)": what one part promises at its end the next may hold. */
const EARLIER_PART = /\((\d+)\/(?!\1\))\d+\)\s*$/;

/**
 * Where an article breaks off and nothing the wiki holds goes there: a table its source prints as a picture that was
 * not read. Said to whoever is given the article, for nobody can tell it from the words alone. `drawn`: whether a
 * picture of it is held. Pure.
 */
export function holeIn(label: string, text: string, drawn: boolean): number | undefined {
  if (drawn || !RULE.test(label)) return undefined;
  const at = brokenOff(text);
  return at !== undefined && EARLIER_PART.test(label) && at >= text.trimEnd().length ? undefined : at;
}

export interface Hole {
  document_id: string;
  title: string;
  annexes: Array<{ segment_id: string; label: string }>;
}

/** The articles of every source that break off so, by source, of those this administrator may read: files to read again, or to replace. */
export async function holes(viewer: Viewer): Promise<Hole[]> {
  const rows = await sql<
    {
      segment_id: string;
      label: string;
      text: string;
      document_id: string;
      title: string;
      audience_id: string;
      level: number;
    }[]
  >`
    select vs.segment_id, vs.label, s.text, d.id as document_id, d.title, d.audience_id, d.level
    from documents d join version_segments vs on vs.version_id = d.current_version_id join segments s on s.id = vs.segment_id
    where s.kind in ('article', 'appendix') and s.text ~* '(다음|아래)[^\\n]{0,24}같|as follows|the following' order by d.title, vs.ordinal`;
  const open = rows.filter(
    (r) =>
      holeIn(r.label, r.text, false) !== undefined &&
      canSee(viewer, { required_audiences: [r.audience_id], level: r.level }),
  );
  const pictures = await picturesIn(open.map((r) => r.segment_id));
  const by = new Map<string, Hole>();
  for (const r of open) {
    if (pictures.has(r.segment_id)) continue;
    const of = by.get(r.document_id) ?? { document_id: r.document_id, title: r.title, annexes: [] };
    by.set(r.document_id, of);
    of.annexes.push({ segment_id: r.segment_id, label: r.label });
  }
  return [...by.values()];
}

/** The pictures that stand in each of the articles and appendices given, as each stands in its source's edition in force. */
export async function picturesIn(ids: readonly string[]): Promise<Map<string, Picture[]>> {
  const out = new Map<string, Picture[]>();
  if (ids.length === 0) return out;
  const rows = await sql<(Picture & { at: string; own: boolean; mine: string; next: string | null })[]>`
    with mine as (
      select vs.segment_id as at, vs.version_id, regexp_replace(vs.key, '#[0-9]+$', '') as place
      from version_segments vs join documents d on d.current_version_id = vs.version_id join segments s on s.id = vs.segment_id
      where vs.segment_id = any(${ids as string[]}) and s.kind in ('article', 'appendix')
    ), parts as (
      -- An article cut in several is one: its pictures were left with its last part.
      select m.at, m.version_id, p.label, p.ordinal, s.text
      from mine m join version_segments p on p.version_id = m.version_id and regexp_replace(p.key, '#[0-9]+$', '') = m.place
      join segments s on s.id = p.segment_id
    )
    select p.at, f.segment_id, f.label, fs.text, m.width, m.height, p.text as mine, f.path[array_length(f.path, 1)] = p.label as own,
           (select ns.text from version_segments n join segments ns on ns.id = n.segment_id
            where n.version_id = p.version_id and n.ordinal > f.ordinal and ns.kind <> 'figure' order by n.ordinal limit 1) as next
    from parts p join version_segments f on f.version_id = p.version_id
      and (f.path[array_length(f.path, 1)] = p.label or f.ordinal = p.ordinal - 1)
    join segments fs on fs.id = f.segment_id and fs.kind = 'figure' and fs.material join media m on m.id = fs.media_id
    order by p.at, f.ordinal`;
  for (const r of rows) {
    // On a page set in columns a drawing may stand before the line it belongs to: then it is of the article after it,
    // which promises something and ends there.
    const ofNext = !!r.next && endsPromising(r.next);
    if (r.own ? ofNext : !(r.next === r.mine && ofNext)) continue;
    const list = out.get(r.at) ?? [];
    if (list.length < PICTURES_MOST && !list.some((p) => p.segment_id === r.segment_id))
      list.push({
        segment_id: r.segment_id,
        label: r.label,
        text: figureForReader(r.text),
        width: r.width,
        height: r.height,
      });
    out.set(r.at, list);
  }
  return out;
}

/** Pictures by their passages, in the order given: those of a page asked for (search/clause.ts). */
export async function picturesOf(ids: readonly string[]): Promise<Picture[]> {
  const rows = await sql<Picture[]>`
    select s.id as segment_id, coalesce(min(vs.label), '') as label, s.text, m.width, m.height
    from segments s join media m on m.id = s.media_id join version_segments vs on vs.segment_id = s.id
    where s.id = any(${ids as string[]}) group by s.id, m.id`;
  return rows
    .sort((a, b) => ids.indexOf(a.segment_id) - ids.indexOf(b.segment_id))
    .map((r) => ({ ...r, text: figureForReader(r.text) }));
}

/** Whether a text ends by promising what does not follow. */
const endsPromising = (text: string): boolean => {
  const t = text.trimEnd();
  return brokenOff(t) === t.length;
};
