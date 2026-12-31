/**
 * Spaces (spaces/store.ts), under /api/spaces: a person's spaces, making and changing them, who is in them, and where
 * their files stand. What is inside one (its search, its pages, its files) is asked for at /s/<id>/api/…, as the wiki's
 * own is at /api/… (space-path.ts); `spaceMay` says which of the wiki's addresses mean anything in one.
 */
import { Hono } from 'hono';
import type { SpaceRole } from '../auth/acl.ts';
import { trashDays } from '../drive/trash.ts';
import { adminsRead, setSetting } from '../settings.ts';
import { IDLE_DAYS, LISTS, ORDERS, spaceDirectory } from '../spaces/directory.ts';
import { countFiles, filesOf, underWay } from '../spaces/files.ts';
import { freshFiles, sawSpace, seenSpaces, tellAsked, tellRemoved } from '../spaces/news.ts';
import { endSpace } from '../spaces/remove.ts';
import {
  changeSpace,
  dropMember,
  findPeople,
  forgetSpaces,
  makeSpace,
  mayMakeSpaces,
  membersOf,
  ROLES,
  removeSpace,
  restoreSpace,
  SPACE_RULES_KEY,
  SpaceRefusal,
  setMember,
  spaceFor,
  spaceRules,
  spacesOf,
  useSpace,
} from '../spaces/store.ts';
import { errorMessage, log } from '../util/log.ts';
import { type Ctx, type Env, Refuse, refuse, refused } from './context.ts';
import { readBody, text } from './input.ts';

const READS = [
  /^\/api\/(?:me|search|suggest|answer|home|events|formats|disagreements|collections|documents|wiki|popular|export)$/,
  /^\/api\/pipeline(?:\/reading)?$/,
  /^\/api\/wiki\/(?:front|sources)$/,
  /^\/api\/(?:articles|documents|versions|media|segments|drive|pdfjs)\//,
  /^\/api\/drive$/,
  /^\/api\/agent\/(?:search|open)$/,
  /^\/api\/cases(?:\.csv)?$/,
  /^\/api\/(?:units|people(?:\.csv|\/[^/]+)?|calendar(?:\.ics|\/next)?)$/,
];
const WRITES: ReadonlyArray<readonly [method: string, path: RegExp]> = [
  ['POST', /^\/api\/collections\/[^/]+\/(?:upload|preflight)$/],
  ['POST', /^\/api\/versions\/[^/]+\/reparse$/],
  ['DELETE', /^\/api\/(?:documents|versions)\/[^/]+$/],
  ['POST', /^\/api\/articles\/[^/]+\/(?:edit|revert|rebuild)$/],
  ['PUT', /^\/api\/articles\/[^/]+\/sections\/[^/]+\/lock$/],
  ['DELETE', /^\/api\/articles\/[^/]+\/sections\/[^/]+\/lock$/],
  ['POST', /^\/api\/drive\/batches\/[^/]+\/undo$/],
  ['POST', /^\/api\/drive\/(?!batches\/|trash\/)[^/]+\/(?:folders|move|trash)$/],
  ['PATCH', /^\/api\/drive\/[^/]+\/folders\/[^/]+$/],
  ['POST', /^\/api\/drive\/trash\/[^/]+\/restore$/],
  ['DELETE', /^\/api\/drive\/trash\/[^/]+$/],
];

/**
 * What a space answers of what the wiki does: reading, and what its members do with its files and pages. The rest (the
 * console, the blog, the community, the agents, people's accounts, the readers of a file) is the wiki's own and is not
 * there; an address not known here is refused, whoever asks.
 */
export function spaceMay(method: string, path: string): boolean {
  if (path === '/mcp') return true;
  if (method === 'GET' || method === 'HEAD') return READS.some((r) => r.test(path));
  return WRITES.some(([m, r]) => m === method && r.test(path));
}

export const spaces = new Hono<Env>();

const REFUSED = {
  name: [400, 'space.name'],
  many: [409, 'space.many'],
  missing: [404, 'space.missing'],
  nobody: [404, 'space.nobody'],
  owner: [403, 'space.owner'],
  last_owner: [409, 'space.lastOwner'],
  group_owner: [400, 'space.groupOwner'],
  not_allowed: [403, 'space.notAllowed'],
} as const;

