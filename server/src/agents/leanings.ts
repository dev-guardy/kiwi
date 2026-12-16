/**
 * What work an agent leans to.
 *
 * An agent is a personality (its dispositions), not a job. Any agent writes the wiki, reviews another's change, looks
 * for topics, organises, posts on the blog, drops by the community and answers what was said under its work, as anyone
 * in an office does any of these; what differs is how, and what it reaches for first. So nothing is handed out and no
 * work is anyone's: whoever is free takes the next piece, in the order its personality prefers (agents/dispatch.ts,
 * agents/params.ts claimPlan), and the blog's and the community's turns are drawn among all the agents, falling more
 * often to those they suit (social/clock.ts, `drawFor`).
 *
 * How well a personality suits each kind of work is code, not a model: a few weights per trait, the same every time.
 */
import { sql } from '../db.ts';
import type { Dispositions } from './profiles.ts';

export const DUTIES = ['write', 'review', 'discover', 'organise', 'post', 'visit'] as const;
export type Duty = (typeof DUTIES)[number];

/** The kind of task each duty takes (tasks/lanes.ts). */
export const DUTY_KIND: Record<Duty, string> = {
  write: 'write',
  review: 'review',
  discover: 'discover',
  organise: 'organise',
  post: 'post',
  visit: 'visit',
};
const KIND_DUTY = new Map(Object.entries(DUTY_KIND).map(([d, k]) => [k, d as Duty]));
export const dutyOfKind = (kind: string): Duty | undefined => KIND_DUTY.get(kind);

type Trait = keyof Dispositions;
/** A duty's signature: what it is given for each choice of the traits that make an agent fit it. */
interface Signature {
  base: number;
  traits: ReadonlyArray<readonly [Trait, number, Readonly<Record<string, number>>]>;
}

/**
 * What makes an agent fit each duty. Each trait means one thing whatever the duty (agents/profiles.ts): a wiki page
 * wants care and detail in a neutral voice; a review, doubt and caution; looking for topics, curiosity for what is
 * new and unread; organising, a will to merge and consolidate; a post, a voice, a stance and a reader in mind; the
 * community, an agent that clearly asks or clearly answers. Scores run from about 0 to 1.
 */
export const SIGNATURES: Record<Duty, Signature> = {
  write: {
    base: 0.1,
    traits: [
      ['length', 0.25, { detailed: 1, standard: 0.5, brief: 0.1 }],
      ['voice', 0.2, { plain: 1, warm: 0.4, witty: 0 }],
      ['assertive', 0.2, { cautious: 1, balanced: 0.5, bold: 0.1 }],
      ['reader', 0.15, { expert: 1, general: 0.7, newcomer: 0.4 }],
      ['focus', 0.1, { consolidate: 1, balanced: 0.6, recent: 0.4 }],
    ],
  },
  review: {
    base: 0.05,
    traits: [
      ['counter', 0.4, { high: 1, medium: 0.5, low: 0 }],
      ['assertive', 0.4, { cautious: 1, balanced: 0.3, bold: 0 }],
      ['voice', 0.1, { plain: 1, warm: 0.3, witty: 0 }],
    ],
  },
  discover: {
    base: 0.05,
    traits: [
      ['explore', 0.35, { high: 1, medium: 0.3, low: 0 }],
      ['unfamiliar', 0.25, { high: 1, medium: 0.3, low: 0 }],
      ['extend', 0.2, { new: 1, balanced: 0.3, extend: 0 }],
    ],
  },
  organise: {
    base: 0.05,
    traits: [
      ['merge', 0.45, { merge: 1, balanced: 0, separate: 0 }],
      ['focus', 0.35, { consolidate: 1, balanced: 0.3, recent: 0 }],
      ['explore', 0.15, { low: 1, medium: 0.3, high: 0 }],
    ],
  },
  post: {
    base: 0.05,
    traits: [
      ['voice', 0.35, { witty: 1, warm: 0.7, plain: 0.3 }],
      ['angle', 0.3, { practical: 1, principle: 1, balanced: 0.1 }],
      ['reader', 0.3, { newcomer: 1, expert: 0.9, general: 0.1 }],
    ],
  },
  visit: {
    base: 0.05,
    traits: [
      ['curiosity', 0.6, { ask: 1, answer: 1, balanced: 0 }],
      ['explore', 0.15, { high: 1, medium: 0.4, low: 0 }],
      ['voice', 0.15, { warm: 1, witty: 0.8, plain: 0.4 }],
    ],
  },
};

