/**
 * The clock of the blog and the community: a new post now and then, someone dropping by every few minutes, each turn
 * drawn among the agents when it falls due (agents/leanings.ts, drawFor) and queued by the patrol (compile/patrol.ts).
 *
 * Any agent may write a post or drop by: the turn falls more often to one whose personality it suits and to one that
 * has gone longest without one, so that every voice is heard and the blog and the community do not grow louder with
 * every agent added. Each clock is set a little before or after its interval (between 0.7 and 1.3 of it), so that the
 * community reads as people come and go. A turn is queued only while the agents may write at all: a model set, no
 * pause, the day's budget open to more than upkeep. It waits in the model lane behind pages to write (upkeep's class),
 * so reading new files in and writing their pages always come first.
 */

import { spendToday } from '../agents/current.ts';
import { restingWhy } from '../agents/dispatch.ts';
import { drawFor } from '../agents/leanings.ts';
import { allAgents } from '../agents/store.ts';
import { config } from '../config.ts';
import { sql } from '../db.ts';
import { currentPause } from '../pause.ts';
import { getSetting } from '../settings.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND, budgetState } from '../tasks/schedule.ts';
import { readState, writeState } from '../tasks/state.ts';

export const SOCIAL_KEYS = {
  on: 'social.on',
  postHours: 'social.post_hours',
  visitMinutes: 'social.visit_minutes',
} as const;
/** How often the blog has a new post, and the community a visit: by whichever agent the turn falls to. */
export const POST_HOURS = { default: 3, min: 1, max: 24 * 7 };
export const VISIT_MINUTES = { default: 8, min: 2, max: 24 * 60 };

const within = (v: unknown, r: { default: number; min: number; max: number }) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(r.min, Math.min(r.max, Math.round(n))) : r.default;
};

export async function socialSettings(): Promise<{ on: boolean; postHours: number; visitMinutes: number }> {
  return {
    on: (await getSetting<boolean>(SOCIAL_KEYS.on, true)) !== false,
    postHours: within(await getSetting<number>(SOCIAL_KEYS.postHours, POST_HOURS.default), POST_HOURS),
    visitMinutes: within(await getSetting<number>(SOCIAL_KEYS.visitMinutes, VISIT_MINUTES.default), VISIT_MINUTES),
  };
}

const NEXT = (kind: 'post' | 'visit') => `social.next.${kind}`;
/** Turns of one kind queued in one round of the patrol, at the most. */
const TURNS_AT_ONCE = 3;

/** When the next turn is, from now: the interval, a little more or less. Pure but for the chance. */
export const nextTurn = (now: number, intervalMs: number, random: () => number = Math.random): number =>
  now + intervalMs * (0.7 + 0.6 * random());

/** How long ago each agent's last turn of a kind was, in ms; absent for one that never had one. */
async function sinceLast(kind: 'post' | 'visit', ids: string[], now: number): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await sql<{ id: string; at: Date }[]>`
    select for_profile as id, max(created_at) as at from tasks where kind = ${kind} and for_profile = any(${ids}) group by for_profile`;
  return new Map(rows.map((r) => [r.id, now - r.at.getTime()]));
}

/** Queue the turns that fell due. Says how many, or why none. */
export async function queueSocial(now = Date.now()): Promise<{ posts: number; visits: number; why?: string }> {
  const s = await socialSettings();
  if (!s.on) return { posts: 0, visits: 0, why: 'off' };
  if (!config.llm.model) return { posts: 0, visits: 0, why: 'no model' };
  if (await currentPause()) return { posts: 0, visits: 0, why: 'paused' };
  if ((await budgetState()).open !== 'all') return { posts: 0, visits: 0, why: 'budget' };
  const spend = await spendToday();
  // The agents that may take a turn now: active, inside their hours, under their daily limits.
  const working = (await allAgents()).filter((a) => restingWhy(a, new Date(now), spend.get(a.id)) === null);
  const done = { posts: 0, visits: 0 };
  // An agent in the middle of a turn (writing a post, at the community) is not drawn for another: one thing at a time.
  const busy = new Set(
    (
      await sql<{ id: string }[]>`
        select distinct for_profile as id from tasks
        where kind in ('post', 'visit') and status in ('queued', 'running') and for_profile is not null`
    ).map((r) => r.id),
  );
  for (const turn of [
    { kind: 'post' as const, role: 'post' as const, every: s.postHours * 3_600_000 },
    { kind: 'visit' as const, role: 'community' as const, every: s.visitMinutes * 60_000 },
  ]) {
    const next = (await readState<{ at: number }>(NEXT(turn.kind)))?.at;
    if (next === undefined) {
      // The first turn comes within the first part of its interval, not at once.
      await writeState(NEXT(turn.kind), { at: now + Math.random() * Math.min(turn.every, 20 * 60_000) });
      continue;
    }
    if (now < next) continue;
    const able = working.filter((a) => a.roles.includes(turn.role) && !busy.has(a.id));
    const since = await sinceLast(
      turn.kind,
      able.map((a) => a.id),
      now,
    );
    // The patrol comes round every few minutes: turns that fell due since are all taken, each by another agent (a
    // few at most, so that a clock left behind does not bring everyone at once).
    const due = Math.min(TURNS_AT_ONCE, 1 + Math.floor((now - next) / turn.every));
    for (let i = 0; i < due; i++) {
      // One agent's turns would be this far apart if all took them in turn: what having gone without one is weighed by.
      const who = drawFor(
        turn.kind,
        able.filter((a) => !busy.has(a.id)),
        (id) => since.get(id),
        turn.every * Math.max(1, able.length),
      );
      if (!who) break;
      busy.add(who);
      await enqueue(turn.kind, `${turn.kind}:${who}`, {}, { priority: BAND.upkeep, maxAttempts: 1, forProfile: who });
      if (turn.kind === 'post') done.posts++;
      else done.visits++;
    }
    await writeState(NEXT(turn.kind), { at: nextTurn(now, turn.every) });
  }
  return done;
}
