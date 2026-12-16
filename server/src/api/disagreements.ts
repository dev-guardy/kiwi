/**
 * Places where two documents say different things about the same matter.
 *
 * Found by the patrol on pages written from several documents, shown on those pages,
 * and gathered here so that someone responsible can go through them: note which side
 * applies, or that one of the documents is being corrected. The decision is shown to
 * readers next to the two quotations; the documents themselves are never changed here.
 */
import { canSee, nameShown, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';
import { sha256 } from '../util/ids.ts';

export type ReviewStatus = 'acknowledged' | 'resolved';

interface StoredItem {
  topic: string;
  a: { segment_id: string; quote: string };
  b: { segment_id: string; quote: string };
}

export interface Review {
  status: ReviewStatus;
  note: string;
  by: string | null;
  at: string;
}

const squash = (s: string) => s.replace(/\s+/g, '');

/** The same pair of quotations is the same disagreement, whichever page it was found on and in whichever order. */
export function disagreementKey(item: Pick<StoredItem, 'a' | 'b'>): string {
  const sides = [`${item.a.segment_id}:${squash(item.a.quote)}`, `${item.b.segment_id}:${squash(item.b.quote)}`].sort();
  return sha256(sides.join('|')).slice(0, 20);
}

export async function loadReviews(keys: string[]): Promise<Map<string, Review>> {
  if (keys.length === 0) return new Map();
  const rows = await sql<{ key: string; status: ReviewStatus; note: string; by: string | null; reviewed_at: Date }[]>`
    select r.key, r.status, r.note, u.name as by, r.reviewed_at from disagreement_reviews r left join users u on u.id = r.reviewed_by where r.key = any(${keys})`;
  return new Map(
    rows.map((r) => [r.key, { status: r.status, note: r.note, by: r.by, at: r.reviewed_at.toISOString() }]),
  );
}

/** Every disagreement on a page in force that this viewer may read, both sides included. Open ones first. */
export async function listDisagreements(viewer: Viewer) {
  const pages = await sql<
    {
      id: string;
      title: string;
      required_audiences: string[];
      level: number;
      items: StoredItem[];
      checked_at: string | null;
    }[]
  >`
    select a.id, a.title, a.required_audiences, a.level, r.meta->'conflicts'->'items' as items, r.meta->'conflicts'->>'checked_at' as checked_at
    from revisions r join articles a on a.id = r.article_id and a.current_revision_id = r.id
    -- Written as the index of revisions with a disagreement is (migrations/017_read_paths.sql), so only those are read.
    where a.status = 'published' and r.meta @? '$.conflicts.items[0]'`;
  const visible = pages.filter((p) => canSee(viewer, p));
  const segIds = [...new Set(visible.flatMap((p) => p.items.flatMap((i) => [i.a.segment_id, i.b.segment_id])))];
  const segs = new Map(
    (segIds.length
      ? await sql<
          { id: string; label: string; document_id: string; title: string; audience_id: string; level: number }[]
        >`
          select s.id, s.label, s.document_id, d.title, d.audience_id, d.level from segments s join documents d on d.id = s.document_id where s.id = any(${segIds})`
      : []
    ).map((s) => [s.id, s]),
  );
  const seen = new Set<string>();
  const out: Array<{
    key: string;
    topic: string;
    article: { id: string; title: string };
    found_at: string | null;
    review: Review | null;
    sides: Array<{ segment_id: string; quote: string; label: string; document: { id: string; title: string } }>;
  }> = [];
  for (const p of visible) {
    for (const item of p.items) {
      const key = disagreementKey(item);
      // Two pages written from the same pair of documents find the same thing.
      if (seen.has(key)) continue;
      const sa = segs.get(item.a.segment_id);
      const sb = segs.get(item.b.segment_id);
      if (!sa || !sb) continue;
      if (![sa, sb].every((s) => canSee(viewer, { required_audiences: [s.audience_id], level: s.level }))) continue;
      seen.add(key);
      out.push({
        key,
        topic: item.topic,
        article: { id: p.id, title: p.title },
        found_at: p.checked_at,
        review: null,
        sides: [
          {
            segment_id: sa.id,
            quote: item.a.quote,
            label: sa.label,
            document: { id: sa.document_id, title: sa.title },
          },
          {
            segment_id: sb.id,
            quote: item.b.quote,
            label: sb.label,
            document: { id: sb.document_id, title: sb.title },
          },
        ],
      });
    }
  }
  const reviews = await loadReviews(out.map((o) => o.key));
  // Who decided is named to those signed in (nameShown).
  for (const o of out) o.review = ((r) => (r ? { ...r, by: nameShown(viewer, r.by) } : null))(reviews.get(o.key));
  out.sort((x, y) => Number(!!x.review) - Number(!!y.review) || (y.found_at ?? '').localeCompare(x.found_at ?? ''));
  return { disagreements: out, open: out.filter((o) => !o.review).length };
}

/** Record what was decided, or take the decision back (status null). */
export async function reviewDisagreement(
  key: string,
  status: ReviewStatus | null,
  note: string,
  by: string,
): Promise<void> {
  if (status === null) {
    await sql`delete from disagreement_reviews where key = ${key}`;
    return;
  }
  await sql`
    insert into disagreement_reviews (key, status, note, reviewed_by) values (${key}, ${status}, ${note}, ${by})
    on conflict (key) do update set status = excluded.status, note = excluded.note, reviewed_by = excluded.reviewed_by, reviewed_at = now()`;
}
