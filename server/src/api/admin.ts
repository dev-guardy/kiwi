import { Hono } from 'hono';
import { renameAgent, runnerName, SEAT_STALE_SECONDS, setAgentCount } from '../agents/roster.ts';
import { officeChanged } from '../agents/view.ts';
import { canSee, ensureAudience, type Viewer } from '../auth/acl.ts';
import { ACCESS_SUBJECTS, type AccessSubject, accessChanges, readsWith, recordAccessChange } from '../auth/audit.ts';
import { changeCollectionAccess } from '../auth/reaccess.ts';
import { readableCollectionIds, readableTasks, readableVersions, taskRef } from '../auth/readable.ts';
import { hashPassword } from '../auth/session.ts';
import { COVER_KEY, COVER_MAX, coverageTarget, coverPerRound } from '../compile/coverage.ts';
import { patrolMinutes, REFRESH_KEY, REFRESH_MAX, refreshPerRound } from '../compile/patrol.ts';
import { config } from '../config.ts';
import { sql, type Tx } from '../db.ts';
import { GROUP_COLORS, groupColor } from '../drive/security.ts';
import { defaultLocale, type Key, type Translate, translator } from '../i18n/index.ts';
import { retryExtraction, versionsToRetry } from '../ingest/retry.ts';
import type { ExtractionStatus } from '../parse/types.ts';
import { editBy, setSetting, UPLOAD_BY, type UploadBy, uploadBy } from '../settings.ts';
import { enqueue } from '../tasks/queue.ts';
import { taskCounts } from '../tasks/retention.ts';
import { BAND, backlog, getBudget, RESERVE_MAX_PERCENT, setBudget } from '../tasks/schedule.ts';
import { type DocumentUsage, USAGE_WINDOWS, usageCounted } from '../usage.ts';
import { randomId, sha256 } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { pageOf, SORT_DIRECTIONS } from '../util/paging.ts';
import { normName } from '../util/text.ts';
import { type Ctx, type Env, Refuse, refuse, refused } from './context.ts';
import { listDisagreements, reviewDisagreement } from './disagreements.ts';
import { readRightsChanged } from './read-rights.ts';
import { containing, documentVisible, typedFilter } from './views.ts';

/**
 * The administrator console: users, groups, collections and their readers, the task queue.
 *
 * Mounted at /api/admin, behind the app's authentication. An administrator manages
 * who may read what, but reads nothing by virtue of the role: nothing here returns
 * the contents of a collection, only its name, its readers and how much is in it.
 */

export const admin = new Hono<Env>();

admin.onError((e, c) => {
  if (e instanceof Refuse) return refused(c, e);
  log.error('request failed', { path: c.req.path, error: errorMessage(e) });
  return refuse(c, 500, 'error.failed');
});

admin.use('*', async (c, next) => {
  if (!c.get('viewer')?.isAdmin) return refuse(c, 403, 'auth.adminsOnly');
  return next();
});

// ───────────────────────── input ─────────────────────────

async function readBody(c: Ctx): Promise<Record<string, unknown>> {
  const b: unknown = await c.req.json().catch(() => null);
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Refuse(400, 'error.badRequest');
  return b as Record<string, unknown>;
}

function text(value: unknown, label: Key, min: number, max: number): string {
  if (typeof value !== 'string') throw new Refuse(400, 'validate.text', { label });
  const v = value.trim();
  // Control characters have no place in a name and make lists unreadable.
  if (/[\u0000-\u001f\u007f]/.test(v)) throw new Refuse(400, 'validate.control', { label });
  if (v.length < min) throw new Refuse(400, min <= 1 ? 'validate.required' : 'validate.min', { label, min });
  if (v.length > max) throw new Refuse(400, 'validate.max', { label, max });
  return v;
}

function level(value: unknown, label: Key): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 9)
    throw new Refuse(400, 'validate.level', { label });
  return value;
}

function bool(value: unknown, label: Key): boolean {
  if (typeof value !== 'boolean') throw new Refuse(400, 'validate.bool', { label });
  return value;
}

function password(value: unknown): string {
  if (typeof value !== 'string' || value.length < 8) throw new Refuse(400, 'validate.password.min');
  if (value.length > 200) throw new Refuse(400, 'validate.password.max');
  return value;
}

const ID = /^[\w-]{1,64}$/;

function idList(value: unknown, label: Key, max = 500): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || !ID.test(v)))
    throw new Refuse(400, 'validate.list', { label });
  if (value.length > max) throw new Refuse(400, 'validate.listMax', { label, max });
  return [...new Set(value as string[])];
}

/** Ids from `ids` that are not in `table`. */
async function missing(tx: Tx | typeof sql, table: 'groups' | 'users', ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await tx<{ id: string }[]>`select id from ${tx(table)} where id = any(${ids})`;
  const found = new Set(rows.map((r) => r.id));
  return ids.filter((i) => !found.has(i));
}

// ───────────────────────── overview ─────────────────────────

admin.get('/overview', async (c) => {
  // "Today" is the server's calendar day.
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const [counts] = await sql<
    { users: number; users_disabled: number; admins: number; groups: number; collections: number; documents: number }[]
  >`
    select (select count(*)::int from users) as users,
           (select count(*)::int from users where disabled) as users_disabled,
           (select count(*)::int from users where is_admin and not disabled) as admins,
           (select count(*)::int from groups) as groups,
           (select count(*)::int from collections) as collections,
           (select count(*)::int from documents) as documents`;
  const articles = await sql<
    { status: string; n: number }[]
  >`select status, count(*)::int as n from articles group by status order by status`;
  // Tasks finished long ago are deleted; their count is kept (tasks/retention.ts).
  const queue = await taskCounts();
  const [failed] = await sql<{ n: number }[]>`
    select count(*)::int as n from tasks where status = 'failed' and coalesce(finished_at, created_at) > now() - interval '24 hours'`;
  // A call whose provider reported no cost is counted apart (`unpriced`), never as costing 0 (llm/client.ts, record).
  const [spend] = await sql<
    {
      today_calls: number;
      today_failed: number;
      today_cost: number;
      today_unpriced: number;
      week_calls: number;
      week_failed: number;
      week_cost: number;
      week_unpriced: number;
    }[]
  >`
    select count(*) filter (where created_at >= ${today})::int as today_calls,
           count(*) filter (where created_at >= ${today} and cost_usd is null)::int as today_unpriced,
           count(*) filter (where cost_usd is null)::int as week_unpriced,
           count(*) filter (where created_at >= ${today} and not ok)::int as today_failed,
           coalesce(sum(cost_usd) filter (where created_at >= ${today}), 0)::float8 as today_cost,
           count(*)::int as week_calls,
           count(*) filter (where not ok)::int as week_failed,
           coalesce(sum(cost_usd), 0)::float8 as week_cost
    from llm_calls where created_at > now() - interval '7 days'`;
  return c.json({
    counts: { ...counts!, articles: Object.fromEntries(articles.map((a) => [a.status, a.n])) },
    queue,
    failed_24h: failed?.n ?? 0,
    // The watched folder's path says where things live on the server; whether one is set is enough here.
    settings: { guest_access: config.guestAccess, watch_dir: !!config.watchDir, patrol_minutes: await patrolMinutes() },
    spend: {
      today: {
        calls: spend?.today_calls ?? 0,
        failed: spend?.today_failed ?? 0,
        cost_usd: spend?.today_cost ?? 0,
        unpriced: spend?.today_unpriced ?? 0,
      },
      week: {
        calls: spend?.week_calls ?? 0,
        failed: spend?.week_failed ?? 0,
        cost_usd: spend?.week_cost ?? 0,
        unpriced: spend?.week_unpriced ?? 0,
      },
    },
  });
});

// ───────────────────────── users ─────────────────────────

/** People, groups or members on one page of a list, and the most one request may ask for. */
const ROWS_PER_PAGE = 50;
const ROWS_PER_PAGE_MAX = 100;

interface UserRow {
  id: string;
  login: string;
  name: string;
  clearance: number;
  is_admin: boolean;
  disabled: boolean;
  created_at: Date;
  /** When the newest session that still exists was opened: signing out, or a reset, removes sessions. */
  last_sign_in: Date | null;
  groups: Array<{ id: string; name: string }>;
}

/** One person as the console shows them (alias `u`). Never selects the password hash. */
const userColumns = sql`
  u.id, u.login, u.name, u.clearance, u.is_admin, u.disabled, u.created_at,
  (select max(s.created_at) from sessions s where s.user_id = u.id) as last_sign_in,
  coalesce((select json_agg(json_build_object('id', g.id, 'name', g.name) order by g.name)
            from group_members m join groups g on g.id = m.group_id where m.user_id = u.id), '[]'::json) as groups`;

