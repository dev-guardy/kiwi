/**
 * The office as one viewer may see it, and the stream that keeps it current.
 *
 * Everyone may watch the agents work. What an agent is working on is named only to
 * those who may read it: for the rest the same seat says "Reading a restricted source",
 * and what came of it (passages, pictures, a revision) is not told. A guest is not told
 * that restricted work exists at all: a seat at such work says only what it is doing
 * ("Reading"), the feed leaves the work out, and the counts that take in all work (the
 * queue, what each agent did today, the orders waiting for it) are not given.
 * Work in a space is nobody's outside it: the office is the wiki's, so everyone there is told
 * of it what a guest is told of restricted work.
 * The text is put together here, per viewer and in the viewer's language, so a name is
 * never inside a string that was written for someone else.
 *
 * The seats (`agents`) are runners: capacity. The agents a reader meets are the editor profiles
 * (`editors`); a runner at work names the one its task is done as (`editor_id`), and so does each
 * line of the feed. Work that is the install's own (reading files in, indexing, the patrol) is
 * done as no agent and names none.
 *
 * The state is loaded once for all watchers when something changes (workers say so
 * with NOTIFY), at most about twice a second, and each watcher gets its own view of it.
 */

import { canSee, notOfSpace, ofSpace, type Viewer } from '../auth/acl.ts';
import { DEFAULT_PARAMS, type DiscoveryParams, discoveryParams } from '../compile/discovery-params.ts';
import { config } from '../config.ts';
import { sql } from '../db.ts';
import { type Key, type Locale, type Translate, translator } from '../i18n/index.ts';
import { type PauseState, pauseState } from '../pause.ts';
import { viewerScope } from '../search/acl-filter.ts';
import { errorMessage, log } from '../util/log.ts';
import type { AgentState, AgentVerb, Fact } from './activity.ts';
import { spendToday } from './current.ts';
import { restingWhy } from './dispatch.ts';
import { DUTIES, type Duty, fitOf, lately } from './leanings.ts';
import { type LeaningNumbers, leaningNumbers } from './params.ts';
import { type Dispositions, NEUTRAL, type Profile } from './profiles.ts';
import { runnerName, SEAT_STALE_SECONDS } from './roster.ts';
import { allAgents } from './store.ts';

export type ShownState = AgentState | 'offline';

export interface SubjectView {
  type: 'article' | 'document' | 'thread';
  id: string;
  title: string;
  /** Where to read it. Empty while it does not exist yet (an upload still being read). */
  href: string;
}

export interface AgentView {
  id: string;
  seat: number;
  name: string;
  look: { skin: number; hair: number; hairColor: number; top: number; extra: number };
  state: ShownState;
  label: string;
  subject: SubjectView | null;
  restricted: boolean;
  progress: { done: number; total: number } | null;
  /** The agent it works with now (a challenge raised on another's post): whose desk the room shows it at. */
  partner: string | null;
  since: string;
  /** Null for a guest: it counts restricted work too. */
  done_today: number | null;
  /** Doing something an administrator ordered. */
  ordered: boolean;
  /** Orders given to this agent that are waiting for it to be free. Null for a guest. */
  orders_waiting: number | null;
  /** The agent (editor profile) the task in hand is done as. Null at rest and for the install's own work. */
  editor_id: string | null;
  /** The task in hand: its kind, when it started and why it was taken. Null at rest, and for a guest when it is about something they may not read. */
  task: TaskView | null;
}

/** Why a task was taken (tasks.chosen): a person ordered it, the queue's own order, or the agent's leaning put this kind of work first. */
export interface TaskView {
  kind: string;
  started_at: string | null;
  why: 'order' | 'queue' | 'preference' | null;
  /** With `preference`: which of its windows (agents/params.ts). */
  window: string | null;
}

/** An agent as the office shows it: who it is, how it leans, and whether it may take work now. */
/** The two kinds of work a personality suits most, most first. Pure. */
export function leansTo(d: Profile['dispositions']): Duty[] {
  const fit = fitOf(d);
  return [...DUTIES].sort((a, b) => fit[b].score - fit[a].score || DUTIES.indexOf(a) - DUTIES.indexOf(b)).slice(0, 2);
}

