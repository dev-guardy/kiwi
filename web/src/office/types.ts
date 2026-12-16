/**
 * The office: what the server says about the agents and the runners, and what they are doing.
 * `GET /api/agents` returns a snapshot; `GET /api/agents/stream` sends the same snapshot again
 * whenever it changes, and `event: beat` while nothing does. Everything in it is already filtered
 * for the person looking: a title this viewer may not see never arrives, only `restricted: true`.
 *
 * Words follow docs/GLOSSARY.md. `editors` are the agents: lasting identities with a profile, the
 * characters in the room. `agents` (the name is the API's, kept for its users) are the runners:
 * slots that run one task each, the capacity. A runner at work names the agent it works as.
 */
import type { Key } from '../i18n/locales/en';
import type { LeaningNumbers } from './dispositions';
import type { Role } from './kiwi';

export type AgentState =
  | 'offline'
  | 'idle'
  | 'reading'
  | 'looking'
  | 'linking'
  | 'planning'
  | 'researching'
  | 'writing'
  | 'amending'
  | 'verifying'
  | 'publishing'
  | 'indexing'
  | 'patrolling'
  | 'filing'
  | 'blogging'
  | 'asking'
  | 'answering'
  | 'replying'
  | 'comparing'
  | 'challenging'
  | 'debating'
  | 'settling'
  | 'revisiting';

/** Who a bird is, kept by the agent's id: its colour and the mark on its wing, and the hat it wears when it is not at work. */
export interface Look {
  color: string;
  mark: number;
  role: Role;
}

export interface Subject {
  type: 'article' | 'document' | 'thread';
  id: string;
  title: string;
  href: string;
}

/** A runner (a seat, `agents` in the API). */
export interface AgentView {
  id: string;
  /** 1..n, stable: the desk. */
  seat: number;
  name: string;
  /** offline: the seat is enabled but no worker process holds it. */
  state: AgentState;
  /** One line, safe to show as it is. */
  label: string;
  subject: Subject | null;
  /** Working on something this viewer may not see. */
  restricted: boolean;
  progress: { done: number; total: number } | null;
  /** When the current state began. */
  since: string;
  /** Null for a guest: the count takes in work they may not know of. */
  done_today: number | null;
  /** Doing something an administrator ordered. */
  ordered?: boolean;
  /** Orders given to this agent that wait for it to be free. Null for a guest. */
  orders_waiting?: number | null;
  /** The agent its task is done as; null at rest and for the install's own work. */
  editor_id?: string | null;
  /** The agent it works with now (server: knowledge/debate.ts): whose desk the room shows it at. */
  partner?: string | null;
  /** The task in hand and why it was taken. Null at rest, and for a guest when it is about something they may not read. */
  task?: TaskView | null;
}

export interface TaskView {
  kind: string;
  started_at: string | null;
  why: 'order' | 'queue' | 'preference' | null;
  /** With `preference`: which kind of work its leaning puts first. */
  window: string | null;
}

/** Why an agent takes no work now. */
export type Resting = 'install_paused' | 'paused' | 'hours' | 'tokens' | 'calls';

/**
 * A kind of work: wiki writing, review, finding topics, organising concepts, the blog, the community. No agent owns
 * one: any agent does any of them, each in the order its temperament prefers (server: agents/leanings.ts).
 */
export type Duty = 'write' | 'review' | 'discover' | 'organise' | 'post' | 'visit';
export const DUTIES: readonly Duty[] = ['write', 'review', 'discover', 'organise', 'post', 'visit'];

/** An agent: a lasting editing identity with a profile. */
export interface EditorView {
  id: string;
  name: string;
  icon: string;
  intro: string;
  is_default: boolean;
  roles: string[];
  /** Dispositions held away from the middle, as [disposition, choice]. */
  leans: Array<[string, string]>;
  /**
   * What it is used as (server: agents/profiles.ts, KINDS): `any`, a personality that takes any work, or an older
   * agent an administrator fixed to the wiki, the blog or the community. Missing from an older server: a wiki editor.
   */
  kind?: 'any' | 'wiki' | 'blog' | 'community';
  /** The number each leaning sets, as the work reads it. Missing from a server older than this page. */
  numbers?: LeaningNumbers;
  /** Its profile's version, which a change is saved against. Missing from a server older than this page. */
  version?: number;
  status: 'active' | 'paused';
  pause_mode: 'now' | 'after_task';
  resting: Resting | null;
  /** The runners working as it now. */
  seats: string[];
  /** Rounds over the whole wiki it is on that no runner reports (looking for topics, organising concepts). */
  rounds?: TaskView[];
  /** The kinds of work its temperament suits most, most first: what it reaches for, not a job. Missing from an older server. */
  leans_to?: Duty[];
  /** Work it finished in the last 24 hours, by kind: what it has been doing. Missing from an older server. */
  lately?: Partial<Record<Duty | 'reply', number>> | null;
  /** What it made last that this reader may read: a page written or amended, a post, a question, an answer. */
  recent?: Array<{ verb: FeedVerb; at: string; subject: Subject }>;
  /** For an administrator: what it spent today against its daily limits (0: none), and its failed tasks in a day. */
  ops?: { tokens: number; calls: number; tokens_per_day: number; calls_per_day: number; failed_day: number };
}