const userById = async (id: string): Promise<UserRow | undefined> =>
  (await sql<UserRow[]>`select ${userColumns} from users u where u.id = ${id}`)[0];

/** How the list of people may be ordered: by name, or by who signed in most recently. */
type UserSort = 'name' | 'last_login';
const USER_SORTS: readonly UserSort[] = ['name', 'last_login'];

// One page of the people: ?q= part of a name or login, ?sort=name|last_login, ?dir=asc|desc, ?page= from 1, ?size=.
// An organisation has thousands of accounts; the console finds one by typing, it does not load them all.
admin.get('/users', async (c) => {
  const { page, size, offset } = pageOf(c.req.query('page'), c.req.query('size'), ROWS_PER_PAGE, ROWS_PER_PAGE_MAX);
  const typed = typedFilter(c.req.query('q'));
  const sort = USER_SORTS.find((x) => x === c.req.query('sort')) ?? 'name';
  const dir = SORT_DIRECTIONS.find((x) => x === c.req.query('dir')) ?? (sort === 'name' ? 'asc' : 'desc');
  const way = dir === 'asc' ? sql`asc` : sql`desc`;
  const matching = typed ? sql`(u.name ilike ${containing(typed)} or u.login ilike ${containing(typed)})` : sql`true`;
  // Someone who never signed in goes last whichever way the dates run.
  const order =
    sort === 'last_login'
      ? sql`(select max(s.created_at) from sessions s where s.user_id = u.id) ${way} nulls last, lower(u.name), u.login`
      : sql`lower(u.name) ${way}, u.login ${way}`;
  const [users, [count]] = await Promise.all([
    // The page is cut first; each person's groups are gathered for the rows of the page only.
    sql<UserRow[]>`
      with listed as (
        select u.id, row_number() over (order by ${order}) as nth from users u where ${matching} order by nth limit ${size} offset ${offset}
      )
      select ${userColumns} from listed l join users u on u.id = l.id order by l.nth`,
    sql<{ n: number }[]>`select count(*)::int as n from users u where ${matching}`,
  ]);
  return c.json({ users, total: count?.n ?? 0, page, size, sort, dir });
});

async function setGroups(tx: Tx, userId: string, groups: string[]): Promise<void> {
  const gone = await missing(tx, 'groups', groups);
  if (gone.length > 0) throw new Refuse(400, 'admin.group.gone');
  await tx`delete from group_members where user_id = ${userId} and not (group_id = any(${groups}))`;
  if (groups.length > 0)
    await tx`insert into group_members (group_id, user_id) select g, ${userId} from unnest(${groups}::text[]) as g on conflict do nothing`;
}

/** What of a person decides what they may read, as the record of a change keeps it (auth/audit.ts). */
async function rightsOf(
  tx: Tx,
  userId: string,
): Promise<{ login: string; record: Record<string, unknown> } | undefined> {
  const [u] = await tx<
    {
      login: string;
      name: string;
      clearance: number;
      is_admin: boolean;
      disabled: boolean;
      groups: Array<{ id: string; name: string }>;
    }[]
  >`
    select u.login, u.name, u.clearance, u.is_admin, u.disabled,
           coalesce((select json_agg(json_build_object('id', g.id, 'name', g.name) order by g.id) from group_members m join groups g on g.id = m.group_id where m.user_id = u.id), '[]'::json) as groups
    from users u where u.id = ${userId}`;
  return u
    ? {
        login: u.login,
        record: { name: u.name, clearance: u.clearance, is_admin: u.is_admin, disabled: u.disabled, groups: u.groups },
      }
    : undefined;
}

/** Only the fields that differ, on each side. */
function changed(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const keys = Object.keys(after).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  return {
    before: Object.fromEntries(keys.map((k) => [k, before[k]])),
    after: Object.fromEntries(keys.map((k) => [k, after[k]])),
  };
}

admin.post('/users', async (c) => {
  const b = await readBody(c);
  const login = text(b.login, 'field.login', 2, 64);
  if (/\s/.test(login)) throw new Refuse(400, 'admin.login.space');
  const name = b.name === undefined || b.name === '' ? login : text(b.name, 'field.name', 1, 80);
  const pw = password(b.password);
  const clearance = b.clearance === undefined ? 0 : level(b.clearance, 'field.clearance');
  const isAdmin = b.is_admin === undefined ? false : bool(b.is_admin, 'field.isAdmin');
  const groups = b.groups === undefined ? [] : idList(b.groups, 'field.groups');
  const hash = await hashPassword(pw);
  const id = randomId('usr');
  await sql.begin(async (tx) => {
    // Logins that differ only by case would be two people nobody can tell apart.
    const [taken] = await tx`select 1 from users where lower(login) = lower(${login})`;
    if (taken) throw new Refuse(409, 'admin.login.taken');
    const rows = await tx`
      insert into users (id, login, name, password_hash, clearance, is_admin) values (${id}, ${login}, ${name}, ${hash}, ${clearance}, ${isAdmin})
      on conflict (login) do nothing returning id`;
    if (rows.length === 0) throw new Refuse(409, 'admin.login.taken');
    await setGroups(tx, id, groups);
    await recordAccessChange(tx, c.get('viewer'), {
      action: 'user.created',
      subject: { type: 'user', id, name: login },
      own: false,
      after: (await rightsOf(tx, id))!.record,
    });
  });
  readRightsChanged();
  return c.json({ id, user: await userById(id) }, 201);
});

admin.patch('/users/:id', async (c) => {
  const viewer = c.get('viewer');
  const id = c.req.param('id');
  const b = await readBody(c);
  const name = b.name === undefined ? null : text(b.name, 'field.name', 1, 80);
  const clearance = b.clearance === undefined ? null : level(b.clearance, 'field.clearance');
  const isAdmin = b.is_admin === undefined ? null : bool(b.is_admin, 'field.isAdmin');
  const disabled = b.disabled === undefined ? null : bool(b.disabled, 'field.disabled');
  const groups = b.groups === undefined ? null : idList(b.groups, 'field.groups');
  if (name === null && clearance === null && isAdmin === null && disabled === null && groups === null)
    throw new Refuse(400, 'admin.nothing');
  await sql.begin(async (tx) => {
    // One change to the set of administrators at a time, so two requests cannot each remove "the other" last one.
    await tx`select pg_advisory_xact_lock(hashtextextended('kiwi:administrators', 0))`;
    const [u] = await tx<
      { is_admin: boolean; disabled: boolean }[]
    >`select is_admin, disabled from users where id = ${id} for update`;
    if (!u) throw new Refuse(404, 'admin.user.missing');
    if (id === viewer.userId && isAdmin === false) throw new Refuse(400, 'admin.self.admin');
    if (id === viewer.userId && disabled === true) throw new Refuse(400, 'admin.self.disable');
    const stopsAdministering = u.is_admin && !u.disabled && (isAdmin === false || disabled === true);
    if (stopsAdministering) {
      const [others] = await tx<
        { n: number }[]
      >`select count(*)::int as n from users where is_admin and not disabled and id <> ${id}`;
      if ((others?.n ?? 0) === 0) throw new Refuse(409, 'admin.lastAdmin');
    }
    const before = (await rightsOf(tx, id))!;
    await tx`
      update users set name = coalesce(${name}::text, name), clearance = coalesce(${clearance}::int, clearance),
                       is_admin = coalesce(${isAdmin}::boolean, is_admin), disabled = coalesce(${disabled}::boolean, disabled)
      where id = ${id}`;
    if (groups) await setGroups(tx, id, groups);
    // A disabled account's open sessions end with it.
    if (disabled === true) await tx`delete from sessions where user_id = ${id}`;
    const diff = changed(before.record, (await rightsOf(tx, id))!.record);
    // An administrator may change their own account, rights included; the record says it was their own.
    if (Object.keys(diff.after).length)
      await recordAccessChange(tx, viewer, {
        action: 'user.changed',
        subject: { type: 'user', id, name: before.login },
        own: id === viewer.userId,
        ...diff,
      });
  });
  readRightsChanged();
  return c.json({ user: await userById(id) });
});

admin.post('/users/:id/password', async (c) => {
  const viewer = c.get('viewer');
  const id = c.req.param('id');
  const b = await readBody(c);
  const hash = await hashPassword(password(b.password));
  const ended = await sql.begin(async (tx) => {
    const [u] = await tx<
      { login: string }[]
    >`update users set password_hash = ${hash} where id = ${id} returning login`;
    if (!u) throw new Refuse(404, 'admin.user.missing');
    // Everyone signed in with the old password is signed out — except the session making this
    // request, when an administrator changes their own password.
    const token = c.get('token');
    const gone =
      await tx`delete from sessions where user_id = ${id} and id <> ${token ? sha256(token) : ''} returning id`;
    // Who set whose password, and when: someone who sets another's password can sign in as them.
    await recordAccessChange(tx, viewer, {
      action: 'user.password_reset',
      subject: { type: 'user', id, name: u.login },
      own: id === viewer.userId,
      after: { sessions_ended: gone.length },
    });
    return gone.length;
  });
  readRightsChanged();
  return c.json({ ok: true, sessions_ended: ended });
});