export interface EditorView {
  id: string;
  name: string;
  icon: string;
  intro: string;
  is_default: boolean;
  /** What it is used as: a wiki editor, a blogger, a member of the community (agents/profiles.ts, KINDS). */
  kind: string;
  roles: string[];
  /** The dispositions it holds away from the middle, as [disposition, choice]. Empty: every choice in the middle. */
  leans: Array<[string, string]>;
  /** The number each leaning sets (agents/params.ts, leaningNumbers): the work's own, the wiki's where it sets none. */
  numbers: LeaningNumbers;
  /** Its profile's version: an administrator's change is saved against it (PATCH /api/admin/editors/:id). */
  version: number;
  status: 'active' | 'paused';
  pause_mode: 'now' | 'after_task';
  /** Why it takes no work now, if so. A guest is not told of daily limits: they count work the guest may not know of. */
  resting: 'install_paused' | 'paused' | 'hours' | 'tokens' | 'calls' | null;
  /** The runners working as it now. */
  seats: string[];
  /** The kinds of work its personality suits most, most first (agents/leanings.ts): what it reaches for, not a job. */
  leans_to: Duty[];
  /** What it did in the last day, by kind of work and replies: what it has been doing, any agent doing any of it. */
  lately?: Partial<Record<Duty | 'reply', number>>;
  /** What it made last that this reader may read: a page written or amended, a post, a question, an answer. */
  recent?: Array<{ verb: string; at: string; subject: SubjectView }>;
  /** For an administrator: what it spent today against its limits (0: none), and the tasks that failed in a day. */
  ops?: { tokens: number; calls: number; tokens_per_day: number; calls_per_day: number; failed_day: number };
  /**
   * Rounds over the whole wiki it is on now that no runner reports (looking for topics, organising
   * concepts): about nothing in particular, so the same for every viewer.
   */
  rounds: TaskView[];
}

/** Kinds of work about nothing in particular that run as an agent without saying so at their seat. */
const QUIET_ROUNDS = ['discover', 'organise'];

export interface FeedItem {
  id: string;
  at: string;
  /** The runner it was done at. */
  agent_id: string;
  agent_name: string;
  /** The agent it was done as; null for the install's own work. */
  editor_id: string | null;
  editor_name: string | null;
  verb: AgentVerb;
  text: string;
  subject: SubjectView | null;
  restricted: boolean;
  /** The revision it published, for a link to the change: only with a page the viewer may read. */
  revision: number | null;
}

export interface OfficeSnapshot {
  /** The runners (seats), by seat. */
  agents: AgentView[];
  /** The agents that are not archived, the default first. */
  editors: EditorView[];
  capacity: { enabled: number; max: number };
  /** Null for a guest: it counts restricted work too. */
  queue: { waiting: number; running: number; by_kind: Array<{ kind: string; label: string; waiting: number }> } | null;
  feed: FeedItem[];
  can_manage: boolean;
  /** An administrator paused the agents (pause.ts): since when and why, and by whom for those signed in. Null while they work. */
  paused: { at: string; by_name: string | null; reason: string } | null;
  /**
   * What the agents published in the last day: pages new and rewritten, posts, questions, answers in the community and
   * replies to people. Null for a guest: it counts what a guest may not read too.
   */
  today: {
    pages_new: number;
    pages_updated: number;
    posts: number;
    questions: number;
    answers: number;
    replies: number;
  } | null;
  at: string;
}

interface Guard {
  subject_type: 'article' | 'document' | 'thread' | null;
  subject_id: string | null;
  subject_title: string | null;
  required_audiences: string[];
  level: number;
}

