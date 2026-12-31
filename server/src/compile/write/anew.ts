/**
 * Whether a page is written from nothing instead of being amended, when no source of it changed but what was read of
 * them did.
 *
 * An amendment keeps a page's lines and puts in what is new, which is right when a clause changed: everything else on
 * the page still holds, and a reader is shown what moved. It is wrong for a page whose source was read badly before. A
 * law whose articles had come in as their headings alone made pages of two quoted headings; read again whole, they
 * were amended, and stayed two headings with quotations added under them. So a page most of whose passages say what
 * it was never written from is written as if for the first time.
 *
 * So is a page whose passages have come to be joined to those of other sources (compile/write/linked.ts): what the
 * decree adds belongs in the sentence that leaves it to the decree, and an amendment puts it in a section of its own.
 *
 * A new edition of a source is amended as before, however much of it changed, and so is a page people edited.
 */
import { sql } from '../../db.ts';
import { saidIn } from '../../ingest/successors.ts';
import type { Ev, Prior } from './types.ts';

/** From this share of what its passages say never having been read for it, a page is written anew. */
const UNREAD_SHARE = 0.5;
/** A line shorter than this, in letters, says too little to tell whether it was read. */
const LINE_LEAST = 8;

const letters = (t: string) => t.replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();

/** How much of what passages say now, by letters, was in none of the passages read before. Pure. */
export function unreadShare(now: readonly string[], before: readonly string[]): number {
  const read = before.flatMap((t) => t.split('\n').map((l) => letters(saidIn(l)))).join('');
  let all = 0;
  let unread = 0;
  for (const text of now)
    for (const line of text.split('\n')) {
      const l = letters(saidIn(line));
      if (l.length < LINE_LEAST) continue;
      all += l.length;
      if (!read.includes(l)) unread += l.length;
    }
  return all ? unread / all : 0;
}

/** Why the page is to be written anew, if it is. `readBefore`: the passages it was written from, as they were then. */
export async function anewFor(
  prior: Prior,
  readBefore: readonly string[],
  ev: readonly Ev[],
): Promise<'read_again' | 'linked' | undefined> {
  if (!prior.body || !prior.created_at || readBefore.length === 0) return undefined;
  const own = ev.filter((e) => e.role === 'current' && !e.linked && !e.context);
  if (own.length === 0) return undefined;
  // A source with an edition that came after the page: what it changed is shown as a change.
  const [newer] = await sql`
    select 1 from documents d join document_versions v on v.id = d.current_version_id
    where d.id = any(${[...new Set(own.map((e) => e.document_id))]}) and (v.first_linked_at is null or v.first_linked_at >= ${prior.created_at}) limit 1`;
  if (newer) return undefined;
  const now = new Set(readBefore);
  if (ev.some((e) => e.linked && !now.has(e.id))) return 'linked';
  const before = await sql<{ text: string }[]>`select text from segments where id = any(${[...readBefore]})`;
  const share = unreadShare(
    own.map((e) => e.text),
    before.map((b) => b.text),
  );
  return share >= UNREAD_SHARE ? 'read_again' : undefined;
}
