/**
 * Who reads a source marked with security groups (drive/security.ts): the members of any of its groups, at its
 * collection's level; with none, its collection's readers. Kept apart from the marking itself, which brings what was
 * written from a source in line, so that what only needs to know the readers (the agents' record, a source being
 * linked) does not depend on all that.
 */
import { sql, type Tx } from '../db.ts';
import { ensureAudience, keptAudience } from './acl.ts';

/** Groups that exist, by id, in the order given, without repeats. */
export async function knownGroups(
  ids: string[],
  db: Tx | typeof sql = sql,
): Promise<Array<{ id: string; name: string }>> {
  if (ids.length === 0) return [];
  const rows = await db<
    { id: string; name: string }[]
  >`select id, name from groups where id = any(${ids}) order by name, id`;
  return rows;
}

/** Who reads a source with these groups: members of any of them; with none, its collection's readers. */
export async function audienceFor(
  tx: Tx | typeof sql,
  collectionId: string,
  security: string[],
  /** Worked from and not shown (acl.ts, keptAudience), and whose it is. */
  kept?: { by: string | null },
): Promise<{ audience: string; level: number; security: string[] }> {
  const [col] = await tx<
    { audience_id: string; level: number; kind: string }[]
  >`select audience_id, level, kind from collections where id = ${collectionId}`;
  if (!col) throw new Error('collection not found');
  // What is in a space is its members' and nobody else's: a group is asked into the space, not onto one file of it.
  const groups = col.kind === 'space' ? [] : await knownGroups(security, tx);
  const own = (audience: string) => (kept && col.kind !== 'space' ? keptAudience(audience, kept.by, tx) : audience);
  if (groups.length === 0) return { audience: await own(col.audience_id), level: col.level, security: [] };
  const audience = await ensureAudience(
    groups.map((g) => `group:${g.id}`),
    groups.map((g) => g.name).join(' · '),
    tx,
  );
  return { audience: await own(audience), level: col.level, security: groups.map((g) => g.id) };
}