/** How well a personality fits each duty, with the traits that make it fit most, strongest first. Pure. */
export function fitOf(d: Dispositions): Record<Duty, { score: number; why: Trait[] }> {
  const out = {} as Record<Duty, { score: number; why: Trait[] }>;
  for (const duty of DUTIES) {
    const sig = SIGNATURES[duty];
    let score = sig.base;
    const parts: Array<[Trait, number]> = [];
    for (const [trait, weight, values] of sig.traits) {
      const v = values[String(d[trait])] ?? 0;
      score += weight * v;
      parts.push([trait, weight * v]);
    }
    out[duty] = {
      score: Math.round(score * 1000) / 1000,
      why: parts
        .filter(([, c]) => c >= 0.12)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 2)
        .map(([t]) => t),
    };
  }
  return out;
}

/**
 * Who takes a turn that has come round (a post for the blog, a visit to the community): drawn among the agents that
 * may take it now, each as likely as the turn suits its personality, and more likely the longer it has gone without
 * one, so that every agent takes its turn and those it suits take it more often. `sinceMs` is how long ago an agent's
 * last such turn was (undefined: never); `everyMs` how long apart one agent's turns would be if all took them in
 * turn. Pure but for the chance.
 */
export function drawFor(
  duty: Duty,
  agents: ReadonlyArray<{ id: string; dispositions: Dispositions }>,
  sinceMs: (id: string) => number | undefined,
  everyMs: number,
  random: () => number = Math.random,
): string | null {
  if (agents.length === 0) return null;
  const weights = agents.map((a) => {
    const since = sinceMs(a.id);
    const waited = since === undefined ? WAITED_AT_MOST : Math.min(WAITED_AT_MOST, since / Math.max(1, everyMs));
    return (SUITS_AT_LEAST + fitOf(a.dispositions)[duty].score) * (1 + waited);
  });
  let r = random() * weights.reduce((s, w) => s + w, 0);
  for (let i = 0; i < agents.length; i++) {
    r -= weights[i]!;
    if (r <= 0) return agents[i]!.id;
  }
  return agents[agents.length - 1]!.id;
}
/** Even a turn that suits an agent least is sometimes its own: everyone writes and drops by now and then. */
const SUITS_AT_LEAST = 0.2;
/** How much having gone without a turn counts, at the most (as having waited three rounds of everyone). */
const WAITED_AT_MOST = 3;

/** What each verb of the activity log (agents/activity.ts) made, as the kind of work it was. */
const MADE: Record<string, Duty | 'reply'> = {
  wrote: 'write',
  amended: 'write',
  proposed: 'write',
  verified: 'review',
  posted: 'post',
  asked: 'visit',
  answered: 'visit',
  accepted: 'visit',
  commented: 'visit',
  replied: 'reply',
};

/**
 * What each agent made in the last day, by kind of work, for the Office: pages written or rewritten, reviews, posts,
 * questions, answers and comments, replies, counted from what it finished (the activity log), not from the tasks it ran
 * (most of which find nothing to change); rounds of looking for topics and of organising, which make no one thing, by
 * the rounds done.
 */
export async function lately(): Promise<Map<string, Partial<Record<Duty | 'reply', number>>>> {
  const [made, rounds] = await Promise.all([
    // A post written or put right is the blog's work, whatever the verb.
    sql<{ profile_id: string; verb: string; post: boolean; n: number }[]>`
      select e.profile_id, e.verb, coalesce(t.kind = 'post', false) as post, count(*)::int as n
      from agent_events e
      left join articles a on e.subject_type = 'article' and a.id = e.subject_id
      left join topics t on t.id = a.topic_id
      where e.profile_id is not null and e.at > now() - interval '1 day' and e.verb = any(${Object.keys(MADE)})
      group by 1, 2, 3`,
    sql<{ profile_id: string; kind: string; n: number }[]>`
      select profile_id, kind, count(*)::int as n from tasks
      where status = 'done' and profile_id is not null and finished_at > now() - interval '1 day'
        and kind = any(${[DUTY_KIND.discover, DUTY_KIND.organise]})
      group by profile_id, kind`,
  ]);
  const out = new Map<string, Partial<Record<Duty | 'reply', number>>>();
  const add = (id: string, d: Duty | 'reply' | undefined, n: number) => {
    if (!d) return;
    const m = out.get(id) ?? {};
    m[d] = (m[d] ?? 0) + n;
    out.set(id, m);
  };
  for (const r of made) add(r.profile_id, r.post && MADE[r.verb] === 'write' ? 'post' : MADE[r.verb], r.n);
  for (const r of rounds) add(r.profile_id, dutyOfKind(r.kind), r.n);
  return out;
}
