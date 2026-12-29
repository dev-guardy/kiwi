import { config } from '../config.ts';
import { sql, type Tx } from '../db.ts';
import { defaultLocale, translator } from '../i18n/index.ts';
import { adminsRead } from '../settings.ts';
import { randomId, shortHash } from '../util/ids.ts';

/**
 * Permission model.
 *
 * - A source document has one audience (an OR-list of principals) and a level.
 * - Anything derived from sources requires ALL audiences of ALL sources that were
 *   shown to the model that produced it, and takes the highest level among them.
 *   The rule is computed from the inputs of the model call, never from what the
 *   model chose to cite.
 * - Principals: "all" (everyone the server answers: signed-in users, and guests when
 *   guest access is on), "members" (anyone signed in), "group:<id>", "user:<id>".
 * - An administrator reads everything unless the setting says they read as anyone else does (settings.ts, adminsRead):
 *   they are then given every audience there is, so that the one test below holds for them too. The agents never read
 *   as an administrator: they read as the classes of reader the groups make (loadViewerClasses).
 * - A space (spaces/, migrations/062_spaces.sql) is a wiki apart from the one everybody reads. Its audience names the
 *   space itself, and nobody holds it by being who they are, an administrator who reads everything no more than anyone:
 *   a request made inside the space is given a viewer who holds that audience and no other (inSpace). So what is in a
 *   space is never among the wiki's own, and what is in the wiki never among a space's.
 * - A source may be worked from and not shown (keptAudience): it is given an audience of its own, which whoever brought
 *   it in and an administrator who reads everything hold, so every place that shows a source keeps it back by the one
 *   test below. What is written from it is for the readers it would have had (readersOf).
 * - A viewer is reduced to: the set of audience ids they satisfy, and a clearance.
 *   `canSee` is then a subset test plus a level comparison. The same test is pushed
 *   into the search engine as a filter, so results are never fetched and then hidden.
 */

export const ALL_AUDIENCE_ID = 'aud_all';

/** Above any level a source can have (an integer column): the clearance of an administrator who reads everything. */
const EVERY_LEVEL = 2_147_483_647;

/** What the id of a space's audience begins with: told from the wiki's own without looking it up. */
const SPACE_AUDIENCE = 'spa_';
/** The audience of everything in a space (spaces/store.ts makes it with the space). */
export const spaceAudience = (spaceId: string): string => `${SPACE_AUDIENCE}${spaceId}`;
export const ofSpace = (audience: string): boolean => audience.startsWith(SPACE_AUDIENCE);
/** The same in a query, for a column of required audiences: rows that are the wiki's own. */
export const notOfSpace = (column: string) =>
  sql`not exists (select 1 from unnest(${sql(column)}) x where left(x, ${SPACE_AUDIENCE.length}) = ${SPACE_AUDIENCE})`;

/** What the id of the audience of a source that is not shown begins with; the readers of what is written from it stand last. */
const KEPT = 'kept:';
export const isKept = (audience: string): boolean => audience.startsWith(KEPT);
/** Those who may read what is written from a source of this audience (in SQL: readers_of, migrations/071_originals.sql). */
export const readersOf = (audience: string): string =>
  isKept(audience) ? audience.slice(audience.lastIndexOf(':') + 1) : audience;

/**
 * SQL fragment: the sources (alias `d`) that are shown to their readers, and not only worked from. Beside the read rule
 * wherever something written from a source names it, quotes it or leads to it: that reads the same to all (api/kept.ts).
 */
export const SHOWN = sql`(d.audience_id = readers_of(d.audience_id))`;

/** The audience of a source that is worked from and not shown: whoever brought it in, if anyone did, and nobody else. */
export async function keptAudience(readers: string, by: string | null, tx: Tx | typeof sql = sql): Promise<string> {
  const id = `${KEPT}${by ?? ''}:${readersOf(readers)}`;
  await tx`insert into audiences (id, key, name, principals) values (${id}, ${audienceKey([id])}, '', ${by ? [`user:${by}`] : ['nobody']})
           on conflict do nothing`;
  return id;
}
/** The audience a source has when its readers change: kept back as before, or not. */
export const withReaders = async (audience: string, readers: string, tx: Tx | typeof sql = sql): Promise<string> =>
  isKept(audience) ? keptAudience(readers, audience.split(':')[1] || null, tx) : readers;

