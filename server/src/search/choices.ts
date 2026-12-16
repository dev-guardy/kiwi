/**
 * What a search can be narrowed to by this reader: the collections they can read sources in, and
 * the kinds and issuers of the sources found there. Only collections, kinds and issuers with at
 * least one readable source are offered, so a choice never reveals material the reader cannot open.
 */
import { canSee, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';
import { TtlCache } from '../util/ttl-cache.ts';
import { viewerScope } from './acl-filter.ts';

export interface SearchChoices {
  collections: Array<{ id: string; name: string }>;
  types: string[];
  issuers: string[];
}

// The same for everyone who reads the same things, and it changes only when sources arrive or go.
const cache = new TtlCache<SearchChoices>(60_000, 200);

/** Who may read what changed: what each reader may narrow to is worked out again (api/read-rights.ts). */
export function forgetSearchChoices(): void {
  cache.clear();
}

export async function searchChoices(viewer: Viewer): Promise<SearchChoices> {
  const key = viewerScope(viewer);
  const kept = cache.get(key);
  if (kept) return kept;
  const rows = await sql<
    {
      collection_id: string;
      name: string;
      doc_type: string;
      issuer: string | null;
      audience_id: string;
      level: number;
    }[]
  >`
    select distinct d.collection_id, c.name, d.doc_type, nullif(btrim(d.issuer), '') as issuer, d.audience_id, d.level
    from documents d join collections c on c.id = d.collection_id
    where d.current_version_id is not null`;
  const readable = rows.filter((r) => canSee(viewer, { required_audiences: [r.audience_id], level: r.level }));
  const collections = [...new Map(readable.map((r) => [r.collection_id, r.name])).entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const issuers = [...new Set(readable.flatMap((r) => (r.issuer ? [r.issuer] : [])))].sort((a, b) =>
    a.localeCompare(b),
  );
  const out = { collections, types: [...new Set(readable.map((r) => r.doc_type))].sort(), issuers };
  cache.set(key, out);
  return out;
}
