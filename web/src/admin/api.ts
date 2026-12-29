/** What the administrator console reads and writes. Mirrors server/src/api/admin.ts. */
import type { DocumentUsage } from '../api';
import { tNow } from '../i18n';

export interface AdminUser {
  id: string;
  login: string;
  name: string;
  clearance: number;
  is_admin: boolean;
  disabled: boolean;
  created_at: string;
  /** When the newest session that still exists was opened. Null if there is none. */
  last_sign_in: string | null;
  groups: Array<{ id: string; name: string }>;
}

export interface AdminGroup {
  id: string;
  key: string;
  name: string;
  /** local: made here. oidc: comes from single sign-on, which sets its members at each sign-in. */
  origin: 'local' | 'oidc';
  /** How many people are in it. Who they are is read a page at a time (people.ts `membersPath`). */
  member_count: number;
  /** Collections whose readers include this group. */
  collections: Array<{ id: string; name: string }>;
}

export interface Reader {
  principal: string;
  kind: 'all' | 'members' | 'group' | 'user';
  label: string;
  members?: number;
  login?: string;
  disabled?: boolean;
  missing?: boolean;
}

export interface AdminCollection {
  id: string;
  name: string;
  description: string;
  level: number;
  principals: string[];
  readers: Reader[];
  documents: number;
  /** Whether the signed-in administrator is one of its readers. */
  readable: boolean;
  created_at: string;
}

export interface AccessResult {
  documents: number;
  articles: number;
  topics: number;
}

export interface UsageRow extends DocumentUsage {
  id: string;
  title: string;
  collection: string;
  format: string | null;
  uploaded_at: string | null;
  /** Of the lines of this source's passages, the share its pages carry, as last measured; null when not measured or nothing to carry. */
  carried: number | null;
  lines: number | null;
}

/** One page of the usage report (GET /api/admin/usage?days=&q=&show=&sort=&dir=&page=). */
export interface UsageReport {
  days: number;
  /** When the numbers were counted: they are taken for every file at once, every few minutes. */
  counted_at: string;
  /** Files this administrator may read, in the order asked for: the rows of this page. */
  documents: UsageRow[];
  /** How many files the filter and the view leave, over every page. */
  found: number;
  /** Counted from 1. */
  page: number;
  /** Rows to a page. */
  size: number;
  /** How many files each view would list, among those this administrator may read. */
  listed: { all: number; unused: number; uncited: number; short: number };
  /** Over every file, including the ones not listed. */
  totals: { documents: number; citations: number; uses: number; unused: number; uncited: number; short: number };
  /** The share of its lines a source's pages are to carry; under it, a source is listed as short. */
  target: number;
  /** Files this administrator may not read: counted above, not listed. */
  hidden: number;
}

export interface OpsSettings {
  upload_by: 'admins' | 'unsorted' | 'members';
  admins_read: 'all' | 'own';
  /** enabled: seats switched on. live: seats a worker process is sitting at right now. */
  agents: { enabled: number; live: number; max: number };
}

/** Work an administrator ordered that no agent has started yet. */
export interface AdminOrder {
  id: string;
  kind: 'patrol' | 'rewrite' | 'reread';
  /** Null: whichever agent is free first. */
  agent: { id: string; name: string } | null;
  ordered_by: string | null;
  ordered_at: string;
  /** A rewrite that was told to throw away what people wrote on the page. */
  discard_human: boolean;
  /** Null for a patrol, and when this administrator may not read what the order is about. */
  target: { type: 'article' | 'document'; id: string | null; title: string } | null;
  restricted: boolean;
}

/** A page that holds lines written by people. */
export interface EditedPage {
  id: string;
  title: string;
  lines: number;
  /** Lines written by people whose source text has changed since. */
  stale: number;
  /** The page was due a rewrite and was left alone because people edited it. */
  hold: boolean;
  updated_at: string;
  edited_by: string | null;
  edited_at: string | null;
  edited_seq: number | null;
}

/** What went wrong, in the server's words when it gave any. */
export const errorText = (e: unknown, fallback?: string) =>
  e instanceof Error && e.message ? e.message : (fallback ?? tNow()('error.request'));

export interface Disagreement {
  key: string;
  topic: string;
  article: { id: string; title: string };
  found_at: string | null;
  review: { status: 'acknowledged' | 'resolved'; note: string; by: string | null; at: string } | null;
  sides: Array<{ segment_id: string; quote: string; label: string; document: { id: string; title: string } }>;
}

