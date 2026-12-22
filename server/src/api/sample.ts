/**
 * The sample wiki for an administrator who has just installed KiWi: what samples there are, one put in, and taken out
 * again (sample/place.ts).
 */
import { Hono } from 'hono';
import { ensureCast } from '../agents/cast.ts';
import type { Key } from '../i18n/index.ts';
import { loadedSample } from '../sample/loaded.ts';
import { clearSample, isEmptyWiki, loadSample, onlySample, SampleRefused, samples } from '../sample/place.ts';
import { queueReindex } from '../search/rebuild.ts';
import { errorMessage, log } from '../util/log.ts';
import { forgetKept } from '../util/scoped.ts';
import { type Env, Refuse, refuse, refused } from './context.ts';
import { readBody, text } from './input.ts';

export const sampleAdmin = new Hono<Env>();

const STATUS = { none: 404, broken: 500, notEmpty: 409, mixed: 409, notLoaded: 409 } as const;

sampleAdmin.onError((e, c) => {
  if (e instanceof SampleRefused) return refuse(c, STATUS[e.why], `sample.trouble.${e.why}` as Key);
  if (e instanceof Refuse) return refused(c, e);
  log.error('request failed', { path: c.req.path, error: errorMessage(e) });
  return refuse(c, 500, 'error.failed');
});
sampleAdmin.use('*', async (c, next) => {
  if (!c.get('viewer')?.isAdmin) return refuse(c, 403, 'auth.adminsOnly');
  return next();
});

async function sampleNow() {
  const [loaded, there, empty] = await Promise.all([loadedSample(), samples(), isEmptyWiki()]);
  return {
    samples: there.map((m) => ({
      lang: m.lang,
      about: m.about,
      documents: m.documents,
      pages: m.pages,
      bytes: Object.values(m.files).reduce((a, b) => a + b, m.rows.bytes),
    })),
    loaded,
    can_load: empty && there.length > 0,
    can_clear: loaded ? await onlySample(loaded) : false,
  };
}

sampleAdmin.get('/', async (c) => c.json(await sampleNow()));

sampleAdmin.post('/', async (c) => {
  const lang = text((await readBody(c)).lang, 'field.language', 2, 10);
  const by = c.get('viewer').userId;
  // The agents the sample's work is put down to: a worker makes them at its start, which may not have come yet.
  await ensureCast();
  await loadSample({ lang }, by);
  forgetKept();
  await queueReindex(by);
  return c.json(await sampleNow());
});

sampleAdmin.delete('/', async (c) => {
  const by = c.get('viewer').userId;
  await clearSample(by);
  forgetKept();
  await queueReindex(by, { afresh: true });
  return c.json(await sampleNow());
});