// ───────────────────────── groups ─────────────────────────

interface GroupRow {
  id: string;
  key: string;
  name: string;
  /** 'local': made here. 'oidc': follows the sign-in provider, which sets its members at each sign-in. */
  origin: string;
  /** What the drive tells the group's mark on a source by (drive/security.ts, GROUP_COLORS). */
  color: string;
  /** How many people are in it. Who they are is asked for a page at a time (`/groups/:id/members`): a group can be a whole division. */
  member_count: number;
  /** Collections whose readers include this group. */
  collections: Array<{ id: string; name: string }>;
}

/** One group as the console shows it (alias `g`). */
const groupColumns = sql`
  g.id, g.key, g.name, g.origin, g.color,
  (select count(*)::int from group_members m where m.group_id = g.id) as member_count,
  coalesce((select json_agg(json_build_object('id', c.id, 'name', c.name) order by c.name)
            from collections c join audiences a on a.id = c.audience_id where ('group:' || g.id) = any(a.principals)), '[]'::json) as collections`;

const groupById = async (id: string): Promise<GroupRow | undefined> =>
  (await sql<GroupRow[]>`select ${groupColumns} from groups g where g.id = ${id}`)[0];

// One page of the groups, by name: ?q= part of a name or key, ?page= from 1, ?size=.
admin.get('/groups', async (c) => {
  const { page, size, offset } = pageOf(c.req.query('page'), c.req.query('size'), ROWS_PER_PAGE, ROWS_PER_PAGE_MAX);
  const typed = typedFilter(c.req.query('q'));
  const matching = typed ? sql`(g.name ilike ${containing(typed)} or g.key ilike ${containing(typed)})` : sql`true`;
  const [groups, [count]] = await Promise.all([
    sql<GroupRow[]>`
      with listed as (
        select g.id, row_number() over (order by g.name, g.id) as nth from groups g where ${matching} order by nth limit ${size} offset ${offset}
      )
      select ${groupColumns} from listed l join groups g on g.id = l.id order by l.nth`,
    sql<{ n: number }[]>`select count(*)::int as n from groups g where ${matching}`,
  ]);
  return c.json({ groups, total: count?.n ?? 0, page, size, colors: GROUP_COLORS });
});

// One page of the people in a group, by name: ?q= part of a name or login, ?page= from 1, ?size=.
admin.get('/groups/:id/members', async (c) => {
  const id = c.req.param('id');
  const { page, size, offset } = pageOf(c.req.query('page'), c.req.query('size'), ROWS_PER_PAGE, ROWS_PER_PAGE_MAX);
  const typed = typedFilter(c.req.query('q'));
  const [g] = await sql`select id from groups where id = ${id}`;
  if (!g) throw new Refuse(404, 'admin.group.missing');
  const among = sql`m.group_id = ${id} ${typed ? sql`and (u.name ilike ${containing(typed)} or u.login ilike ${containing(typed)})` : sql``}`;
  const [members, [count]] = await Promise.all([
    sql<{ id: string; login: string; name: string; disabled: boolean }[]>`
      select u.id, u.login, u.name, u.disabled from group_members m join users u on u.id = m.user_id
      where ${among} order by lower(u.name), u.login limit ${size} offset ${offset}`,
    sql<
      { n: number }[]
    >`select count(*)::int as n from group_members m join users u on u.id = m.user_id where ${among}`,
  ]);
  return c.json({ members, total: count?.n ?? 0, page, size });
});

async function nameTaken(tx: Tx | typeof sql, name: string, exceptId = ''): Promise<boolean> {
  const [row] = await tx`select 1 from groups where lower(name) = lower(${name}) and id <> ${exceptId}`;
  return !!row;
}

admin.post('/groups', async (c) => {
  const b = await readBody(c);
  const name = text(b.name, 'field.groupName', 1, 60);
  const color = groupColor(b.color);
  const givenKey = b.key === undefined || b.key === '' ? null : text(b.key, 'field.key', 1, 64);
  const id = randomId('grp');
  await sql.begin(async (tx) => {
    if (await nameTaken(tx, name)) throw new Refuse(409, 'admin.group.nameTaken');
    // The key is a stable handle for scripts. It defaults to the name; a renamed group may still hold that key.
    const [keyTaken] = await tx`select 1 from groups where key = ${givenKey ?? name}`;
    if (keyTaken && givenKey) throw new Refuse(409, 'admin.group.keyTaken');
    const rows = await tx<
      { key: string }[]
    >`insert into groups (id, key, name, color) values (${id}, ${keyTaken ? id : (givenKey ?? name)}, ${name}, ${color}) on conflict (key) do nothing returning key`;
    if (rows.length === 0) throw new Refuse(409, 'admin.group.keyTaken');
    await recordAccessChange(tx, c.get('viewer'), {
      action: 'group.created',
      subject: { type: 'group', id, name },
      own: false,
      after: { name, key: rows[0]!.key },
    });
  });
  return c.json({ id, group: await groupById(id) }, 201);
});

// A group renamed (`name`), or given another colour (`color`): either or both.
admin.patch('/groups/:id', async (c) => {
  const id = c.req.param('id');
  const b = await readBody(c);
  const viewer = c.get('viewer');
  if (b.name === undefined && b.color === undefined) throw new Refuse(400, 'error.badRequest');
  await sql.begin(async (tx) => {
    const [before] = await tx<{ name: string }[]>`select name from groups where id = ${id} for update`;
    if (!before) throw new Refuse(404, 'admin.group.missing');
    if (b.color !== undefined) await tx`update groups set color = ${groupColor(b.color)} where id = ${id}`;
    if (b.name === undefined) return;
    const name = text(b.name, 'field.groupName', 1, 60);
    if (await nameTaken(tx, name, id)) throw new Refuse(409, 'admin.group.nameTaken');
    await tx`update groups set name = ${name} where id = ${id}`;
    if (before.name !== name)
      await recordAccessChange(tx, viewer, {
        action: 'group.renamed',
        subject: { type: 'group', id, name },
        own: false,
        before: { name: before.name },
        after: { name },
      });
  });
  return c.json({ group: await groupById(id) });
});

admin.delete('/groups/:id', async (c) => {
  const viewer = c.get('viewer');
  const id = c.req.param('id');
  await sql.begin(async (tx) => {
    const [g] = await tx<{ name: string; key: string; members: number; mine: boolean }[]>`
      select name, key, (select count(*)::int from group_members m where m.group_id = groups.id) as members,
             exists (select 1 from group_members m where m.group_id = groups.id and m.user_id = ${viewer.userId}) as mine
      from groups where id = ${id} for update`;
    if (!g) throw new Refuse(404, 'admin.group.missing');
    // An access rule that names the group and is still attached to a collection or a document
    // would silently lose readers. A rule nothing uses any more is not a reason to keep the group.
    const used = await tx<{ name: string }[]>`
      select distinct c.name from audiences a
      join collections c on c.audience_id = a.id or exists (select 1 from documents d where d.collection_id = c.id and d.audience_id = a.id)
      where ${`group:${id}`} = any(a.principals) order by c.name`;
    // A folder of the drive that marks what is dropped in it with the group would mark it with nothing.
    used.push(
      ...(await tx<{ name: string }[]>`
        select distinct f.name from folders f where ${id} = any(f.security) order by f.name`),
    );
    if (used.length > 0) {
      const names = used
        .slice(0, 5)
        .map((u) => `‘${u.name}’`)
        .join(', ');
      throw used.length > 5
        ? new Refuse(409, 'admin.group.inUseMore', { names, count: used.length - 5 })
        : new Refuse(409, 'admin.group.inUse', { names });
    }
    await tx`delete from groups where id = ${id}`; // memberships go with it
    await recordAccessChange(tx, viewer, {
      action: 'group.deleted',
      subject: { type: 'group', id, name: g.name },
      own: g.mine,
      before: { name: g.name, key: g.key, members: g.members },
    });
  });
  readRightsChanged();
  return c.json({ ok: true });
});

