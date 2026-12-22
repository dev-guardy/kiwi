/**
 * Stopping the AI editors for a while, and starting them again.
 *
 * An administrator who wants nothing more written for now (a model behaving badly, a budget
 * being argued about, pages being reorganised by hand) pauses the agents. While paused:
 *
 *   - no task that calls a model starts: reading files in (lane 'intake': pictures, tables,
 *     deck titles) and planning and writing (lane 'model'). What a person ordered waits too;
 *   - a task already running finishes the piece of work it is in, and stops before the next:
 *     the writer finishes the page it has begun (stopping between the calls that write and
 *     check one page would leave a half-checked text, or none), and goes back to the queue
 *     before it starts the next page of the topic (`Paused`, taken like a deferral: no attempt
 *     is used up, nothing counts as a failure). A file being read in is read to the end, and a
 *     document being planned is planned: each is one piece;
 *   - work that calls no writing model goes on: filing versions and indexing (lane 'light';
 *     indexing asks the embedding server for vectors, which writes nothing), and the patrol
 *     (lane 'control'), whose duties that would ask a model (pages from searches,
 *     disagreements between documents) skip their turn.
 *
 * Answers to readers' questions in search are not editing and are not paused.
 *
 * The setting is kept with who changed it, when and why, so everyone who sees the agents
 * idle can see that a person stopped them, and resuming leaves the same trace.
 */

import { agentCheckpoint } from './agents/current.ts';
import { getSetting, setSetting } from './settings.ts';
import { type Lane, laneOf } from './tasks/lanes.ts';

export const PAUSE_KEY = 'ai.paused';

/** The state of the pause as stored: paused or not, and who said so when. */
export interface PauseState {
  paused: boolean;
  at: string;
  by: string | null;
  by_name: string | null;
  /** Why it was paused. Empty when resumed. */
  reason: string;
}

/** The lanes whose tasks call a model, and do not start while paused. */
export const PAUSED_LANES: ReadonlySet<Lane> = new Set<Lane>(['intake', 'model']);

/**
 * Of the kinds a worker handles, those it may start: all of them, or while paused only those calling no model. With no
 * model to write with, files are read and searched all the same, and the work that needs one waits for it instead of
 * failing: connecting a model (llm/chosen.ts) is then all it takes for the pages to be written.
 */
export function runnableKinds(kinds: string[], now: { paused: boolean; writer: boolean }): string[] {
  if (now.paused) return kinds.filter((k) => !PAUSED_LANES.has(laneOf(k)));
  return now.writer ? kinds : kinds.filter((k) => laneOf(k) !== 'model');
}

const clean = (raw: unknown): PauseState | null => {
  const s = raw as Partial<PauseState> | null;
  if (!s || typeof s !== 'object' || typeof s.at !== 'string') return null;
  return {
    paused: s.paused === true,
    at: s.at,
    by: s.by ?? null,
    by_name: s.by_name ?? null,
    reason: typeof s.reason === 'string' ? s.reason : '',
  };
};

/** The last change to the pause, whichever way it went. Null when nobody ever paused. Read at most every few seconds per process. */
export async function pauseState(): Promise<PauseState | null> {
  return clean(await getSetting<unknown>(PAUSE_KEY, null));
}

/** The pause in force, or null when the agents may work. */
export async function currentPause(): Promise<PauseState | null> {
  const s = await pauseState();
  return s?.paused ? s : null;
}

/** Pause or resume, in the name of a person. Takes effect at every worker within a few seconds. */
export async function setPause(
  paused: boolean,
  by: { id: string | null; name: string | null },
  reason = '',
): Promise<PauseState> {
  const state: PauseState = {
    paused,
    at: new Date().toISOString(),
    by: by.id,
    by_name: by.name,
    reason: paused ? reason : '',
  };
  await setSetting(PAUSE_KEY, state, by.id);
  return state;
}

/** Thrown before a model call inside a task while the agents are paused: the task goes back to the queue unharmed. */
export class Paused extends Error {
  constructor() {
    super('the AI editors are paused');
  }
}

/**
 * Throw `Paused` when the agents are paused. Called before each model call a task makes. The
 * agent the task is done as is asked too: one paused with "stop now" stops here the same way, and
 * a task past its agent's limits per task stops for good (agents/current.ts).
 */
export async function stopIfPaused(): Promise<void> {
  if (await currentPause()) throw new Paused();
  await agentCheckpoint();
}
