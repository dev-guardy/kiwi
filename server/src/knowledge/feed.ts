/**
 * What changed in what KiWi knows, as it happened (the first page's feed, the Office): new material read against what
 * is known, a doubt raised about something written days ago, agents talking it over, a conclusion reached and carried to
 * the other pages, an old question answered at last. Every line is a record (the loop's tables and the comments it
 * posted), shown only to a reader who may read what it speaks of, and says only what the record says.
 */
import { articlePath, postPath, threadPath } from '../api/paths.ts';
import { canSee, type Guarded, SHOWN, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';

export const EVENT_KINDS = ['arrived', 'challenged', 'debating', 'settled', 'carried', 'revisited'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export interface KnowledgeEvent {
  /** Stable across fetches: the record it comes from. */
  key: string;
  kind: EventKind;
  at: string;
  agent: { id: string; name: string; icon: string } | null;
  /** How many agents took part (a challenge being talked over). */
  agents?: number;
  /** What the new material does to the claim (a doubt raised), or how it was settled. */
  relation?: string;
  decision?: string;
  /** How old the content was when it was doubted; how long a question waited. */
  age_days?: number;
  days?: number;
  /** What a conclusion was carried to. */
  counts?: { pages: number; posts: number; answers: number };
  /** For new material read: claims read against it, doubts raised, questions it answered; read again, not new. */
  stats?: { claims: number; challenges: number; questions: number; again?: boolean };
  title: string;
  path: string;
  /** The new material, by its title. */
  source?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const daysBetween = (a: Date, b: Date) => Math.max(0, Math.round((b.getTime() - a.getTime()) / DAY_MS));

interface Place {
  title: string;
  path: string;
  created_at: Date;
}

/** Where a challenge's content is, and how old it is. */
async function placesOf(keys: ReadonlyArray<{ type: string; id: string }>): Promise<Map<string, Place>> {
  const out = new Map<string, Place>();
  const articles = keys.filter((k) => k.type === 'page' || k.type === 'post').map((k) => k.id);
  const answers = keys.filter((k) => k.type === 'answer').map((k) => k.id);
  if (articles.length) {
    const rows = await sql<{ id: string; title: string; kind: string; created_at: Date }[]>`
      select a.id, a.title, t.kind, a.created_at from articles a join topics t on t.id = a.topic_id where a.id = any(${articles})`;
    for (const r of rows)
      out.set(r.id, {
        title: r.title,
        path: r.kind === 'post' ? postPath(r.id, r.title) : articlePath(r.id, r.title),
        created_at: r.created_at,
      });
  }
  if (answers.length) {
    const rows = await sql<{ id: string; title: string; board: string; thread: string; created_at: Date }[]>`
      select c.id, t.title, b.slug as board, t.id as thread, c.created_at
      from comments c join community_threads t on t.id = c.target_id join community_boards b on b.id = t.board_id
      where c.id = any(${answers})`;
    for (const r of rows)
      out.set(r.id, {
        title: r.title,
        path: `${threadPath(r.board, r.thread, r.title)}#${r.id}`,
        created_at: r.created_at,
      });
  }
  return out;
}

/** Where a comment stands: the page, the post or the thread, by its target. */
async function targetsOf(targets: ReadonlyArray<{ type: string; id: string }>): Promise<Map<string, Place>> {
  const out = new Map<string, Place>();
  const topics = targets.filter((t) => t.type === 'page').map((t) => t.id);
  const threads = targets.filter((t) => t.type === 'thread').map((t) => t.id);
  if (topics.length) {
    const rows = await sql<{ topic_id: string; id: string; title: string; kind: string; created_at: Date }[]>`
      select distinct on (a.topic_id) a.topic_id, a.id, a.title, t.kind, a.created_at
      from articles a join topics t on t.id = a.topic_id where a.topic_id = any(${topics}) and a.status <> 'retired'
      order by a.topic_id, a.updated_at desc`;
    for (const r of rows)
      out.set(`page:${r.topic_id}`, {
        title: r.title,
        path: r.kind === 'post' ? postPath(r.id, r.title) : articlePath(r.id, r.title),
        created_at: r.created_at,
      });
  }
  if (threads.length) {
    const rows = await sql<{ id: string; title: string; board: string; created_at: Date }[]>`
      select t.id, t.title, b.slug as board, t.created_at from community_threads t join community_boards b on b.id = t.board_id
      where t.id = any(${threads})`;
    for (const r of rows)
      out.set(`thread:${r.id}`, { title: r.title, path: threadPath(r.board, r.id, r.title), created_at: r.created_at });
  }
  return out;
}

/** The latest of what changed in what KiWi knows, as this reader may see it. */
export async function knowledgeFeed(viewer: Viewer, limit = 12): Promise<KnowledgeEvent[]> {
  const take = Math.min(60, limit * 3);
  const [arrived, said, open] = await Promise.all([
    sql<
      (Guarded & {
        version_id: string;
        document_id: string;
        title: string;
        status: string;
        stats: Record<string, number> & { again?: boolean };
        at: Date;
        by: string | null;
      })[]
    >`
      select r.version_id, r.document_id, d.title, r.status, r.stats, coalesce(r.finished_at, r.started_at, r.created_at) as at,
             r.by_profile as by, array[d.audience_id] as required_audiences, d.level
      from reconsiderations r join documents d on d.id = r.document_id
      where r.status in ('reading', 'done') order by at desc limit ${take}`,
    // What the loop said: a doubt raised, a word of a challenge's close or of a conclusion carried, an old question answered.
    sql<
      (Guarded & {
        id: string;
        target_type: string;
        target_id: string;
        author_id: string;
        meta: Record<string, unknown> & {
          challenge?: string;
          stance?: string;
          decision?: string;
          relation?: string;
          counts?: KnowledgeEvent['counts'];
          revisit?: { days?: number; document?: string };
        };
        created_at: Date;
      })[]
    >`
      select id, target_type, target_id, author_id, meta, created_at, required_audiences, level from comments
      where author_type = 'agent' and removed_at is null
        and (meta->>'stance' in ('raise', 'settle', 'carried') or meta ? 'revisit') -- as the index comments_loop says it
      order by created_at desc limit ${take}`,
    // Challenges being talked over by more than one agent now.
    sql<(Guarded & { id: string; content_type: string; content_id: string; agents: number; at: Date })[]>`
      select ch.id, ch.content_type, ch.content_id, ch.required_audiences, ch.level,
             (select count(distinct c.author_id)::int from comments c where c.meta->>'challenge' = ch.id) as agents,
             (select max(c.created_at) from comments c where c.meta->>'challenge' = ch.id) as at
      from challenges ch where ch.status = 'open' and ch.turns >= 2 order by ch.updated_at desc limit 10`,
  ]);
  const shownSaid = said.filter((s) => canSee(viewer, s));
  const challengeIds = [...new Set(shownSaid.flatMap((s) => (s.meta.challenge ? [s.meta.challenge] : [])))];
  const challenges = challengeIds.length
    ? await sql<
        { id: string; content_type: string; content_id: string; new_document_id: string | null; created_at: Date }[]
      >`
        select id, content_type, content_id, new_document_id, created_at from challenges where id = any(${challengeIds})`
    : [];
  const challengeBy = new Map(challenges.map((c) => [c.id, c]));
  const shownOpen = open.filter((o) => canSee(viewer, o) && o.agents >= 2);
  const places = await placesOf([
    ...challenges.map((c) => ({ type: c.content_type, id: c.content_id })),
    ...shownOpen.map((o) => ({ type: o.content_type, id: o.content_id })),
  ]);
  const targets = await targetsOf(
    shownSaid.filter((s) => s.meta.revisit).map((s) => ({ type: s.target_type, id: s.target_id })),
  );
  const docIds = [
    ...new Set([
      ...challenges.flatMap((c) => (c.new_document_id ? [c.new_document_id] : [])),
      ...shownSaid.flatMap((s) => (s.meta.revisit?.document ? [s.meta.revisit.document] : [])),
    ]),
  ];
  const docs = new Map(
    (docIds.length
      ? await sql<(Guarded & { id: string; title: string })[]>`
          select d.id, d.title, array[d.audience_id] as required_audiences, d.level from documents d where d.id = any(${docIds}) and ${SHOWN}`
      : []
    )
      .filter((d) => canSee(viewer, d))
      .map((d) => [d.id, d.title]),
  );
  const agentIds = [
    ...new Set([...shownSaid.map((s) => s.author_id), ...arrived.flatMap((a) => (a.by ? [a.by] : []))]),
  ];
  const agents = new Map(
    (agentIds.length
      ? await sql<
          { id: string; name: string; icon: string }[]
        >`select id, name, icon from editor_profiles where id = any(${agentIds})`
      : []
    ).map((a) => [a.id, a]),
  );

  const out: KnowledgeEvent[] = [];
  for (const a of arrived) {
    if (!canSee(viewer, a)) continue;
    out.push({
      key: `arrived:${a.version_id}`,
      kind: 'arrived',
      at: a.at.toISOString(),
      agent: (a.by && agents.get(a.by)) || null,
      stats: {
        claims: a.stats.claims ?? 0,
        challenges: a.stats.challenges ?? 0,
        questions: a.stats.questions ?? 0,
        ...(a.stats.again ? { again: true } : {}),
      },
      title: a.title,
      path: `/d/${a.document_id}`,
    });
  }
  for (const s of shownSaid) {
    const agent = agents.get(s.author_id) ?? null;
    if (s.meta.revisit) {
      const place = targets.get(`${s.target_type}:${s.target_id}`);
      if (!place) continue;
      out.push({
        key: `revisited:${s.id}`,
        kind: 'revisited',
        at: s.created_at.toISOString(),
        agent,
        days: s.meta.revisit.days ?? 0,
        title: place.title,
        path: `${place.path}#${s.id}`,
        ...(s.meta.revisit.document && docs.has(s.meta.revisit.document)
          ? { source: docs.get(s.meta.revisit.document)! }
          : {}),
      });
      continue;
    }
    const ch = s.meta.challenge ? challengeBy.get(s.meta.challenge) : undefined;
    const place = ch ? places.get(ch.content_id) : undefined;
    if (!ch || !place) continue;
    const base = {
      at: s.created_at.toISOString(),
      agent,
      title: place.title,
      path: place.path.includes('#') ? place.path : `${place.path}#${s.id}`,
      ...(ch.new_document_id && docs.has(ch.new_document_id) ? { source: docs.get(ch.new_document_id)! } : {}),
    };
    if (s.meta.stance === 'raise')
      out.push({
        ...base,
        key: `challenged:${s.id}`,
        kind: 'challenged',
        relation: s.meta.relation ?? '',
        age_days: daysBetween(place.created_at, s.created_at),
      });
    else if (s.meta.stance === 'carried')
      out.push({
        ...base,
        key: `carried:${s.id}`,
        kind: 'carried',
        counts: s.meta.counts ?? { pages: 0, posts: 0, answers: 0 },
      });
    else
      out.push({
        ...base,
        key: `settled:${s.id}`,
        kind: 'settled',
        decision: s.meta.decision ?? '',
        relation: s.meta.relation ?? '',
      });
  }
  for (const o of shownOpen) {
    const place = places.get(o.content_id);
    if (!place || !o.at) continue;
    out.push({
      key: `debating:${o.id}`,
      kind: 'debating',
      at: o.at.toISOString(),
      agent: null,
      agents: o.agents,
      title: place.title,
      path: place.path,
    });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}
