/**
 * Settings an administrator changes while the service runs. Everything else is
 * configuration read at start (config.ts). A value is read from the database at
 * most every few seconds per process, so a change reaches every process quickly
 * without a query on each request.
 */
import { sql, type Tx } from './db.ts';

const TTL_MS = 3000;
const cache = new Map<string, { value: unknown; at: number }>();

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return (hit.value ?? fallback) as T;
  const [row] = await sql<{ value: T }[]>`select value from settings where key = ${key}`;
  cache.set(key, { value: row ? row.value : null, at: Date.now() });
  return row ? row.value : fallback;
}

/** A key whose value could be a secret is recorded as changed, never with its values (migrations/038_settings_changes.sql). */
export const secretSetting = (key: string): boolean => /secret|token|password|(?:^|[._-])(?:api[._-]?)?key$/i.test(key);

/** What a setting is changed to; `undefined` takes it away. */
type Change = readonly [key: string, value: unknown];

/** One change inside a transaction of the caller's, recorded with it. Once that is committed, `forgetSetting` has this process read it anew. */
export async function changeSetting(tx: Tx, [key, value]: Change, by: string | null): Promise<void> {
  const gone = value === undefined;
  const json = gone ? null : tx.json(value as never);
  const [old] = await tx<{ value: unknown; same: boolean }[]>`
    select value, value = ${json}::jsonb as same from settings where key = ${key} for update`;
  if (gone) {
    if (!old) return;
    await tx`delete from settings where key = ${key}`;
  } else
    await tx`
      insert into settings (key, value, updated_by) values (${key}, ${json}, ${by})
      on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()`;
  if (old?.same) return;
  const hide = secretSetting(key);
  await tx`
    insert into settings_changes (key, actor_id, actor_login, actor_name, before, after, redacted)
    select ${key}, ${by}, u.login, u.name, ${hide || !old ? null : tx.json(old.value as never)}, ${hide ? null : json}, ${hide}
    from (select 1) one left join users u on u.id = ${by}`;
}

/**
 * Change settings that belong together, and record each change with who made it and the value before, in one
 * transaction (settings_changes): nobody reads one of them new and another old. Saving the value a setting already has
 * records nothing.
 */
export async function setSettings(changes: readonly Change[], by: string | null): Promise<void> {
  await sql.begin(async (tx) => {
    for (const change of changes) await changeSetting(tx, change, by);
  });
  const at = Date.now();
  for (const [key, value] of changes) cache.set(key, { value: value ?? null, at });
}

export const forgetSetting = (key: string): void => void cache.delete(key);

export const setSetting = (key: string, value: unknown, by: string | null): Promise<void> =>
  setSettings([[key, value]], by);

/**
 * Who may add files. Administrators always. An administrator opens it to members in one of two ways:
 * 'unsorted', members hand files in to what is not filed yet and the agents file them, with nothing else of the
 * drive theirs to change; or 'members', members add files anywhere and change the drive as administrators do.
 */
export const UPLOAD_BY = ['admins', 'unsorted', 'members'] as const;
export type UploadBy = (typeof UPLOAD_BY)[number];

export async function uploadBy(): Promise<UploadBy> {
  const v = await getSetting<UploadBy>('upload.by', 'admins');
  return UPLOAD_BY.includes(v) ? v : 'admins';
}

/** Whether this person may add files anywhere in a collection they read, and change its drive (folders, moves, the trash). */
export async function mayUpload(viewer: { isAdmin: boolean; guest?: boolean; space?: unknown }): Promise<boolean> {
  if (viewer.isAdmin) return true;
  if (viewer.guest || viewer.space) return false; // in a space, its members' roles decide (auth/acl.ts, inSpace)
  return (await uploadBy()) === 'members';
}

/**
 * Whether this person may hand files in to a collection they read: loose among what is not filed yet, or into a
 * folder made for handing files in. Whoever may upload may; with 'unsorted', so may every member.
 */
export async function mayHandIn(viewer: { isAdmin: boolean; guest?: boolean; space?: unknown }): Promise<boolean> {
  if (viewer.isAdmin) return true;
  if (viewer.guest || viewer.space) return false;
  return (await uploadBy()) !== 'admins';
}

/**
 * What an administrator reads. 'all' (unless set): every source and everything written from them, whichever groups they
 * are marked with. 'own': what any person in the same groups at the same level reads, no more.
 */
export const ADMINS_READ = ['all', 'own'] as const;
export type AdminsRead = (typeof ADMINS_READ)[number];
export const ADMINS_READ_KEY = 'access.admins';

export async function adminsRead(): Promise<AdminsRead> {
  return (await getSetting<AdminsRead>(ADMINS_READ_KEY, 'all')) === 'own' ? 'own' : 'all';
}

