/**
 * What /api/admin/editors answers (server/src/api/editors.ts). An agent is a lasting editing
 * identity with a profile (docs/GLOSSARY.md); runners, the slots that run tasks, are elsewhere.
 */
import type { LeaningNumbers } from '../../office/dispositions';

export type Role = 'write' | 'review' | 'discover' | 'organise' | 'post' | 'community' | 'reply';
/** A kind of work (server: agents/leanings.ts, DUTIES). No agent owns one: any does any, in its temperament's order. */
export type Duty = 'write' | 'review' | 'discover' | 'organise' | 'post' | 'visit';
/**
 * What an agent takes (server: agents/profiles.ts, KINDS): any work, in the order its personality prefers (`any`, the
 * default, listed first), or, for an older agent an administrator fixed so, one kind's roles.
 */
export type Kind = 'any' | 'wiki' | 'blog' | 'community';
export const KINDS: readonly Kind[] = ['any', 'wiki', 'blog', 'community'];
/** The work each kind of agent may take, what it is for first: `any` takes all of it. */
export const KIND_ROLES: Record<Kind, readonly Role[]> = {
  any: ['write', 'review', 'discover', 'organise', 'post', 'community', 'reply'],
  wiki: ['write', 'review', 'discover', 'organise', 'reply'],
  blog: ['post', 'reply'],
  community: ['community', 'reply'],
};
export type Status = 'active' | 'paused' | 'archived';
export type Level = 'low' | 'medium' | 'high';

export interface Dispositions {
  explore: Level;
  unfamiliar: Level;
  assertive: 'cautious' | 'balanced' | 'bold';
  counter: Level;
  reader: 'newcomer' | 'general' | 'expert';
  length: 'brief' | 'standard' | 'detailed';
  extend: 'extend' | 'balanced' | 'new';
  merge: 'merge' | 'balanced' | 'separate';
  focus: 'recent' | 'balanced' | 'consolidate';
  voice: 'plain' | 'warm' | 'witty';
  angle: 'practical' | 'balanced' | 'principle';
  curiosity: 'answer' | 'balanced' | 'ask';
}
export type Disposition = keyof Dispositions;

export interface Limits {
  concurrent: number;
  tokensPerDay: number;
  callsPerDay: number;
  taskTokens: number;
  taskMinutes: number;
  reviewRounds: number;
  reviewTokens: number;
}
export interface MemoryPolicy {
  retainDays: number;
  maxEntries: number;
}
export interface Hours {
  from: string;
  to: string;
  days: number[];
}

/** What an administrator edits. */
export interface Fields {
  name: string;
  icon: string;
  intro: string;
  kind: Kind;
  roles: Role[];
  dispositions: Dispositions;
  scope: { collections: string[] | null; languages: string[] | null };
  model: string | null;
  tools: { publish: 'policy' | 'propose'; merge: 'suggest' | 'apply' };
  limits: Limits;
  memory: MemoryPolicy;
  hours: Hours | null;
  style_note: string;
}

/** Why an agent takes no work now. */
export type Resting = 'install_paused' | 'paused' | 'archived' | 'hours' | 'tokens' | 'calls' | null;

/** What the profile makes the code do: the parameters themselves (agents/params.ts). */
export interface Effects {
  kinds: string[];
  prefers: string[];
  discovery: { params: Record<string, number>; starts: string[] | undefined };
  review: { searchesPerClaim: number; searchedClaims: number; perSearch: number; claims: number; holdOnMinor: boolean };
  style: { reader: string; length: string; note: string } | null;
  organise: { nameNear: number; sharedMin: number; sharedShare: number; pairs: number };
  /** The number each leaning sets, the wiki's own where a middle choice sets none. Missing from an older server. */
  numbers?: LeaningNumbers;
}

export interface Agent extends Fields {
  id: string;
  version: number;
  status: Status;
  pause_mode: 'now' | 'after_task';
  preset: string | null;
  is_default: boolean;
  state: {
    running: number;
    waiting_for_it: number;
    resting: Resting;
    today: { tokens: number; calls: number };
    /** The work its temperament reaches for first, most first: not a job, as any agent does any work. */
    leans_to?: Duty[];
  };
  effects: Effects;
}

export interface Preset {
  key: string;
  icon: string;
  roles: Role[];
  dispositions: Dispositions;
  name: string;
  intro: string;
}

