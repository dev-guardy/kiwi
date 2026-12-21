/**
 * Reading habits over HTTP: the browser reporting what was shown and which result was opened,
 * the most read pages for whoever asks, and the numbers for administrators. How the signal is
 * kept is in popularity.ts.
 */
import { type Context, Hono } from 'hono';
import { fullest, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';
import {
  clicked,
  decayed,
  flushVisits,
  HALF_LIFE_DAYS,
  lift,
  type Seeable,
  type Subject,
  seen,
  visitorOf,
} from '../popularity.ts';
import { used } from '../usage.ts';
import { clientAddress } from './client.ts';
import { type Env, refuse } from './context.ts';
import { collectionsParam, documentVisible, pageInCollections, shortTitle, visible } from './views.ts';

// For whoever orders work by demand: one place to import the signal from.

export interface PopularPage {
  id: string;
  title: string;
  short_title: string;
  kind: string;
  /** The document a section belongs to. */
  context: string | null;
}

/** One reader within the last half-life is the least that counts as "read lately". */
const POPULAR_FLOOR = 0.5;

/**
 * The pages read most lately, among those this viewer may read. No numbers: how many people
 * read a page says something about pages and people the viewer may not know about.
 */
export async function popularPages(
  viewer: Viewer,
  limit = 10,
  collections: string[] = [],
  { wiki = false }: { wiki?: boolean } = {},
): Promise<PopularPage[]> {
  const floor = POPULAR_FLOOR * lift();
  const rows = await sql<{ id: string; title: string; kind: string; name: string; doc_title: string | null }[]>`
    select a.id, a.title, t.kind, t.name, d.title as doc_title
    from popularity p join articles a on a.id = p.subject_id join topics t on t.id = a.topic_id left join documents d on d.id = t.document_id
    where p.subject_type = 'article' and p.weight >= ${floor}::double precision
      and a.status <> 'retired' and a.current_revision_id is not null and ${visible(viewer, 'a')} and ${fullest(viewer, 'a')} and ${pageInCollections('a', collections)}
      ${wiki ? sql`and t.kind <> 'post'` : sql``}
    order by p.weight desc limit ${Math.max(1, Math.min(50, limit))}`;
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    short_title: shortTitle(r.title, r.kind, r.name, r.doc_title),
    kind: r.kind,
    context: r.kind === 'section' || r.kind === 'changes' ? r.doc_title : null,
  }));
}

/**
 * For administrators: the most read pages with their numbers, and what people open after which
 * searches. The role reads nothing by itself, here as everywhere in the console: only pages and
 * documents this administrator may read are listed.
 */
export async function popularityReport(viewer: Viewer, limit = 50) {
  await flushVisits();
  const now = Date.now();
  const pages = await sql<
    { id: string; title: string; kind: string; weight: number; readers_7d: number; readers_30d: number }[]
  >`
    select a.id, a.title, t.kind, p.weight,
           coalesce((select sum(u.n) from usage_daily u where u.subject_type = 'article' and u.subject_id = a.id and u.kind = 'reader' and u.day > current_date - 7), 0)::int as readers_7d,
           coalesce((select sum(u.n) from usage_daily u where u.subject_type = 'article' and u.subject_id = a.id and u.kind = 'reader' and u.day > current_date - 30), 0)::int as readers_30d
    from popularity p join articles a on a.id = p.subject_id join topics t on t.id = a.topic_id
    where p.subject_type = 'article' and a.status <> 'retired' and ${visible(viewer, 'a')}
    order by p.weight desc limit ${limit}`;
  const queries = await sql<
    { q: string; subject_type: string; subject_id: string; title: string | null; weight: number }[]
  >`
    select c.q_norm as q, c.subject_type, c.subject_id, coalesce(a.title, d.title) as title, c.weight
    from query_clicks c
    left join articles a on c.subject_type = 'article' and a.id = c.subject_id and ${visible(viewer, 'a')}
    left join documents d on c.subject_type = 'document' and d.id = c.subject_id and ${documentVisible(viewer)}
    where a.id is not null or d.id is not null
    order by c.weight desc limit ${limit}`;
  return {
    half_life_days: HALF_LIFE_DAYS,
    pages: pages.map(({ weight, ...p }) => ({ ...p, score: Math.round(decayed(weight, now) * 10) / 10 })),
    queries: queries.map(({ weight, ...q }) => ({ ...q, score: Math.round(decayed(weight, now) * 10) / 10 })),
  };
}

/* ───────────────────────── routes ───────────────────────── */

export const popular = new Hono<Env>();

// The address is the client's as client.ts finds it: a header the client writes cannot make one visitor many.
const visitor = (c: Context<Env>) => visitorOf(c.get('viewer'), clientAddress(c), c.req.header('user-agent') ?? '');

const subjectOf = (value: unknown): Subject | undefined =>
  value === 'article' || value === 'document' ? value : undefined;
const seeableOf = (value: unknown): Seeable | undefined => (value === 'thread' ? value : subjectOf(value));

// The page is on screen. Sent by the browser with sendBeacon; the answer is not read.
popular.post('/seen', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as { type?: unknown; id?: unknown };
  const type = seeableOf(b.type);
  if (type && typeof b.id === 'string' && (await mayOpen(c.get('viewer'), type, b.id))) seen(visitor(c), type, b.id);
  return c.body(null, 204);
});

/** Whether what a reader says they saw or opened is there and theirs to open: a made-up or closed id counts for nothing. */
async function mayOpen(viewer: Viewer, type: Seeable, id: string): Promise<boolean> {
  const [open] =
    type === 'article'
      ? await sql`select 1 from articles a where a.id = ${id} and a.status <> 'retired' and ${visible(viewer, 'a')}`
      : type === 'document'
        ? await sql`select 1 from documents d where d.id = ${id} and ${documentVisible(viewer)}`
        : await sql`select 1 from community_threads t where t.id = ${id} and ${visible(viewer, 't')}`;
  return !!open;
}

// A search result was opened: "article:<id>" or "document:<id>", from which search, at which position.
popular.post('/click', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as { search_id?: unknown; target?: unknown; position?: unknown };
  const [kind, id] = String(b.target ?? '').split(':');
  const type = subjectOf(kind);
  if (!type || !id) return c.body(null, 204);
  // Counted only for what is there and the reader may open: a made-up or closed id moves no ranking.
  if (!(await mayOpen(c.get('viewer'), type, id))) return c.body(null, 204);
  const searchId = typeof b.search_id === 'string' && /^\d{1,18}$/.test(b.search_id) ? b.search_id : null;
  const position = Number(b.position) || 1;
  used(type, id, 'click');
  void sql`insert into click_log (search_id, user_id, target, position) values (${searchId}, ${c.get('viewer').userId || null}, ${`${type}:${id}`}, ${position})`.catch(
    () => {},
  );
  if (searchId) clicked(visitor(c), searchId, type, id, position);
  return c.body(null, 204);
});

popular.get('/popular', async (c) =>
  c.json({
    pages: await popularPages(
      c.get('viewer'),
      Number(c.req.query('limit')) || 10,
      collectionsParam(c.req.query('collection')),
      // The wiki's front lists its own pages: the blog has its own most read.
      { wiki: c.req.query('of') === 'wiki' },
    ),
  }),
);

popular.get('/admin/popularity', async (c) => {
  if (!c.get('viewer')?.isAdmin) return refuse(c, 403, 'auth.adminsOnly');
  return c.json(await popularityReport(c.get('viewer')));
});