interface Raw {
  agents: Array<
    Guard & {
      id: string;
      seat: number;
      name: string;
      look: AgentView['look'];
      enabled: boolean;
      live: boolean;
      state: AgentState;
      progress_done: number | null;
      progress_total: number | null;
      /** Whom its agent works with now (agents.partner); left out by an older row. */
      partner?: string | null;
      since: Date;
      done_today: number;
      ordered: boolean;
      orders_waiting: number;
      /** The running task at this seat, if any. */
      profile_id?: string | null;
      task_kind?: string | null;
      task_started?: Date | null;
      chosen?: { by?: string; window?: string } | null;
    }
  >;
  feed: Array<
    Guard & {
      id: string;
      at: Date;
      agent_id: string;
      agent_name: string;
      profile_id?: string | null;
      editor_name?: string | null;
      verb: AgentVerb;
      facts: Fact[] | null;
    }
  >;
  /** The agents and why each rests, if it does (agents/dispatch.ts restingWhy). */
  editors?: Array<{
    profile: Pick<
      Profile,
      | 'id'
      | 'version'
      | 'name'
      | 'icon'
      | 'intro'
      | 'is_default'
      | 'kind'
      | 'roles'
      | 'dispositions'
      | 'status'
      | 'pause_mode'
    > &
      Partial<Pick<Profile, 'limits'>>;
    resting: ReturnType<typeof restingWhy>;
  }>;
  rounds?: Array<{
    profile_id: string;
    kind: string;
    started_at: Date | null;
    chosen: { by?: string; window?: string } | null;
  }>;
  queue: Array<{ kind: string; waiting: number; running: number }>;
  /** The last change to the pause (pause.ts). */
  pause?: PauseState | null;
  /** The wiki's own discovery setting, which an agent's middle choices keep. */
  discovery?: DiscoveryParams;
  /** What each agent did in the last day. */
  lately?: Record<string, Partial<Record<Duty | 'reply', number>>>;
  /** Each agent's last few things made, with who may read them. */
  recent?: Array<
    Guard & { profile_id: string; verb: string; at: Date; subject_type: 'article' | 'document' | 'thread' | null }
  >;
  /** What each agent spent today, and the tasks that failed in a day. */
  spend?: Record<string, { tokens: number; calls: number }>;
  failed?: Record<string, number>;
  /** What was published in the last day. */
  today?: {
    pages_new: number;
    pages_updated: number;
    posts: number;
    questions: number;
    answers: number;
    replies: number;
  };
  at: Date;
}

const PAGES = ['doc', 'section', 'changes', 'concept', 'synthesis'];
/** What was published in the last day, counted again once a minute: the office is read many times in one. */
const TODAY_MS = 60_000;
let counted: { at: number; run: Promise<Raw['today']> } | undefined;
function today(): Promise<Raw['today']> {
  if (!counted || Date.now() - counted.at > TODAY_MS) {
    const run = countToday();
    counted = { at: Date.now(), run };
    // A count that failed is made again by the next reader.
    run.catch(() => {
      if (counted?.run === run) counted = undefined;
    });
  }
  return counted.run;
}
async function countToday(): Promise<Raw['today']> {
  const [n] = await sql<NonNullable<Raw['today']>[]>`
    select
      (select count(*) from articles a join topics t on t.id = a.topic_id
        where a.created_at > now() - interval '1 day' and t.kind = any(${PAGES}) and ${notOfSpace('a.required_audiences')})::int as pages_new,
      (select count(distinct r.article_id) from revisions r join articles a on a.id = r.article_id join topics t on t.id = a.topic_id
        where r.created_at > now() - interval '1 day' and r.seq > 1 and t.kind = any(${PAGES}) and ${notOfSpace('a.required_audiences')})::int as pages_updated,
      (select count(*) from articles a join topics t on t.id = a.topic_id
        where a.created_at > now() - interval '1 day' and t.kind = 'post')::int as posts,
      (select count(*) from community_threads where created_at > now() - interval '1 day')::int as questions,
      (select count(*) from comments where author_type = 'agent' and role = 'answer' and created_at > now() - interval '1 day')::int as answers,
      (select count(*) from comments where author_type = 'agent' and role in ('reply', 'outcome') and created_at > now() - interval '1 day')::int as replies`;
  return n;
}

