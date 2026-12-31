/**
 * Spaces: a wiki of one's own beside the wiki everybody reads.
 *
 * A person makes a space, puts files in it and asks others in. Its files are read, indexed and written about by the
 * agents as the wiki's are, and none of it is seen outside: a space is a collection of its own kind whose audience
 * names the space (auth/acl.ts, spaceAudience), and who is a member is kept beside it (space_members), so that asking
 * somebody in or out changes no source, page or index entry. A request made inside a space, at /s/<id>/…, is given a
 * viewer who holds that one audience (auth/acl.ts, inSpace): the same search, pages, cases and drive then show the
 * space and nothing else, and everywhere else shows nothing of it.
 *
 * Who may do what in a space is the member's role: an owner everything, an editor all but who is in it, a reader reads.
 * An administrator who reads everything (settings.ts, adminsRead) may go into any space as a reader; the space says so
 * to its members.
 */
import { audienceKey, canSee, inSpace, type SpaceRole, spaceAudience, type Viewer } from '../auth/acl.ts';
import { recordAccessChange } from '../auth/audit.ts';
import { sql, type Tx } from '../db.ts';
import { getSetting } from '../settings.ts';
import { randomId } from '../util/ids.ts';
import { TtlCache } from '../util/ttl-cache.ts';

export const ROLES: readonly SpaceRole[] = ['owner', 'editor', 'reader'];
const RANK: Record<SpaceRole, number> = { owner: 0, editor: 1, reader: 2 };

/** What an administrator decides about spaces: who may make one, how many each person may own, and how many files one holds. */
export interface SpaceRules {
  by: 'admins' | 'members';
  per_person: number;
  files: number;
}
export const SPACE_RULES_KEY = 'spaces';
export const SPACE_RULES: SpaceRules = { by: 'admins', per_person: 20, files: 500 };

export async function spaceRules(): Promise<SpaceRules> {
  const v = await getSetting<Partial<SpaceRules>>(SPACE_RULES_KEY, SPACE_RULES);
  const whole = (n: unknown, usual: number) => (Number.isInteger(n) && (n as number) > 0 ? (n as number) : usual);
  return {
    by: v.by === 'members' ? 'members' : 'admins',
    per_person: whole(v.per_person, SPACE_RULES.per_person),
    files: whole(v.files, SPACE_RULES.files),
  };
}

/** Whether this person may make a space. */
export async function mayMakeSpaces(viewer: Viewer): Promise<boolean> {
  if (viewer.guest || viewer.space) return false;
  return viewer.isAdmin || (await spaceRules()).by === 'members';
}

/** Why a space cannot be made or changed as asked; the route says it in the reader's words. */
export class SpaceRefusal extends Error {
  constructor(
    public readonly why:
      | 'name'
      | 'many'
      | 'missing'
      | 'nobody'
      | 'owner'
      | 'last_owner'
      | 'group_owner'
      | 'not_allowed',
    public readonly vars: Record<string, string | number> = {},
  ) {
    super(why);
  }
}

export interface Space {
  id: string;
  name: string;
  description: string;
  /** What the viewer may do in it. */
  role: SpaceRole;
  /** Not a member: an administrator who reads everything. */
  as_admin?: true;
  created_at: Date;
  removed_at: Date | null;
}

const NAME_MOST = 80;
const DESCRIPTION_MOST = 500;
const nameOf = (v: string): string => {
  const name = v.replace(/\s+/g, ' ').trim();
  if (!name || name.length > NAME_MOST) throw new SpaceRefusal('name', { most: NAME_MOST });
  return name;
};

const roles = new TtlCache<{ id: string; name: string; role: SpaceRole; as_admin?: true }>(5000, 10_000);
/** Who is in a space, or what it is called, changed: asked again. */
export const forgetSpaces = (): void => roles.clear();

/** What this person is to a space, and what it is called; undefined when it is none of theirs, or was taken away. */
async function roleIn(
  viewer: Viewer,
  id: string,
): Promise<{ id: string; name: string; role: SpaceRole; as_admin?: true } | undefined> {
  if (viewer.guest || !viewer.userId) return undefined;
  const key = `${viewer.userId}|${!!viewer.readsAll}|${id}`;
  const kept = roles.get(key);
  if (kept) return kept;
  const rows = await sql<{ name: string; role: SpaceRole | null }[]>`
    select c.name, m.role from collections c
    left join space_members m on m.space_id = c.id and m.principal = any(${viewer.principals})
    where c.id = ${id} and c.kind = 'space' and c.removed_at is null`;
  if (rows.length === 0) return undefined;
  const mine = rows.flatMap((r) => (r.role ? [r.role] : [])).sort((a, b) => RANK[a] - RANK[b])[0];
  if (!mine && !viewer.readsAll) return undefined;
  const found = {
    id,
    name: rows[0]!.name,
    role: mine ?? ('reader' as const),
    ...(mine ? {} : { as_admin: true as const }),
  };
  roles.set(key, found);
  return found;
}

