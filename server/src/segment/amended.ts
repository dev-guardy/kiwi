/**
 * What the last amendment did to a passage: the sentences it had before and has no more, and the
 * sentences it has now and had not.
 *
 * KiWi aligns each passage of an edition with the passage of the edition before it
 * (segment/align.ts, version_segments.prev_segment_id). A reader of the edition in force is thus one
 * step from the answer to "what changed here": the passage itself says what it says now, and this
 * says what it said before. Plain retrieval over files has both editions and no notion that one
 * replaced the other; it must find the two places and guess which is which.
 *
 * The note is the difference only, not the old passage: a clause of which one figure changed is
 * told by the one sentence that changed. Sentences are compared by their letters and digits, so a
 * change of spacing, punctuation or line breaks is no change, and neither is the number of a list
 * item that moved up because one above it went. Where the passage was reworded it comes with the
 * words that went and the words that stand in their place as well (segment/reworded.ts): the reader
 * is not left to find them between two sentences that are otherwise alike.
 */
import { sentencesOf } from '../compile/markup.ts';
import { sql } from '../db.ts';
import { normForHash } from '../util/text.ts';
import { type Rewording, rewordings, withoutItemNumber } from './reworded.ts';

export interface Amended {
  /** As of when the passage reads as it does (the edition in force), and the date of the edition before: a day, or null where the files do not say. */
  since: string | null;
  before: string | null;
  /** What it said before and says no more, and what it says now and did not: whole sentences, in their order. Both empty for a passage the amendment added. */
  was: string[];
  now: string[];
  /** Where a sentence was reworded: the words taken out and the words put in their place, in the passage's order. Absent when none was. */
  words?: Rewording[];
  /** The passage is new in the edition in force. */
  added?: true;
}

/** Sentences of a note, and the characters of them, past which the rest is left to the document's history. */
const SENTENCES = 6;
const CHARS = 900;
/** Places a note names word for word. */
const PLACES = 12;
/**
 * Past this many characters of the two together, a note that names the words that changed gives only the opening of
 * what the passage said before: what it says now stands in the passage. Of a table of forty rows the note was longer
 * than the part of the table it came with, and the rows asked for had no room left.
 */
const BOTH_CHARS = 600;
const WAS_CHARS = 300;
/**
 * Unless one of the two is longer than the other by more than this: whole sentences went or came then, which the words
 * that changed do not name, and a note without them would tell of the reworded place alone.
 */
const APART_CHARS = 200;

const lines = (text: string): string[] =>
  text
    .split('\n')
    .flatMap((l) => sentencesOf(l.trim()))
    .filter(Boolean);

/** The sentences of `before` that `now` has no more, and those of `now` that `before` had not: as many as a note holds. */
export function sentenceDiff(before: string, now: string): { was: string[]; now: string[] } {
  const [a, b] = [lines(before), lines(now)];
  // A list item is known by what it says, not by its number: an item renumbered because one above it went did not change.
  const key = (s: string) => normForHash(withoutItemNumber(s));
  // Looked for in the other edition's whole text, not among its sentences: a line broken at another place is the same words.
  const whole = (text: string) => normForHash(text.split('\n').map(withoutItemNumber).join('\n'));
  const [wholeA, wholeB] = [whole(before), whole(now)];
  const cut = (xs: string[]) => {
    const out: string[] = [];
    let chars = 0;
    for (const x of xs) {
      if (out.length >= SENTENCES || chars + x.length > CHARS) break;
      out.push(x);
      chars += x.length;
    }
    return out;
  };
  return {
    was: cut(a.filter((s) => key(s) && !wholeB.includes(key(s)))),
    now: cut(b.filter((s) => key(s) && !wholeA.includes(key(s)))),
  };
}

/**
 * For passages of editions in force: what the amendment that made the edition did to each. Only
 * passages it changed or added are in the answer, and only where an earlier edition exists.
 */
export async function amendmentsOf(segmentIds: string[]): Promise<Map<string, Amended>> {
  const out = new Map<string, Amended>();
  const ids = [...new Set(segmentIds)];
  if (ids.length === 0) return out;
  const rows = await sql<
    {
      segment_id: string;
      change: string;
      text: string;
      before_text: string | null;
      since: string | null;
      before: string | null;
    }[]
  >`
    select vs.segment_id, vs.change, s.text, p.text as before_text,
           coalesce(v.issued_date, v.effective_date)::text as since,
           coalesce(pv.issued_date, pv.effective_date)::text as before
    from version_segments vs
    join documents d on d.current_version_id = vs.version_id
    join document_versions v on v.id = vs.version_id
    join segments s on s.id = vs.segment_id
    left join segments p on p.id = vs.prev_segment_id
    join lateral (
      select o.issued_date, o.effective_date from document_versions o
      where o.document_id = d.id and o.id <> v.id and o.linked_at is not null and (coalesce(o.version_seq, 0), o.created_at) < (coalesce(v.version_seq, 0), v.created_at)
      order by coalesce(o.version_seq, 0) desc, o.created_at desc limit 1
    ) pv on true
    where vs.segment_id = any(${ids}) and vs.change in ('modified', 'added')`;
  for (const r of rows) {
    if (r.change === 'added') {
      out.set(r.segment_id, { since: r.since, before: r.before, was: [], now: [], added: true });
      continue;
    }
    const diff = sentenceDiff(r.before_text ?? '', r.text);
    if (diff.was.length === 0 && diff.now.length === 0) continue;
    const words = (rewordings(r.before_text ?? '', r.text) ?? []).slice(0, PLACES);
    out.set(r.segment_id, { since: r.since, before: r.before, ...diff, ...(words.length ? { words } : {}) });
  }
  return out;
}

/**
 * The note as words after a passage's text, for whoever reads the passage as text (a model's
 * context): in the fixed language models are spoken to in, like the tool descriptions.
 */
export function amendedNote(a: Amended): string {
  const when = a.since ? ` on ${a.since}` : '';
  if (a.added)
    return `[Added by the amendment${when}: the edition before${a.before ? ` (${a.before})` : ''} had no such passage.]`;
  const [before, reads] = [a.was.join(' '), a.now.join(' ')];
  const short =
    !!a.words?.length &&
    before.length + reads.length > BOTH_CHARS &&
    Math.abs(before.length - reads.length) <= APART_CHARS;
  const was = before
    ? ` Before${a.before ? ` (${a.before})` : ''} it read: ${short && before.length > WAS_CHARS ? `${before.slice(0, WAS_CHARS)}…` : before}`
    : ' Nothing was taken out.';
  const now = !reads
    ? ' What it said before was taken out and nothing put in its place.'
    : short
      ? ''
      : ` Now it reads: ${reads}`;
  const words = a.words?.length ? ` Word for word: ${a.words.map(wordsChanged).join('; ')}.` : '';
  return `[Amended${when}.${was}${now}${words}]`;
}

/** One place an amendment reworded, as the note says it. */
const wordsChanged = (w: Rewording): string =>
  w.out && w.in ? `"${w.out}" became "${w.in}"` : w.in ? `"${w.in}" was put in` : `"${w.out}" was taken out`;