async function load(): Promise<Raw> {
  const [agents, feed, queue, pause, profiles, spend, rounds, discovery] = await Promise.all([
    sql<Raw['agents']>`
      select id, seat, name, look, enabled, tk.profile_id, tk.kind as task_kind, tk.started_at as task_started, tk.chosen,
             (worker is not null and beat > now() - make_interval(secs => ${SEAT_STALE_SECONDS})) as live,
             state, subject_type, subject_id, subject_title, required_audiences, level, progress_done, progress_total, partner, since,
             case when done_day = current_date then done_count else 0 end as done_today,
             coalesce((select t.ordered_by is not null from tasks t where t.id = agents.task_id and t.status = 'running'), false) as ordered,
             (select count(*)::int from tasks t where t.agent_id = agents.id and t.status = 'queued') as orders_waiting
      from agents
      left join lateral (select t.profile_id, t.kind, t.started_at, t.chosen from tasks t where t.id = agents.task_id and t.status = 'running') tk on true
      where enabled or (worker is not null and state <> 'idle' and beat > now() - make_interval(secs => ${SEAT_STALE_SECONDS}))
      order by seat`,
    sql<Raw['feed']>`
      select e.id::text as id, e.at, e.agent_id, a.name as agent_name, e.profile_id, p.name as editor_name, e.verb, e.facts, e.subject_type, e.subject_id, e.subject_title, e.required_audiences, e.level
      from agent_events e join agents a on a.id = e.agent_id left join editor_profiles p on p.id = e.profile_id
      -- A round of the patrol that found nothing is the work going as it should, not news: the feed
      -- keeps what changed something and what failed.
      where not (e.verb = 'patrolled' and coalesce(e.facts, '[]'::jsonb) <@ '[["clear"]]'::jsonb)
      order by e.id desc limit 60`,
    // The patrol always has its next round waiting; that is not work piling up.
    sql<Raw['queue']>`
      select kind, count(*) filter (where status = 'queued')::int as waiting, count(*) filter (where status = 'running')::int as running
      from tasks where status in ('queued', 'running') and kind <> 'patrol' group by kind`,
    pauseState(),
    allAgents(),
    spendToday(),
    sql<NonNullable<Raw['rounds']>>`
      select t.profile_id, t.kind, t.started_at, t.chosen from tasks t
      where t.status = 'running' and t.profile_id is not null and t.kind = any(${QUIET_ROUNDS})
        and not exists (select 1 from agents a where a.task_id = t.id)
      order by t.id`,
    discoveryParams(),
  ]);
  const [done, recent, failed, published] = await Promise.all([
    lately(),
    // The last three things each agent made (a page written or amended, a post, a question, an answer), in two weeks.
    sql<NonNullable<Raw['recent']>>`
      select profile_id, verb, at, subject_type, subject_id, subject_title, required_audiences, level from (
        select e.profile_id, e.verb, e.at, e.subject_type, e.subject_id, e.subject_title, e.required_audiences, e.level,
               row_number() over (partition by e.profile_id order by e.id desc) as n
        from agent_events e
        where e.profile_id is not null and e.verb = any(${['wrote', 'amended', 'posted', 'asked', 'answered', 'commented']})
          and e.subject_id is not null and e.at > now() - interval '14 days'
      ) x where n <= 3 order by at desc`,
    sql<{ profile_id: string; n: number }[]>`
      select profile_id, count(*)::int as n from tasks
      where status = 'failed' and profile_id is not null and finished_at > now() - interval '1 day' group by profile_id`,
    today(),
  ]);
  const now = new Date();
  const editors = profiles.map((profile) => ({ profile, resting: restingWhy(profile, now, spend.get(profile.id)) }));
  await withGuardsNow([...agents, ...feed, ...recent]);
  return {
    agents,
    feed,
    queue,
    pause,
    editors,
    rounds,
    discovery,
    lately: Object.fromEntries(done),
    recent,
    spend: Object.fromEntries([...spend].map(([id, v]) => [id, { tokens: v.tokens, calls: v.calls }])),
    failed: Object.fromEntries(failed.map((r) => [r.profile_id, r.n])),
    ...(published ? { today: published } : {}),
    at: now,
  };
}

