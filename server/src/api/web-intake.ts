/**
 * Web intake over HTTP (web/, docs/WEB-INTAKE.md).
 *
 * Administrators, under /api/admin/web:
 *   GET    /collections/:id/sources        the collection's web sources, each with what its last run did
 *   POST   /collections/:id/sources        {name, origins, path_prefixes, start_urls, mode, max_depth, max_pages, max_mb, per_minute, recheck_hours, enabled}
 *   POST   /collections/:id/preview        the same body, not stored: what a run would fetch first (no page is fetched)
 *   PATCH  /sources/:id                    change rules; what the body leaves out stays
 *   DELETE /sources/:id                    take a source away; its pages and versions stay
 *   POST   /sources/:id/run                fetch now
 *   POST   /sources/:id/retry              fetch again what failed
 *   POST   /sources/:id/preview            dry run of the stored rules
 *   GET    /sources/:id/pages?state=&offset=&limit=
 *
 * People who may add files, under /api:
 *   POST   /collections/:id/web            {url}: one address, only inside the allow-list of one of the collection's web sources
 *
 * An administrator sees and acts on the web sources of collections they may read, no others.
 *
 * Every rule comes from an administrator. No route takes an address from anything but the
 * request of a person allowed to give it, and none widens an allow-list.
 */
import { Hono } from 'hono';
import { canSee } from '../auth/acl.ts';
import { readableCollectionIds } from '../auth/readable.ts';
import { config } from '../config.ts';
import { sql } from '../db.ts';
import type { Key, Translate } from '../i18n/index.ts';
import { mayUpload } from '../settings.ts';
import { errorMessage, log } from '../util/log.ts';
import { loadSource, userAgent, type WebSource } from '../web/intake.ts';
import {
  addAddress,
  checkRules,
  createSource,
  DEFAULTS,
  deleteSource,
  LIMITS,
  listPages,
  listSources,
  PAGE_STATES,
  type PageState,
  type Problem,
  preview,
  queueRun,
  retryFailed,
  updateSource,
} from '../web/sources.ts';
import { type Ctx, type Env, Refuse, refuse, refused } from './context.ts';

async function body(c: Ctx): Promise<Record<string, unknown>> {
  const b: unknown = await c.req.json().catch(() => null);
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Refuse(400, 'error.badRequest');
  return b as Record<string, unknown>;
}

/** Each problem as a sentence in the reader's language, with the field it belongs to. */
function said(t: Translate, problems: Problem[]) {
  return problems.map((p) => ({
    field: p.field,
    ...('value' in p && p.value !== undefined ? { value: p.value } : {}),
    text:
      p.why === 'range'
        ? t('web.problem.range', { label: t(`web.field.${p.field}` as Key), min: p.min, max: p.max })
        : t(`web.problem.${p.field}.${p.why}` as Key, { value: 'value' in p ? (p.value ?? '') : '' }),
  }));
}

const invalid = (c: Ctx, problems: Problem[]) =>
  refuse(c, 400, 'web.invalid', {}, { problems: said(c.get('t'), problems) });

export const webAdmin = new Hono<Env>();

webAdmin.onError((e, c) => {
  if (e instanceof Refuse) return refused(c, e);
  log.error('request failed', { path: c.req.path, error: errorMessage(e) });
  return refuse(c, 500, 'error.failed');
});

webAdmin.use('*', async (c, next) => {
  if (!c.get('viewer')?.isAdmin) return refuse(c, 403, 'auth.adminsOnly');
  return next();
});

// An administrator sees and runs the web sources of the collections they may read (acl.ts): a
// source's rules and pages say what the collection holds. To anyone else there is no such source.
const readableCollection = async (c: Ctx, id: string): Promise<boolean> =>
  (await readableCollectionIds(c.get('viewer'), [id])).has(id);

/** The source, if this administrator may read its collection. */
async function readableSource(c: Ctx): Promise<WebSource | undefined> {
  const s = await loadSource(c.req.param('id')!);
  return s && (await readableCollection(c, s.collection_id)) ? s : undefined;
}

