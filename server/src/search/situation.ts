/**
 * Why a search shows no page, said only where it can be checked, and only from what this reader
 * may read. A source the reader may not read is never mentioned, matched or counted: for them it
 * does not exist, exactly as in the results.
 *
 *   no_match   nothing this reader may read has these words or this meaning;
 *   no_page    sources match, and no page has been written from them yet;
 *   unread     a source whose name matches was taken in but could not be read (failed), or is
 *              still being read (reading), so its text cannot be searched yet.
 *
 * "Other words may find it" is the did-you-mean the search already offers, and "within what you
 * can read" is said to everyone the same way by the page, whatever exists: neither is decided here.
 */
import type { Viewer } from '../auth/acl.ts';
import { readableVersions } from '../auth/readable.ts';
import { sql } from '../db.ts';
import { normName } from '../util/text.ts';

export type Situation =
  { kind: 'no_match' } | { kind: 'no_page' } | { kind: 'unread'; state: 'failed' | 'reading'; sources: string[] };

/** Names of unread sources given; one is usually the one meant. */
const NAMED = 3;
/** Files looked through for a name; unread files are few, and the newest are the likely ones. */
const LOOKED_AT = 500;

/** Readable sources named like the query that cannot be searched yet, failed ones first. */
export async function unreadSources(
  viewer: Viewer,
  q: string,
): Promise<Extract<Situation, { kind: 'unread' }> | undefined> {
  const want = normName(q);
  if (want.length < 2) return undefined;
  const rows = await sql<{ id: string; name: string; status: string }[]>`
    select v.id, coalesce(nullif(v.title, ''), v.filename) as name, v.status
    from document_versions v
    where v.status in ('failed', 'uploaded', 'parsed')
      and not exists (select 1 from documents d where d.current_version_id = v.id)
    order by v.created_at desc limit ${LOOKED_AT}`;
  const like = rows.filter((r) => normName(r.name.replace(/\.[a-z0-9]{2,5}$/i, '')).includes(want));
  // Read as each file is: by its source's readers, or before it is one, by its collection's or its security folder's.
  const readable = await readableVersions(
    viewer,
    like.map((r) => r.id),
  );
  const named = like.filter((r) => readable.has(r.id));
  const failed = named.filter((r) => r.status === 'failed');
  const pick = failed.length ? failed : named;
  if (pick.length === 0) return undefined;
  return {
    kind: 'unread',
    state: failed.length ? 'failed' : 'reading',
    sources: [...new Set(pick.map((r) => r.name))].slice(0, NAMED),
  };
}

/**
 * The situation for a first page of results, or undefined when a page answered. `sourcesMatch`
 * is asked only for the pages tab, whose results say nothing about sources. In the figures tab
 * the results are the `pictures`.
 */
export async function situationOf(
  viewer: Viewer,
  q: string,
  vertical: string,
  hits: Array<{ type: 'article' | 'document' }>,
  sourcesMatch: () => Promise<boolean>,
  pictures = 0,
): Promise<Situation | undefined> {
  if (vertical === 'figures') return pictures ? undefined : { kind: 'no_match' };
  if (vertical === 'blog' || vertical === 'community') return hits.length ? undefined : { kind: 'no_match' };
  if (hits.some((h) => h.type === 'article')) return undefined;
  if (vertical === 'source')
    return hits.length ? undefined : ((await unreadSources(viewer, q)) ?? { kind: 'no_match' });
  if (hits.length > 0 || (vertical === 'wiki' && (await sourcesMatch()))) return { kind: 'no_page' };
  return (await unreadSources(viewer, q)) ?? { kind: 'no_match' };
}
