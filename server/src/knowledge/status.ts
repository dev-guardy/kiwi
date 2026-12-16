/**
 * How a piece of content stands against the sources in force, as its reader is shown it: checked, under review since
 * new material came in, challenged, in conflict with what the sources now say, due to change on a date, or a record of
 * a time that is past. Worked out from its claims and their challenges, as far as the reader may read them: a doubt
 * raised from a source the reader may not open is no part of what they are shown.
 */
import { canSee, type Guarded, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';
import type { ContentType } from './content.ts';

export const STATES = ['conflict', 'challenged', 'reviewing', 'scheduled', 'historical', 'verified'] as const;
export type ContentState = (typeof STATES)[number];

export interface ContentStatus {
  /** The one the reader is shown, the most pressing first; null while its claims have not been read. */
  state: ContentState | null;
  claims: number;
  /** Challenges talked over and not yet settled, and those left open. */
  open: number;
  unresolved: number;
  /** The first day a scheduled change takes effect. */
  from: string | null;
  /** When its claims were last all held against the sources in force. */
  checked_at: string | null;
}

interface ClaimState {
  content_id: string;
  claim_id: string;
  status: string;
  valid_from: string | null;
  checked_at: Date | null;
  /** The documents of what new material was judged to do to it. */
  judged: Guarded[];
}

/** The most pressing state among what the reader may see. Pure. */
export function stateOf(o: {
  read: boolean;
  claims: Array<{ status: string; seen: boolean }>;
  open: number;
  unresolved: number;
}): ContentState | null {
  if (!o.read && o.claims.length === 0) return null;
  const seen = o.claims.filter((c) => c.seen);
  if (seen.some((c) => c.status === 'conflicting')) return 'conflict';
  if (o.open > 0 || o.unresolved > 0 || seen.some((c) => c.status === 'challenged')) return 'challenged';
  if (o.claims.some((c) => c.status === 'reviewing')) return 'reviewing';
  if (seen.some((c) => c.status === 'scheduled')) return 'scheduled';
  if (o.claims.length > 0 && o.claims.every((c) => c.status === 'historical')) return 'historical';
  return o.claims.length > 0 ? 'verified' : null;
}

/** The standing of these pieces of content of one type, as this reader is shown it. */
export async function statusOf(
  viewer: Viewer,
  type: ContentType,
  ids: readonly string[],
): Promise<Map<string, ContentStatus>> {
  const out = new Map<string, ContentStatus>();
  if (ids.length === 0) return out;
  const [reads, claims, challenges] = await Promise.all([
    sql<{ content_id: string }[]>`
      select content_id from claim_reads where content_type = ${type} and content_id = any(${ids as string[]})`,
    sql<ClaimState[]>`
      select o.content_id, c.id as claim_id, c.status, c.valid_from::text, c.checked_at,
             coalesce((select json_agg(json_build_object('required_audiences', array[d.audience_id], 'level', d.level))
                       from claim_sources s join segments g on g.id = s.segment_id join documents d on d.id = g.document_id
                       where s.claim_id = c.id and s.relation <> 'rests_on'), '[]') as judged
      from claim_occurrences o join claims c on c.id = o.claim_id
      where o.content_type = ${type} and o.content_id = any(${ids as string[]}) and c.status <> 'withdrawn'`,
    sql<(Guarded & { content_id: string; status: string; turns: number })[]>`
      select content_id, status, turns, required_audiences, level from challenges
      where content_type = ${type} and content_id = any(${ids as string[]}) and status in ('open', 'unresolved')`,
  ]);
  const read = new Set(reads.map((r) => r.content_id));
  for (const id of ids) {
    const mine = claims.filter((c) => c.content_id === id);
    // A claim's doubt is the reader's to see where they may read what raised it.
    const seenOf = (c: ClaimState) => c.judged.length === 0 || c.judged.some((g) => canSee(viewer, g));
    const visible = challenges.filter((x) => x.content_id === id && canSee(viewer, x));
    const open = visible.filter((x) => x.status === 'open' && x.turns > 0).length;
    const unresolved = visible.filter((x) => x.status === 'unresolved').length;
    const states = mine.map((c) => ({ status: c.status, seen: seenOf(c) }));
    const scheduled = mine
      .filter((c) => c.status === 'scheduled' && seenOf(c) && c.valid_from)
      .map((c) => c.valid_from!);
    const checked = mine.map((c) => c.checked_at).filter((d): d is Date => !!d);
    out.set(id, {
      state: stateOf({ read: read.has(id), claims: states, open, unresolved }),
      claims: new Set(mine.map((c) => c.claim_id)).size,
      open,
      unresolved,
      from: scheduled.sort()[0] ?? null,
      checked_at:
        checked.length && checked.length === mine.length
          ? new Date(Math.min(...checked.map((d) => d.getTime()))).toISOString()
          : null,
    });
  }
  return out;
}

export interface ClaimView {
  id: string;
  /** The line it is first stated in (its order in the content, api/knowledge.ts). */
  block: string;
  statement: string;
  status: string;
  scope: string;
  valid_from: string | null;
  valid_until: string | null;
  /** The line it stands in, without its marks. */
  sentence: string;
  /** What it rests on and what new material did to it, as far as the reader may read those sources. */
  sources: Array<{
    segment_id: string;
    relation: string;
    document_id: string;
    title: string;
    label: string;
    evidence: string;
  }>;
  /** Where else it is stated, as far as the reader may read those. */
  elsewhere: { pages: number; posts: number; answers: number };
  /** Its challenges the reader may see, newest first. */
  challenges: Array<{
    id: string;
    relation: string;
    status: string;
    resolution: string | null;
    note: string | null;
    created_at: Date;
  }>;
}

/** The claims of one piece of content, with what each rests on, where else it is stated and how it was challenged. */
export async function claimsOf(viewer: Viewer, type: ContentType, id: string): Promise<ClaimView[]> {
  const rows = await sql<
    {
      id: string;
      block: string;
      statement: string;
      status: string;
      scope: string;
      valid_from: string | null;
      valid_until: string | null;
      sentence: string;
    }[]
  >`
    select distinct on (c.id) c.id, o.block, c.statement, c.status, c.scope, c.valid_from::text, c.valid_until::text, o.sentence
    from claim_occurrences o join claims c on c.id = o.claim_id
    where o.content_type = ${type} and o.content_id = ${id} and c.status <> 'withdrawn'
    order by c.id, o.created_at`;
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [sources, elsewhere, challenges] = await Promise.all([
    sql<
      (Guarded & {
        claim_id: string;
        segment_id: string;
        relation: string;
        document_id: string;
        title: string;
        label: string;
        evidence: string;
      })[]
    >`
      select s.claim_id, s.segment_id, s.relation, d.id as document_id, d.title, coalesce(vs.label, g.label) as label, s.evidence,
             array[d.audience_id] as required_audiences, d.level
      from claim_sources s join segments g on g.id = s.segment_id join documents d on d.id = g.document_id
      left join version_segments vs on vs.version_id = d.current_version_id and vs.segment_id = g.id
      where s.claim_id = any(${ids}) order by s.created_at`,
    sql<(Guarded & { claim_id: string; content_type: string })[]>`
      select o.claim_id, o.content_type, coalesce(a.required_audiences, cm.required_audiences) as required_audiences,
             coalesce(a.level, cm.level) as level
      from claim_occurrences o
      left join articles a on o.content_type in ('page', 'post') and a.id = o.content_id
      left join comments cm on o.content_type = 'answer' and cm.id = o.content_id
      where o.claim_id = any(${ids}) and not (o.content_type = ${type} and o.content_id = ${id})`,
    sql<
      (Guarded & {
        id: string;
        claim_id: string;
        relation: string;
        status: string;
        resolution: string | null;
        resolution_note: string | null;
        created_at: Date;
      })[]
    >`
      select id, claim_id, relation, status, resolution, resolution_note, created_at, required_audiences, level
      from challenges where claim_id = any(${ids}) and turns > 0 order by created_at desc`,
  ]);
  return rows.map((r) => {
    const here = elsewhere.filter((e) => e.claim_id === r.id && e.required_audiences && canSee(viewer, e));
    return {
      ...r,
      sentence: r.sentence
        .replace(/\[@[a-z0-9_]+\]/g, '')
        .replace(/\{\{원문:[^}]+\}\}/g, '')
        .replace(/\*\*|__|`/g, '')
        .replace(/^\s*(?:[-*+]|\d{1,2}[.)])\s+/, '')
        .trim(),
      sources: sources
        .filter((s) => s.claim_id === r.id && canSee(viewer, s))
        .map(({ claim_id: _c, required_audiences: _a, level: _l, ...s }) => s),
      elsewhere: {
        pages: here.filter((e) => e.content_type === 'page').length,
        posts: here.filter((e) => e.content_type === 'post').length,
        answers: here.filter((e) => e.content_type === 'answer').length,
      },
      challenges: challenges
        .filter((c) => c.claim_id === r.id && canSee(viewer, c))
        .map((c) => ({
          id: c.id,
          relation: c.relation,
          status: c.status,
          resolution: c.resolution,
          note: c.resolution_note,
          created_at: c.created_at,
        })),
    };
  });
}