/** What a member of a space may do in it: all of it and who is in it; add, change and take away; read. */
export type SpaceRole = 'owner' | 'editor' | 'reader';

export interface Viewer {
  userId: string;
  login: string;
  name: string;
  isAdmin: boolean;
  clearance: number;
  principals: string[];
  /** Ids of every audience this viewer satisfies. */
  audiences: string[];
  /** An administrator where administrators read everything (settings.ts, adminsRead): holds every audience, at every level. */
  readsAll?: boolean;
  /** Reads for an assistant (shownOnly): no source that is not shown, whoever it reads for. */
  shownOnly?: boolean;
  /** Not signed in. Holds only the principal "all", at clearance 0. */
  guest?: boolean;
  /** The request is made inside this space: the viewer holds its audience and no other (inSpace). */
  space?: { id: string; name: string; role: SpaceRole };
}

/**
 * A person's name as this viewer is shown it. A guest (not signed in) is not told who wrote,
 * approved or decided what: the interface says "an editor" in its place. Agents keep their
 * profile names; they are not people.
 */
export const nameShown = (viewer: Viewer, name: string | null | undefined): string | null =>
  viewer.guest ? null : (name ?? null);

export interface Guarded {
  required_audiences: string[];
  level: number;
}

export function canSee(viewer: Viewer, item: Guarded): boolean {
  if (item.required_audiences.length === 0) return false; // no rule means no access (fail closed)
  // An audience made since this viewer was looked up is theirs too. What is in a space is read inside it, by them as well.
  if (viewer.readsAll) return !item.required_audiences.some((a) => ofSpace(a) || (viewer.shownOnly && isKept(a)));
  if (item.level > viewer.clearance) return false;
  for (const a of item.required_audiences) if (!viewer.audiences.includes(a)) return false;
  return true;
}

/**
 * The same reader without the sources that are not shown. What an assistant is given goes on into its answers, and
 * those may be read by anyone: the original is opened in the drive, by those who may, and nowhere else.
 */
export const shownOnly = (viewer: Viewer): Viewer => ({
  ...viewer,
  audiences: viewer.audiences.filter((a) => !isKept(a)),
  shownOnly: true,
});

/**
 * Whether what this viewer may read is kept from others: a list says so beside it, so that nobody passes on what they
 * took for everybody's. In a space everything is its members' alone, which is said once, of the space.
 */
export const isRestricted = (viewer: Viewer, item: Guarded): boolean =>
  !viewer.space && (item.level > 0 || item.required_audiences.some((a) => a !== ALL_AUDIENCE_ID));
/** The same in a query, for a row called `alias` that carries required_audiences and level. */
export const restrictedIn = (viewer: Viewer, alias: string) =>
  sql`(${!viewer.space}::boolean and (${sql(alias)}.level > 0 or not ${sql(alias)}.required_audiences <@ ${[ALL_AUDIENCE_ID]}::text[]))`;

export function audienceKey(principals: string[]): string {
  return shortHash([...new Set(principals)].sort().join('\n'), 24);
}

export async function ensureAudience(principals: string[], name: string, tx: Tx | typeof sql = sql): Promise<string> {
  const list = [...new Set(principals)].sort();
  if (list.length === 0) throw new Error('an audience needs at least one principal');
  if (list.length === 1 && list[0] === 'all') {
    await tx`insert into audiences (id, key, name, principals) values (${ALL_AUDIENCE_ID}, ${audienceKey(list)}, ${name}, ${list})
             on conflict do nothing`;
    return ALL_AUDIENCE_ID;
  }
  const key = audienceKey(list);
  const rows = await tx<{ id: string }[]>`
    insert into audiences (id, key, name, principals) values (${randomId('aud')}, ${key}, ${name}, ${list})
    on conflict (key) do update set key = excluded.key returning id`;
  return rows[0]!.id;
}