admin.post('/groups/:id/members', async (c) => {
  const id = c.req.param('id');
  const b = await readBody(c);
  const users = idList(b.user_ids, 'field.users');
  if (users.length === 0) throw new Refuse(400, 'admin.members.none');
  const viewer = c.get('viewer');
  await sql.begin(async (tx) => {
    const [g] = await tx<{ name: string }[]>`select name from groups where id = ${id} for update`;
    if (!g) throw new Refuse(404, 'admin.group.missing');
    if ((await missing(tx, 'users', users)).length > 0) throw new Refuse(400, 'admin.user.gone');
    const added = await tx<{ user_id: string }[]>`
      insert into group_members (group_id, user_id) select ${id}, u from unnest(${users}::text[]) as u on conflict do nothing returning user_id`;
    if (added.length === 0) return;
    const who = await tx<
      { id: string; login: string }[]
    >`select id, login from users where id = any(${added.map((a) => a.user_id)}) order by login`;
    await recordAccessChange(tx, viewer, {
      action: 'group.members_added',
      subject: { type: 'group', id, name: g.name },
      own: added.some((a) => a.user_id === viewer.userId),
      after: { added: who },
    });
  });
  readRightsChanged();
  return c.json({ group: await groupById(id) });
});

admin.delete('/groups/:id/members/:userId', async (c) => {
  const viewer = c.get('viewer');
  const id = c.req.param('id');
  const userId = c.req.param('userId');
  await sql.begin(async (tx) => {
    const [g] = await tx<{ name: string }[]>`select name from groups where id = ${id} for update`;
    if (!g) throw new Refuse(404, 'admin.group.missing');
    const [gone] = await tx<{ login: string }[]>`
      delete from group_members m using users u where m.group_id = ${id} and m.user_id = ${userId} and u.id = m.user_id returning u.login`;
    if (gone)
      await recordAccessChange(tx, viewer, {
        action: 'group.member_removed',
        subject: { type: 'group', id, name: g.name },
        own: userId === viewer.userId,
        before: { removed: { id: userId, login: gone.login } },
      });
  });
  readRightsChanged();
  return c.json({ group: await groupById(id) });
});

// ───────────────────────── collections ─────────────────────────

const PRINCIPAL = /^(?:all|members|group:[\w-]{1,64}|user:[\w-]{1,64})$/;

/**
 * A reader list as it will be stored: checked, without repeats, and without entries that
 * a wider one already covers ("all" covers everything, "members" covers groups and users).
 */
async function readPrincipals(value: unknown): Promise<string[]> {
  if (!Array.isArray(value) || value.some((p) => typeof p !== 'string' || !PRINCIPAL.test(p))) {
    throw new Refuse(400, 'admin.readers.invalid');
  }
  const list = [...new Set(value as string[])];
  if (list.length === 0) throw new Refuse(400, 'admin.readers.none');
  if (list.length > 500) throw new Refuse(400, 'admin.readers.max');
  if (list.includes('all')) return ['all'];
  if (list.includes('members')) return ['members'];
  const groups = list.filter((p) => p.startsWith('group:')).map((p) => p.slice(6));
  const users = list.filter((p) => p.startsWith('user:')).map((p) => p.slice(5));
  if ((await missing(sql, 'groups', groups)).length > 0) throw new Refuse(400, 'admin.readers.groupGone');
  if ((await missing(sql, 'users', users)).length > 0) throw new Refuse(400, 'admin.readers.userGone');
  return list.sort();
}

interface Reader {
  principal: string;
  kind: 'all' | 'members' | 'group' | 'user';
  label: string;
  /** For a group: how many members. */
  members?: number;
  /** For a user. */
  login?: string;
  disabled?: boolean;
  /** The group or user no longer exists. */
  missing?: boolean;
}

interface CollectionRow {
  id: string;
  name: string;
  description: string;
  level: number;
  audience_id: string;
  principals: string[];
  documents: number;
  created_at: Date;
}

async function listCollections(viewer: Viewer, t: Translate, id?: string) {
  const rows = await sql<CollectionRow[]>`
    select c.id, c.name, c.description, c.level, c.audience_id, a.principals, c.created_at,
           (select count(*)::int from documents d where d.collection_id = c.id) as documents
    from collections c join audiences a on a.id = c.audience_id
    where ${id ? sql`c.id = ${id}` : sql`true`} order by c.created_at, c.name`;
  const all = rows.flatMap((r) => r.principals);
  const groupIds = [...new Set(all.filter((p) => p.startsWith('group:')).map((p) => p.slice(6)))];
  const userIds = [...new Set(all.filter((p) => p.startsWith('user:')).map((p) => p.slice(5)))];
  const groups = groupIds.length
    ? await sql<{ id: string; name: string; members: number }[]>`
        select g.id, g.name, (select count(*)::int from group_members m where m.group_id = g.id) as members from groups g where g.id = any(${groupIds})`
    : [];
  const users = userIds.length
    ? await sql<
        { id: string; login: string; name: string; disabled: boolean }[]
      >`select id, login, name, disabled from users where id = any(${userIds})`
    : [];
  const groupOf = new Map(groups.map((g) => [g.id, g]));
  const userOf = new Map(users.map((u) => [u.id, u]));
  const reader = (p: string): Reader => {
    if (p === 'all') return { principal: p, kind: 'all', label: t('reader.all') };
    if (p === 'members') return { principal: p, kind: 'members', label: t('reader.members') };
    if (p.startsWith('group:')) {
      const g = groupOf.get(p.slice(6));
      return g
        ? { principal: p, kind: 'group', label: g.name, members: g.members }
        : { principal: p, kind: 'group', label: t('reader.groupGone'), missing: true };
    }
    const u = userOf.get(p.slice(5));
    return u
      ? { principal: p, kind: 'user', label: u.name, login: u.login, disabled: u.disabled }
      : { principal: p, kind: 'user', label: t('reader.userGone'), missing: true };
  };
  const rank = { all: 0, members: 1, group: 2, user: 3 } as const;
  return rows.map(({ audience_id, ...r }) => ({
    ...r,
    readers: r.principals
      .map(reader)
      .sort((x, y) => rank[x.kind] - rank[y.kind] || x.label.localeCompare(y.label, t.locale)),
    // Managing a collection is not reading it: the administrator reads it only as one of its readers.
    readable: canSee(viewer, { required_audiences: [audience_id], level: r.level }),
  }));
}

admin.get('/collections', async (c) =>
  c.json({ collections: await listCollections(c.get('viewer'), c.get('t')), guest_access: config.guestAccess }),
);

/**
 * What a reader list is called where it is stored. The name is kept with the list and seen
 * by everyone who manages it, so it is in the deployment's language, not the request's.
 */
export function audienceName(principals: string[], collection: string): string {
  const t = translator(defaultLocale());
  return principals.includes('all')
    ? t('audience.all')
    : principals.includes('members')
      ? t('audience.members')
      : t('audience.ofCollection', { collection });
}

async function collectionNameTaken(name: string, exceptId = ''): Promise<boolean> {
  const [row] = await sql`select 1 from collections where lower(name) = lower(${name}) and id <> ${exceptId}`;
  return !!row;
}

admin.post('/collections', async (c) => {
  const b = await readBody(c);
  const name = text(b.name, 'field.collectionName', 1, 80);
  const description = b.description === undefined ? '' : text(b.description, 'field.description', 0, 300);
  const lv = b.level === undefined ? 0 : level(b.level, 'field.clearance');
  const principals = await readPrincipals(b.principals ?? ['all']);
  if (await collectionNameTaken(name)) throw new Refuse(409, 'admin.collection.nameTaken');
  const id = randomId('col');
  const viewer = c.get('viewer');
  await sql.begin(async (tx) => {
    const audienceId = await ensureAudience(principals, audienceName(principals, name), tx);
    const rows = await tx`
      insert into collections (id, name, description, audience_id, level) values (${id}, ${name}, ${description}, ${audienceId}, ${lv})
      on conflict (name) do nothing returning id`;
    if (rows.length === 0) throw new Refuse(409, 'admin.collection.nameTaken');
    const readers = { principals, level: lv };
    await recordAccessChange(tx, viewer, {
      action: 'collection.created',
      subject: { type: 'collection', id, name },
      own: readsWith(viewer, readers),
      after: { name, ...readers },
    });
  });
  readRightsChanged(); // a new access rule: who satisfies it is part of each cached viewer
  const [collection] = await listCollections(c.get('viewer'), c.get('t'), id);
  return c.json({ id, collection }, 201);
});