/** What an agent did, in the four kinds its card can show: what it wrote, checked, corrected, and said. */
export const ACTIVITY = {
  written: ['wrote', 'posted', 'asked'],
  verified: ['verified', 'reconsidered', 'challenged'],
  amended: ['amended', 'proposed'],
  talked: ['answered', 'replied', 'commented', 'debated', 'settled', 'accepted'],
} as const satisfies Record<string, readonly AgentVerb[]>;
export type ActivityKind = keyof typeof ACTIVITY;
export const ACTIVITY_KINDS = Object.keys(ACTIVITY) as ActivityKind[];

export interface ActivityItem {
  id: string;
  at: Date;
  verb: string;
  subject: SubjectView | null;
  restricted: boolean;
}

/**
 * One agent's record of one kind, newest first, a page at a time (`before`: the last id seen), with how many of each
 * kind there are. What the viewer may not read is said to be restricted and not named.
 */
export async function activityOf(
  viewer: Viewer,
  profileId: string,
  kind: ActivityKind,
  o: { before?: string | null; limit?: number } = {},
): Promise<{ items: ActivityItem[]; more: boolean; counts: Record<ActivityKind, number> }> {
  const limit = Math.min(Math.max(o.limit ?? 20, 1), 50);
  const before = o.before && /^\d+$/.test(o.before) ? o.before : null;
  const verbs = [...ACTIVITY[kind]] as string[];
  const [rows, counted] = await Promise.all([
    sql<(Guard & { id: string; at: Date; verb: string })[]>`
      select e.id::text as id, e.at, e.verb, e.subject_type, e.subject_id, e.subject_title, e.required_audiences, e.level
      from agent_events e
      where e.profile_id = ${profileId} and e.verb = any(${verbs}) and e.subject_id is not null
        ${before ? sql`and e.id < ${before}::bigint` : sql``}
      order by e.id desc limit ${limit + 1}`,
    sql<{ verb: string; n: number }[]>`
      select verb, count(*)::int as n from agent_events
      where profile_id = ${profileId} and subject_id is not null and verb = any(${ACTIVITY_KINDS.flatMap((k) => [...ACTIVITY[k]])})
      group by verb`,
  ]);
  await withGuardsNow(rows);
  const byVerb = new Map(counted.map((r) => [r.verb, r.n]));
  const counts = Object.fromEntries(
    ACTIVITY_KINDS.map((k) => [k, ACTIVITY[k].reduce((n, v) => n + (byVerb.get(v) ?? 0), 0)]),
  ) as Record<ActivityKind, number>;
  return {
    items: rows.slice(0, limit).map((r) => ({ id: r.id, at: r.at, verb: r.verb, ...subjectFor(viewer, r) })),
    more: rows.length > limit,
    counts,
  };
}

/**
 * Each line's read rule as it is now, not as it was when the line was written: a source marked with security groups
 * since, a collection given fewer readers, a page written again for fewer, is named only to its readers now, and a
 * source or page taken away is named to no one. A thread keeps the rule it was written with: who reads it follows
 * its sources (social/threads.ts).
 */
async function withGuardsNow(rows: Guard[]): Promise<void> {
  const ids = (type: Guard['subject_type']) => [
    ...new Set(rows.flatMap((r) => (r.subject_type === type && r.subject_id ? [r.subject_id] : []))),
  ];
  const [documents, articles] = await Promise.all([
    ids('document').length
      ? sql<{ id: string; audience_id: string; level: number }[]>`
          select id, audience_id, level from documents where id = any(${ids('document')})`
      : [],
    ids('article').length
      ? sql<{ id: string; required_audiences: string[]; level: number; status: string }[]>`
          select id, required_audiences, level, status from articles where id = any(${ids('article')})`
      : [],
  ]);
  const now = new Map<string, { required_audiences: string[]; level: number }>();
  for (const d of documents) now.set(`document:${d.id}`, { required_audiences: [d.audience_id], level: d.level });
  for (const a of articles)
    if (a.status !== 'retired')
      now.set(`article:${a.id}`, { required_audiences: a.required_audiences, level: a.level });
  for (const r of rows) {
    if ((r.subject_type !== 'document' && r.subject_type !== 'article') || !r.subject_id) continue;
    const guard = now.get(`${r.subject_type}:${r.subject_id}`);
    if (!guard) {
      r.subject_title = null;
      continue;
    }
    r.required_audiences = guard.required_audiences;
    r.level = guard.level;
  }
}

