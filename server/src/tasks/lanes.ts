/**
 * Lanes: work divided by what it waits on.
 *
 * The classes (schedule.ts, BAND) say how urgent a piece of work is. They do not say what it
 * needs, and that is what decides how much of it can run at once: reading a file in waits on
 * the processor and the vision model, writing waits on the writing model, indexing waits on
 * the database and the search index, and the patrol waits on nothing. With one line for
 * everything, ten thousand uploaded files put every agent to reading while the writing model
 * sat idle, then every agent to writing while tasks stood in line inside the model's own
 * limit, and the patrol, last in line, did not run until the import was over.
 *
 * So a task belongs to a lane by its kind, each lane has a limit taken from the setting of
 * the thing it waits on, and an agent that is free takes the next task of a lane that has
 * room. The classes order the work inside a lane. Nothing is reserved: a lane with no work
 * takes no agents, and the agents it would have used go to the others.
 *
 * Everything here is a rule on plain values. The queries that feed them are in queue.ts.
 */
import { config } from '../config.ts';
import { callsAtOnce } from '../llm/client.ts';

export type Lane = 'control' | 'light' | 'intake' | 'web' | 'model';
/** Every lane, in the order a free agent looks at lanes that are otherwise equal. */
export const LANES: readonly Lane[] = ['control', 'light', 'intake', 'web', 'model'];

/** The kinds that are not light work. The same table is in the migrations as the column `tasks.lane` (022, restated in 027, 028, 030, 033, 043, 046, 047, 050, 061, 070 and 071); a test holds them together. */
const LANE_OF: Record<string, Lane> = {
  parse: 'intake',
  plan: 'model',
  write: 'model',
  profile: 'model',
  relate: 'model',
  // The cases a source reports, and the names they are counted by (records/).
  records: 'model',
  // Who works where and who does what, by a source (people/).
  people: 'model',
  themes: 'model',
  discover: 'model',
  review: 'model',
  organise: 'model',
  file: 'model',
  // A blogger's post, a community member's visit, an answer to a person's comment (social/).
  post: 'model',
  visit: 'model',
  reply: 'model',
  // The knowledge loop (knowledge/): a piece of content read for its claims, new material read against them, a turn in a
  // challenge, an old question answered with new material.
  claims: 'model',
  reconsider: 'model',
  challenge: 'model',
  revisit: 'model',
  // What was written from a source that is no longer shown, put in words that do not name it (compile/unnamed.ts).
  unname: 'model',
  trial: 'model',
  patrol: 'control',
  fetch: 'web',
};
export const laneOf = (kind: string): Lane => LANE_OF[kind] ?? 'light';

/**
 * Light work at once. Linking is a few statements; indexing a document sends its passages to
 * the embedding model four requests at a time (llm/client.ts, embedGate), so more than a few
 * documents at once only stand in that line.
 */
const LIGHT_AT_ONCE = 4;
/** One patrol round at a time: it is the same round. */
const CONTROL_AT_ONCE = 1;

/**
 * How many tasks of each lane may run at once, over all worker processes.
 *
 * A page being written is in a model call for 96% of its time and a file being read for all
 * of it where it has pictures (measured on the development corpus, docs/SCALING.md), so a
 * lane takes as many tasks as the model behind it takes calls: more would stand in line
 * holding an agent, fewer would leave the model idle.
 */
export function laneCaps(): Record<Lane, number> {
  return {
    control: CONTROL_AT_ONCE,
    light: LIGHT_AT_ONCE,
    intake: Math.max(1, config.vision.concurrency),
    // Fetching from the web waits on other people's servers; how politely is kept per host (web/intake.ts).
    web: Math.max(1, config.web.concurrency),
    model: callsAtOnce(),
  };
}

export interface LaneState {
  lane: Lane;
  running: number;
  cap: number;
  /** The class (priority) of the first task that could start now; null when nothing waits. */
  head: number | null;
}

export interface LaneTry {
  lane: Lane;
  /** The lowest class this attempt may take: everything, or only what a person ordered when the lane is full. */
  upTo: number;
}