admin.patch('/collections/:id', async (c) => {
  const id = c.req.param('id');
  const b = await readBody(c);
  const [col] = await sql<{ name: string; level: number; principals: string[] }[]>`
    select c.name, c.level, a.principals from collections c join audiences a on a.id = c.audience_id where c.id = ${id}`;
  if (!col) throw new Refuse(404, 'admin.collection.missing');
  const name = b.name === undefined ? null : text(b.name, 'field.collectionName', 1, 80);
  const description = b.description === undefined ? null : text(b.description, 'field.description', 0, 300);
  const lv = b.level === undefined ? col.level : level(b.level, 'field.clearance');
  const principals = b.principals === undefined ? col.principals : await readPrincipals(b.principals);
  if (name === null && description === null && b.level === undefined && b.principals === undefined)
    throw new Refuse(400, 'admin.nothing');
  if (name !== null && (await collectionNameTaken(name, id))) throw new Refuse(409, 'admin.collection.nameTaken');

  // Who may read, or at what level: everything written from this collection has to follow,
  // which is the job of changeCollectionAccess. It goes first; if it fails nothing else is saved.
  const before = [...new Set(col.principals)].sort().join('\n');
  const accessChanged = lv !== col.level || principals.join('\n') !== before;
  let access: { documents: number; articles: number; topics: number } | undefined;
  const viewer = c.get('viewer');
  if (accessChanged) {
    const before = { principals: col.principals, level: col.level };
    const after = { principals, level: lv };
    try {
      access = await changeCollectionAccess(id, after, (tx) =>
        recordAccessChange(tx, viewer, {
          action: 'collection.changed',
          subject: { type: 'collection', id, name: name ?? col.name },
          own: readsWith(viewer, before) !== readsWith(viewer, after),
          before,
          after,
        }),
      );
    } catch (e) {
      log.error('collection access change failed', { collection: id, error: errorMessage(e) });
      throw new Refuse(500, 'admin.collection.accessFailed');
    }
    // Search results, the front page's figures and its list of concepts were worked out under the old readers.
    readRightsChanged();
  }
  if (name !== null || description !== null) {
    await sql.begin(async (tx) => {
      await tx`update collections set name = coalesce(${name}::text, name), description = coalesce(${description}::text, description) where id = ${id}`;
      if (name !== null && name !== col.name)
        await recordAccessChange(tx, viewer, {
          action: 'collection.changed',
          subject: { type: 'collection', id, name },
          own: false,
          before: { name: col.name },
          after: { name },
        });
    });
  }
  const [collection] = await listCollections(c.get('viewer'), c.get('t'), id);
  return c.json({ collection, access: access ?? null });
});

// ───────────────────────── who changed who may read what ─────────────────────────

/**
 * Changes to accounts, groups, collections' readers and passwords, newest first (auth/audit.ts):
 * ?subject_type=user|group|collection, ?subject_id=, ?actor=<user id>, ?own=1 for changes
 * administrators made to their own rights, ?page= from 1, ?size=.
 */
admin.get('/audit', async (c) => {
  const { page, size, offset } = pageOf(c.req.query('page'), c.req.query('size'), ROWS_PER_PAGE, ROWS_PER_PAGE_MAX);
  const type = c.req.query('subject_type');
  if (type !== undefined && !ACCESS_SUBJECTS.includes(type as AccessSubject)) throw new Refuse(400, 'error.badRequest');
  const { changes, total } = await accessChanges(
    {
      subjectType: type as AccessSubject | undefined,
      subjectId: c.req.query('subject_id') || undefined,
      actorId: c.req.query('actor') || undefined,
      own: c.req.query('own') === '1',
    },
    { size, offset },
  );
  return c.json({ changes, total, page, size });
});

// ───────────────────────── agents and settings ─────────────────────────

/** How many agents work at once. Takes effect within seconds, without a restart. */
admin.patch('/agents', async (c) => {
  const b = await readBody(c);
  const count = Number(b.count);
  if (!Number.isInteger(count) || count < 1 || count > config.agents.max)
    throw new Refuse(400, 'admin.agents.count', { max: config.agents.max });
  const enabled = await setAgentCount(count, c.get('viewer').userId);
  officeChanged();
  log.info('agent count changed', { enabled, by: c.get('viewer').login });
  return c.json({ enabled });
});

/** Give an agent a name of the administrator's choosing. */
admin.patch('/agents/:id', async (c) => {
  const id = c.req.param('id');
  if (!/^agt_\d{2,3}$/.test(id)) throw new Refuse(404, 'admin.agent.missing');
  const b = await readBody(c);
  const name = text(b.name, 'field.name', 1, 12);
  if (/\s{2,}/.test(name)) throw new Refuse(400, 'admin.agent.spaces');
  const result = await renameAgent(id, name, c.get('viewer').userId);
  if (result === 'missing') throw new Refuse(404, 'admin.agent.missing');
  if (result === 'taken') throw new Refuse(409, 'admin.agent.taken', { name });
  officeChanged();
  log.info('agent renamed', { agent: id, by: c.get('viewer').login });
  return c.json({ id, name });
});

/**
 * Order work, optionally from one agent. An order goes to the front of that agent's line
 * (after what it is doing now); with no agent named, whoever is free first takes it.
 *
 *   patrol                          one patrol round now
 *   rewrite          article_id     write this page again from its sources
 *                                   (a page people edited: only with discard_human, which gives up their lines)
 *   rewrite_document document_id    write every page of this document again (pages people edited are left out)
 *   reread           document_id    read the file again (text, pictures, slides), then follow up as needed
 */
admin.post('/orders', async (c) => {
  const viewer = c.get('viewer');
  const t = c.get('t');
  const b = await readBody(c);
  let agentId: string | null = null;
  let agentName: string | null = null;
  if (b.agent_id !== undefined && b.agent_id !== null) {
    const [agent] = await sql<
      { id: string; seat: number; name: string; enabled: boolean }[]
    >`select id, seat, name, enabled from agents where id = ${String(b.agent_id)}`;
    if (!agent) throw new Refuse(404, 'admin.agent.missing');
    const shown = runnerName(agent.seat, agent.name, c.get('locale'));
    if (!agent.enabled) throw new Refuse(409, 'admin.agent.off', { name: shown });
    agentId = agent.id;
    agentName = shown;
  }
  const order = { priority: BAND.order, agentId, orderedBy: viewer.userId };
  let queued = 0;
  let what = '';
  if (b.kind === 'patrol') {
    await enqueue('patrol', 'round', {}, order);
    queued = 1;
    what = t('order.patrol');
  } else if (b.kind === 'rewrite') {
    const [a] = await sql<
      {
        topic_id: string;
        title: string;
        required_audiences: string[];
        level: number;
        status: string;
        edited: boolean;
        human_lines: number;
        locked: boolean;
      }[]
    >`
      select a.topic_id, a.title, a.required_audiences, a.level, a.status, coalesce(jsonb_exists(r.meta, 'human'), false) as edited, a.ai_mode = 'locked' as locked,
             coalesce(jsonb_array_length(r.meta->'human'->'lines'), 0) + (r.meta->'human'->'summary' is not null)::int as human_lines
      from articles a left join revisions r on r.id = a.current_revision_id where a.id = ${String(b.article_id ?? '')}`;
    // An administrator orders work on what they can read; the rest does not exist for them.
    if (!a || a.status === 'retired' || !canSee(viewer, a)) throw new Refuse(404, 'admin.page.missing');
    const discardHuman = b.discard_human === true;
    // The answer says what is at stake, so that whoever ordered it can be asked once and the order sent again.
    if (a.edited && !discardHuman)
      throw new Refuse(409, 'admin.page.humanEdited', {}, { needs: 'discard_human', human_lines: a.human_lines });
    // A page locked against the agents is not written by them, ordered or not (compile/proposals.ts).
    if (a.locked) throw new Refuse(409, 'review.lockedRebuild');
    await enqueue(
      'write',
      a.topic_id,
      { topicId: a.topic_id, force: true, ...(discardHuman ? { discardHuman: true } : {}) },
      order,
    );
    queued = 1;
    what = t('order.rewrite', { title: a.title });
  } else if (b.kind === 'rewrite_document' || b.kind === 'reread') {
    const [d] = await sql<
      { id: string; title: string; audience_id: string; level: number; current_version_id: string | null }[]
    >`
      select id, title, audience_id, level, current_version_id from documents where id = ${String(b.document_id ?? '')}`;
    if (!d || !canSee(viewer, { required_audiences: [d.audience_id], level: d.level }))
      throw new Refuse(404, 'admin.document.missing');
    if (b.kind === 'reread') {
      if (!d.current_version_id) throw new Refuse(409, 'admin.document.noVersion');
      await enqueue('parse', d.current_version_id, { versionId: d.current_version_id }, order);
      queued = 1;
      what = t('order.reread', { title: d.title });
    } else {
      const topics = await sql<{ id: string }[]>`
        select t.id from topics t where t.document_id = ${d.id} and t.status = 'active' and exists (select 1 from articles a where a.topic_id = t.id and a.status <> 'retired')`;
      // One agent cannot be in several places: the first page goes to the named agent, the rest to whoever is free.
      for (const [i, t] of topics.entries())
        await enqueue('write', t.id, { topicId: t.id, force: true }, i === 0 ? order : { ...order, agentId: null });
      queued = topics.length;
      // The writer leaves those pages as they are; say so here, where the order is acknowledged.
      const [{ n: edited } = { n: 0 }] = await sql<{ n: number }[]>`
        select count(distinct t.id)::int as n from topics t join articles a on a.topic_id = t.id join revisions r on r.id = a.current_revision_id
        where t.id = any(${topics.map((t) => t.id)}) and a.status <> 'retired' and jsonb_exists(r.meta, 'human')`;
      what = edited
        ? t('order.rewriteDocumentKept', { title: d.title, pages: topics.length, edited })
        : t('order.rewriteDocument', { title: d.title, pages: topics.length });
    }
  } else throw new Refuse(400, 'admin.order.kind');
  officeChanged();
  log.info('work ordered', { kind: b.kind, agent: agentId, queued, by: viewer.login });
  return c.json({ ok: true, queued, agent: agentName, what });
});