/** Spaces whose use was written down by this process within the hour. */
const usedLately = new TtlCache<true>(3600_000, 10_000);

/** Somebody who is in a space uses it: written down to the hour, for whoever tidies up many of them (spaces/directory.ts). */
export async function useSpace(id: string): Promise<void> {
  if (usedLately.get(id)) return;
  usedLately.set(id, true);
  await sql`update collections set used_at = now() where id = ${id} and (used_at is null or used_at < now() - interval '1 hour')`;
}

/** This person inside a space, or undefined when it is not theirs to go into. */
export async function enterSpace(viewer: Viewer, id: string): Promise<Viewer | undefined> {
  const at = await roleIn(viewer, id);
  if (at && !at.as_admin) await useSpace(id);
  return at && inSpace(viewer, at);
}

/** The spaces this person is in, the ones taken away and not gone yet among them for their owners; the newest first. */
export async function spacesOf(viewer: Viewer): Promise<Space[]> {
  if (viewer.guest || !viewer.userId) return [];
  const rows = await sql<(Omit<Space, 'role'> & { roles: SpaceRole[] })[]>`
    select c.id, c.name, c.description, c.created_at, c.removed_at, array_agg(m.role) as roles
    from collections c join space_members m on m.space_id = c.id and m.principal = any(${viewer.principals})
    where c.kind = 'space' group by c.id order by c.created_at desc, c.id`;
  return rows
    .map(({ roles: all, ...r }) => ({ ...r, role: all.sort((a, b) => RANK[a] - RANK[b])[0]! }))
    .filter((s) => !s.removed_at || s.role === 'owner');
}

/** One space as this person has it. With `gone`, one taken away and not gone yet as well, for an owner. */
export async function spaceFor(viewer: Viewer, id: string, o: { gone?: boolean } = {}): Promise<Space | undefined> {
  const [c] = await sql<Omit<Space, 'role'>[]>`
    select id, name, description, created_at, removed_at from collections where id = ${id} and kind = 'space'`;
  if (!c) return undefined;
  if (c.removed_at) {
    const mine = o.gone ? (await spacesOf(viewer)).find((s) => s.id === id) : undefined;
    return mine;
  }
  const at = await roleIn(viewer, id);
  return at && { ...c, role: at.role, ...(at.as_admin ? { as_admin: true as const } : {}) };
}

/** The space, for something only its owners do; refused to anyone else in it, and unknown to those who are not. */
async function owned(viewer: Viewer, id: string, o: { gone?: boolean } = {}): Promise<Space> {
  const s = await spaceFor(viewer, id, o);
  if (!s) throw new SpaceRefusal('missing');
  if (s.role !== 'owner') throw new SpaceRefusal('owner');
  return s;
}

/** A space whoever is in it, for what an administrator does about spaces. */
async function anySpace(id: string, o: { gone?: boolean } = {}): Promise<{ name: string; removed_at: Date | null }> {
  const [s] = await sql<{ name: string; removed_at: Date | null }[]>`
    select name, removed_at from collections where id = ${id} and kind = 'space' and (removed_at is null or ${!!o.gone})`;
  if (!s) throw new SpaceRefusal('missing');
  return s;
}

export async function makeSpace(viewer: Viewer, input: { name: string; description?: string }): Promise<Space> {
  if (!(await mayMakeSpaces(viewer))) throw new SpaceRefusal('not_allowed');
  const name = nameOf(input.name);
  const description = (input.description ?? '').trim().slice(0, DESCRIPTION_MOST);
  const { per_person: most } = await spaceRules();
  const id = randomId('col');
  const principals = [`space:${id}`];
  await sql.begin(async (tx) => {
    // One person making two at once is counted as two.
    await tx`select pg_advisory_xact_lock(hashtextextended(${`space:${viewer.userId}`}, 0))`;
    const [mine] = await tx<{ n: number }[]>`
      select count(*)::int as n from space_members m join collections c on c.id = m.space_id
      where m.principal = ${`user:${viewer.userId}`} and m.role = 'owner' and c.removed_at is null`;
    if ((mine?.n ?? 0) >= most) throw new SpaceRefusal('many', { most });
    await tx`insert into audiences (id, key, name, principals) values (${spaceAudience(id)}, ${audienceKey(principals)}, ${name}, ${principals})`;
    // What the agents write in a space is shown as they write it: there is no one here to keep it waiting for.
    await tx`
      insert into collections (id, name, description, audience_id, level, kind, ai_publish)
      values (${id}, ${name}, ${description}, ${spaceAudience(id)}, 0, 'space', 'auto')`;
    await tx`insert into space_members (space_id, principal, role, added_by) values (${id}, ${`user:${viewer.userId}`}, 'owner', ${viewer.userId})`;
    await recordAccessChange(tx, viewer, {
      action: 'space.created',
      subject: { type: 'space', id, name },
      own: true,
      after: { name },
    });
  });
  forgetSpaces();
  return (await spaceFor(viewer, id))!;
}

