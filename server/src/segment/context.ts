/**
 * A passage with what surrounds it: the heading it sits under and the passages before and
 * after it in the edition that holds it.
 *
 * A passage cut by size rather than by the document's own structure (a long section, a table
 * split by rows) can start mid-thought. Whoever quotes or reads it (the writer, search, the
 * source panel) can ask for its neighbours and its heading path instead of guessing.
 *
 * Nothing here checks who may read what: a passage's neighbours are in the same document, so
 * whoever may read the passage may read them, and callers check the passage.
 */
import { sql, type Tx } from '../db.ts';

export interface Neighbour {
  id: string;
  ordinal: number;
  kind: string;
  label: string;
  /** Headings above it, outermost first. */
  path: string[];
  page_start: number | null;
  page_end: number | null;
  text: string;
  media_id: string | null;
}

export interface PassageContext {
  document_id: string;
  version_id: string;
  /** Whether that edition is the document's current one. */
  current: boolean;
  passage: Neighbour;
  before: Neighbour[];
  after: Neighbour[];
}

/** Most neighbours given on either side. */
const MAX_SIDE = 10;

/**
 * The passage in the edition it is read in, with up to `before` and `after` neighbours. The
 * edition is the one asked for when it holds the passage, else the document's current edition
 * when that holds it, else the latest edition that does.
 */
export async function passageContext(
  segmentId: string,
  o: { before?: number; after?: number; versionId?: string } = {},
  tx: Tx | typeof sql = sql,
): Promise<PassageContext | undefined> {
  const before = Math.min(MAX_SIDE, Math.max(0, o.before ?? 1));
  const after = Math.min(MAX_SIDE, Math.max(0, o.after ?? 1));
  const [at] = await tx<{ version_id: string; ordinal: number; document_id: string; current: boolean }[]>`
    select vs.version_id, vs.ordinal, s.document_id, (d.current_version_id = vs.version_id) as current
    from version_segments vs
    join segments s on s.id = vs.segment_id
    join documents d on d.id = s.document_id
    join document_versions v on v.id = vs.version_id
    -- A passage of an earlier reading of its file is read where it went (ingest/successors.ts).
    where vs.segment_id = passage_now(${segmentId})
    order by (vs.version_id = ${o.versionId ?? null}) desc nulls last, (d.current_version_id = vs.version_id) desc, v.version_seq desc nulls last
    limit 1`;
  if (!at) return undefined;
  const rows = await tx<Neighbour[]>`
    select s.id, vs.ordinal, s.kind, vs.label, vs.path, vs.page_start, vs.page_end, s.text, s.media_id
    from version_segments vs join segments s on s.id = vs.segment_id
    where vs.version_id = ${at.version_id} and vs.ordinal between ${at.ordinal - before} and ${at.ordinal + after}
    order by vs.ordinal`;
  const passage = rows.find((r) => r.ordinal === at.ordinal)!;
  return {
    document_id: at.document_id,
    version_id: at.version_id,
    current: at.current,
    passage,
    before: rows.filter((r) => r.ordinal < at.ordinal),
    after: rows.filter((r) => r.ordinal > at.ordinal),
  };
}