/**
 * Orders that have not been started: what, for whom, by whom, since when. The thing an
 * order is about is named only if this administrator may read it.
 */
admin.get('/orders', async (c) => {
  const viewer = c.get('viewer');
  const tasks = await sql<
    {
      id: string;
      kind: string;
      key: string;
      agent_id: string | null;
      agent_name: string | null;
      agent_seat: number | null;
      ordered_by: string | null;
      ordered_at: Date;
      discard_human: boolean;
    }[]
  >`
    select t.id::text as id, t.kind, t.key, t.agent_id, ag.name as agent_name, ag.seat as agent_seat, u.name as ordered_by, coalesce(t.ordered_at, t.created_at) as ordered_at,
           coalesce(t.payload->>'discardHuman', 'false') = 'true' as discard_human
    from tasks t left join agents ag on ag.id = t.agent_id left join users u on u.id = t.ordered_by
    where t.status = 'queued' and t.ordered_by is not null and t.kind in ('patrol', 'write', 'parse')
    order by (t.agent_id is null), t.priority, t.id limit 200`;
  const keysOf = (kind: string) => tasks.filter((t) => t.kind === kind).map((t) => t.key);
  const [pages, files] = await Promise.all([
    keysOf('write').length
      ? sql<{ id: string; topic_id: string; title: string; required_audiences: string[]; level: number }[]>`
          select id, topic_id, title, required_audiences, level from articles where topic_id = any(${keysOf('write')}) and status <> 'retired' order by created_at`
      : [],
    keysOf('parse').length
      ? sql<{ version_id: string; document_id: string | null; title: string; audience_id: string; level: number }[]>`
          select v.id as version_id, v.document_id, coalesce(d.title, v.title, v.filename) as title, coalesce(d.audience_id, col.audience_id) as audience_id, coalesce(d.level, col.level) as level
          from document_versions v join collections col on col.id = v.collection_id left join documents d on d.id = v.document_id where v.id = any(${keysOf('parse')})`
      : [],
  ]);
  // A file is named as it is read: by its source's readers, or by its collection's or its security folder's.
  const readableFiles = await readableVersions(
    viewer,
    files.map((f) => f.version_id),
  );
  const orders = tasks.map((t) => {
    const base = {
      id: t.id,
      kind: t.kind === 'write' ? 'rewrite' : t.kind === 'parse' ? 'reread' : 'patrol',
      agent: t.agent_id
        ? {
            id: t.agent_id,
            name:
              t.agent_name && t.agent_seat
                ? runnerName(t.agent_seat, t.agent_name, c.get('locale'))
                : (t.agent_name ?? t.agent_id),
          }
        : null,
      ordered_by: t.ordered_by,
      ordered_at: t.ordered_at,
      discard_human: t.discard_human,
    };
    if (t.kind === 'patrol') return { ...base, target: null, restricted: false };
    // A topic may be written once per set of readers: the order is named by a variant this administrator may read.
    const page = t.kind === 'write' ? pages.find((p) => p.topic_id === t.key && canSee(viewer, p)) : undefined;
    const file =
      t.kind === 'parse' ? files.find((f) => f.version_id === t.key && readableFiles.has(f.version_id)) : undefined;
    const target = page
      ? { type: 'article', id: page.id, title: page.title }
      : file
        ? { type: 'document', id: file.document_id, title: file.title }
        : null;
    return { ...base, target, restricted: !target };
  });
  return c.json({ orders });
});

/**
 * Take an order back before it is started. Work the system wanted anyway stays in the
 * queue as ordinary work (a source changed under that page; the patrol's next round);
 * work that existed only because it was ordered is removed.
 */
admin.delete('/orders/:id', async (c) => {
  const id = c.req.param('id');
  if (!/^\d{1,18}$/.test(id)) throw new Refuse(404, 'admin.order.missing');
  // An order about something this administrator may not read is not theirs to take back (or to learn of).
  const [ordered] = await sql<{ kind: string; key: string }[]>`select kind, key from tasks where id = ${id}`;
  if (!ordered || !(await readableTasks(c.get('viewer'), [ordered])).size) throw new Refuse(404, 'admin.order.missing');
  const outcome = await sql.begin(async (tx) => {
    const [task] = await tx<
      { kind: string; key: string; status: string; ordered_by: string | null }[]
    >`select kind, key, status, ordered_by from tasks where id = ${id} for update`;
    if (!task?.ordered_by || task.status === 'done' || task.status === 'failed') return 'missing';
    if (task.status !== 'queued') return 'running';
    const wanted =
      task.kind === 'patrol'
        ? (await patrolMinutes()) > 0
        : task.kind === 'write'
          ? ((await tx<{ dirty: boolean }[]>`select dirty from topics where id = ${task.key}`)[0]?.dirty ?? false)
          : task.kind === 'parse'
            ? ((
                await tx<
                  { pending: boolean }[]
                >`select first_linked_at is null as pending from document_versions where id = ${task.key}`
              )[0]?.pending ?? false)
            : true;
    if (!wanted) await tx`delete from tasks where id = ${id}`;
    else if (task.kind === 'patrol') {
      await tx`update tasks set agent_id = null, ordered_by = null, ordered_at = null, priority = 200, run_after = now() + make_interval(mins => ${await patrolMinutes()}) where id = ${id}`;
    } else {
      await tx`update tasks set agent_id = null, ordered_by = null, ordered_at = null, priority = 100, payload = payload - 'force' - 'discardHuman' where id = ${id}`;
    }
    return 'cancelled';
  });
  if (outcome === 'missing') throw new Refuse(404, 'admin.order.missing');
  if (outcome === 'running') throw new Refuse(409, 'admin.order.running');
  officeChanged();
  log.info('order cancelled', { task: id, by: c.get('viewer').login });
  return c.json({ ok: true });
});

admin.get('/settings', async (c) => {
  const [seats] = await sql<{ enabled: number; live: number }[]>`
    select count(*) filter (where enabled)::int as enabled,
           count(*) filter (where enabled and worker is not null and beat > now() - make_interval(secs => ${SEAT_STALE_SECONDS}))::int as live
    from agents`;
  return c.json({
    upload_by: await uploadBy(),
    edit_by: await editBy(),
    agents: { enabled: seats?.enabled ?? 0, live: seats?.live ?? 0, max: config.agents.max },
    budget: await budgetSettings(),
  });
});

admin.patch('/settings', async (c) => {
  const b = await readBody(c);
  if (b.upload_by !== undefined) {
    if (!UPLOAD_BY.includes(b.upload_by as UploadBy)) throw new Refuse(400, 'admin.settings.uploadBy');
    await setSetting('upload.by', b.upload_by, c.get('viewer').userId);
    log.info('upload rule changed', { upload_by: b.upload_by, by: c.get('viewer').login });
  }
  // Only administrators edit pages (settings.ts, mayEdit): there is no rule to change.
  if (b.edit_by !== undefined && b.edit_by !== 'admins') throw new Refuse(400, 'admin.settings.editBy');
  if (b.budget !== undefined) {
    const raw = (b.budget ?? {}) as { tokens_per_day?: unknown; reserve_percent?: unknown };
    const tokens = Number(raw.tokens_per_day);
    const reserve = Number(raw.reserve_percent);
    if (!Number.isFinite(tokens) || tokens < 0) throw new Refuse(400, 'admin.settings.budgetTokens');
    if (!Number.isFinite(reserve) || reserve < 0 || reserve > RESERVE_MAX_PERCENT)
      throw new Refuse(400, 'admin.settings.budgetReserve', { max: RESERVE_MAX_PERCENT });
    const budget = await setBudget({ tokensPerDay: tokens, reservePercent: reserve }, c.get('viewer').userId);
    log.info('budget changed', { ...budget, by: c.get('viewer').login });
  }
  if (b.refresh_per_round !== undefined) {
    const n = Number(b.refresh_per_round);
    if (!Number.isInteger(n) || n < 0 || n > REFRESH_MAX)
      throw new Refuse(400, 'admin.settings.refresh', { max: REFRESH_MAX });
    await setSetting(REFRESH_KEY, n, c.get('viewer').userId);
    log.info('refresh rate changed', { per_round: n, by: c.get('viewer').login });
  }
  if (b.cover_per_round !== undefined) {
    const n = Number(b.cover_per_round);
    if (!Number.isInteger(n) || n < 0 || n > COVER_MAX)
      throw new Refuse(400, 'admin.settings.cover', { max: COVER_MAX });
    await setSetting(COVER_KEY, n, c.get('viewer').userId);
    log.info('coverage repairs per round changed', { per_round: n, by: c.get('viewer').login });
  }
  return c.json({ upload_by: await uploadBy(), edit_by: await editBy(), budget: await budgetSettings() });
});