export async function loadViewer(userId: string): Promise<Viewer | undefined> {
  const [u] = await sql<
    { id: string; login: string; name: string; is_admin: boolean; clearance: number; disabled: boolean }[]
  >`
    select id, login, name, is_admin, clearance, disabled from users where id = ${userId}`;
  if (!u || u.disabled) return undefined;
  const groups = await sql<{ group_id: string }[]>`select group_id from group_members where user_id = ${userId}`;
  const principals = ['all', 'members', `user:${u.id}`, ...groups.map((g) => `group:${g.group_id}`)];
  const readsAll = u.is_admin && (await adminsRead()) === 'all';
  const auds = await sql<
    { id: string }[]
  >`select id from audiences where ${readsAll ? sql`left(id, ${SPACE_AUDIENCE.length}) <> ${SPACE_AUDIENCE}` : sql`principals && ${principals}`}`;
  return {
    userId: u.id,
    login: u.login,
    name: u.name,
    isAdmin: u.is_admin,
    clearance: readsAll ? EVERY_LEVEL : u.clearance,
    principals,
    audiences: heldOf(auds.map((a) => a.id)),
    ...(readsAll ? { readsAll: true } : {}),
  };
}

/** Whoever brought a source in reads it while they may read what is made of it. */
const heldOf = (ids: string[]): string[] => {
  const own = new Set(ids);
  return ids.filter((id) => !isKept(id) || own.has(readersOf(id)));
};

/**
 * The same person inside a space: they read what is in it and nothing else, and those who may change what is in it are
 * to it what the administrators are to the wiki. What is an administrator's of the wiki itself is not reached from a
 * space, whoever asks (spaces/routes.ts, spaceMay).
 */
export const inSpace = (viewer: Viewer, space: { id: string; name: string; role: SpaceRole }): Viewer => ({
  userId: viewer.userId,
  login: viewer.login,
  name: viewer.name,
  isAdmin: space.role !== 'reader',
  clearance: EVERY_LEVEL,
  principals: [`user:${viewer.userId}`, `space:${space.id}`],
  audiences: [spaceAudience(space.id)],
  space,
});

let guestCache: { at: number; viewer: Viewer } | undefined;

/** Who may read what changed: the guest's audiences are looked up again (api/read-rights.ts). */
export function forgetGuestViewer(): void {
  guestCache = undefined;
}

/** Someone who has not signed in. Only meaningful when guest access is on; callers check that. */
export async function guestViewer(): Promise<Viewer> {
  if (guestCache && Date.now() - guestCache.at < 15_000) return guestCache.viewer;
  const auds = await sql<{ id: string }[]>`select id from audiences where principals && ${['all']}`;
  const viewer: Viewer = {
    userId: '',
    login: '',
    name: translator(defaultLocale())('auth.guest'),
    isAdmin: false,
    clearance: 0,
    principals: ['all'],
    audiences: auds.map((a) => a.id),
    guest: true,
  };
  guestCache = { at: Date.now(), viewer };
  return viewer;
}

/** The permission of something derived from the given source documents. */
export function derivePermission(
  sources: Array<{ audience_id: string; level: number }>,
): Guarded & { variant_key: string } {
  const required = [...new Set(sources.map((s) => readersOf(s.audience_id)))].sort();
  const level = sources.reduce((m, s) => Math.max(m, s.level), 0);
  return { required_audiences: required, level, variant_key: required.join('+') };
}

/**
 * Which variants of a topic to build.
 *
 * With intersection permissions an article written from sources of several
 * audiences is readable only by people who hold all of them. So for a topic whose
 * evidence spans audiences, one article is not enough: each distinct class of
 * reader should get the article built from exactly the evidence they may read.
 *
 * `viewerClasses` is every distinct (audience set, clearance) that exists among
 * users. For each class we take the part of the topic it can read; the distinct
 * non-empty results are the variants. The number is capped, keeping the variants
 * that serve the most users, and always keeping the one built from all evidence.
 */
