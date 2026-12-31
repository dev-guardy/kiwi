/**
 * What changed under a post: the passages it cites, as they were when it cited them and as its sources have them now.
 *
 * A post is not brought up to date because a file was read again, only because something it rests on says something
 * else. Most of what makes a post due changes nothing in it (a new edition whose other articles changed, a file cut
 * into passages another way), and that is told here by code, before a model is asked anything.
 */
import { sql } from '../db.ts';
import { nearestPassages } from './material.ts';

export interface Shift {
  /** The passage the post cites. */
  id: string;
  document_id: string;
  /** What says it now, the nearest first; none where the source no longer does. */
  now: string[];
}

export interface Moved {
  /** Passages that say the same under another id: only the citation is out of date. */
  same: Map<string, string>;
  shifts: Shift[];
}

/** Why a page is due, as the tasks that find it leave it (topics.dirty_reasons). */
type Reason = { type?: unknown; to?: unknown; document_id?: unknown; by_document_id?: unknown };

/** Passages of a source standing in for one it replaces that a line may rest on instead. */
const STANDINS = 3;
/** Editions between the one cited and the one in force, at the most. */
const EDITIONS = 30;

const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Whether two passages are the same words, however spaced and set. Pure. */
export const sameWords = (a: string, b: string): boolean => wordsOf(a).join('') === wordsOf(b).join('');

/** Whether a passage holds all another said, however it was cut: every figure, and all but a few of its words. Pure. */
export function holdsAll(passage: string, said: string): boolean {
  const has = new Set(wordsOf(passage));
  const words = wordsOf(said);
  if (!words.length) return true;
  const missing = words.filter((w) => !has.has(w));
  return !missing.some((w) => /\d/.test(w)) && missing.length <= words.length * 0.05;
}

/**
 * Where each passage stands now. One in the edition in force stands, unless it was read again in place; one that is not
 * is followed through the editions that came after, to the passage that took its place or to none. A source corrected
 * or replaced by another has its passages answered by the other's nearest.
 */
export async function shiftsUnder(ids: readonly string[], reasons: readonly Reason[]): Promise<Moved> {
  const same = new Map<string, string>();
  const shifts: Shift[] = [];
  if (!ids.length) return { same, shifts };
  const rows = await sql<
    {
      id: string;
      document_id: string;
      text: string;
      stands: boolean;
      now: string | null;
      now_text: string | null;
      recut: boolean;
    }[]
  >`
    with recursive ahead(cited, id, n) as (
      select s.id, passage_now(s.id), 0 from segments s where s.id = any(${ids as string[]})
      union
      select a.cited, passage_now(v.segment_id), a.n + 1
      from ahead a join segments s on s.id = a.id join document_versions dv on dv.document_id = s.document_id
      join version_segments v on v.version_id = dv.id and v.prev_segment_id = a.id
      where a.n < ${EDITIONS}
    )
    select s.id, s.document_id, s.text,
           exists (select 1 from version_segments v where v.version_id = d.current_version_id and v.segment_id = s.id) as stands,
           nxt.id as now, nxt.text as now_text, coalesce(nxt.n = 0, false) as recut
    from segments s join documents d on d.id = s.document_id
    left join lateral (
      select a.id, x.text, a.n from ahead a join segments x on x.id = a.id
      join version_segments v on v.version_id = d.current_version_id and v.segment_id = a.id
      where a.cited = s.id order by a.n desc limit 1) nxt on true
    where s.id = any(${ids as string[]}) and d.current_version_id is not null`;
  const reread = new Set(reasons.flatMap((r) => (/_read$/.test(String(r.type)) && r.to ? [String(r.to)] : [])));
  const replacedBy = new Map(
    reasons.flatMap((r) =>
      /^(?:corrected|superseded|retracted)$/.test(String(r.type)) && r.document_id && r.by_document_id
        ? [[String(r.document_id), String(r.by_document_id)] as const]
        : [],
    ),
  );
  for (const row of rows) {
    const by = replacedBy.get(row.document_id);
    if (by) shifts.push({ id: row.id, document_id: by, now: await nearestPassages(row.text, [by], STANDINS) });
    else if (row.stands) {
      if (reread.has(row.id)) shifts.push({ id: row.id, document_id: row.document_id, now: [row.id] });
    } else if (row.now && row.now_text !== null) {
      // Cut another way in reading the same edition again, it says what it said if it still holds it all.
      const holds = row.recut ? holdsAll(row.now_text, row.text) : sameWords(row.now_text, row.text);
      if (holds) same.set(row.id, row.now);
      else shifts.push({ id: row.id, document_id: row.document_id, now: [row.now] });
    } else
      shifts.push({
        id: row.id,
        document_id: row.document_id,
        now: await nearestPassages(row.text, [row.document_id], STANDINS),
      });
  }
  return { same, shifts };
}
