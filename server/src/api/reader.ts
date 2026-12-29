/**
 * Small reads for someone in the middle of an article or a source.
 *
 *   GET /api/segments/:id/context?before=1&after=1[&version=<version id>]
 *       A cited passage with the passages around it, for the source panel: the reader opens a
 *       citation, sees the supporting passage, and can read on into what comes before and after
 *       it in the same edition without leaving the page. The neighbours are found by
 *       segment/context.ts (passageContext). Who may read them is the passage's own document's
 *       rule (documentVisible): a passage the reader may not read is answered exactly like one
 *       that does not exist, and its neighbours are never sent.
 *
 *   GET /api/segments/:id/links
 *       What a passage refers to, and what refers to it, by the sources' own words
 *       (search/linked.ts): shown over a source opened at that passage.
 *
 *   GET /api/articles/:id/head
 *       Which revision of a page is current, and nothing else: asked every so often by a page
 *       that is open, so that a revision published while someone reads is announced rather than
 *       swapped in under them. Not a view of the page, and not counted as one.
 */
import { Hono } from 'hono';
import { canSee } from '../auth/acl.ts';
import { sql } from '../db.ts';
import { linksOf } from '../search/linked.ts';
import { type Neighbour, passageContext } from '../segment/context.ts';
import { type Env, refuse } from './context.ts';
import { documentVisible } from './views.ts';

export const reader = new Hono<Env>();

/** As the article payload gives a segment: what the panel draws a passage from. */
interface ContextPassage {
  id: string;
  /** Its place in the edition. */
  ordinal: number;
  label: string;
  path: string[];
  kind: string;
  page: number | null;
  page_end: number | null;
  page_label: string | null;
  text: string;
  media: { width: number; height: number } | null;
}

const count = (value: string | undefined, fallback: number) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.min(10, Math.trunc(n))) : fallback;
};

reader.get('/segments/:id/context', async (c) => {
  const viewer = c.get('viewer');
  const id = c.req.param('id');
  if (!/^[a-z0-9_]{4,64}$/.test(id)) return refuse(c, 404, 'error.notFound');
  const version = c.req.query('version');
  const ctx = await passageContext(id, {
    before: count(c.req.query('before'), 1),
    after: count(c.req.query('after'), 1),
    versionId: version && /^[a-z0-9_]{4,64}$/.test(version) ? version : undefined,
  });
  if (!ctx) return refuse(c, 404, 'error.notFound');
  const [d] = await sql<
    { id: string }[]
  >`select d.id from documents d where d.id = ${ctx.document_id} and ${documentVisible(viewer)}`;
  if (!d) return refuse(c, 404, 'error.notFound');
  const all = [...ctx.before, ctx.passage, ...ctx.after];
  const mediaIds = [...new Set(all.map((n) => n.media_id).filter((m): m is string => !!m))];
  const sizes = mediaIds.length
    ? await sql<
        { id: string; width: number; height: number }[]
      >`select id, width, height from media where id = any(${mediaIds})`
    : [];
  const size = new Map(sizes.map((m) => [m.id, { width: m.width, height: m.height }]));
  // The page number printed on each page, where the file gives one (read through jsonb so this works before migration 029).
  const labels = await sql<{ ordinal: number; page_label: string | null }[]>`
    select vs.ordinal, to_jsonb(vs) ->> 'page_label' as page_label from version_segments vs where vs.version_id = ${ctx.version_id} and vs.ordinal = any(${all.map((n) => n.ordinal)})`;
  const printed = new Map(labels.map((l) => [l.ordinal, l.page_label]));
  const shape = (n: Neighbour): ContextPassage => ({
    id: n.id,
    ordinal: n.ordinal,
    label: n.label,
    path: n.path ?? [],
    kind: n.kind,
    page: n.page_start,
    page_end: n.page_end,
    page_label: printed.get(n.ordinal) ?? null,
    text: n.text,
    media: (n.media_id && size.get(n.media_id)) || null,
  });
  return c.json({
    document_id: ctx.document_id,
    version_id: ctx.version_id,
    current: ctx.current,
    passage: shape(ctx.passage),
    before: ctx.before.map(shape),
    after: ctx.after.map(shape),
  });
});

reader.get('/segments/:id/links', async (c) => {
  const viewer = c.get('viewer');
  const id = c.req.param('id');
  const [d] = await sql<{ id: string }[]>`
    select d.id from segments s join documents d on d.id = s.document_id where s.id = ${id} and ${documentVisible(viewer)}`;
  if (!d) return refuse(c, 404, 'error.notFound');
  const links = (await linksOf(viewer, [id])).get(id);
  return c.json(links ?? { to: [], from: [], from_total: 0, elsewhere: [] });
});

reader.get('/articles/:id/head', async (c) => {
  const [a] = await sql<
    {
      id: string;
      status: string;
      required_audiences: string[];
      level: number;
      seq: number | null;
      created_at: Date | null;
      r_audiences: string[] | null;
      r_level: number | null;
      updating: boolean;
    }[]
  >`
    select a.id, a.status, a.required_audiences, a.level, r.seq, r.created_at, r.required_audiences as r_audiences, r.level as r_level,
           -- Being written again, as the article itself says it (views.ts articleAt): a locked page never is.
           ((t.dirty or exists (select 1 from tasks k where k.kind = 'write' and k.key = a.topic_id and k.status in ('queued', 'running'))) and a.ai_mode is distinct from 'locked') as updating
    from articles a join topics t on t.id = a.topic_id left join revisions r on r.id = a.current_revision_id where a.id = ${c.req.param('id')}`;
  const viewer = c.get('viewer');
  if (
    !a ||
    a.status === 'retired' ||
    !canSee(viewer, a) ||
    a.seq === null ||
    !canSee(viewer, { required_audiences: a.r_audiences ?? [], level: a.r_level ?? 0 })
  )
    return refuse(c, 404, 'error.notFound');
  return c.json({ seq: a.seq, created_at: a.created_at, updating: a.updating });
});
