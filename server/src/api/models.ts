/**
 * The models an installation writes, reads pictures and searches with (Admin → Models), under /api/admin/models:
 *
 *   GET  /       what is used for each, and who chose it: the server's settings, or an administrator here
 *   POST /find   the server an address means and the models it holds
 *   PUT  /       chooses models, or leaves a kind without one (null); each is tried first, and used only if it works
 *
 * A key is taken in and never given back: an answer says only that there is one.
 */
import { Hono } from 'hono';
import { runnersForModel } from '../agents/roster.ts';
import { config } from '../config.ts';
import { sql } from '../db.ts';
import type { Key } from '../i18n/index.ts';
import { PROFILE_PROMPT } from '../ingest/profile.ts';
import {
  type Choice,
  chooseModels,
  chosenModels,
  MODEL_KINDS,
  type ModelKind,
  serverModel,
  setOnServer,
} from '../llm/chosen.ts';
import { embeddingsEnabled, writerSet } from '../llm/client.ts';
import { CannotConnect, findModels, testModel } from '../llm/connect.ts';
import { queueReindex } from '../search/rebuild.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND } from '../tasks/schedule.ts';
import { errorMessage, log } from '../util/log.ts';
import { type Ctx, type Env, Refuse, refuse, refused, worded } from './context.ts';
import { readBody, text } from './input.ts';

export const modelsAdmin = new Hono<Env>();

modelsAdmin.onError((e, c) => {
  if (e instanceof Refuse) return refused(c, e);
  log.error('request failed', { path: c.req.path, error: errorMessage(e) });
  return refuse(c, 500, 'error.failed');
});
modelsAdmin.use('*', async (c, next) => {
  if (!c.get('viewer')?.isAdmin) return refuse(c, 403, 'auth.adminsOnly');
  return next();
});

/** An address as it may be shown: without a name and password written into it. */
const shown = (urls: string): string => urls.replace(/\/\/[^@/,]*@/g, '//');

async function modelsNow() {
  const chosen = await chosenModels();
  const kinds = Object.fromEntries(
    MODEL_KINDS.map((kind) => {
      const server = setOnServer(kind);
      const c = server ? serverModel(kind) : chosen[kind];
      return [
        kind,
        c
          ? {
              from: server ? 'server' : 'console',
              base_url: shown(c.base_url),
              model: c.model,
              has_key: !!c.api_key,
              window: c.window?.tokens ?? null,
            }
          : null,
      ];
    }),
  );
  const [waiting] = await sql<{ n: number }[]>`
    select count(*)::int as n from tasks where status = 'queued' and lane = 'model'`;
  return { kinds, dimensions: config.embedding.dims, waiting: waiting?.n ?? 0 };
}

modelsAdmin.get('/', async (c) => c.json(await modelsNow()));

const originOf = (url: string): string | null => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

/** The key for an address: the one given with it, or the one in use at the same service. No key goes to another service. */
async function keyFor(baseUrl: string, given: unknown): Promise<string | undefined> {
  if (typeof given === 'string') return given.trim() || undefined;
  const at = originOf(baseUrl);
  const chosen = await chosenModels();
  for (const kind of MODEL_KINDS)
    for (const c of [chosen[kind], serverModel(kind)])
      if (c?.api_key && at && originOf(c.base_url) === at) return c.api_key;
  return undefined;
}

const trouble = (c: Ctx, e: CannotConnect) => ({
  error: worded(c.get('t'), `models.trouble.${e.why}` as Key, e.given),
  why: e.why,
  ...(e.said ? { said: e.said } : {}),
});

modelsAdmin.post('/find', async (c) => {
  const b = await readBody(c);
  const typed = text(b.base_url, 'field.address', 1, 500);
  try {
    const found = await findModels(typed, await keyFor(typed, b.api_key));
    return c.json(found);
  } catch (e) {
    if (e instanceof CannotConnect) return c.json(trouble(c, e), 422);
    throw e;
  }
});

/** What was asked for one kind of model: null takes it away, and a kind that is not named stays as it is. */
async function wanted(b: Record<string, unknown>, kind: ModelKind): Promise<Choice | null | undefined> {
  const w = b[kind];
  if (w === undefined || w === null) return w;
  if (typeof w !== 'object' || Array.isArray(w)) throw new Refuse(400, 'error.badRequest');
  const given = w as Record<string, unknown>;
  const base = text(given.base_url, 'field.address', 1, 500).replace(/\/+$/, '');
  if (!base.split(',').every((u) => /^https?:\/\/[^\s/]+/.test(u.trim())))
    throw new Refuse(400, 'models.trouble.address');
  return {
    base_url: base,
    model: text(given.model, 'field.model', 1, 200),
    api_key: await keyFor(base, given.api_key),
  };
}

modelsAdmin.put('/', async (c) => {
  const b = await readBody(c);
  const by = c.get('viewer').userId;
  const asked = MODEL_KINDS.filter((k) => b[k] !== undefined);
  if (!asked.length) throw new Refuse(400, 'admin.nothing');
  if (asked.some(setOnServer)) throw new Refuse(409, 'models.onServer');
  const results: Partial<Record<ModelKind, { ok: true } | ReturnType<typeof trouble>>> = {};
  const works: Array<[ModelKind, Choice | null]> = [];
  await Promise.all(
    asked.map(async (kind) => {
      const choice = await wanted(b, kind);
      if (choice === undefined) return;
      try {
        const window = choice ? await testModel(kind, choice) : undefined;
        works.push([kind, choice && { ...choice, window }]);
        results[kind] = { ok: true };
      } catch (e) {
        if (!(e instanceof CannotConnect)) throw e;
        results[kind] = trouble(c, e);
      }
    }),
  );
  if (works.length) {
    const before = { writer: writerSet(), embedding: embeddingsEnabled() ? config.embedding.model : null };
    await chooseModels(works, by);
    for (const [kind, choice] of works)
      log.info(choice ? 'model chosen' : 'model taken away', { kind, model: choice?.model, by: c.get('viewer').login });
    if (works.some(([kind]) => kind === 'chat')) await runnersForModel();
    if (!before.writer && writerSet()) await profileUnread();
    if (embeddingsEnabled() && config.embedding.model !== before.embedding) await queueReindex(by);
  }
  return c.json({ results, ...(await modelsNow()) });
});

/** Sources taken in while there was no model to say what they are: read for it now, before their pages are planned. */
async function profileUnread(): Promise<void> {
  const due = await sql<{ id: string; collection_id: string }[]>`
    select d.id, d.collection_id from documents d left join document_profiles p on p.version_id = d.current_version_id
    where d.current_version_id is not null and (p.version_id is null or p.prompt_version <> ${PROFILE_PROMPT})
    order by d.created_at limit 2000`;
  for (const d of due)
    await enqueue('profile', d.id, { documentId: d.id }, { priority: BAND.pulled, scope: d.collection_id });
}