export function planVariants(
  evidenceSources: Array<{ document_id: string; audience_id: string; level: number }>,
  viewerClasses: Array<{ audiences: string[]; clearance: number; users: number }>,
  maxVariants: number,
): Array<{ variant_key: string; document_ids: string[]; required_audiences: string[]; level: number; users: number }> {
  const variants = new Map<
    string,
    { variant_key: string; document_ids: string[]; required_audiences: string[]; level: number; users: number }
  >();
  const add = (docs: typeof evidenceSources, users: number) => {
    if (docs.length === 0) return;
    const perm = derivePermission(docs);
    const key = `${perm.variant_key}@${perm.level}`;
    const existing = variants.get(key);
    if (existing) existing.users += users;
    else
      variants.set(key, {
        variant_key: key,
        document_ids: docs.map((d) => d.document_id).sort(),
        required_audiences: perm.required_audiences,
        level: perm.level,
        users,
      });
  };
  add(evidenceSources, 0); // the full variant always exists
  for (const vc of viewerClasses) {
    const readable = evidenceSources.filter(
      (s) => vc.audiences.includes(readersOf(s.audience_id)) && s.level <= vc.clearance,
    );
    add(readable, vc.users);
  }
  const fullKey = (() => {
    const p = derivePermission(evidenceSources);
    return `${p.variant_key}@${p.level}`;
  })();
  const sorted = [...variants.values()].sort((a, b) =>
    a.variant_key === fullKey ? -1 : b.variant_key === fullKey ? 1 : b.users - a.users,
  );
  return sorted.slice(0, Math.max(1, maxVariants));
}

/**
 * Distinct reader classes among enabled users, for variant planning and for what the agents read as. A source that is
 * not shown is worked from like any other, so a class holds it where it may read what is written from it.
 */
export async function loadViewerClasses(): Promise<Array<{ audiences: string[]; clearance: number; users: number }>> {
  const rows = await sql<{ audiences: string[]; clearance: number; users: number }[]>`
    with p as (
      select u.id, u.clearance,
             array['all', 'members', 'user:' || u.id] || coalesce(array_agg('group:' || gm.group_id) filter (where gm.group_id is not null), '{}') as principals
      from users u left join group_members gm on gm.user_id = u.id
      where not u.disabled group by u.id
    ), a as (
      select p.id, p.clearance,
             coalesce((select array_agg(au.id order by au.id) from audiences au where au.principals && p.principals and not starts_with(au.id, ${KEPT})), '{}') as audiences
      from p
    )
    select audiences, clearance, count(*)::int as users from a group by audiences, clearance`;
  const kept = (await sql<{ id: string }[]>`select id from audiences where starts_with(id, ${KEPT}) order by id`).map(
    (a) => a.id,
  );
  const working = (list: typeof rows) =>
    kept.length
      ? list.map((r) => ({
          ...r,
          audiences: [...r.audiences, ...kept.filter((k) => r.audiences.includes(readersOf(k)))],
        }))
      : list;
  if (!config.guestAccess) return working(rows);
  // Guests are a class of reader too: a page spanning open and members-only material needs a version they can read.
  const guest = await guestViewer();
  const key = [...guest.audiences].sort().join('+');
  const same = rows.find((r) => r.clearance === 0 && [...r.audiences].sort().join('+') === key);
  if (same) same.users += 1;
  else rows.push({ audiences: guest.audiences, clearance: 0, users: 1 });
  return working(rows);
}

/**
 * SQL fragment: the viewer can read no fuller variant of this article's topic.
 *
 * A concept that spans documents with different audiences is written once per audience
 * set. Someone who may read several of those sees only the one written from the most
 * sources; the others would be the same page with parts missing.
 */
export const fullest = (viewer: Viewer, alias: string) => sql`not exists (
  select 1 from articles fv
  where fv.topic_id = ${sql(alias)}.topic_id and fv.id <> ${sql(alias)}.id and fv.status <> 'retired' and fv.current_revision_id is not null
    and cardinality(fv.required_audiences) > 0 and fv.required_audiences <@ ${viewer.audiences}::text[] and fv.level <= ${viewer.clearance}
    and (cardinality(fv.required_audiences), fv.level) > (cardinality(${sql(alias)}.required_audiences), ${sql(alias)}.level))`;

/** Of several variants of one topic that a viewer may read, the one written from the most sources. */
export function fullestOf<T extends { required_audiences: string[]; level: number }>(variants: T[]): T | undefined {
  return [...variants].sort(
    (x, y) => y.required_audiences.length - x.required_audiences.length || y.level - x.level,
  )[0];
}