spaces.onError((e, c) => {
  if (e instanceof Refuse) return refused(c, e);
  if (e instanceof SpaceRefusal) return refuse(c, REFUSED[e.why][0], REFUSED[e.why][1], e.vars);
  log.error('request failed', { path: c.req.path, error: errorMessage(e) });
  return refuse(c, 500, 'error.failed');
});
spaces.use('*', async (c, next) => (c.get('viewer').guest ? refuse(c, 401, 'auth.signIn') : next()));

const role = (v: unknown): SpaceRole => {
  const found = ROLES.find((r) => r === v);
  if (!found) throw new Refuse(400, 'error.badRequest');
  return found;
};

/** A space with what its first look needs: its files counted by where they stand, and how many people are in it. */
async function brief(c: Ctx, id: string) {
  const space = await spaceFor(c.get('viewer'), id);
  if (!space) throw new SpaceRefusal('missing');
  return { ...space, count: countFiles(await filesOf(id)), members: (await membersOf(id)).length };
}

spaces.get('/', async (c) => {
  const viewer = c.get('viewer');
  const mine = await spacesOf(viewer);
  const rules = await spaceRules();
  const seen = await seenSpaces(viewer.userId!);
  return c.json({
    spaces: await Promise.all(
      mine
        .filter((s) => !s.removed_at)
        .map(async (s) => {
          const files = await filesOf(s.id);
          return {
            ...s,
            count: countFiles(files),
            fresh: freshFiles(files, viewer.userId!, seen.get(s.id)),
            members: (await membersOf(s.id)).length,
          };
        }),
    ),
    removed: mine.filter((s) => s.removed_at),
    may_make: await mayMakeSpaces(viewer),
    files_most: rules.files,
    trash_days: await trashDays(),
    // Said to whoever puts files in one: who reads a space besides its members.
    admins_read: (await adminsRead()) === 'all',
  });
});

spaces.post('/', async (c) => {
  const b = await readBody(c);
  const made = await makeSpace(c.get('viewer'), {
    name: text(b.name, 'field.name', 1, 80),
    ...(typeof b.description === 'string' ? { description: b.description } : {}),
  });
  return c.json({ space: await brief(c, made.id) }, 201);
});

// Whom to ask in. Before `/:id`, which it would otherwise be read as.
spaces.get('/people', async (c) => c.json({ people: await findPeople(c.get('viewer'), c.req.query('q') ?? '') }));

spaces.get('/:id', async (c) => {
  const viewer = c.get('viewer');
  const id = c.req.param('id');
  const space = await spaceFor(viewer, id);
  if (!space) throw new SpaceRefusal('missing');
  if (!space.as_admin) await useSpace(id);
  const files = await filesOf(id);
  if (!files.some(underWay)) await sawSpace(viewer.userId!, id);
  return c.json({
    space: { ...space, count: countFiles(files) },
    files,
    members: await membersOf(id),
    files_most: (await spaceRules()).files,
    admins_read: (await adminsRead()) === 'all',
  });
});

spaces.patch('/:id', async (c) => {
  const b = await readBody(c);
  const space = await changeSpace(c.get('viewer'), c.req.param('id'), {
    ...(b.name === undefined ? {} : { name: text(b.name, 'field.name', 1, 80) }),
    ...(typeof b.description === 'string' ? { description: b.description } : {}),
  });
  return c.json({ space });
});

spaces.delete('/:id', async (c) => {
  await removeSpace(c.get('viewer'), c.req.param('id'));
  return c.json({ ok: true, days: await trashDays() });
});

spaces.post('/:id/restore', async (c) => c.json({ space: await restoreSpace(c.get('viewer'), c.req.param('id')) }));

/** One that was taken away, gone for good now and not when the trash's days are over. */
spaces.post('/:id/end', async (c) => {
  const space = await spaceFor(c.get('viewer'), c.req.param('id'), { gone: true });
  if (!space?.removed_at || space.role !== 'owner') throw new SpaceRefusal('missing');
  // Every page written from its files goes with them, one file after another: longer than somebody waits for an answer.
  void endSpace(space.id).catch((e) =>
    log.error('a space could not be removed for good', { space: space.id, error: errorMessage(e) }),
  );
  return c.json({ ok: true });
});