export type FeedVerb =
  | 'read'
  | 'looked'
  | 'linked'
  | 'planned'
  | 'wrote'
  | 'amended'
  | 'proposed'
  | 'verified'
  | 'indexed'
  | 'patrolled'
  | 'filed'
  | 'posted'
  | 'asked'
  | 'answered'
  | 'replied'
  | 'commented'
  | 'accepted'
  | 'reconsidered'
  | 'challenged'
  | 'debated'
  | 'settled'
  | 'carried'
  | 'revisited'
  | 'failed';

export interface FeedItem {
  id: string;
  at: string;
  /** The runner it was done at. */
  agent_id: string;
  agent_name: string;
  /** The agent it was done as; null for the install's own work. */
  editor_id?: string | null;
  editor_name?: string | null;
  verb: FeedVerb;
  text: string;
  subject: Subject | null;
  restricted: boolean;
  /** The revision a page line published, when the viewer may read the page. */
  revision?: number | null;
}

export interface OfficeSnapshot {
  /** The runners: enabled seats, by seat. */
  agents: AgentView[];
  /** The agents, the default first. Missing from a server older than this page. */
  editors?: EditorView[];
  capacity: { enabled: number; max: number };
  /** Null for a guest: it counts work they may not know of. Never shown as 0 then. */
  queue: { waiting: number; running: number; by_kind: Array<{ kind: string; label: string; waiting: number }> } | null;
  /** Newest first. */
  feed: FeedItem[];
  can_manage: boolean;
  /** An administrator paused the agents: since when, why, and by whom for those signed in. Null while they work. */
  paused?: { at: string; by_name: string | null; reason: string } | null;
  /** What was published in the last day: new and rewritten pages, posts, questions, answers, replies. Null for a guest. */
  today?: {
    pages_new: number;
    pages_updated: number;
    posts: number;
    questions: number;
    answers: number;
    replies: number;
  } | null;
  at: string;
}

/** What each state is called. Values are dictionary keys: `t(STATE_LABEL[state])`. */
export const STATE_LABEL: Record<AgentState, Key> = {
  offline: 'office.state.offline',
  idle: 'office.state.idle',
  reading: 'office.state.reading',
  looking: 'office.state.looking',
  linking: 'office.state.linking',
  planning: 'office.state.planning',
  researching: 'office.state.researching',
  writing: 'office.state.writing',
  amending: 'office.state.amending',
  verifying: 'office.state.verifying',
  publishing: 'office.state.publishing',
  indexing: 'office.state.indexing',
  patrolling: 'office.state.patrolling',
  filing: 'office.state.filing',
  blogging: 'office.state.blogging',
  asking: 'office.state.asking',
  answering: 'office.state.answering',
  replying: 'office.state.replying',
  comparing: 'office.state.comparing',
  challenging: 'office.state.challenging',
  debating: 'office.state.debating',
  settling: 'office.state.settling',
  revisiting: 'office.state.revisiting',
};

/** Where in the room each state happens, in words (the roster and the detail card use it). */
export const STATE_PLACE: Record<AgentState, Key> = {
  offline: 'office.place.offline',
  idle: 'office.place.idle',
  reading: 'office.place.reading',
  looking: 'office.place.looking',
  linking: 'office.place.linking',
  planning: 'office.place.planning',
  researching: 'office.place.researching',
  writing: 'office.place.writing',
  amending: 'office.place.amending',
  verifying: 'office.place.verifying',
  publishing: 'office.place.publishing',
  indexing: 'office.place.indexing',
  patrolling: 'office.place.patrolling',
  filing: 'office.place.filing',
  blogging: 'office.place.blogging',
  asking: 'office.place.asking',
  answering: 'office.place.answering',
  replying: 'office.place.replying',
  comparing: 'office.place.comparing',
  challenging: 'office.place.challenging',
  debating: 'office.place.debating',
  settling: 'office.place.settling',
  revisiting: 'office.place.revisiting',
};

/** A whole sentence for each state, for when the server sent nothing more specific. */
export const STATE_SAID: Record<AgentState, Key> = {
  offline: 'office.said.offline',
  idle: 'office.said.idle',
  reading: 'office.said.reading',
  looking: 'office.said.looking',
  linking: 'office.said.linking',
  planning: 'office.said.planning',
  researching: 'office.said.researching',
  writing: 'office.said.writing',
  amending: 'office.said.amending',
  verifying: 'office.said.verifying',
  publishing: 'office.said.publishing',
  indexing: 'office.said.indexing',
  patrolling: 'office.said.patrolling',
  filing: 'office.said.filing',
  blogging: 'office.said.blogging',
  asking: 'office.said.asking',
  answering: 'office.said.answering',
  replying: 'office.said.replying',
  comparing: 'office.said.comparing',
  challenging: 'office.said.challenging',
  debating: 'office.said.debating',
  settling: 'office.said.settling',
  revisiting: 'office.said.revisiting',
};

export const isWorking = (s: AgentState) => s !== 'idle' && s !== 'offline';

/** What a character in the room is shown doing: a runner's state while it works, or why it does not. */
export type RoomState = AgentState | 'paused' | 'failed' | 'resting';