export async function changeSpace(
  viewer: Viewer,
  id: string,
  change: { name?: string; description?: string },
): Promise<Space> {
  await owned(viewer, id);
  const name = change.name === undefined ? null : nameOf(change.name);
  const description = change.description === undefined ? null : change.description.trim().slice(0, DESCRIPTION_MOST);
  await sql.begin(async (tx) => {
    await tx`
      update collections set name = coalesce(${name}::text, name), description = coalesce(${description}::text, description) where id = ${id}`;
    if (name) await tx`update audiences set name = ${name} where id = ${spaceAudience(id)}`;
  });
  forgetSpaces();
  return (await spaceFor(viewer, id))!;
}

// ───────────────────────── members ─────────────────────────

export interface Member {
  principal: string;
  type: 'user' | 'group';
  name: string;
  /** A person's sign-in name, to tell two of one name apart. */
  login?: string;
  /** How many people a group brings in. */
  people?: number;
  role: SpaceRole;
}

export async function membersOf(spaceId: string): Promise<Member[]> {
  const rows = await sql<
    {
      principal: string;
      role: SpaceRole;
      user_name: string | null;
      login: string | null;
      group_name: string | null;
      people: number;
    }[]
  >`
    select m.principal, m.role, u.name as user_name, u.login, g.name as group_name,
           (select count(*)::int from group_members gm where gm.group_id = g.id) as people
    from space_members m
    left join users u on m.principal = 'user:' || u.id left join groups g on m.principal = 'group:' || g.id
    where m.space_id = ${spaceId} and (u.id is not null or g.id is not null)
    order by m.added_at, m.principal`;
  return rows
    .map((r) => ({
      principal: r.principal,
      type: r.login === null ? ('group' as const) : ('user' as const),
      name: r.user_name ?? r.group_name ?? '',
      ...(r.login === null ? { people: r.people } : { login: r.login }),
      role: r.role,
    }))
    .sort((a, b) => RANK[a.role] - RANK[b.role]);
}

/** Whom this person may ask in, by the beginning of a word of their name or of their sign-in name; the groups they are in themselves. */
export async function findPeople(viewer: Viewer, q: string, limit = 8): Promise<Array<Omit<Member, 'role'>>> {
  const asked = q.trim().toLowerCase();
  if (!asked || viewer.guest) return [];
  const like = `${asked.replace(/[\\%_]/g, '\\$&')}%`;
  const users = await sql<{ id: string; name: string; login: string }[]>`
    select id, name, login from users
    where not disabled and id <> ${viewer.userId} and (lower(name) like ${like} or lower(name) like ${`% ${like}`} or lower(login) like ${like})
    order by lower(name) like ${like} desc, name, login limit ${limit}`;
  const groups = await sql<{ id: string; name: string; people: number }[]>`
    select g.id, g.name, (select count(*)::int from group_members gm where gm.group_id = g.id) as people from groups g
    where (lower(g.name) like ${like} or lower(g.name) like ${`% ${like}`}) and (${viewer.isAdmin} or 'group:' || g.id = any(${viewer.principals}))
    order by g.name limit ${limit}`;
  return [
    ...groups.map((g) => ({ principal: `group:${g.id}`, type: 'group' as const, name: g.name, people: g.people })),
    ...users.map((u) => ({ principal: `user:${u.id}`, type: 'user' as const, name: u.name, login: u.login })),
  ].slice(0, limit);
}

/** A space always has an owner: the last one cannot be made less, or leave. Asked inside the transaction that would. */
async function keepsAnOwner(tx: Tx, id: string, except: string): Promise<void> {
  const [other] = await tx`
    select 1 from space_members m join users u on m.principal = 'user:' || u.id
    where m.space_id = ${id} and m.role = 'owner' and m.principal <> ${except} and not u.disabled limit 1`;
  if (!other) throw new SpaceRefusal('last_owner');
}

