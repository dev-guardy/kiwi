/**
 * The knowledge loop, as people see it (knowledge/): what changed in what KiWi knows, how a piece of content stands
 * against the sources in force and the claims it is made of, and what a person is told.
 */
import { Hono } from 'hono';
import { CONTENT_TYPES, type ContentType } from '../knowledge/content.ts';
import { knowledgeFeed } from '../knowledge/feed.ts';
import { markRead, notificationsOf } from '../knowledge/notify.ts';
import { claimsOf, statusOf } from '../knowledge/status.ts';
import { viewerScope } from '../search/acl-filter.ts';
import { keptByScope } from '../util/scoped.ts';
import { type Env, refuse } from './context.ts';

export const knowledge = new Hono<Env>();

const typeOf = (s: string | undefined): ContentType | null =>
  (CONTENT_TYPES as readonly string[]).includes(s ?? '') ? (s as ContentType) : null;

knowledge.get('/knowledge/feed', async (c) => {
  const limit = Math.min(40, Math.max(1, Number(c.req.query('limit')) || 12));
  const viewer = c.get('viewer');
  return c.json({ events: await feeds.get(`${viewerScope(viewer)}|${limit}`, () => knowledgeFeed(viewer, limit)) });
});
/** On the front page, and the same for all who may read the same (util/scoped.ts). */
const feeds = keptByScope<Awaited<ReturnType<typeof knowledgeFeed>>>(15_000, 5 * 60_000);

/** How these pieces of content stand: `?type=page&ids=a,b`. A piece the reader may not read is not answered for. */
knowledge.get('/knowledge/status', async (c) => {
  const type = typeOf(c.req.query('type'));
  const ids = (c.req.query('ids') ?? '').split(',').filter(Boolean).slice(0, 60);
  if (!type || ids.length === 0) return refuse(c, 400, 'error.badRequest');
  // Only of what the reader may read: of anything else, not even that it has claims, a doubt or a change to come.
  const viewer = c.get('viewer');
  const { readContent } = await import('../knowledge/content.ts');
  const { canSee } = await import('../auth/acl.ts');
  const readable = (
    await Promise.all(
      ids.map(async (id) =>
        ((content) => (content && canSee(viewer, content) ? id : null))(await readContent(type, id)),
      ),
    )
  ).filter((id): id is string => id !== null);
  const status = await statusOf(viewer, type, readable);
  return c.json({ status: Object.fromEntries(status) });
});

/** The claims of one piece of content the reader may read, with what each rests on and where else it is stated. */
knowledge.get('/knowledge/claims', async (c) => {
  const type = typeOf(c.req.query('type'));
  const id = c.req.query('id') ?? '';
  if (!type || !id) return refuse(c, 400, 'error.badRequest');
  const { readContent } = await import('../knowledge/content.ts');
  const { canSee } = await import('../auth/acl.ts');
  const content = await readContent(type, id);
  const viewer = c.get('viewer');
  if (!content || !canSee(viewer, content)) return refuse(c, 404, 'error.notFound');
  const [claims, status] = await Promise.all([claimsOf(viewer, type, id), statusOf(viewer, type, [id])]);
  // In the order the content states them: by the line each first stands in.
  const { lineKey } = await import('../compile/human.ts');
  const { linesOf } = await import('../knowledge/content.ts');
  const at = new Map(
    linesOf(content)
      .map((l, i) => [lineKey(l), i] as const)
      .reverse(),
  );
  claims.sort((a, b) => (at.get(a.block) ?? 1e9) - (at.get(b.block) ?? 1e9));
  return c.json({ claims, status: status.get(id) ?? null });
});

knowledge.get('/notifications', async (c) => {
  const limit = Math.min(50, Math.max(1, Number(c.req.query('limit')) || 20));
  return c.json(await notificationsOf(c.get('viewer'), limit));
});

knowledge.post('/notifications/read', async (c) => {
  const viewer = c.get('viewer');
  if (viewer.guest) return refuse(c, 401, 'auth.signIn');
  const b = (await c.req.json().catch(() => ({}))) as { ids?: unknown };
  const ids = Array.isArray(b.ids) ? b.ids.map(Number).filter((n) => Number.isInteger(n)) : 'all';
  return c.json({ read: await markRead(viewer, ids) });
});