/** No limit on the class. */
export const ANY_CLASS = 2_147_483_647;

/**
 * The lanes a free agent tries, in order.
 *
 *   1. What a person ordered, wherever it is: it starts even in a full lane; it is one task, and
 *      the person is waiting.
 *   2. Pages that are wrong until rewritten, but one agent for each other lane with work and none
 *      of it running, while a rewrite is in hand. A source read again can leave fifty pages to
 *      correct at forty seconds each: with every agent at them, the source itself was not indexed
 *      for ten minutes, a few seconds' work, and a file uploaded meanwhile was not read.
 *   3. The patrol and light work: seconds each, and they are what lets other work start.
 *   4. The lanes that take minutes, the one using least of its limit first. Neither the
 *      vision model nor the writing model is left idle while the other is full, and when
 *      there are fewer agents than the limits add up to, each lane gets agents in proportion
 *      to what it could use.
 *
 * `orderClass` and `correctClass` are the classes of the first two rules (BAND.order, BAND.correct).
 */
export function laneOrder(states: LaneState[], orderClass: number, correctClass: number): LaneTry[] {
  const rank = (lane: Lane) => LANES.indexOf(lane);
  const waiting = states.filter((s) => s.head !== null);
  const room = (s: LaneState) => s.running < s.cap;
  const ordered = (s: LaneState) => s.head! <= orderClass;
  const wrong = (s: LaneState) => !ordered(s) && s.head! <= correctClass && room(s);
  const urgent = waiting
    .filter((s) => ordered(s) || wrong(s))
    .sort((a, b) => a.head! - b.head! || rank(a.lane) - rank(b.lane));
  const urgentLanes = new Set(urgent.map((s) => s.lane));
  // Lanes standing empty beside corrections already in hand.
  const empty = waiting
    .filter((s) => s.running === 0 && room(s) && !urgentLanes.has(s.lane))
    .sort((a, b) => rank(a.lane) - rank(b.lane));
  const before = empty.length && urgent.some((s) => wrong(s) && s.running > 0) ? empty : [];
  const beforeLanes = new Set(before.map((s) => s.lane));
  const rest = waiting.filter((s) => room(s) && !urgentLanes.has(s.lane) && !beforeLanes.has(s.lane));
  const quick = rest
    .filter((s) => s.lane === 'control' || s.lane === 'light')
    .sort((a, b) => rank(a.lane) - rank(b.lane));
  const long = rest
    .filter((s) => s.lane !== 'control' && s.lane !== 'light')
    .sort((a, b) => a.running / a.cap - b.running / b.cap || rank(a.lane) - rank(b.lane));
  return [
    ...urgent.filter(ordered).map((s) => ({ lane: s.lane, upTo: room(s) ? ANY_CLASS : orderClass })),
    ...urgent.filter((s) => wrong(s) && s.running === 0).map((s) => ({ lane: s.lane, upTo: ANY_CLASS })),
    ...before.map((s) => ({ lane: s.lane, upTo: ANY_CLASS })),
    ...urgent.filter((s) => wrong(s) && s.running > 0).map((s) => ({ lane: s.lane, upTo: ANY_CLASS })),
    ...quick.map((s) => ({ lane: s.lane, upTo: ANY_CLASS })),
    ...long.map((s) => ({ lane: s.lane, upTo: ANY_CLASS })),
  ];
}

/** How often a worker returns expired leases to the queue, looks at what readers are using, and moves up what has waited too long. */
export const HOUSEKEEPING_MS = 30_000;

/**
 * How many tasks that have waited past their patience move up per housekeeping round: the
 * share of a lane's throughput that work in a lower class is sure of, however much is ahead
 * of it. A lane finishes `cap × round ÷ seconds per task` tasks in a round.
 */
export const AGED_SHARE = 0.1;
export function agedPerRound(cap: number, roundMs: number, taskSeconds: number): number {
  return Math.max(1, Math.round((cap * roundMs * AGED_SHARE) / 1000 / Math.max(1, taskSeconds)));
}
