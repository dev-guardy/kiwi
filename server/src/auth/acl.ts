import { config } from '../config.ts';
import { sql, type Tx } from '../db.ts';
import { defaultLocale, translator } from '../i18n/index.ts';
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
 * - A viewer is reduced to: the set of audience ids they satisfy, and a clearance.
 *   `canSee` is then a subset test plus a level comparison. The same test is pushed
 *   into the search engine as a filter, so results are never fetched and then hidden.
 */

export const ALL_AUDIENCE_ID = 'aud_all';

export interface Viewer {
  userId: string;
  login: string;
  name: string;
  isAdmin: boolean;
  clearance: number;
  principals: string[];
  /** Ids of every audience this viewer satisfies. */
  audiences: string[];
  /** Not signed in. Holds only the principal "all", at clearance 0. */
  guest?: boolean;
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
  if (item.level > viewer.clearance) return false;
  if (item.required_audiences.length === 0) return false; // no rule means no access (fail closed)
  for (const a of item.required_audiences) if (!viewer.audiences.includes(a)) return false;
  return true;
}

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
  const auds = await sql<{ id: string }[]>`select id from audiences where principals && ${principals}`;
  return {
    userId: u.id,
    login: u.login,
    name: u.name,
    isAdmin: u.is_admin,
    clearance: u.clearance,
    principals,
    audiences: auds.map((a) => a.id),
  };
}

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
  const required = [...new Set(sources.map((s) => s.audience_id))].sort();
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
    const readable = evidenceSources.filter((s) => vc.audiences.includes(s.audience_id) && s.level <= vc.clearance);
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

/** Distinct reader classes among enabled users, for variant planning. */
export async function loadViewerClasses(): Promise<Array<{ audiences: string[]; clearance: number; users: number }>> {
  const rows = await sql<{ audiences: string[]; clearance: number; users: number }[]>`
    with p as (
      select u.id, u.clearance,
             array['all', 'members', 'user:' || u.id] || coalesce(array_agg('group:' || gm.group_id) filter (where gm.group_id is not null), '{}') as principals
      from users u left join group_members gm on gm.user_id = u.id
      where not u.disabled group by u.id
    ), a as (
      select p.id, p.clearance,
             coalesce((select array_agg(au.id order by au.id) from audiences au where au.principals && p.principals), '{}') as audiences
      from p
    )
    select audiences, clearance, count(*)::int as users from a group by audiences, clearance`;
  if (!config.guestAccess) return rows;
  // Guests are a class of reader too: a page spanning open and members-only material needs a version they can read.
  const guest = await guestViewer();
  const key = [...guest.audiences].sort().join('+');
  const same = rows.find((r) => r.clearance === 0 && [...r.audiences].sort().join('+') === key);
  if (same) same.users += 1;
  else rows.push({ audiences: guest.audiences, clearance: 0, users: 1 });
  return rows;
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
