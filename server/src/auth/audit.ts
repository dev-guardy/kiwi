/**
 * Who changed who may read what, and when (migrations/037_access_audit.sql).
 *
 * An administrator decides who reads what: accounts, their clearance and groups, the groups and
 * their members, the readers of each collection, the security groups of each source, and passwords. Each such change is recorded here
 * with who made it, in the transaction that makes it, so a change is never without its record. So is what people do with
 * the way into their own account: a new password, and the tokens they make for their tools.
 *
 * An administrator may change their own rights: add themselves to a group or to a collection's
 * readers, raise their own clearance. Forbidding it would not stop it (the same administrator can
 * make another account an administrator, or reset someone's password and sign in as them), so it
 * is recorded instead, marked as their own (`own`), and the list can be asked for those alone.
 */
import { sql, type Tx } from '../db.ts';
import type { Viewer } from './acl.ts';

export type AccessAction =
  | 'user.created'
  | 'user.changed'
  | 'user.password_reset'
  | 'user.token_made'
  | 'user.token_revoked'
  | 'group.created'
  | 'group.renamed'
  | 'group.deleted'
  | 'group.members_added'
  | 'group.member_removed'
  | 'collection.created'
  | 'collection.changed'
  | 'document.secured'
  | 'document.shown'
  | 'document.kept_back'
  | 'space.created'
  | 'space.member_set'
  | 'space.member_removed'
  | 'space.removed'
  | 'space.restored';

export type AccessSubject = 'user' | 'group' | 'collection' | 'document' | 'space';
export const ACCESS_SUBJECTS: readonly AccessSubject[] = ['user', 'group', 'collection', 'document', 'space'];

export interface AccessChange {
  action: AccessAction;
  subject: { type: AccessSubject; id: string; name: string };
  /** The change was to the actor's own rights. */
  own: boolean;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}

/** Record one change, inside the transaction that makes it. */
export async function recordAccessChange(
  tx: Tx | typeof sql,
  actor: Pick<Viewer, 'userId' | 'login'>,
  change: AccessChange,
): Promise<void> {
  await tx`
    insert into access_changes (actor_id, actor_login, action, subject_type, subject_id, subject_name, own, before, after)
    values (${actor.userId || null}, ${actor.login}, ${change.action}, ${change.subject.type}, ${change.subject.id}, ${change.subject.name}, ${change.own},
            ${change.before ? tx.json(change.before as never) : null}, ${change.after ? tx.json(change.after as never) : null})`;
}

/**
 * Whether a person reads a collection with these readers and this level. Used to tell whether
 * changing a collection's readers changed the actor's own right to read it.
 */
export const readsWith = (actor: Viewer, readers: { principals: string[]; level: number }): boolean =>
  !!actor.readsAll ||
  (actor.clearance >= readers.level && readers.principals.some((p) => actor.principals.includes(p)));

export interface AccessChangeRow {
  id: string;
  at: Date;
  actor: { id: string | null; login: string; name: string | null };
  action: AccessAction;
  subject: { type: AccessSubject; id: string; name: string };
  own: boolean;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

export interface AccessChangeFilter {
  subjectType?: AccessSubject;
  subjectId?: string;
  actorId?: string;
  /** Only changes administrators made to their own rights. */
  own?: boolean;
}

/** Changes newest first, a page at a time, with how many match. */
export async function accessChanges(
  filter: AccessChangeFilter,
  page: { size: number; offset: number },
): Promise<{ changes: AccessChangeRow[]; total: number }> {
  const where = sql`
    ${filter.subjectType ? sql`x.subject_type = ${filter.subjectType}` : sql`true`}
    and ${filter.subjectId ? sql`x.subject_id = ${filter.subjectId}` : sql`true`}
    and ${filter.actorId ? sql`x.actor_id = ${filter.actorId}` : sql`true`}
    and ${filter.own ? sql`x.own` : sql`true`}`;
  const [rows, [count]] = await Promise.all([
    sql<
      Array<
        Omit<AccessChangeRow, 'actor' | 'subject'> & {
          actor_id: string | null;
          actor_login: string;
          actor_name: string | null;
          subject_type: AccessSubject;
          subject_id: string;
          subject_name: string;
        }
      >
    >`
      select x.id::text as id, x.at, x.actor_id, x.actor_login, u.name as actor_name, x.action, x.subject_type, x.subject_id, x.subject_name, x.own, x.before, x.after
      from access_changes x left join users u on u.id = x.actor_id
      where ${where} order by x.at desc, x.id desc limit ${page.size} offset ${page.offset}`,
    sql<{ n: number }[]>`select count(*)::int as n from access_changes x where ${where}`,
  ]);
  return {
    changes: rows.map((r) => ({
      id: r.id,
      at: r.at,
      actor: { id: r.actor_id, login: r.actor_login, name: r.actor_name },
      action: r.action,
      subject: { type: r.subject_type, id: r.subject_id, name: r.subject_name },
      own: r.own,
      before: r.before,
      after: r.after,
    })),
    total: count?.n ?? 0,
  };
}