// ───────── operations (server/src/api/admin-ops.ts) ─────────

/**
 * Model calls and what they cost. `usd` sums what providers reported; calls with no reported
 * cost are counted in `unpriced`, never as free: with any of them `usd` is a lower bound, and
 * with all of them it is null (unknown).
 */
export interface Spend {
  calls: number;
  failed: number;
  tokens: number;
  /** Tokens KiWi counted itself because the provider returned no usage. */
  estimated: number;
  usd: number | null;
  unpriced: number;
}

export type LaneId = 'control' | 'light' | 'intake' | 'web' | 'model';

/** GET /api/admin/ops/status: everything the overview shows, counted at `at`. */
/** A finished wiki that came with KiWi, as loaded into this one (server/src/sample/). */
export interface LoadedSample {
  lang: string;
  documents: number;
  pages: number;
  loaded_at: string;
}
/** GET /api/admin/sample */
export interface SampleState {
  samples: Array<{ lang: string; about: string; documents: number; pages: number; bytes: number }>;
  loaded: LoadedSample | null;
  can_load: boolean;
  can_clear: boolean;
}

export const MODEL_KINDS = ['chat', 'embedding', 'vision', 'rerank'] as const;
export type ModelKind = (typeof MODEL_KINDS)[number];
/** A model in use, and who chose it: the server's settings, or an administrator in the console. */
export interface ModelInUse {
  from: 'server' | 'console';
  base_url: string;
  model: string;
  has_key: boolean;
  /** What it takes in at once, in tokens, where its server says. */
  window?: number | null;
}
/** GET /api/admin/models */
export interface ModelsState {
  kinds: Record<ModelKind, ModelInUse | null>;
  dimensions: number;
  waiting: number;
}
/** Why a model was not taken: the console's sentence, and what the service itself said. */
export interface ModelTrouble {
  error: string;
  why: string;
  said?: string;
}
/** PUT /api/admin/models */
export interface ModelsAnswer extends ModelsState {
  results: Partial<Record<ModelKind, { ok: true } | ModelTrouble>>;
}

export interface OpsStatus {
  at: string;
  pause: { at: string; by_name: string | null; reason: string } | null;
  /** Whether there is a model to write with. */
  writer: boolean;
  /** The sample wiki in this one; `alone` while nothing was added beside it, so that it can be cleared away whole. */
  sample: (LoadedSample & { alone: boolean }) | null;
  attention: {
    failed: { day: number; total: number };
    proposals: { readable: number; restricted: number; held: number };
    edited: { stale: number; hold: number; restricted: number };
    extraction: { readable: number; restricted: number; failed: number };
    relations: { readable: number; restricted: number };
    /** Null when it could not be worked out. */
    disagreements: number | null;
  };
  runners: { enabled: number; live: number; last_beat: string | null };
  workers: { alive: number; last_beat: string | null };
  lanes: Array<{
    lane: LaneId;
    running: number;
    cap: number;
    ready: number;
    budget: number;
    later: number;
    waits_on: 'lane' | 'agents' | 'budget' | null;
    paused: boolean;
    done_hour: number;
    failed_hour: number;
  }>;
  /** `hours` only when measured on this installation. */
  eta: { measured: boolean; hours: number | null; days_at_budget: number | null; waiting: number };
  budget: {
    tokens_per_day: number;
    reserve_percent: number;
    spent: number;
    open: 'all' | 'corrections' | 'orders';
    resumes_at: string;
  };
  models: Array<{
    model: string;
    calls: number;
    failed: number;
    last_ok: string | null;
    last_failed: string | null;
    hour_calls: number;
    hour_failed: number;
    state: 'answering' | 'failing';
  }>;
  search: {
    state: 'answering' | 'unreachable';
    status: string | null;
    indices: Array<{ name: 'pages' | 'passages' | 'suggest'; exists: boolean; docs: number | null }>;
    checked_at: string;
  };
  spend: { today: Spend; week: Spend };
  recent: {
    day: number;
    items: Array<{
      article_id: string;
      title: string;
      seq: number;
      change_kind: string;
      agent: string | null;
      created_at: string;
    }>;
  };
  /**
   * What the published pages carry of the sources, as last measured (server/src/compile/coverage.ts): lines, table rows and
   * figures, those carried only by quoting a passage whole, the sources under the target, and those the patrol has repaired
   * as often as it does in their present state, which wait for a person.
   */
  coverage: {
    target: number;
    measured: number;
    lines: number;
    carried: number;
    rows: number;
    rows_carried: number;
    figures: number;
    figures_carried: number;
    shown: number;
    under: number;
    stuck: { readable: number; restricted: number };
  };
  counts: {
    users: number;
    admins: number;
    groups: number;
    collections: number;
    sources: number;
    sources_restricted: number;
    pages: number;
    pages_review: number;
    agents: number;
  };
}