/**
 * Who may edit pages by hand: administrators, on the pages they can read. Everyone else says what they see in a comment,
 * and the agents check it against the sources and correct the page (social/comments.ts). `edit.by` once let members
 * edit; it is read no more.
 */
export type EditBy = 'admins';

export async function editBy(): Promise<EditBy> {
  return 'admins';
}

export async function mayEdit(viewer: { isAdmin: boolean; guest?: boolean; userId?: string | null }): Promise<boolean> {
  if (viewer.guest || !viewer.userId) return false;
  return viewer.isAdmin;
}

/**
 * Whether what the agents write is published at once ('auto', the default) or held for a person
 * to approve ('review'). A collection or a page may ask for more care than this (compile/proposals.ts).
 */
export type AiPublish = 'auto' | 'review';
export const AI_PUBLISH_KEY = 'ai.publish';

export async function aiPublish(): Promise<AiPublish> {
  return (await getSetting<AiPublish>(AI_PUBLISH_KEY, 'auto')) === 'review' ? 'review' : 'auto';
}

/**
 * Who may let an important change through (one the editor profiles' rules flag: a new page across
 * documents, cited claims removed, many claims touched, a disagreement, a change of scope or
 * attribution). 'self': the author's own checks may (as for any change); 'other': only after an
 * agent of another perspective reviewed and resolved it, else a person; 'person': always a person.
 * A page, collection or wiki in 'review' holds every change for a person whatever this says.
 */
export type ImportantPublish = 'self' | 'other' | 'person';
export const IMPORTANT_PUBLISH_KEY = 'ai.publish.important';

export async function importantPublish(): Promise<ImportantPublish> {
  const v = await getSetting<ImportantPublish>(IMPORTANT_PUBLISH_KEY, 'self');
  return v === 'other' || v === 'person' ? v : 'self';
}

/**
 * What becomes of a change the agents could not settle between themselves: a review that ended
 * with a claim still disputed or that ran out of its rounds, tokens or time, and a draft too many
 * of whose lines the verifier could not support. 'publish' (the default): what is disputed or
 * unverified is taken out and kept with the revision for an administrator to read, and the rest,
 * every line of which passed the author's verifier, is published (review/settle.ts). 'person':
 * the proposal waits until a person decides, as it did before this setting existed. A wiki that
 * nobody reviews by hand otherwise fills with proposals that never publish.
 *
 * It widens nothing: a page, collection or wiki in 'review', an agent that may only propose, and
 * 'other' or 'person' for important changes (ai.publish.important) hold what they held.
 */
export type UnsettledPublish = 'publish' | 'person';
export const UNSETTLED_PUBLISH_KEY = 'ai.publish.unsettled';

export async function unsettledPublish(): Promise<UnsettledPublish> {
  return (await getSetting<UnsettledPublish>(UNSETTLED_PUBLISH_KEY, 'publish')) === 'person' ? 'person' : 'publish';
}

/**
 * Who may approve what is held for review: people only ('people', the default), or also an
 * agent reviewing from another perspective than the author's ('other_perspective'). This is the
 * one place the rule is kept; every approval path asks `agentMayApprove`. An agent never
 * approves its own work, whatever this says.
 */
export type AiApproval = 'people' | 'other_perspective';
export const AI_APPROVAL_KEY = 'ai.approval';

export async function aiApproval(): Promise<AiApproval> {
  return (await getSetting<AiApproval>(AI_APPROVAL_KEY, 'people')) === 'other_perspective'
    ? 'other_perspective'
    : 'people';
}

/**
 * Whether an agent may approve a proposal: only after a review that passed, and only when the
 * reviewing profile is not the author's. A person's approval needs none of this (api/review.ts
 * checks that they may edit). What else it takes depends on why the proposal waits (`heldFor`):
 *
 *   'review'     the page, its collection or the wiki holds changes for review: only under
 *                'other_perspective' (ai.approval).
 *   'important'  the page publishes by itself, and the change waited only because it is important
 *                (review/importance.ts): unless 'person' (ai.publish.important), the passed review
 *                of another perspective is what the policy asked for.
 *   'propose'    the author's profile publishes nothing by itself (its tools): never an agent.
 *   'person'     the writing itself sent it to a person (too many of its lines could not be
 *                verified, compile/claims.ts): never an agent, whatever a review found.
 */
export async function agentMayApprove(p: {
  authorProfileId: string | null;
  reviewerProfileId: string | null;
  reviewPassed: boolean;
  heldFor?: 'review' | 'important' | 'propose' | 'person';
}): Promise<boolean> {
  if (!p.reviewPassed || !p.reviewerProfileId || p.reviewerProfileId === p.authorProfileId) return false;
  const held = p.heldFor ?? 'review';
  if (held === 'propose' || held === 'person') return false;
  if (held === 'important') return (await importantPublish()) !== 'person';
  return (await aiApproval()) === 'other_perspective';
}