const budgetSettings = async () => {
  const b = await getBudget();
  return {
    tokens_per_day: b.tokensPerDay,
    reserve_percent: b.reservePercent,
    refresh_per_round: await refreshPerRound(),
    refresh_max: REFRESH_MAX,
    cover_per_round: await coverPerRound(),
    cover_max: COVER_MAX,
    reserve_max: RESERVE_MAX_PERCENT,
  };
};

/**
 * Everything waiting, by class of work, with what it is expected to cost and how long it
 * will take at the present number of agents and the present budget. Counts only: no title
 * or name is in it, so being an administrator is enough to see it.
 */
admin.get('/backlog', async (c) => {
  const b = await backlog();
  return c.json({
    lines: b.lines,
    // What runs and waits by what the work waits on, and why the waiting work is not starting.
    lanes: b.lanes.map((l) => ({
      lane: l.lane,
      running: l.running,
      cap: l.cap,
      ready: l.ready,
      budget: l.budget,
      settling: l.settling,
      backoff: l.backoff,
      waits_on: l.waitsOn,
    })),
    held_concepts: b.heldConcepts,
    seats: b.seats,
    busy: b.busy,
    hours_at_seats: b.hoursAtSeats,
    days_at_budget: b.daysAtBudget,
    measured: b.measured,
    budget: { ...(await budgetSettings()), spent: b.budget.spent, open: b.budget.open, resumes_at: b.budget.resumesAt },
    patrol_minutes: await patrolMinutes(),
  });
});

/**
 * Pages that hold lines written by people, those needing a look first: a source changed
 * under such a line, or the page could not follow its sources without losing the edits.
 * Only pages this administrator may read are named.
 */
admin.get('/edited', async (c) => {
  const viewer = c.get('viewer');
  interface EditedRow {
    id: string;
    title: string;
    required_audiences: string[];
    level: number;
    lines: number;
    stale: number;
    hold: boolean;
    updated_at: Date;
    edited_by: string | null;
    edited_at: Date | null;
    edited_seq: number | null;
  }
  // Read through the index of revisions holding people's lines (`meta ? 'human'`, see
  // migrations/017_read_paths.sql): a few hundred rows, not every revision of every page.
  const rows = await sql<EditedRow[]>`
    with held as (
      select a.id, a.title, a.required_audiences, a.level, a.updated_at,
             coalesce(jsonb_array_length(r.meta->'human'->'lines'), 0) + (r.meta->'human'->'summary' is not null)::int as lines,
             coalesce(jsonb_array_length(r.meta->'human_stale'), 0) as stale,
             r.meta ? 'human_hold' as hold
      from revisions r join articles a on a.id = r.article_id and a.current_revision_id = r.id
      where r.meta ? 'human' and a.status <> 'retired'
      order by (r.meta ? 'human_hold' or coalesce(jsonb_array_length(r.meta->'human_stale'), 0) > 0) desc, a.updated_at desc
      limit 200
    )
    select h.id, h.title, h.required_audiences, h.level, h.updated_at, e.author_name as edited_by, e.created_at as edited_at, e.seq as edited_seq, h.lines, h.stale, h.hold
    from held h
    left join lateral (select x.author_name, x.created_at, x.seq from revisions x where x.article_id = h.id and x.author_type = 'user' order by x.seq desc limit 1) e on true
    order by (h.hold or h.stale > 0) desc, h.updated_at desc`;
  return c.json({
    pages: rows.filter((r) => canSee(viewer, r)).map(({ required_audiences: _r, level: _l, ...r }) => r),
  });
});

// ───────────────────────── which files are leaned on ─────────────────────────

/** The columns the report can be ordered by; `title` is the document's name, the rest are counts. */
const USAGE_COLUMNS = [
  'title',
  'pages',
  'citations',
  'carried',
  'total',
  'via_pages',
  'via_views',
  'via_answers',
  'via_agent',
  'views',
  'answers',
  'agent',
  'downloads',
  'last_used',
] as const;
type UsageColumn = (typeof USAGE_COLUMNS)[number];
const USAGE_SHOWS = ['all', 'unused', 'uncited', 'short'] as const;
const USAGE_PER_PAGE = 50;

/**
 * Files with how much the wiki is written from them and how often they were reached, a page
 * at a time: ?days= one of the counted windows, ?q= part of a name or collection,
 * ?show=all|unused|uncited, ?sort= a column, ?dir=asc|desc, ?page= from 1.
 *
 * Names are given only for files this administrator may read; the rest are counted in the
 * totals. The numbers are the counts kept in `document_usage`, so ordering ten thousand
 * files by any column sorts one narrow table, and `counted_at` says how old they are.
 */
admin.get('/usage', async (c) => {
  const viewer = c.get('viewer');
  const days = USAGE_WINDOWS.find((d) => d === Number(c.req.query('days'))) ?? 30;
  const show = USAGE_SHOWS.find((x) => x === c.req.query('show')) ?? 'all';
  // By default the sources most cited now come first: ordering by `total` would rank by a sum of different events (spec §18).
  const by: UsageColumn = USAGE_COLUMNS.find((x) => x === c.req.query('sort')) ?? 'pages';
  // A name reads upward first, and so does the share of a source its pages carry (the least carried on top); a count is wanted with the largest on top.
  const down = c.req.query('dir') ? c.req.query('dir') === 'desc' : by !== 'title' && by !== 'carried';
  const page = Math.max(1, Math.trunc(Number(c.req.query('page')) || 1));
  const typed = typedFilter(c.req.query('q'));
  const name = normName(typed);

  const countedAt = await usageCounted(days);
  const counts = sql`documents d left join document_usage u on u.days = ${days} and u.document_id = d.id left join document_coverage dc on dc.document_id = d.id`;
  const readable = documentVisible(viewer);
  const unused = sql`coalesce(u.total, 0) = 0`;
  const uncited = sql`coalesce(u.pages, 0) = 0`;
  // Carried less than the coverage target, as last measured (compile/coverage.ts).
  const carried = sql`(dc.carried::float8 / nullif(dc.lines, 0))`;
  const short = sql`coalesce(${carried} < ${coverageTarget()}, false)`;
  const matching = !typed
    ? sql``
    : name
      ? sql`and (d.title_norm like ${containing(name)} or col.name ilike ${containing(typed)})`
      : sql`and col.name ilike ${containing(typed)}`;
  const shown =
    show === 'unused'
      ? sql`and ${unused}`
      : show === 'uncited'
        ? sql`and ${uncited}`
        : show === 'short'
          ? sql`and ${short}`
          : sql``;
  const first =
    by === 'title'
      ? sql`d.title`
      : by === 'last_used'
        ? sql`u.last_used`
        : by === 'carried'
          ? carried
          : sql`coalesce(${sql(`u.${by}`)}, 0)`;
  // A file never used has no last day: it goes with the oldest. A file not measured, or with nothing to carry, goes last either way.
  const order =
    by === 'carried'
      ? sql`${first} ${down ? sql`desc` : sql`asc`} nulls last`
      : down
        ? sql`${first} desc nulls last`
        : sql`${first} asc nulls first`;

  const [[totals], [found], documents] = await Promise.all([
    sql<
      {
        documents: number;
        citations: number;
        uses: number;
        unused: number;
        uncited: number;
        short: number;
        listed: number;
        listed_unused: number;
        listed_uncited: number;
        listed_short: number;
      }[]
    >`
      select count(*)::int as documents, coalesce(sum(u.citations), 0)::int as citations, coalesce(sum(u.total), 0)::int as uses,
             count(*) filter (where ${unused})::int as unused, count(*) filter (where ${uncited})::int as uncited, count(*) filter (where ${short})::int as short,
             count(*) filter (where ${readable})::int as listed,
             count(*) filter (where ${readable} and ${unused})::int as listed_unused,
             count(*) filter (where ${readable} and ${uncited})::int as listed_uncited,
             count(*) filter (where ${readable} and ${short})::int as listed_short
      from ${counts}`,
    sql<
      { n: number }[]
    >`select count(*)::int as n from ${counts} join collections col on col.id = d.collection_id where ${readable} ${matching} ${shown}`,
    sql<
      Array<
        {
          id: string;
          title: string;
          collection: string;
          format: string | null;
          uploaded_at: Date | null;
          carried: number | null;
          lines: number | null;
        } & DocumentUsage
      >
    >`
      select d.id, d.title, col.name as collection, v.format, v.created_at as uploaded_at, ${carried} as carried, dc.lines,
             coalesce(u.pages, 0) as pages, coalesce(u.citations, 0) as citations, coalesce(u.views, 0) as views, coalesce(u.downloads, 0) as downloads,
             coalesce(u.answers, 0) as answers, coalesce(u.agent, 0) as agent, coalesce(u.clicks, 0) as clicks, coalesce(u.via_pages, 0) as via_pages,
             coalesce(u.via_views, 0) as via_views, coalesce(u.via_answers, 0) as via_answers, coalesce(u.via_agent, 0) as via_agent,
             coalesce(u.total, 0) as total, u.last_used::text as last_used
      from ${counts} join collections col on col.id = d.collection_id left join document_versions v on v.id = d.current_version_id
      where ${readable} ${matching} ${shown}
      order by ${order}, coalesce(u.total, 0) desc, d.title, d.id
      limit ${USAGE_PER_PAGE} offset ${(page - 1) * USAGE_PER_PAGE}`,
  ]);
  const t = totals!;
  return c.json({
    days,
    counted_at: countedAt,
    documents,
    // How many files the filters leave, for the pages; and how many each view would list, for its label.
    found: found?.n ?? 0,
    page,
    size: USAGE_PER_PAGE,
    listed: { all: t.listed, unused: t.listed_unused, uncited: t.listed_uncited, short: t.listed_short },
    // Over every file, including the ones this administrator may not read.
    totals: {
      documents: t.documents,
      citations: t.citations,
      uses: t.uses,
      unused: t.unused,
      uncited: t.uncited,
      short: t.short,
    },
    // The share of its lines a source's pages are to carry (compile/coverage.ts).
    target: coverageTarget(),
    hidden: t.documents - t.listed,
  });
});

