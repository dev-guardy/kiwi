/**
 * Who is in the room, from a snapshot. The characters are the agents (editor profiles): each is
 * shown doing what the runners working as it are doing, or why it is not working; each agent has one desk. The runners are listed separately.
 *
 * Pure: the page and the room read the same answer, so they can never disagree.
 */
import { PALETTE, ROLES } from './kiwi';
import {
  type AgentState,
  type AgentView,
  type EditorView,
  type FeedItem,
  isWorking,
  type Look,
  type OfficeSnapshot,
  type RoomState,
  type Subject,
  type TaskView,
} from './types';

/**
 * How an agent stands now, in the words the page uses for it.
 *   working   one or more runners work as it
 *   stopping  it works, but was paused (alone or with everyone) and stops when that work ends
 *   waiting   it may work and has nothing in hand
 *   failed    the last thing it did failed, and it has not started anything since
 *   paused    paused, alone or with everyone, and nothing in hand
 *   resting   outside its hours, or at a daily limit
 *   noRunner  it may work, but no runner is running at all
 */
export type Mood = 'working' | 'stopping' | 'waiting' | 'failed' | 'paused' | 'resting' | 'noRunner';

export interface Character {
  id: string;
  /** 1..n in the order the server lists them (the default first): its desk. */
  seat: number;
  name: string;
  look: Look;
  editor: EditorView;
  /** The runners working as it now, by seat. */
  work: AgentView[];
  /** Work it is doing that no runner reports (a round of looking for topics). */
  rounds: TaskView[];
  /** The runner the room follows when it works at more than one. */
  lead: AgentView | null;
  mood: Mood;
  queued?: boolean;
  /** What the room shows it doing. */
  state: RoomState;
  subject: Subject | null;
  restricted: boolean;
  /** Since when what it is shown doing holds, when that is known. */
  since: string | null;
  /** Its latest failure, while that is the last thing it did. */
  failure: FeedItem | null;
  /** Its recent lines in the feed, newest first. */
  steps: FeedItem[];
}

export interface Cast {
  characters: Character[];
  /** Runners at the install's own work: no agent is doing it. */
  machines: AgentView[];
  runners: { enabled: number; live: number; busy: number };
  /** The server sent no agents (it is older than this page): the runners are shown as before. */
  legacy: boolean;
}

/** A look is a colour, a wing mark and a hat; spread by the id so neighbours differ, and stable. */
export function lookFor(id: string): Look {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  return {
    color: PALETTE[h % PALETTE.length]!,
    mark: (h >>> 8) % 4,
    role: ROLES[(h >>> 12) % ROLES.length]!,
  };
}

/** Which of several runners the room follows: the one that has been at it longest is the most settled. */
const leadOf = (work: AgentView[]): AgentView | null => work.slice().sort((a, b) => a.seat - b.seat)[0] ?? null;

/** A round no runner reports, as a state for the room: looking for topics happens at the bookshelf. */
const ROUND_STATE: Record<string, AgentState> = { discover: 'researching', organise: 'indexing' };

export function castOf(snap: OfficeSnapshot): Cast {
  const live = snap.agents.filter((a) => a.state !== 'offline').length;
  const busy = snap.agents.filter((a) => isWorking(a.state)).length;
  const runners = { enabled: snap.capacity.enabled, live, busy };
  if (!snap.editors) {
    // An older server: its seats are all there is to show.
    const characters = snap.agents.map((a): Character => {
      const editor: EditorView = {
        id: a.id,
        name: a.name,
        icon: 'pen',
        intro: '',
        is_default: false,
        roles: [],
        leans: [],
        status: 'active',
        pause_mode: 'after_task',
        resting: null,
        seats: [a.id],
        rounds: [],
      };
      const working = isWorking(a.state);
      return {
        id: a.id,
        seat: a.seat,
        name: a.name,
        look: lookFor(a.id),
        editor,
        work: working ? [a] : [],
        rounds: [],
        lead: working ? a : null,
        queued: (a.orders_waiting ?? 0) > 0,
        mood: working ? 'working' : a.state === 'offline' ? 'noRunner' : 'waiting',
        state: a.state,
        subject: a.subject,
        restricted: a.restricted,
        since: a.since,
        failure: null,
        steps: snap.feed.filter((f) => f.agent_id === a.id),
      };
    });
    return { characters, machines: [], runners, legacy: true };
  }
  const characters = snap.editors.map((editor, i): Character => {
    const work = snap.agents
      .filter((a) => a.editor_id === editor.id && isWorking(a.state))
      .sort((a, b) => a.seat - b.seat);
    const rounds = editor.rounds ?? [];
    const steps = snap.feed.filter((f) => f.editor_id === editor.id);
    const lead = leadOf(work);
    const stopsAfter = editor.status === 'paused' || editor.resting === 'install_paused';
    const busyNow = work.length > 0 || rounds.length > 0;
    const last = steps[0];
    const failure = last?.verb === 'failed' ? last : null;
    let mood: Mood;
    if (busyNow) mood = stopsAfter ? 'stopping' : 'working';
    else if (stopsAfter || editor.resting === 'paused') mood = 'paused';
    else if (editor.resting) mood = 'resting';
    else if (failure) mood = 'failed';
    else if (live === 0) mood = 'noRunner';
    else mood = 'waiting';
    // Free, with work waiting for a runner (any agent takes any of it): it waits its turn (the room shows its clock).
    const queued = mood === 'waiting' && (snap.queue?.waiting ?? 0) > 0;
    const state: RoomState = lead
      ? lead.state
      : rounds[0]
        ? (ROUND_STATE[rounds[0].kind] ?? 'researching')
        : mood === 'paused'
          ? 'paused'
          : mood === 'failed'
            ? 'failed'
            : mood === 'resting'
              ? 'resting'
              : 'idle';
    const since = lead
      ? lead.since
      : rounds[0]?.started_at
        ? rounds[0].started_at
        : mood === 'failed'
          ? failure!.at
          : mood === 'paused' && editor.resting === 'install_paused' && snap.paused
            ? snap.paused.at
            : null;
    return {
      id: editor.id,
      seat: i + 1,
      name: editor.name,
      look: lookFor(editor.id),
      editor,
      work,
      rounds,
      lead,
      mood,
      queued,
      state,
      subject: lead?.subject ?? null,
      restricted: lead?.restricted ?? false,
      since,
      failure,
      steps,
    };
  });
  const machines = snap.agents.filter((a) => isWorking(a.state) && !a.editor_id);
  return { characters, machines, runners, legacy: false };
}

/**
 * What a kiwi does in the lounge when it has nothing in hand, by its place in the room, so that
 * neighbours differ. The room draws it (studio.ts) and the words beside the room show the same
 * (words.ts), so the two never disagree about who is having coffee.
 */
export const HABITS = ['coffee', 'read', 'nap', 'coffee', 'read', 'coffee', 'nap', 'read'] as const;
export type Habit = (typeof HABITS)[number];
/** `seat` is 1..n, as the characters have it. */
export const habitOf = (seat: number): Habit => HABITS[(Math.max(1, seat) - 1) % HABITS.length]!;

/**
 * How a character stands for someone who does not run the wiki. Why a task failed, and whether
 * the runners are up, are the administrators' to read; to everyone else such an agent is one
 * waiting for its next task, which is what it is doing.
 */
export const asReader = (c: Character): Character =>
  c.mood === 'failed' || c.mood === 'noRunner'
    ? { ...c, mood: 'waiting', state: 'idle', failure: null, since: null }
    : c;