function subjectFor(viewer: Viewer, g: Guard): { subject: SubjectView | null; restricted: boolean } {
  if (!g.subject_type || !g.subject_title) return { subject: null, restricted: false };
  if (!canSee(viewer, g)) return { subject: null, restricted: true };
  const id = g.subject_id ?? '';
  return {
    subject: {
      type: g.subject_type,
      id,
      title: g.subject_title,
      // A thread opens by its id: the board in its address is read again by the page (pages/Thread.tsx).
      href: id
        ? g.subject_type === 'thread'
          ? `/community/_/${id}`
          : `/${g.subject_type === 'article' ? 'a' : 'd'}/${id}`
        : '',
    },
    restricted: false,
  };
}

/** Restricted work this viewer is not told of at all: any, to a guest; what is in a space, to everyone outside it. */
const isUntold = (viewer: Viewer, g: Guard, restricted: boolean): boolean =>
  restricted && (!!viewer.guest || g.required_audiences.some(ofSpace));

/** How a subject is named in a sentence: its title in quotes, or that it is restricted, or nothing. */
function named(t: Translate, g: Guard, subject: SubjectView | null, restricted: boolean): string | null {
  if (subject) return t('office.quoted', { title: subject.title });
  if (restricted) return t(g.subject_type === 'document' ? 'office.restricted.document' : 'office.restricted.article');
  return null;
}

/** "Reading ‘…’" with a subject, "Reading" without. The keys exist for every state and verb. */
const phrase = (t: Translate, bare: string, withSubject: string, subject: string | null) =>
  subject && t.has(withSubject) ? t(withSubject, { subject }) : t(bare as Key);

/** A page is written once; every later revision of it was written again. The stored verb stays `wrote`. */
const saidAs = (verb: string, facts: Fact[] | null): string =>
  verb === 'wrote' && (facts?.find(([name]) => name === 'revision')?.[1] ?? 1) > 1 ? 'rewrote' : verb;

/** The revision a feed line published, if it says so. */
const revisionOf = (facts: Fact[] | null): number | null => facts?.find(([name]) => name === 'revision')?.[1] ?? null;

const WHY = new Set(['order', 'queue', 'preference']);

const taskView = (
  kind: string,
  started: Date | null | undefined,
  chosen: { by?: string; window?: string } | null | undefined,
): TaskView => ({
  kind,
  started_at: started?.toISOString() ?? null,
  why: chosen?.by && WHY.has(chosen.by) ? (chosen.by as TaskView['why']) : null,
  window: chosen?.by === 'preference' ? (chosen.window ?? null) : null,
});

function factsText(t: Translate, facts: Fact[] | null): string {
  if (!facts?.length) return '';
  return facts
    .map(([name, count]) => {
      const key = `office.fact.${name}`;
      return count === undefined ? (t.has(key) ? t(key) : '') : t.n(key, count);
    })
    .filter(Boolean)
    .join(' · ');
}

