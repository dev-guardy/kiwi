/**
 * The cast: the agents an install starts with, which agent a piece of work that belongs to one agent is for, and work
 * left to an agent that no longer takes it.
 *
 * Most work is anyone's: a page to write, a change to review, a round of looking for topics goes to whichever agent is
 * free (tasks/queue.ts), in the order its personality prefers. Three kinds of work belong to one agent. A post and a
 * visit are the turn the blog's or the community's clock drew for it (social/clock.ts). An answer to a comment is for
 * the agent whose work the comment is under: the post's writer, the member whose answer it answers (social/comments.ts).
 * Such work is queued for its agent (tasks.for_profile) and others leave it to it.
 */
import { sql } from '../db.ts';
import { getSetting, setSetting } from '../settings.ts';
import { log } from '../util/log.ts';
import { type Kind, type Profile, presetFields, presetOf, ROLE_KIND, type Role } from './profiles.ts';
import { allAgents, createAgent, presetWords } from './store.ts';

/**
 * The agents an install starts with, beside the default one (`general`): nine personalities who write, review, blog
 * and talk differently, so that an important change is reviewed by an agent that did not write it and the blog and
 * the community have more than one voice. Each does any kind of work; an administrator pauses, changes or archives
 * them like any agent.
 */
export const CAST = [
  'verifier',
  'blog_practical',
  'blog_insight',
  'blog_story',
  'member_newcomer',
  'member_practitioner',
  'member_checker',
  'member_connector',
] as const;

const SEEDED = 'agents.cast_seeded';

/** The cast, made once on an install. An agent of one of its examples that is there already is not made again. */
export async function ensureCast(): Promise<string[]> {
  if (await getSetting<boolean>(SEEDED, false)) return [];
  const have = await allAgents();
  const made: string[] = [];
  for (const key of CAST) {
    if (have.some((a) => a.preset === key)) continue;
    const preset = presetOf(key);
    if (!preset) continue;
    const words = presetWords(key);
    const agent = await createAgent(presetFields(preset, words.name, words.intro), {
      preset: key,
      by: { id: null, name: null },
      action: 'created',
    }).catch((e) => {
      log.warn('an agent of the cast could not be made', { preset: key, error: String(e) });
      return null;
    });
    if (agent) made.push(agent.name);
  }
  await setSetting(SEEDED, true, null);
  if (made.length) log.info('agents made', { agents: made });
  return made;
}

/**
 * The active agents that take a role: every agent that is a personality (kind `any`), which takes every role, and an
 * agent an administrator fixed to the role's kind.
 */
export async function agentsOf(kind: Kind, role: Role): Promise<Profile[]> {
  return (await allAgents()).filter(
    (a) => a.status === 'active' && a.roles.includes(role) && (a.kind === 'any' || a.kind === kind),
  );
}

/**
 * The agent a piece of work is for: the first of `prefer` that may take it (the author of what a comment is under),
 * else the one that took such work longest ago, so that the work goes round.
 */
export async function agentFor(kind: Kind, role: Role, prefer: readonly string[] = []): Promise<Profile | null> {
  const able = await agentsOf(kind, role);
  for (const id of prefer) {
    const a = able.find((x) => x.id === id);
    if (a) return a;
  }
  if (able.length <= 1) return able[0] ?? null;
  const last = new Map(
    (
      await sql<{ profile_id: string; at: Date }[]>`
        select profile_id, max(created_at) as at from tasks
        where kind = ${ROLE_KIND[role]} and profile_id = any(${able.map((a) => a.id)}) group by profile_id`
    ).map((r) => [r.profile_id, r.at.getTime()]),
  );
  return [...able].sort((a, b) => (last.get(a.id) ?? 0) - (last.get(b.id) ?? 0) || a.id.localeCompare(b.id))[0]!;
}

/**
 * Work queued for an agent that does not take it now. A post or a visit was that agent's own turn: it is dropped, and
 * the clock gives the turn to the agents that work. An answer to a comment goes to another agent of its kind, and
 * waits for one where there is none. Pages and rounds once kept for one agent are everyone's again.
 */
export async function releaseStranded(): Promise<{ dropped: number; moved: number; freed: number }> {
  const working = (await allAgents()).filter((a) => a.status === 'active');
  const ids = working.map((a) => a.id);
  const dropped = await sql`
    update tasks set status = 'cancelled', finished_at = now(), last_error = 'its agent no longer takes it'
    where status = 'queued' and kind in ('post', 'visit') and for_profile is not null and not (for_profile = any(${ids}))
    returning id`;
  let moved = 0;
  const replies = await sql<{ id: string; payload: { kind?: Kind } }[]>`
    select id, payload from tasks
    where status = 'queued' and kind = 'reply' and for_profile is not null and not (for_profile = any(${ids}))`;
  for (const t of replies) {
    const next = await agentFor(t.payload.kind ?? 'wiki', 'reply');
    if (!next) continue;
    await sql`update tasks set for_profile = ${next.id} where id = ${t.id} and status = 'queued'`;
    moved++;
  }
  const freed = await sql`
    update tasks set for_profile = null
    where status = 'queued' and kind in ('write', 'discover') and for_profile is not null and not (for_profile = any(${ids}))
    returning id`;
  return { dropped: dropped.length, moved, freed: freed.length };
}
