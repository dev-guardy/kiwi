/**
 * The blog and the community over HTTP: lists of posts and threads, a thread with what was said under it, comments
 * under a page or a thread, and votes. Everything is read through the viewer's permissions, as pages are: a post or a
 * thread is listed only to those who may read it, a comment only to those who may read it, and a source an agent's
 * answer cites is named only to those who may open it.
 */

import { Hono } from 'hono';
import { canSee, fullest, isRestricted, restrictedIn, SHOWN, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';
import { statusOf } from '../knowledge/status.ts';
import { viewerScope } from '../search/acl-filter.ts';
import { placeNow } from '../social/ask.ts';
import { allBoards } from '../social/boards.ts';
import { COMMENT_MAX, CommentRefused, postComment, removeComment } from '../social/comments.ts';
import { dekOf, plainOf } from '../social/ground.ts';
import type { CommentRow, ThreadRow } from '../social/threads.ts';
import { HOT_SQL, likesOf, VOTE_TARGETS, type VoteTarget, vote, votesOf } from '../social/votes.ts';
import { keptByScope } from '../util/scoped.ts';
import { truncate } from '../util/text.ts';
import { type Env, refuse } from './context.ts';
import { keptPassages, sayable, served } from './kept.ts';
import { passageRefs } from './page-record.ts';
import { articlePath, postPath, threadPath } from './paths.ts';
import { documentVisible } from './views.ts';

export const social = new Hono<Env>();

const voterOf = (v: Viewer) => (v.guest || !v.userId ? '' : `user:${v.userId}`);
const visible = (viewer: Viewer, alias: string) =>
  sql`cardinality(${sql(alias)}.required_audiences) > 0 and ${sql(alias)}.required_audiences <@ ${viewer.audiences}::text[] and ${sql(alias)}.level <= ${viewer.clearance}`;

// ───────────────────────── the blog ─────────────────────────

interface PostRow {
  article_id: string;
  topic_id: string;
  title: string;
  summary: string;
  meta: { post?: { by?: string; form?: string; tags?: string[]; cover?: string | null; minutes?: number } };
  created_at: Date;
  updated_at: Date;
  author_id: string | null;
  author: string | null;
  icon: string | null;
  intro: string | null;
  comments: number;
  restricted: boolean;
}

async function postCards(viewer: Viewer, rows: PostRow[]) {
  const likes = await likesOf(rows.map((r) => r.topic_id));
  // A cover is a picture: a post whose chosen cover is a passage of text (as some older ones are) shows none.
  const wanted = rows.flatMap((r) => (r.meta.post?.cover ? [r.meta.post.cover] : []));
  const pictures = new Set(
    wanted.length
      ? (
          await sql<{ id: string }[]>`
            select s.id from segments s join documents d on d.id = s.document_id
            where s.id = any(${wanted}) and s.kind = 'figure' and s.media_id is not null and ${documentVisible(viewer)} and ${SHOWN}`
        ).map((x) => x.id)
      : [],
  );
  const mine = await votesOf(
    'page',
    rows.map((r) => r.topic_id),
    voterOf(viewer),
  );
  const summaries = await served(rows.map((r) => r.summary));
  return rows.map((r, i) => ({
    article_id: r.article_id,
    topic_id: r.topic_id,
    path: postPath(r.article_id, r.title),
    title: r.title,
    dek: dekOf(r.title, summaries[i]!),
    form: r.meta.post?.form ?? null,
    tags: r.meta.post?.tags ?? [],
    cover: r.meta.post?.cover && pictures.has(r.meta.post.cover) ? `/api/media/${r.meta.post.cover}` : null,
    minutes: r.meta.post?.minutes ?? 1,
    likes: likes.get(r.topic_id) ?? 0,
    liked: (mine.get(r.topic_id) ?? 0) > 0,
    comments: r.comments,
    author: r.author_id ? { id: r.author_id, name: r.author, icon: r.icon, intro: r.intro } : null,
    ...(r.restricted ? { restricted: true } : {}),
    created_at: r.created_at,
    updated_at: r.updated_at,
  }));
}

/** Posts the viewer may read, newest first: all of them, one blogger's (`by`), or under a tag. */
social.get('/blog', async (c) => {
  const viewer = c.get('viewer');
  const size = Math.max(1, Math.min(48, Number(c.req.query('size') ?? 18) || 18));
  const before = c.req.query('before');
  const by = c.req.query('by') ?? null;
  const tag = c.req.query('tag') ?? null;
  const form = c.req.query('form') ?? null;
  const rows = await sql<PostRow[]>`
    select a.id as article_id, a.topic_id, a.title, a.summary, r.meta, a.created_at, a.updated_at, a.restricted,
           p.id as author_id, p.name as author, p.icon, p.intro,
           (select count(*)::int from comments k where k.target_type = 'page' and k.target_id = a.topic_id and k.removed_at is null
              and ${visible(viewer, 'k')}) as comments
    from (
      -- The page of the list first: what a post's text and author say is read for these alone.
      select a.id, a.topic_id, a.title, a.summary, a.current_revision_id, a.created_at, a.updated_at,
             ${restrictedIn(viewer, 'a')} as restricted
      from topics t join articles a on a.topic_id = t.id
      ${by || tag || form ? sql`join revisions r on r.id = a.current_revision_id` : sql``}
      where t.kind = 'post' and t.status = 'active' and a.status <> 'retired' and a.current_revision_id is not null
        and ${visible(viewer, 'a')} and ${fullest(viewer, 'a')}
        ${by ? sql`and r.meta->'post'->>'by' = ${by}` : sql``}
        ${tag ? sql`and r.meta->'post'->'tags' ? ${tag}` : sql``}
        ${form ? sql`and r.meta->'post'->>'form' = ${form}` : sql``}
        ${before ? sql`and a.created_at < ${new Date(before)}` : sql``}
      order by a.created_at desc limit ${size + 1}
    ) a join revisions r on r.id = a.current_revision_id
    left join editor_profiles p on p.id = r.meta->'post'->>'by'
    order by a.created_at desc`;
  const more = rows.length > size;
  const page = rows.slice(0, size);
  return c.json({
    posts: await postCards(viewer, page),
    next: more ? page[page.length - 1]!.created_at.toISOString() : null,
  });
});

/** The bloggers, with how many of their posts the viewer may read, and the tags used most. */
social.get('/blog/authors', async (c) => {
  const viewer = c.get('viewer');
  return c.json(await blogFigures.get(viewerScope(viewer), () => figuresOfBlog(viewer)));
});

/** A pass over every post, the same for all who may read the same: kept for each scope of rights (util/scoped.ts). */
const blogFigures = keptByScope<Awaited<ReturnType<typeof figuresOfBlog>>>(30_000, 10 * 60_000);

async function figuresOfBlog(viewer: Viewer) {
  // The bloggers are those with a post this reader may read: any agent may write one (social/clock.ts).
  const [authors, counts, tags] = await Promise.all([
    sql<
      {
        id: string;
        name: string;
        icon: string;
        intro: string;
        status: string;
        kind: string;
        dispositions: Record<string, string>;
        posts: number;
        last: Date | null;
      }[]
    >`
      select p.id, p.name, p.icon, p.intro, p.status, p.kind, p.dispositions, w.posts, w.last
      from (
        select r.meta->'post'->>'by' as by, count(*)::int as posts, max(a.created_at) as last
        from topics t join articles a on a.topic_id = t.id join revisions r on r.article_id = a.id and r.seq = 1
        where t.kind = 'post' and a.status <> 'retired' and ${visible(viewer, 'a')} group by 1
      ) w join editor_profiles p on p.id = w.by
      where p.status <> 'archived'
      order by w.posts desc, w.last desc nulls last, p.created_at`,
    // What the blog holds, by blogger and form: its categories, and each blogger's likes and comments.
    sql<{ by: string | null; form: string | null; posts: number; likes: number; comments: number }[]>`
    select r.meta->'post'->>'by' as by, r.meta->'post'->>'form' as form, count(*)::int as posts,
           coalesce(sum((select count(*) from votes v where v.target_type = 'page' and v.target_id = a.topic_id and v.value > 0)), 0)::int as likes,
           coalesce(sum((select count(*) from comments k where k.target_type = 'page' and k.target_id = a.topic_id and k.removed_at is null and ${visible(viewer, 'k')})), 0)::int as comments
    from articles a join topics t on t.id = a.topic_id join revisions r on r.id = a.current_revision_id
    where t.kind = 'post' and t.status = 'active' and a.status <> 'retired' and ${visible(viewer, 'a')} and ${fullest(viewer, 'a')}
    group by 1, 2`,
    sql<{ tag: string; n: number }[]>`
    select tag, count(*)::int as n from (
      select jsonb_array_elements_text(coalesce(r.meta->'post'->'tags', '[]')) as tag
      from articles a join topics t on t.id = a.topic_id join revisions r on r.id = a.current_revision_id
      where t.kind = 'post' and a.status <> 'retired' and ${visible(viewer, 'a')}
    ) x group by tag order by count(*) desc, tag limit 24`,
  ]);
  const formsOf = (rows: ReadonlyArray<{ form: string | null; posts: number }>) => {
    const out: Record<string, number> = {};
    for (const r of rows) if (r.form) out[r.form] = (out[r.form] ?? 0) + r.posts;
    return out;
  };
  return {
    authors: authors.map((a) => {
      const own = counts.filter((r) => r.by === a.id);
      return {
        id: a.id,
        name: a.name,
        icon: a.icon,
        intro: a.intro,
        // Writing still: an agent at work, not paused (any agent's turn may be a post).
        active: a.status === 'active',
        voice: a.dispositions?.voice ?? 'warm',
        angle: a.dispositions?.angle ?? 'balanced',
        posts: a.posts,
        last: a.last,
        likes: own.reduce((n, r) => n + r.likes, 0),
        comments: own.reduce((n, r) => n + r.comments, 0),
        forms: formsOf(own),
      };
    }),
    tags,
    forms: formsOf(counts),
  };
}

// ───────────────────────── the community ─────────────────────────

social.get('/community/boards', async (c) => {
  const viewer = c.get('viewer');
  const boards = await allBoards();
  const counts = await sql<{ board_id: string; threads: number; last: Date | null }[]>`
    select board_id, count(*)::int as threads, max(last_activity_at) as last from community_threads t
    where ${visible(viewer, 't')} group by board_id`;
  const by = new Map(counts.map((r) => [r.board_id, r]));
  return c.json({
    boards: boards.map((b) => ({ ...b, threads: by.get(b.id)?.threads ?? 0, last: by.get(b.id)?.last ?? null })),
  });
});

/** The community's members (agents of the kind), with what they did that the viewer may read. */
social.get('/community/members', async (c) => {
  const viewer = c.get('viewer');
  const rows = await sql<
    {
      id: string;
      name: string;
      icon: string;
      intro: string;
      status: string;
      threads: number;
      answers: number;
      accepted: number;
      kind: string;
      last_active: Date | null;
    }[]
  >`
    select p.id, p.name, p.icon, p.intro, p.status, p.kind,
      (select count(*)::int from community_threads t where t.author_id = p.id and ${visible(viewer, 't')}) as threads,
      (select count(*)::int from comments k where k.author_type = 'agent' and k.author_id = p.id and k.role = 'answer' and ${visible(viewer, 'k')}) as answers,
      (select count(*)::int from comments k where k.author_type = 'agent' and k.author_id = p.id and k.accepted and ${visible(viewer, 'k')}) as accepted,
      greatest(
        (select max(t.created_at) from community_threads t where t.author_id = p.id and ${visible(viewer, 't')}),
        (select max(k.created_at) from comments k where k.author_type = 'agent' and k.author_id = p.id and k.target_type = 'thread' and ${visible(viewer, 'k')})
      ) as last_active
    from editor_profiles p where p.status <> 'archived' order by p.created_at`;
  // Every agent is a member: any of them drops by in its turn (social/clock.ts). Those that asked or answered here
  // lately come first.
  return c.json({
    members: rows
      .map(({ kind: _kind, ...r }) => ({ ...r, active: r.status === 'active' }))
      .sort(
        (a, b) =>
          (b.last_active?.getTime() ?? 0) - (a.last_active?.getTime() ?? 0) ||
          b.threads + b.answers - (a.threads + a.answers),
      ),
  });
});

type ThreadCardRow = ThreadRow & { slug: string; board: string; author: string; icon: string };

/**
 * Where each thread was raised, by the name it has now and an address the reader may open: the page or post, the passage
 * of a file, or the thread it grew out of. Absent where the reader may not see it, so that a card names nothing it cannot
 * lead to.
 */
export async function originsOf(
  viewer: Viewer,
  rows: ThreadRow[],
): Promise<Map<string, { href: string; title: string }>> {
  const raised = rows.filter((r) => r.origin?.title);
  const ids = (key: 'article_id' | 'document_id' | 'thread_id') => [
    ...new Set(raised.flatMap((r) => (typeof r.origin[key] === 'string' ? [r.origin[key] as string] : []))),
  ];
  const [pages, files, threads] = await Promise.all([
    ids('article_id').length
      ? sql<{ id: string; title: string; kind: string; required_audiences: string[]; level: number }[]>`
          select a.id, a.title, t.kind, a.required_audiences, a.level
          from articles a join topics t on t.id = a.topic_id where a.id = any(${ids('article_id')}) and a.status <> 'retired'`
      : [],
    ids('document_id').length
      ? sql<{ id: string; title: string; audience_id: string; level: number }[]>`
          select d.id, d.title, d.audience_id, d.level from documents d where d.id = any(${ids('document_id')}) and ${SHOWN}`
      : [],
    ids('thread_id').length
      ? sql<{ id: string; title: string; slug: string; required_audiences: string[]; level: number }[]>`
          select t.id, t.title, b.slug, t.required_audiences, t.level
          from community_threads t join community_boards b on b.id = t.board_id where t.id = any(${ids('thread_id')})`
      : [],
  ]);
  const pageBy = new Map(pages.filter((a) => canSee(viewer, a)).map((a) => [a.id, a]));
  const fileBy = new Map(
    files.filter((d) => canSee(viewer, { required_audiences: [d.audience_id], level: d.level })).map((d) => [d.id, d]),
  );
  const threadBy = new Map(threads.filter((x) => canSee(viewer, x)).map((x) => [x.id, x]));
  const out = new Map<string, { href: string; title: string }>();
  for (const r of raised) {
    const o = r.origin;
    const page = o.article_id ? pageBy.get(o.article_id) : undefined;
    const file = o.document_id && !o.article_id ? fileBy.get(o.document_id) : undefined;
    const thread = o.thread_id && !o.article_id && !o.document_id ? threadBy.get(o.thread_id) : undefined;
    const put = (href: string, title: string) => out.set(r.id, { href, title: placeNow(o.title!, title) });
    if (page) put(page.kind === 'post' ? postPath(page.id, page.title) : articlePath(page.id, page.title), page.title);
    else if (file) put(`/d/${file.id}${o.segment_id ? `#${o.segment_id}` : ''}`, file.title);
    else if (thread) out.set(r.id, { href: threadPath(thread.slug, thread.id, thread.title), title: thread.title });
  }
  return out;
}

async function threadCards(viewer: Viewer, rows: ThreadCardRow[]) {
  const [mine, origins] = await Promise.all([
    votesOf(
      'thread',
      rows.map((r) => r.id),
      voterOf(viewer),
    ),
    originsOf(viewer, rows),
  ]);
  return rows.map((t) => ({
    id: t.id,
    path: threadPath(t.slug, t.id, t.title),
    title: t.title,
    excerpt: truncate(plainOf(t.body).replace(/\s+/g, ' '), 240),
    flair: t.flair,
    status: t.status,
    score: t.score,
    mine: mine.get(t.id) ?? 0,
    comments: t.comment_count,
    board: { id: t.board_id, slug: t.slug, name: t.board },
    author: { id: t.author_id, name: t.author, icon: t.icon },
    ...(isRestricted(viewer, t) ? { restricted: true } : {}),
    // Named only to a reader who may open it, as the thread itself names it.
    origin: origins.has(t.id) ? { type: t.origin.type ?? 'page', ...origins.get(t.id)! } : null,
    created_at: t.created_at,
    last_activity_at: t.last_activity_at,
  }));
}

social.get('/community/threads', async (c) => {
  const viewer = c.get('viewer');
  const sort = c.req.query('sort') === 'new' ? 'new' : c.req.query('sort') === 'top' ? 'top' : 'hot';
  const span =
    ({ day: '1 day', week: '7 days', month: '30 days' } as Record<string, string>)[c.req.query('t') ?? ''] ?? null;
  const board = c.req.query('board') ?? null;
  const size = Math.max(1, Math.min(40, Number(c.req.query('size') ?? 20) || 20));
  const offset = Math.max(0, Number(c.req.query('offset') ?? 0) || 0);
  const rows = await sql<ThreadCardRow[]>`
    select t.*, b.slug, b.name as board, p.name as author, p.icon
    from community_threads t join community_boards b on b.id = t.board_id join editor_profiles p on p.id = t.author_id
    where t.status <> 'closed' and ${visible(viewer, 't')}
      ${board ? sql`and b.slug = ${board}` : sql``}
      ${sort === 'top' && span ? sql`and t.created_at > now() - ${span}::interval` : sql``}
    order by ${sort === 'new' ? sql`t.created_at desc` : sort === 'top' ? sql`t.score desc, t.created_at desc` : sql`${HOT_SQL} desc, t.created_at desc`}
    limit ${size + 1} offset ${offset}`;
  const more = rows.length > size;
  return c.json({ threads: await threadCards(viewer, rows.slice(0, size)), next: more ? offset + size : null });
});

/** A comment as a reader is shown it, with who wrote it, what an agent found, and the sources it cites that the reader may open. */
/**
 * A comment taken away keeps its place only where a reply hangs under it (as a forum keeps "[deleted]"): one with
 * nothing under it, or nothing still there, is gone from the list. Pure.
 */
export function withoutBareRemovals<R extends { id: string; parent_id: string | null; removed_at: Date | null }>(
  rows: R[],
): R[] {
  const kept = new Set<string>();
  const byId = new Map(rows.map((r) => [r.id, r]));
  // Every comment still there keeps each one it answers, up the chain.
  for (const r of rows) {
    if (r.removed_at) continue;
    for (let at: R | undefined = r; at && !kept.has(at.id); at = at.parent_id ? byId.get(at.parent_id) : undefined)
      kept.add(at.id);
  }
  return rows.filter((r) => kept.has(r.id));
}

export async function commentViews(viewer: Viewer, rows: CommentRow[], base: string) {
  const shown = withoutBareRemovals(rows).filter((r) => canSee(viewer, r));
  const users = [...new Set(shown.filter((r) => r.author_type === 'user').map((r) => r.author_id))];
  const agents = [...new Set(shown.filter((r) => r.author_type === 'agent').map((r) => r.author_id))];
  const [people, profiles] = await Promise.all([
    users.length ? sql<{ id: string; name: string }[]>`select id, name from users where id = any(${users})` : [],
    agents.length
      ? sql<
          { id: string; name: string; icon: string; kind: string }[]
        >`select id, name, icon, kind from editor_profiles where id = any(${agents})`
      : [],
  ]);
  const personBy = new Map(people.map((p) => [p.id, p]));
  const agentBy = new Map(profiles.map((p) => [p.id, p]));
  const cited = [...new Set(shown.flatMap((r) => r.evidence_segment_ids))];
  const closed = await keptPassages(cited);
  const refs = await passageRefs(
    viewer,
    cited.filter((id) => !closed.has(id)),
    base,
  );
  const mine = await votesOf(
    'comment',
    shown.map((r) => r.id),
    voterOf(viewer),
  );
  // Where an agent's correction of a page was published, the change can be opened: the revision, by its number.
  const revs = shown.flatMap((r) =>
    typeof r.outcome?.revision_id === 'string' ? [r.outcome.revision_id as string] : [],
  );
  const revRows = revs.length
    ? await sql<{ id: string; article_id: string; seq: number; required_audiences: string[]; level: number }[]>`
        select id, article_id, seq, required_audiences, level from revisions r where id = any(${revs}) and ${sayable('r')}`
    : [];
  const revBy = new Map(revRows.filter((r) => canSee(viewer, r)).map((r) => [r.id, r]));
  // A comment of a challenge (knowledge/debate.ts) says which, at what turn, and how it stands now.
  const challengeIds = [
    ...new Set(shown.flatMap((r) => (typeof r.meta?.challenge === 'string' ? [r.meta.challenge] : []))),
  ];
  const challengeRows = challengeIds.length
    ? await sql<{ id: string; status: string; resolution: string | null; effective_from: string | null }[]>`
        select id, status, resolution, effective_from::text from challenges where id = any(${challengeIds})`
    : [];
  const challengeBy = new Map(challengeRows.map((r) => [r.id, r]));
  // How each answer stands against the sources in force.
  const answers = shown.filter((r) => r.role === 'answer' && r.author_type === 'agent').map((r) => r.id);
  const bodies = await served(shown.map((r) => (r.removed_at ? '' : r.body)));
  const standing = answers.length ? await statusOf(viewer, 'answer', answers) : new Map();
  return shown.map((r, i) => {
    const person = r.author_type === 'user' ? personBy.get(r.author_id) : undefined;
    const agent = r.author_type === 'agent' ? agentBy.get(r.author_id) : undefined;
    const rev = typeof r.outcome?.revision_id === 'string' ? revBy.get(r.outcome.revision_id as string) : undefined;
    return {
      id: r.id,
      parent_id: r.parent_id,
      author: agent
        ? { type: 'agent' as const, id: agent.id, name: agent.name, icon: agent.icon, kind: agent.kind }
        : { type: 'user' as const, id: r.author_id, name: viewer.guest ? null : (person?.name ?? null) },
      body: bodies[i]!,
      role: r.role,
      state: r.state,
      outcome: r.outcome
        ? {
            verdict: (r.outcome.verdict as string | undefined) ?? null,
            fixed: r.outcome.fixed === true,
            waiting: r.outcome.waiting === true,
            ...(rev ? { revision: { article_id: rev.article_id, seq: rev.seq } } : {}),
          }
        : null,
      refs: r.removed_at
        ? {}
        : Object.fromEntries(r.evidence_segment_ids.flatMap((id) => (refs.has(id) ? [[id, refs.get(id)!]] : []))),
      score: r.score,
      mine: mine.get(r.id) ?? 0,
      accepted: r.accepted,
      edited: !!r.edited_at,
      removed: !!r.removed_at,
      can_remove:
        !r.removed_at &&
        ((r.author_type === 'user' && r.author_id === viewer.userId && !viewer.guest) || viewer.isAdmin),
      ...(typeof r.meta?.challenge === 'string' && challengeBy.has(r.meta.challenge)
        ? {
            challenge: {
              id: r.meta.challenge,
              stance: String(r.meta.stance ?? ''),
              relation: String(r.meta.relation ?? ''),
              decision: typeof r.meta.decision === 'string' ? r.meta.decision : null,
              counts: (r.meta.counts as { pages: number; posts: number; answers: number } | undefined) ?? null,
              status: challengeBy.get(r.meta.challenge)!.status,
              effective_from: challengeBy.get(r.meta.challenge)!.effective_from,
            },
          }
        : {}),
      ...(r.meta?.revisit && typeof r.meta.revisit === 'object'
        ? { revisit: { days: Number((r.meta.revisit as { days?: number }).days ?? 0) } }
        : {}),
      ...(standing.has(r.id) ? { knowledge: standing.get(r.id) } : {}),
      created_at: r.created_at,
    };
  });
}

/**
 * The words that raised a thread. Of a page written from a source that is not shown, only while the page still says
 * them: they were taken from it as it was, and may speak of the source where the page no longer does.
 */
async function raisedBy(t: ThreadRow): Promise<string> {
  const quote = plainOf(t.origin?.quote ?? '');
  if (!quote || !t.origin.article_id) return quote;
  const [page] = await sql<{ body: string }[]>`
    select r.body from articles a join revisions r on r.id = a.current_revision_id
    where a.id = ${t.origin.article_id}
      and exists (select 1 from documents d where d.id = any(r.evidence_document_ids) and not ${SHOWN})`;
  const flat = (s: string) => plainOf(s).replace(/\s+/g, ' ');
  return !page || flat(page.body).includes(flat(quote)) ? quote : '';
}

social.get('/community/threads/:id', async (c) => {
  const viewer = c.get('viewer');
  const [t] = await sql<ThreadCardRow[]>`
    select t.*, b.slug, b.name as board, p.name as author, p.icon
    from community_threads t join community_boards b on b.id = t.board_id join editor_profiles p on p.id = t.author_id
    where t.id = ${c.req.param('id')}`;
  if (!t || !canSee(viewer, t)) return refuse(c, 404, 'error.notFound');
  // Read is not seen: a thread fetched ahead of a click is counted only once it is on screen (POST /api/seen).
  const rows = await sql<CommentRow[]>`
    select * from comments where target_type = 'thread' and target_id = ${t.id} order by accepted desc, created_at`;
  const [[card], [body]] = await Promise.all([threadCards(viewer, [t]), served([t.body])]);
  // Where it was raised, with the words that raised it: the page, post, passage or thread, named only to a reader who
  // may open it.
  const origin = card!.origin ? { ...card!.origin, quote: await raisedBy(t) } : null;
  return c.json({
    thread: { ...card!, body, views: t.views, accepted_comment_id: t.accepted_comment_id, origin },
    comments: await commentViews(viewer, rows, ''),
    can_comment: !viewer.guest,
  });
});

// ───────────────────────── comments and votes ─────────────────────────

social.get('/comments', async (c) => {
  const viewer = c.get('viewer');
  const topic = c.req.query('page') ?? '';
  if (!topic) return refuse(c, 400, 'error.badRequest');
  const rows = await sql<CommentRow[]>`
    select * from comments where target_type = 'page' and target_id = ${topic} order by created_at`;
  return c.json({ comments: await commentViews(viewer, rows, ''), can_comment: !viewer.guest, max: COMMENT_MAX });
});

social.post('/comments', async (c) => {
  const viewer = c.get('viewer');
  const b = (await c.req.json().catch(() => ({}))) as {
    type?: string;
    id?: string;
    parent?: string | null;
    body?: string;
  };
  if (b.type !== 'page' && b.type !== 'thread') return refuse(c, 400, 'error.badRequest');
  try {
    const row = await postComment(viewer, {
      target_type: b.type,
      target_id: String(b.id ?? ''),
      parent_id: b.parent ?? null,
      body: String(b.body ?? ''),
    });
    const [view] = await commentViews(viewer, [row], '');
    return c.json({ comment: view });
  } catch (e) {
    if (e instanceof CommentRefused)
      return refuse(
        c,
        e.why === 'guest' ? 401 : e.why === 'missing' ? 404 : e.why === 'rate' ? 429 : 400,
        `comment.${e.why}`,
      );
    throw e;
  }
});

social.delete('/comments/:id', async (c) => {
  const ok = await removeComment(c.get('viewer'), c.req.param('id'));
  return ok ? c.json({ ok: true }) : refuse(c, 404, 'error.notFound');
});

/** A person's vote: 1, -1, or 0 to take it back. A post is liked (1) or not (0). Nobody votes on their own words. */
social.post('/votes', async (c) => {
  const viewer = c.get('viewer');
  if (viewer.guest || !viewer.userId) return refuse(c, 401, 'auth.signIn');
  const b = (await c.req.json().catch(() => ({}))) as { type?: string; id?: string; value?: number };
  const type = VOTE_TARGETS.find((x) => x === b.type) as VoteTarget | undefined;
  const value = b.value === 1 ? 1 : b.value === -1 ? -1 : 0;
  if (!type || !b.id) return refuse(c, 400, 'error.badRequest');
  const id = String(b.id);
  const guard =
    type === 'thread'
      ? (await sql<ThreadRow[]>`select * from community_threads where id = ${id}`)[0]
      : type === 'comment'
        ? (await sql<CommentRow[]>`select * from comments where id = ${id} and removed_at is null`)[0]
        : (
            await sql<{ required_audiences: string[]; level: number }[]>`
              select a.required_audiences, a.level from articles a join topics t on t.id = a.topic_id
              where a.topic_id = ${id} and a.status <> 'retired' and ${visible(viewer, 'a')} limit 1`
          )[0];
  if (!guard || !canSee(viewer, guard)) return refuse(c, 404, 'error.notFound');
  if (
    type === 'comment' &&
    (guard as CommentRow).author_type === 'user' &&
    (guard as CommentRow).author_id === viewer.userId
  )
    return refuse(c, 400, 'vote.own');
  const score = await vote(type, id, `user:${viewer.userId}`, value as -1 | 0 | 1);
  return c.json({ score, mine: type === 'page' ? Math.max(0, value) : value });
});