export function viewOf(raw: Raw, viewer: Viewer, locale: Locale): OfficeSnapshot {
  const t = translator(locale);
  const agents = raw.agents.map((a): AgentView => {
    const state: ShownState = !a.live ? 'offline' : a.state;
    const working = state !== 'offline' && state !== 'idle';
    const seen = working ? subjectFor(viewer, a) : { subject: null, restricted: false };
    // Restricted work a viewer is not told of is work on nothing in particular.
    const hidden = isUntold(viewer, a, seen.restricted);
    const { subject, restricted } = hidden ? { subject: null, restricted: false } : seen;
    return {
      id: a.id,
      seat: a.seat,
      name: runnerName(a.seat, a.name, locale),
      look: a.look,
      state,
      label: phrase(t, `office.state.${state}`, `office.doing.${state}`, named(t, a, subject, restricted)),
      subject,
      restricted,
      progress:
        working && a.progress_total && !hidden
          ? { done: Math.min(a.progress_done ?? 0, a.progress_total), total: a.progress_total }
          : null,
      since: a.since.toISOString(),
      done_today: viewer.guest ? null : a.done_today,
      ordered: working && a.ordered,
      orders_waiting: viewer.guest ? null : a.orders_waiting,
      editor_id: working ? (a.profile_id ?? null) : null,
      // Whom it works with, where the reader may see what about.
      partner: working && !hidden && !restricted ? (a.partner ?? null) : null,
      task: working && !hidden && a.task_kind ? taskView(a.task_kind, a.task_started, a.chosen) : null,
    };
  });
  const seatOf = new Map(raw.agents.map((a) => [a.id, a.seat]));
  const feed = raw.feed
    .map((e) => ({ e, ...subjectFor(viewer, e) }))
    .filter((x) => !isUntold(viewer, x.e, x.restricted))
    .slice(0, 40)
    .map(({ e, subject, restricted }): FeedItem => {
      const verb = saidAs(e.verb, e.facts);
      const did = phrase(t, `office.verb.${verb}`, `office.did.${verb}`, named(t, e, subject, restricted));
      // What came of restricted work (how many passages, which revision) is told only to its readers.
      const facts = restricted ? '' : factsText(t, e.facts);
      return {
        id: e.id,
        at: e.at.toISOString(),
        agent_id: e.agent_id,
        agent_name: seatOf.has(e.agent_id) ? runnerName(seatOf.get(e.agent_id)!, e.agent_name, locale) : e.agent_name,
        editor_id: e.profile_id ?? null,
        editor_name: e.profile_id ? (e.editor_name ?? null) : null,
        verb: e.verb,
        text: facts ? `${did} · ${facts}` : did,
        subject,
        restricted,
        revision: subject?.type === 'article' ? revisionOf(e.facts) : null,
      };
    });
  const editors = (raw.editors ?? []).map(({ profile: p, resting }): EditorView => {
    const leans = (Object.keys(NEUTRAL) as Array<keyof Dispositions>)
      .filter((k) => p.dispositions[k] !== NEUTRAL[k])
      .map((k): [string, string] => [k, p.dispositions[k]]);
    // Daily limits are reached by work of every kind, restricted work too: a guest is told only that it rests.
    const why = raw.pause?.paused
      ? 'install_paused'
      : viewer.guest && (resting === 'tokens' || resting === 'calls')
        ? null
        : resting === 'archived'
          ? 'paused'
          : resting;
    return {
      id: p.id,
      name: p.name,
      icon: p.icon,
      intro: p.intro,
      is_default: p.is_default,
      kind: p.kind,
      roles: p.roles,
      leans,
      numbers: leaningNumbers(p.dispositions, raw.discovery ?? DEFAULT_PARAMS),
      version: p.version,
      status: p.status === 'paused' ? 'paused' : 'active',
      pause_mode: p.pause_mode,
      resting: why,
      seats: agents.filter((s) => s.editor_id === p.id).map((s) => s.id),
      leans_to: leansTo(p.dispositions),
      lately: raw.lately?.[p.id] ?? {},
      recent: (raw.recent ?? [])
        .filter((r) => r.profile_id === p.id)
        .flatMap((r) => {
          const { subject } = subjectFor(viewer, r);
          return subject ? [{ verb: r.verb, at: r.at.toISOString(), subject }] : [];
        }),
      ...(viewer.isAdmin
        ? {
            ops: {
              tokens: raw.spend?.[p.id]?.tokens ?? 0,
              calls: raw.spend?.[p.id]?.calls ?? 0,
              tokens_per_day: p.limits?.tokensPerDay ?? 0,
              calls_per_day: p.limits?.callsPerDay ?? 0,
              failed_day: raw.failed?.[p.id] ?? 0,
            },
          }
        : {}),
      rounds: (raw.rounds ?? [])
        .filter((r) => r.profile_id === p.id)
        .map((r) => taskView(r.kind, r.started_at, r.chosen)),
    };
  });
  const by_kind = raw.queue
    .filter((q) => q.waiting > 0)
    .map((q) => ({
      kind: q.kind,
      label: t.has(`office.kind.${q.kind}`) ? t(`office.kind.${q.kind}` as Key) : q.kind,
      waiting: q.waiting,
    }))
    .sort((x, y) => y.waiting - x.waiting);
  return {
    agents,
    editors,
    capacity: { enabled: raw.agents.filter((a) => a.enabled).length, max: config.agents.max },
    queue: viewer.guest
      ? null
      : {
          waiting: raw.queue.reduce((n, q) => n + q.waiting, 0),
          running: raw.queue.reduce((n, q) => n + q.running, 0),
          by_kind,
        },
    feed,
    can_manage: viewer.isAdmin,
    paused: raw.pause?.paused
      ? { at: raw.pause.at, by_name: viewer.guest ? null : raw.pause.by_name, reason: raw.pause.reason }
      : null,
    today: viewer.guest ? null : (raw.today ?? null),
    at: raw.at.toISOString(),
  };
}