export type TaskState = 'running' | 'queued' | 'failed' | 'done';
export type WorkClass = 'order' | 'correct' | 'intake' | 'pulled' | 'overview' | 'plan' | 'page' | 'upkeep';

/** One task as the console lists it. Its subject, error and result are given only to those who may read what it is about. */
export interface OpsTask {
  id: string;
  kind: string;
  lane: LaneId;
  status: TaskState | 'cancelled';
  /** Why a queued task has not started. */
  waiting: 'ready' | 'paused' | 'budget' | 'retry' | 'settling' | 'scheduled' | null;
  class: WorkClass;
  /** A round over the whole wiki: about nothing in particular. */
  round: boolean;
  ordered: { by: string | null; at: string | null } | null;
  chosen: 'order' | 'queue' | 'preference' | null;
  forced: boolean;
  discard_human: boolean;
  patrol: boolean;
  attempts: number;
  max_attempts: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  run_after: string;
  agent: { id: string; name: string; version: number | null } | null;
  runner: {
    name: string;
    state: string;
    progress_done: number | null;
    progress_total: number | null;
    beat: string | null;
  } | null;
  restricted: boolean;
  target: {
    type: 'page' | 'source' | 'file' | 'proposal' | 'trial' | 'web_page' | 'web_source';
    id: string | null;
    title: string;
    unborn?: boolean;
  } | null;
  error: string | null;
  cost: Spend;
  retryable: boolean;
  cancellable: boolean;
}

export interface OpsTaskList {
  at: string;
  status: TaskState;
  lane: LaneId | null;
  page: number;
  size: number;
  total: number;
  counts: Record<TaskState, number>;
  lanes: Record<LaneId, number>;
  tasks: OpsTask[];
}

export interface OpsTaskDetail extends OpsTask {
  topic_kind: string | null;
  inputs:
    | {
        version: {
          id: string;
          document_id: string | null;
          filename: string;
          format: string | null;
          received_at: string;
          seq: number | null;
          extraction: string | null;
        };
      }
    | { source: { id: string; version_id: string | null; versions: number } }
    | {
        pages: Array<{ id: string; title: string; seq: number | null }>;
        pages_restricted: number;
        sources: Array<{ id: string; title: string; versions: number }>;
        sources_more: number;
        sources_restricted: number;
      }
    | null;
  result: Record<string, number | boolean | null> | Array<Record<string, number | boolean | string | null>> | null;
  calls: Array<Spend & { purpose: string; model: string; ms: number }>;
}

/** GET /api/admin/ops/settings: who changed which setting, from what to what. */
export interface SettingChange {
  id: string;
  at: string;
  key: string;
  actor_login: string | null;
  actor_name: string | null;
  /** A list of collections arrives as the names this administrator may read and how many others. */
  before: unknown;
  after: unknown;
  redacted: boolean;
}
export interface SettingsHistory {
  changes: SettingChange[];
  total: number;
  page: number;
  size: number;
  current: Array<{ key: string; updated_at: string; by_name: string | null }>;
}

/** GET /api/admin/audit: who changed who may read what (server/src/auth/audit.ts). */
export interface AccessChange {
  id: string;
  at: string;
  actor: { id: string | null; login: string; name: string | null };
  action:
    | 'user.created'
    | 'user.changed'
    | 'user.password_reset'
    | 'user.token_made'
    | 'user.token_revoked'
    | 'group.created'
    | 'group.renamed'
    | 'group.deleted'
    | 'group.members_added'
    | 'group.member_removed'
    | 'collection.created'
    | 'collection.changed'
    | 'document.secured'
    | 'document.shown'
    | 'document.kept_back'
    | 'space.created'
    | 'space.removed'
    | 'space.restored'
    | 'space.member_set'
    | 'space.member_removed';
  subject: { type: 'user' | 'group' | 'collection' | 'document' | 'space'; id: string; name: string };
  /** The change was to the actor's own rights. */
  own: boolean;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}