/** Ask somebody in, or change what they may do. */
export async function setMember(
  viewer: Viewer,
  id: string,
  principal: string,
  role: SpaceRole,
  /** An administrator giving a space whose owner has left to somebody (api/spaces.ts). */
  o: { asAdmin?: boolean } = {},
): Promise<Member[]> {
  const space = o.asAdmin && viewer.isAdmin ? await anySpace(id) : await owned(viewer, id);
  const [type, ref] = [principal.slice(0, principal.indexOf(':')), principal.slice(principal.indexOf(':') + 1)];
  const [who] =
    type === 'user'
      ? await sql<{ name: string }[]>`select name from users where id = ${ref} and not disabled`
      : type === 'group'
        ? await sql<{ name: string }[]>`
            select name from groups where id = ${ref} and (${viewer.isAdmin} or ${principal} = any(${viewer.principals})
              or exists (select 1 from space_members where space_id = ${id} and principal = ${principal}))`
        : [];
  if (!who) throw new SpaceRefusal('nobody');
  // A group's members come and go by an administrator's hand: a space belongs to people.
  if (type === 'group' && role === 'owner') throw new SpaceRefusal('group_owner');
  await sql.begin(async (tx) => {
    await tx`select 1 from collections where id = ${id} for update`;
    if (role !== 'owner') await keepsAnOwner(tx, id, principal);
    await tx`
      insert into space_members (space_id, principal, role, added_by) values (${id}, ${principal}, ${role}, ${viewer.userId})
      on conflict (space_id, principal) do update set role = excluded.role`;
    await recordAccessChange(tx, viewer, {
      action: 'space.member_set',
      subject: { type: 'space', id, name: space.name },
      own: principal === `user:${viewer.userId}`,
      after: { member: who.name, role },
    });
  });
  forgetSpaces();
  return membersOf(id);
}

/** Take somebody out, or leave. */
export async function dropMember(viewer: Viewer, id: string, principal: string): Promise<void> {
  const self = principal === `user:${viewer.userId}`;
  const space = await spaceFor(viewer, id);
  if (!space) throw new SpaceRefusal('missing');
  if (space.role !== 'owner' && !self) throw new SpaceRefusal('owner');
  const who = (await membersOf(id)).find((m) => m.principal === principal)?.name ?? principal;
  await sql.begin(async (tx) => {
    await tx`select 1 from collections where id = ${id} for update`;
    await keepsAnOwner(tx, id, principal);
    const gone = await tx`delete from space_members where space_id = ${id} and principal = ${principal} returning 1`;
    if (gone.length === 0) throw new SpaceRefusal('nobody');
    await recordAccessChange(tx, viewer, {
      action: 'space.member_removed',
      subject: { type: 'space', id, name: space.name },
      own: self,
      before: { member: who },
    });
  });
  forgetSpaces();
}

// ───────────────────────── taking a space away ─────────────────────────

/** Take a space away: closed to everyone at once, kept as long as the trash keeps things, then gone (spaces/remove.ts). */
export async function removeSpace(viewer: Viewer, id: string, o: { asAdmin?: boolean } = {}): Promise<void> {
  const asAdmin = !!o.asAdmin && viewer.isAdmin;
  const space = asAdmin ? await anySpace(id) : await owned(viewer, id);
  await sql.begin(async (tx) => {
    await tx`update collections set removed_at = now(), removed_by = ${viewer.userId} where id = ${id}`;
    await recordAccessChange(tx, viewer, {
      action: 'space.removed',
      subject: { type: 'space', id, name: space.name },
      own: !asAdmin,
    });
  });
  forgetSpaces();
}

export async function restoreSpace(
  viewer: Viewer,
  id: string,
  o: { asAdmin?: boolean } = {},
): Promise<Space | undefined> {
  const asAdmin = !!o.asAdmin && viewer.isAdmin;
  const space = asAdmin ? await anySpace(id, { gone: true }) : await owned(viewer, id, { gone: true });
  if (space.removed_at)
    await sql.begin(async (tx) => {
      await tx`update collections set removed_at = null, removed_by = null where id = ${id} and removed_at is not null`;
      await recordAccessChange(tx, viewer, {
        action: 'space.restored',
        subject: { type: 'space', id, name: space.name },
        own: !asAdmin,
      });
    });
  forgetSpaces();
  return spaceFor(viewer, id);
}

/** The space a page or a source is of, where this person may go into it: for an address that does not name the space. */
export async function spaceHolding(
  viewer: Viewer,
  guard: { required_audiences: string[] },
): Promise<string | undefined> {
  const [only] = guard.required_audiences;
  if (!only || guard.required_audiences.length !== 1 || !only.startsWith(spaceAudience(''))) return undefined;
  const id = only.slice(spaceAudience('').length);
  const inside = await enterSpace(viewer, id);
  return inside && canSee(inside, { required_audiences: guard.required_audiences, level: 0 }) ? id : undefined;
}
