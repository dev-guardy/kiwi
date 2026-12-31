/**
 * What a person is told (notifications, migration 050): an old question of theirs that new material answers, files they
 * put into a space that can be used now, a space they were asked into, and the like. A notification carries the permission of what it speaks of and is shown only to the person while they may read
 * it; it says where to go and what happened, in facts the app words in the reader's language.
 */
import { canSee, type Guarded, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';
import { spacesOf } from '../spaces/store.ts';

export const NOTIFICATION_KINDS = [
  'evidence_found',
  'answered',
  'space_ready',
  'space_asked',
  'space_removed',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export interface NotificationFacts {
  /** Where to go: an address in the app. */
  path: string;
  /** How long the question waited, in days. */
  days?: number;
  /** The source that answered it, by its title. */
  source?: string;
  /** The agent that answered, or the person who asked them in or took their space away. */
  by?: string;
  /** Files of a space that can be used now, and those that could not be read. */
  files?: number;
  failed?: number;
}

/** Tell a person something. A user that is not there (an agent, a deleted account) is told nothing. */
export async function notify(n: {
  userId: string;
  kind: NotificationKind;
  subjectType: 'page' | 'thread' | 'space';
  subjectId: string;
  title: string;
  facts: NotificationFacts;
  guard: Guarded;
}): Promise<void> {
  await sql`
    insert into notifications (user_id, kind, subject_type, subject_id, title, facts, required_audiences, level)
    select ${n.userId}, ${n.kind}, ${n.subjectType}, ${n.subjectId}, ${n.title}, ${sql.json(n.facts as never)},
           ${n.guard.required_audiences}, ${n.guard.level}
    where exists (select 1 from users where id = ${n.userId})`;
}

export interface NotificationView {
  id: number;
  kind: NotificationKind;
  subject_type: string;
  subject_id: string;
  title: string;
  facts: NotificationFacts;
  created_at: Date;
  read: boolean;
}

/** A person's notifications, newest first, those they may no longer read left out; and how many are unread. */
export async function notificationsOf(
  viewer: Viewer,
  limit = 30,
): Promise<{ items: NotificationView[]; unread: number }> {
  if (viewer.guest || !viewer.userId) return { items: [], unread: 0 };
  const rows = await sql<(NotificationView & Guarded & { read_at: Date | null })[]>`
    select id::int, kind, subject_type, subject_id, title, facts, created_at, read_at, required_audiences, level
    from notifications where user_id = ${viewer.userId} order by created_at desc limit ${Math.min(100, limit * 2)}`;
  // What is in a space is read inside it, so its audience is nobody's out here: who is in it is asked instead.
  const spaces = rows.some((r) => r.subject_type === 'space') ? await spacesOf(viewer) : [];
  const [open, gone] = [false, true].map(
    (away) => new Set(spaces.filter((s) => !!s.removed_at === away).map((s) => s.id)),
  );
  const seen = rows.filter((r) =>
    // That a space was taken away is news while it is: once it is back, or gone for good, there is nothing to go to.
    r.subject_type === 'space' ? (r.kind === 'space_removed' ? gone! : open!).has(r.subject_id) : canSee(viewer, r),
  );
  return {
    items: seen
      .slice(0, limit)
      .map(({ required_audiences: _a, level: _l, read_at, ...n }) => ({ ...n, read: !!read_at })),
    unread: seen.filter((r) => !r.read_at).length,
  };
}

/** Mark a person's notifications read: these, or all of them. */
export async function markRead(viewer: Viewer, ids: number[] | 'all'): Promise<number> {
  if (viewer.guest || !viewer.userId) return 0;
  const rows =
    ids === 'all'
      ? await sql`update notifications set read_at = now() where user_id = ${viewer.userId} and read_at is null returning id`
      : await sql`update notifications set read_at = now() where user_id = ${viewer.userId} and id = any(${ids}) and read_at is null returning id`;
  return rows.length;
}