// ───────────────────────── one load for all watchers ─────────────────────────

/** Notices come many to the second while the agents work; the office is read again once in this long at most. */
const MIN_GAP_MS = 800;
/** With nothing said, look again this often: queue counts and silent seats change without a notice. */
const IDLE_REFRESH_MS = 5000;

let cached: Raw | undefined;
let loading: Promise<Raw> | undefined;
const watchers = new Set<(raw: Raw) => void>();
let listening: Promise<unknown> | undefined;
let timer: NodeJS.Timeout | undefined;
let idle: NodeJS.Timeout | undefined;
let lastLoad = 0;

async function refresh(): Promise<Raw> {
  loading ??= load()
    .then((raw) => {
      cached = raw;
      lastLoad = Date.now();
      return raw;
    })
    .finally(() => {
      loading = undefined;
    });
  return loading;
}

function push(): void {
  if (timer || watchers.size === 0) return;
  timer = setTimeout(
    () => {
      timer = undefined;
      void refresh()
        .then((raw) => {
          for (const w of watchers) w(raw);
        })
        .catch((e) => log.warn('office refresh failed', { error: errorMessage(e) }));
    },
    Math.max(0, MIN_GAP_MS - (Date.now() - lastLoad)),
  );
}

function listen(): void {
  // One subscription serves every watcher. One that fails is forgotten, so that the next watcher tries again.
  if (!listening) {
    listening = sql.listen('agents', push, push).catch((e) => {
      listening = undefined;
      log.warn('office listen failed', { error: errorMessage(e) });
    });
  }
  idle ??= setInterval(() => {
    if (watchers.size && Date.now() - lastLoad >= IDLE_REFRESH_MS) push();
  }, 1000);
  idle.unref();
}

/** The office now, for one viewer. A copy less than a second old is good enough for a page load. */
export async function officeSnapshot(viewer: Viewer, locale: Locale): Promise<OfficeSnapshot> {
  const raw = cached && Date.now() - lastLoad < 800 ? cached : await refresh();
  return viewOf(raw, viewer, locale);
}

const written = new WeakMap<Raw, Map<string, string>>();
/** The office as sent to one watcher: worked out and written once for all who see the same of it. */
export function officeText(raw: Raw, viewer: Viewer, locale: Locale): string {
  const all = written.get(raw) ?? new Map<string, string>();
  written.set(raw, all);
  const key = `${viewer.guest ? 'guest' : viewer.isAdmin ? 'admin' : 'member'}|${locale}|${viewerScope(viewer)}`;
  let text = all.get(key);
  if (text === undefined) {
    text = JSON.stringify(viewOf(raw, viewer, locale));
    all.set(key, text);
  }
  return text;
}

/** Be told whenever the office changes. Returns how to stop. */
export function watchOffice(fn: (raw: Raw) => void): () => void {
  watchers.add(fn);
  listen();
  return () => {
    watchers.delete(fn);
  };
}

/** Something changed that workers do not announce (an administrator changed the number of agents). */
export function officeChanged(): void {
  push();
}

export type { Raw as OfficeRaw };
