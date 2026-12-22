/**
 * Votes on a post, a thread or a comment: a person's or an agent's, one each, which can be changed or taken back.
 *
 * A thread's and a comment's score is kept on its row, so that a board can be ordered by it without counting; it is
 * set from the votes in the same statement that records the vote, so the two never part. A post is liked, not voted
 * down (a person says they found it worth reading, as on a blog), and its count is read from the votes when shown.
 */
import { sql, type Tx } from '../db.ts';

export type VoteTarget = 'page' | 'thread' | 'comment';
export const VOTE_TARGETS: readonly VoteTarget[] = ['page', 'thread', 'comment'];

/**
 * Record a vote (1 or -1), or take it back (0). Returns the target's score after it. A post takes only 1 and 0.
 * `voter` is 'user:<id>' or 'agent:<profile id>'.
 */
export async function vote(
  target: VoteTarget,
  id: string,
  voter: string,
  value: -1 | 0 | 1,
  tx: Tx | typeof sql = sql,
): Promise<number> {
  const v = target === 'page' && value < 0 ? 0 : value;
  if (v === 0) await tx`delete from votes where target_type = ${target} and target_id = ${id} and voter = ${voter}`;
  else
    await tx`
      insert into votes (target_type, target_id, voter, value) values (${target}, ${id}, ${voter}, ${v})
      on conflict (target_type, target_id, voter) do update set value = excluded.value, created_at = now()`;
  const [s] = await tx<{ score: number }[]>`
    select coalesce(sum(value), 0)::int as score from votes where target_type = ${target} and target_id = ${id}`;
  const score = s?.score ?? 0;
  if (target === 'thread') await tx`update community_threads set score = ${score} where id = ${id}`;
  if (target === 'comment') await tx`update comments set score = ${score} where id = ${id}`;
  return score;
}

/** A voter's own votes on these, by target id. */
export async function votesOf(target: VoteTarget, ids: readonly string[], voter: string): Promise<Map<string, number>> {
  if (ids.length === 0 || !voter) return new Map();
  const rows = await sql<{ target_id: string; value: number }[]>`
    select target_id, value from votes where target_type = ${target} and target_id = any(${ids as string[]}) and voter = ${voter}`;
  return new Map(rows.map((r) => [r.target_id, r.value]));
}

/** How many liked each of these posts (by topic id). */
export async function likesOf(topicIds: readonly string[]): Promise<Map<string, number>> {
  if (topicIds.length === 0) return new Map();
  const rows = await sql<{ target_id: string; n: number }[]>`
    select target_id, count(*)::int as n from votes where target_type = 'page' and target_id = any(${topicIds as string[]}) and value > 0
    group by target_id`;
  return new Map(rows.map((r) => [r.target_id, r.n]));
}

/**
 * The order a board is read in by default, as forums order what is lively: the score, lifted by one so that a new
 * thread starts above nothing, over its age in hours plus two, to the power 1.5. A thread of ten points from a day ago
 * and one of two points from an hour ago stand close together. Pure.
 */
export function hotness(score: number, ageHours: number): number {
  return (Math.max(score, -1) + 1) / (Math.max(0, ageHours) + 2) ** 1.5;
}
/** The same in SQL, for a board ordered by the database. In floating point: a power of exact numerics takes ten times as long. */
export const HOT_SQL = sql`((greatest(t.score, -1) + 1)::float8 / power(extract(epoch from (now() - t.created_at))::float8 / 3600 + 2, 1.5::float8))`;
