/**
 * Where an agent looks: the collections and languages of its profile (agents/profiles.ts, Scope).
 *
 * Scope narrows where an agent searches for counter-evidence, which concepts it organises, which
 * reviews it is asked for (review/task.ts, review/organise.ts, review/route.ts), and where it looks
 * for new topics: a round looks among the sources both its scope and the wiki's own `ai.explore`
 * take in (compile/discover.ts). Scope does not narrow what the install asks of everyone (a page
 * whose source changed is rewritten by whichever agent writes), and it never widens what anyone
 * may read.
 */
import { sql } from '../db.ts';
import type { Scope } from './profiles.ts';

export const unscoped = (s: Scope): boolean => !s.collections && !s.languages;

/** A condition on documents aliased `d`: those in the scope. A language is read from the document's profile; a document not profiled yet has none. */
export function inScope(s: Scope) {
  return sql`${s.collections ? sql`and d.collection_id = any(${s.collections})` : sql``}
    ${s.languages ? sql`and exists (select 1 from document_profiles dp where dp.version_id = d.current_version_id and (dp.profile->'languages'->'value') ?| ${s.languages}::text[])` : sql``}`;
}

/** The documents of `ids` in the scope. */
export async function scopedDocuments(s: Scope, ids: string[]): Promise<string[]> {
  if (unscoped(s) || ids.length === 0) return ids;
  const rows = await sql<{ id: string }[]>`select d.id from documents d where d.id = any(${ids}) ${inScope(s)}`;
  return rows.map((r) => r.id);
}