webAdmin.get('/collections/:id/sources', async (c) => {
  const id = c.req.param('id');
  if (!(await readableCollection(c, id))) return refuse(c, 404, 'error.notFound');
  return c.json({
    sources: await listSources(id),
    limits: { ...LIMITS, max_mb: Math.floor(config.web.maxBytes / 1024 / 1024) },
    defaults: DEFAULTS,
    user_agent: userAgent(),
    // Whether this install opened private networks (an intranet install); which ones is not said here.
    private_networks: config.web.privateNetworks.length > 0,
  });
});

webAdmin.post('/collections/:id/sources', async (c) => {
  const id = c.req.param('id');
  if (!(await readableCollection(c, id))) return refuse(c, 404, 'error.notFound');
  const checked = checkRules(await body(c));
  if (!checked.ok) return invalid(c, checked.problems);
  return c.json({ id: await createSource(id, checked.rules, c.get('viewer').userId ?? null) });
});

webAdmin.post('/collections/:id/preview', async (c) => {
  if (!(await readableCollection(c, c.req.param('id')))) return refuse(c, 404, 'error.notFound');
  const checked = checkRules(await body(c));
  if (!checked.ok) return invalid(c, checked.problems);
  return c.json(await preview(checked.rules));
});

webAdmin.patch('/sources/:id', async (c) => {
  const s = await readableSource(c);
  if (!s) return refuse(c, 404, 'web.missing');
  const checked = checkRules(await body(c), s);
  if (!checked.ok) return invalid(c, checked.problems);
  await updateSource(s.id, checked.rules);
  return c.json({ ok: true });
});

webAdmin.delete('/sources/:id', async (c) => {
  const s = await readableSource(c);
  if (!s) return refuse(c, 404, 'web.missing');
  await deleteSource(s.id);
  return c.json({ ok: true });
});

webAdmin.post('/sources/:id/run', async (c) => {
  const s = await readableSource(c);
  if (!s) return refuse(c, 404, 'web.missing');
  if (!s.enabled) return refuse(c, 409, 'web.off');
  await queueRun(s.id, c.get('viewer').userId ?? undefined);
  return c.json({ queued: true });
});

webAdmin.post('/sources/:id/retry', async (c) => {
  const s = await readableSource(c);
  if (!s) return refuse(c, 404, 'web.missing');
  if (!s.enabled) return refuse(c, 409, 'web.off');
  return c.json({ queued: await retryFailed(s.id) });
});

webAdmin.post('/sources/:id/preview', async (c) => {
  const s = await readableSource(c);
  if (!s) return refuse(c, 404, 'web.missing');
  return c.json(await preview(s));
});

webAdmin.get('/sources/:id/pages', async (c) => {
  const s = await readableSource(c);
  if (!s) return refuse(c, 404, 'web.missing');
  const state = PAGE_STATES.find((x) => x === c.req.query('state')) as PageState | undefined;
  return c.json(
    await listPages(s.id, {
      state,
      offset: Number(c.req.query('offset')) || 0,
      limit: Number(c.req.query('limit')) || 50,
    }),
  );
});

/** One address by hand, for a person who may add files to the collection. */
export const webIntake = new Hono<Env>();

webIntake.post('/collections/:id/web', async (c) => {
  const viewer = c.get('viewer');
  if (!(await mayUpload(viewer))) return refuse(c, 403, 'upload.adminsOnly');
  const [col] = await sql<
    { id: string; audience_id: string; level: number }[]
  >`select id, audience_id, level from collections where id = ${c.req.param('id')}`;
  if (!col || !canSee(viewer, { required_audiences: [col.audience_id], level: col.level }))
    return refuse(c, 404, 'error.notFound');
  const b = await body(c).catch(() => ({}) as Record<string, unknown>);
  if (typeof b.url !== 'string') return refuse(c, 400, 'web.add.invalid');
  const r = await addAddress(col.id, b.url, viewer.userId ?? null);
  if (!r.ok) return refuse(c, r.why === 'outside' ? 403 : r.why === 'full' ? 409 : 400, `web.add.${r.why}`);
  return c.json(r);
});