spaces.put('/:id/members', async (c) => {
  const viewer = c.get('viewer');
  const id = c.req.param('id');
  const b = await readBody(c);
  const principal = text(b.principal, 'field.name', 6, 80);
  const were = new Set((await membersOf(id)).map((m) => m.principal));
  const members = await setMember(viewer, id, principal, role(b.role));
  const space = were.has(principal) ? undefined : await spaceFor(viewer, id);
  if (space) await tellAsked(viewer, space, principal);
  return c.json({ members });
});

spaces.delete('/:id/members/:principal', async (c) => {
  await dropMember(c.get('viewer'), c.req.param('id'), c.req.param('principal'));
  return c.json({ ok: true });
});

// ───────────────────────── the administrator's side ─────────────────────────

/** What an administrator sees of spaces: that they are there, whose, and how much they hold; never what is in them. */
export const spacesAdmin = new Hono<Env>();
spacesAdmin.onError((e, c) => {
  if (e instanceof Refuse) return refused(c, e);
  if (e instanceof SpaceRefusal) return refuse(c, REFUSED[e.why][0], REFUSED[e.why][1], e.vars);
  log.error('request failed', { path: c.req.path, error: errorMessage(e) });
  return refuse(c, 500, 'error.failed');
});
spacesAdmin.use('*', async (c, next) =>
  c.get('viewer').isAdmin && !c.get('viewer').space ? next() : refuse(c, 403, 'auth.adminsOnly'),
);

/** How many spaces a page of the list holds. */
const PAGE = 60;

spacesAdmin.get('/', async (c) => {
  const page = Math.min(10_000, Math.max(1, Math.trunc(Number(c.req.query('page'))) || 1));
  const listed = await spaceDirectory({
    list: LISTS.find((l) => l === c.req.query('list')) ?? 'all',
    order: ORDERS.find((o) => o === c.req.query('sort')) ?? 'used',
    q: (c.req.query('q') ?? '').slice(0, 200),
    limit: PAGE,
    offset: (page - 1) * PAGE,
  });
  return c.json({
    ...listed,
    page,
    size: PAGE,
    idle_days: IDLE_DAYS,
    trash_days: await trashDays(),
    // Whether this administrator may go into them, or only see that they are there.
    may_enter: !!c.get('viewer').readsAll,
    rules: await spaceRules(),
  });
});

/** Into the trash, and out of it again. Whoever owns the space is told, and may put it back themselves. */
spacesAdmin.delete('/:id', async (c) => {
  const id = c.req.param('id');
  await removeSpace(c.get('viewer'), id, { asAdmin: true });
  await tellRemoved(c.get('viewer'), id);
  return c.json({ ok: true, days: await trashDays() });
});
spacesAdmin.post('/:id/restore', async (c) => {
  await restoreSpace(c.get('viewer'), c.req.param('id'), { asAdmin: true });
  return c.json({ ok: true });
});

spacesAdmin.put('/rules', async (c) => {
  const b = await readBody(c);
  const now = await spaceRules();
  const whole = (v: unknown, was: number, most: number) => {
    if (v === undefined) return was;
    if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > most) throw new Refuse(400, 'error.badRequest');
    return v as number;
  };
  if (b.by !== undefined && b.by !== 'admins' && b.by !== 'members') throw new Refuse(400, 'error.badRequest');
  await setSetting(
    SPACE_RULES_KEY,
    {
      by: b.by ?? now.by,
      per_person: whole(b.per_person, now.per_person, 1000),
      files: whole(b.files, now.files, 100_000),
    },
    c.get('viewer').userId,
  );
  forgetSpaces();
  return c.json({ rules: await spaceRules() });
});

/** Give a space whose owner has left to somebody: they own it from then on. */
spacesAdmin.put('/:id/owner', async (c) => {
  const b = await readBody(c);
  const members = await setMember(
    c.get('viewer'),
    c.req.param('id'),
    `user:${text(b.user, 'field.name', 1, 64)}`,
    'owner',
    { asAdmin: true },
  );
  return c.json({ members });
});