// ───────────────────────── disagreements between documents ─────────────────────────

/** Record what was decided about a disagreement, or take the decision back with status null. */
admin.put('/disagreements/:key', async (c) => {
  const key = c.req.param('key');
  if (!/^[a-f0-9]{20}$/.test(key)) throw new Refuse(404, 'error.notFound');
  // Only something this administrator can actually see can be decided on.
  const { disagreements } = await listDisagreements(c.get('viewer'));
  if (!disagreements.some((d) => d.key === key)) throw new Refuse(404, 'error.notFound');
  const b = await readBody(c);
  if (b.status !== null && b.status !== 'acknowledged' && b.status !== 'resolved')
    throw new Refuse(400, 'admin.review.status');
  const note = b.note === undefined || b.note === null ? '' : text(b.note, 'field.note', 0, 500);
  await reviewDisagreement(key, b.status, note, c.get('viewer').userId);
  return c.json({ ok: true });
});

// ───────────────────────── tasks ─────────────────────────

const TASK_STATUS = new Set(['failed', 'queued', 'running']);

/** The most of a failed task's error that the console is given. */
const TASK_ERROR_CHARS = 600;

/**
 * Tasks of one status, newest first. What a task is about (its key) and how it failed (its error,
 * which can quote a model's reply or a passage) are given only when this administrator may read
 * its subject (auth/readable.ts); otherwise the row says it is restricted.
 */
admin.get('/tasks', async (c) => {
  const viewer = c.get('viewer');
  const status = c.req.query('status') ?? 'failed';
  if (!TASK_STATUS.has(status)) throw new Refuse(400, 'admin.tasks.status');
  const limit = Math.max(1, Math.min(200, Math.trunc(Number(c.req.query('limit')) || 50)));
  const rows = await sql<
    {
      id: string;
      kind: string;
      key: string;
      status: string;
      attempts: number;
      max_attempts: number;
      error: string;
      created_at: Date;
      finished_at: Date | null;
      at: Date;
    }[]
  >`
    select id::text as id, kind, key, status, attempts, max_attempts, left(coalesce(last_error, ''), ${TASK_ERROR_CHARS}) as error,
           created_at, finished_at, coalesce(finished_at, started_at, created_at) as at
    from tasks where status = ${status} order by coalesce(finished_at, started_at, created_at) desc, id desc limit ${limit}`;
  const open = await readableTasks(viewer, rows);
  const tasks = rows.map((t) =>
    open.has(taskRef(t)) ? { ...t, restricted: false } : { ...t, key: null, error: null, restricted: true },
  );
  const [total] = await sql<{ n: number }[]>`select count(*)::int as n from tasks where status = ${status}`;
  return c.json({ tasks, total: total?.n ?? 0 });
});

/** Refuse, as missing, a file this administrator may not read. */
async function readableFile(viewer: Viewer, versionId: string): Promise<void> {
  if (!(await readableVersions(viewer, [versionId])).size) throw new Refuse(404, 'error.notFound');
}

/**
 * Read a file again from its stored original, without uploading it again (ingest/retry.ts):
 * after a failure, or a reading that left something out. The original and its intake record
 * stay as they are.
 */
admin.post('/versions/:id/reparse', async (c) => {
  await readableFile(c.get('viewer'), c.req.param('id'));
  const { queued } = await retryExtraction([c.req.param('id')]);
  if (!queued.length) throw new Refuse(404, 'error.notFound');
  return c.json({ ok: true, queued: queued.length });
});

/**
 * Read again every file whose reading has one of the given extraction statuses
 * (`statuses`, by default failed, unsupported, needs_ocr and partial), in one collection
 * (`collection_id`) or in all.
 */
admin.post('/versions/reparse', async (c) => {
  const b: unknown = await c.req.json().catch(() => ({}));
  const body = (b && typeof b === 'object' && !Array.isArray(b) ? b : {}) as {
    statuses?: unknown;
    collection_id?: unknown;
  };
  const known: ExtractionStatus[] = ['ok', 'partial', 'needs_ocr', 'encrypted', 'unsupported', 'failed'];
  if (
    body.statuses !== undefined &&
    (!Array.isArray(body.statuses) || body.statuses.some((x) => !known.includes(x as ExtractionStatus)))
  )
    throw new Refuse(400, 'error.badRequest');
  if (body.collection_id !== undefined && typeof body.collection_id !== 'string')
    throw new Refuse(400, 'error.badRequest');
  const viewer = c.get('viewer');
  if (typeof body.collection_id === 'string' && !(await readableCollectionIds(viewer, [body.collection_id])).size)
    throw new Refuse(404, 'admin.collection.missing');
  // Without a collection: every collection this administrator may read, and no other.
  const ids = await versionsToRetry({
    statuses: body.statuses as ExtractionStatus[] | undefined,
    collectionId: body.collection_id as string | undefined,
  });
  const readable = await readableVersions(viewer, ids);
  const { queued } = await retryExtraction(ids.filter((id) => readable.has(id)));
  return c.json({ ok: true, queued: queued.length });
});

/** Put a failed task back in the queue with a clean slate. */
admin.post('/tasks/:id/retry', async (c) => {
  const id = c.req.param('id');
  if (!/^\d{1,18}$/.test(id)) throw new Refuse(404, 'admin.task.missing');
  const [task] = await sql<
    { kind: string; key: string; status: string }[]
  >`select kind, key, status from tasks where id = ${id}`;
  // Work on something this administrator may not read is not theirs to send again.
  if (!task || !(await readableTasks(c.get('viewer'), [task])).size) throw new Refuse(404, 'admin.task.missing');
  if (task.status !== 'failed') throw new Refuse(409, 'admin.task.notFailed');
  // At most one queued task may exist per (kind, key). If the same work is already waiting, that is the retry.
  const requeue = () => sql`
    update tasks t set status = 'queued', attempts = 0, run_after = now(), locked_by = null, locked_at = null, started_at = null, finished_at = null
    where t.id = ${id} and t.status = 'failed'
      and not exists (select 1 from tasks q where q.kind = t.kind and q.key = t.key and q.status = 'queued')
    returning t.id`;
  const rows = await requeue().catch((e: unknown) => {
    if ((e as { code?: string }).code === '23505') return []; // lost a race with another enqueue of the same work
    throw e;
  });
  if (rows.length > 0) return c.json({ ok: true, queued: true, already_queued: false });
  const [now] = await sql<{ status: string }[]>`select status from tasks where id = ${id}`;
  if (now?.status !== 'failed') throw new Refuse(409, 'admin.task.changed');
  return c.json({ ok: true, queued: false, already_queued: true });
});