export interface Choices {
  roles: Role[];
  dispositions: { [K in Disposition]: Array<Dispositions[K]> };
  neutral: Dispositions;
  icons: string[];
  limits: { [K in keyof Limits]: [number, number] };
  memory: { [K in keyof MemoryPolicy]: [number, number] };
  max: { name: number; intro: number; styleNote: number; model: number; collections: number; languages: number };
  defaults: { limits: Limits; memory: MemoryPolicy };
}

export interface Policy {
  publish: 'auto' | 'review';
  important: 'self' | 'other' | 'person';
  approval: 'people' | 'other_perspective';
  unsettled: 'publish' | 'person';
  paused: boolean;
}

export interface Roster {
  agents: Agent[];
  presets: Preset[];
  choices: Choices;
  policy: Policy;
  collections: Array<{ id: string; name: string }>;
  languages: string[];
  trial_max: number;
}

export interface HistoryEntry {
  version: number;
  action: string;
  changed: string[];
  snapshot: Partial<Fields> | null;
  by_name: string | null;
  at: string;
}

/** Counted over `days`, each on its own: never folded into one score. */
export interface Indicators {
  days: number;
  work: { done: number; failed: number; limited: number } | undefined;
  authored: { proposed: number; approved: number; rejected: number; waiting: number; by_agent: number } | undefined;
  reviews:
    | {
        reviews: number;
        passed: number;
        changed: number;
        held: number;
        person: number;
        independent: number;
        with_counter: number;
      }
    | undefined;
  spend: { days: number; calls: number; tokens: number; usd: number | null; unpriced: number; estimated: number };
}

export interface Detail {
  agent: Agent;
  history: HistoryEntry[];
  indicators: Indicators;
  memory: Record<string, number>;
}

export interface WorkTask {
  id: string;
  kind: string;
  status: string;
  /** Why its agent took it: a person's order, the queue's own order, or one of its preferences. */
  chosen: { by: 'order' } | { by: 'queue' } | { by: 'preference'; window: string } | null;
  started_at: string | null;
  finished_at: string | null;
  title: string | null;
  error: string | null;
}

export interface Work {
  current: WorkTask[];
  recent: WorkTask[];
  failures: WorkTask[];
  /** What it said it did, newest first. `facts` are [name, value] pairs, as the office shows them. */
  steps: Array<{ verb: string; at: string; title: string | null; facts: Array<[string, unknown]> }>;
  holds: Array<{ id: string; title: string | null; stage: string; at: string }>;
}

export interface MemoryEntry {
  id: string;
  kind: string;
  topic_id: string | null;
  claim: string | null;
  note: string;
  source: string;
  created_at: string;
  resolved_at: string | null;
}

export interface Estimate {
  tokens: number;
  usd: number | null;
  basis: 'recent_calls' | 'unknown';
}

export type TrialSample = { kind: 'proposal'; proposal_id: string } | { kind: 'discovery'; seed: string };

export interface TrialRow {
  id: string;
  sample: TrialSample;
  profile_ids: string[];
  status: 'queued' | 'running' | 'done' | 'failed';
  estimate: Estimate | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
  /** The proposal's title, for a trial on one. */
  title: string | null;
}

export interface TrialItem {
  claim: string;
  issue: string;
  severity: 'major' | 'minor';
  outcome: string | null;
  resolved: boolean;
  fix: string | null;
  why: string;
  counter: string[];
  evidence: string[];
}

export interface TrialResult {
  profile_id: string;
  version: number;
  name: string;
  skipped?: 'not_a_reviewer' | 'own_work';
  outcome?: string;
  rounds?: number;
  stopped?: string | null;
  totals?: {
    searched: number;
    found: number;
    skipped_known: number;
    discarded: number;
    claims: number;
    claims_changed: number;
  };
  items?: TrialItem[];
  looked?: number;
  candidates?: Array<{ key: string; starts: string[]; documents: string[]; hidden: number }>;
  total?: number;
  tokens: number;
}

export interface Trial extends TrialRow {
  results: TrialResult[];
  used: { tokens: number; calls: number; usd: number | null; unreported: number };
}

export interface Twin {
  a: { id: string; name: string };
  b: { id: string; name: string };
  shared: number;
  similarity: number;
  by: string | null;
  at: string;
}
