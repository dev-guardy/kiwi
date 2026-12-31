/**
 * What people are told of their spaces, outside them.
 *
 * That the files they put in can be used: reading takes from seconds to minutes and they may well have gone elsewhere,
 * so once nothing in the space is being read any more, each of them is told once for all the files they added since
 * they last looked or were last told, with how many could not be read. Whoever was looking when the last file was done
 * has seen it, and is told nothing. That somebody asked them in, and that an administrator took their space away.
 */
import type { Viewer } from '../auth/acl.ts';
import { sql, withLock } from '../db.ts';
import { notify } from '../knowledge/notify.ts';
import { filesOf, type SpaceFile, underWay } from './files.ts';

/** A person looked at a space in which nothing was being read: they know what is in it. */
export async function sawSpace(userId: string, spaceId: string): Promise<void> {
  await sql`
    insert into space_seen (space_id, user_id, seen_at) values (${spaceId}, ${userId}, now())
    on conflict (space_id, user_id) do update set seen_at = excluded.seen_at`;
  await sql`
    update notifications set read_at = now()
    where user_id = ${userId} and subject_type = 'space' and subject_id = ${spaceId} and read_at is null`;
}

/** When a person last looked at each of their spaces. */
export async function seenSpaces(userId: string): Promise<Map<string, Date>> {
  const rows = await sql<{ space_id: string; seen_at: Date }[]>`
    select space_id, seen_at from space_seen where user_id = ${userId} and seen_at is not null`;
  return new Map(rows.map((r) => [r.space_id, r.seen_at]));
}

/** Files somebody else added, and that can be used, since this person last looked; none for one who never has. */
export const freshFiles = (files: SpaceFile[], userId: string, seen: Date | undefined): number =>
  seen
    ? files.filter(
        (f) => (f.state === 'ready' || f.state === 'partly') && f.added_at > seen && f.added_by_id !== userId,
      ).length
    : 0;

/** Tell everybody whose files have all been read. Answers how many were told. */
export async function tellSettled(): Promise<number> {
  return withLock('spaces-settled', async () => {
    const waiting = await sql<{ space_id: string; name: string; user_id: string; versions: string[] }[]>`
      select c.id as space_id, c.name, v.uploaded_by as user_id, array_agg(v.id) as versions
      from document_versions v left join documents d on d.id = v.document_id
      join collections c on c.id = coalesce(d.collection_id, v.collection_id) and c.kind = 'space' and c.removed_at is null
      left join space_seen s on s.space_id = c.id and s.user_id = v.uploaded_by
      where v.uploaded_by is not null and v.created_at > now() - interval '3 days'
        and v.created_at > coalesce(greatest(s.seen_at, s.told_at), '-infinity')
      group by 1, 2, 3`;
    let told = 0;
    const held = new Map<string, SpaceFile[]>();
    for (const w of waiting) {
      const files = held.get(w.space_id) ?? (await filesOf(w.space_id));
      held.set(w.space_id, files);
      if (files.some(underWay)) continue;
      const theirs = files.filter((f) => w.versions.includes(f.version_id));
      await sql`
        insert into space_seen (space_id, user_id, told_at) values (${w.space_id}, ${w.user_id}, now())
        on conflict (space_id, user_id) do update set told_at = excluded.told_at`;
      // Taken away again before it was read, or an edition a newer one has replaced: nothing to tell.
      if (theirs.length === 0) continue;
      const failed = theirs.filter((f) => f.state === 'failed').length;
      await notify({
        userId: w.user_id,
        kind: 'space_ready',
        subjectType: 'space',
        subjectId: w.space_id,
        title: w.name,
        facts: { path: `/s/${w.space_id}/`, files: theirs.length - failed, ...(failed ? { failed } : {}) },
        guard: { required_audiences: [], level: 0 },
      });
      told++;
    }
    return told;
  });
}

/** Tell a person that they were asked into a space. A group's members are not told one by one. */
export async function tellAsked(by: Viewer, space: { id: string; name: string }, principal: string): Promise<void> {
  if (!principal.startsWith('user:') || principal === `user:${by.userId}`) return;
  await notify({
    userId: principal.slice(5),
    kind: 'space_asked',
    subjectType: 'space',
    subjectId: space.id,
    title: space.name,
    facts: { path: `/s/${space.id}/`, by: by.name },
    guard: { required_audiences: [], level: 0 },
  });
}

/** Tell its owners that an administrator took a space away: it is theirs, and they may put it back while it is kept. */
export async function tellRemoved(by: Viewer, spaceId: string): Promise<void> {
  const owners = await sql<{ user_id: string; name: string }[]>`
    select substr(m.principal, 6) as user_id, c.name from space_members m join collections c on c.id = m.space_id
    where m.space_id = ${spaceId} and m.role = 'owner' and m.principal like 'user:%' and m.principal <> ${`user:${by.userId}`}`;
  for (const o of owners)
    await notify({
      userId: o.user_id,
      kind: 'space_removed',
      subjectType: 'space',
      subjectId: spaceId,
      title: o.name,
      facts: { path: '/spaces', by: by.name },
      guard: { required_audiences: [], level: 0 },
    });
}
