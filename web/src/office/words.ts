/**
 * The office's sentences about an agent, shared by the room's list, the chosen agent's card and
 * the runners. Each mood has its own words and its own picture, so no state is told by colour.
 */
import type { Disposition } from '../admin/editors/types';
import type { PixelName } from '../components/KiwiMotion';
import { inEveryLocale, type Translate } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { type Character, habitOf, type Mood } from './cast';
import { ORDER, position } from './dispositions';
import type { IconName } from './icons';
import {
  type AgentState,
  type AgentView,
  type Duty,
  type EditorView,
  type FeedItem,
  type OfficeSnapshot,
  STATE_LABEL,
  STATE_SAID,
  type TaskView,
} from './types';

/** What a runner is doing, in a sentence. A label that only repeats the state says nothing new. */
export function runnerSaid(a: AgentView, t: Translate): string {
  // The server words the label; when it only names the state, in whichever language, our own sentence says more.
  if (a.label && !inEveryLocale(STATE_LABEL[a.state]).includes(a.label)) return a.label;
  return t(STATE_SAID[a.state]);
}

const EDITORIAL = new Set(['write', 'review', 'discover', 'organise', 'trial']);

/** A kind of task, as the Agents console names it. */
export const kindLabel = (kind: string, t: Translate) =>
  EDITORIAL.has(kind) ? t(`agents.kind.${kind}` as Key) : t('agents.kind.other', { kind });

/** Why the task in hand was taken, when the server knows. */
export function whyLabel(task: TaskView, t: Translate): string | null {
  if (task.why === 'preference')
    return task.window ? t('agents.now.why.preference', { window: t(`agents.fx.window.${task.window}` as Key) }) : null;
  if (task.why === 'order') return t('agents.now.why.order');
  if (task.why === 'queue') return t('agents.now.why.queue');
  return null;
}

/** The short name of a mood, for the chip beside the agent's name. Working moods name the work. */
export function moodLabel(c: Character, t: Translate): string {
  switch (c.mood) {
    case 'working':
    case 'stopping':
      return c.lead
        ? t(STATE_LABEL[c.lead.state])
        : c.rounds[0]
          ? kindLabel(c.rounds[0].kind, t)
          : t('office.stat.working');
    case 'waiting':
      return t('office.mood.waiting');
    case 'noRunner':
      return t('office.mood.noRunner');
    case 'failed':
      return t('office.mood.failed');
    case 'paused':
      return t('office.mood.paused');
    case 'resting':
      return c.editor.resting === 'hours' ? t('office.mood.hours') : t('office.mood.limit');
  }
}

/** The picture beside that name: the work itself, or what keeps the agent from it. */
export function moodIcon(c: Character): IconName {
  if (c.mood === 'working' || c.mood === 'stopping')
    return c.lead ? c.lead.state : c.state === 'indexing' ? 'indexing' : 'researching';
  if (c.mood === 'noRunner') return 'offline';
  if (c.mood === 'waiting') return 'idle';
  return c.mood;
}

/** When a working agent will stop, if it was asked to. */
export function stopsLabel(c: Character, t: Translate): string | null {
  if (c.mood !== 'stopping') return null;
  if (c.editor.resting === 'install_paused') return t('office.said.stopsAll');
  return c.editor.pause_mode === 'now' ? t('office.said.stopsNow') : t('office.said.stopsAfter');
}

/** What the agent is doing, or why it is not, in one sentence. */
export function moodSaid(c: Character, t: Translate): string {
  switch (c.mood) {
    case 'working':
    case 'stopping':
      // A round has no one subject: the chip names the work, the sentence where it looks.
      return c.lead ? runnerSaid(c.lead, t) : c.rounds[0] ? t('office.card.wholeWiki') : t('office.said.waiting');
    case 'waiting':
      return t('office.said.waiting');
    case 'noRunner':
      return t('office.said.noRunner');
    case 'failed':
      return c.failure?.text || t('office.said.failed');
    case 'paused':
      return c.editor.resting === 'install_paused' ? t('agents.resting.install_paused') : t('office.said.paused');
    case 'resting':
      return t(`agents.resting.${c.editor.resting ?? 'hours'}` as Key);
  }
}

/** The tone a mood's chip repeats for those who see colour; the words carry it. */
export const MOOD_TONE: Record<Mood, '' | 'accent' | 'warn' | 'del'> = {
  working: 'accent',
  stopping: 'warn',
  waiting: '',
  noRunner: 'warn',
  failed: 'del',
  paused: 'warn',
  resting: '',
};

/** Where a finished line leads: the change it made, when it published a revision with one before it. */
export function resultOf(f: FeedItem): { compare: string | null } {
  const r = f.revision;
  if (f.subject?.type === 'article' && typeof r === 'number' && r > 1 && (f.verb === 'wrote' || f.verb === 'amended')) {
    return { compare: `/a/${f.subject.id}/diff?from=${r - 1}&to=${r}` };
  }
  return { compare: null };
}

/* ───────── the kiwis in pixels ───────── */

/** The motion for each kind of work: at the keyboard, looking things up, checking, filing, carrying to the board. */
const STATE_MOTION: Record<AgentState, PixelName> = {
  offline: 'sleep',
  idle: 'coffee',
  reading: 'browse',
  looking: 'browse',
  linking: 'verify',
  planning: 'browse',
  researching: 'browse',
  writing: 'write',
  amending: 'write',
  verifying: 'verify',
  publishing: 'carry',
  indexing: 'index',
  patrolling: 'browse',
  filing: 'index',
  blogging: 'write',
  asking: 'browse',
  answering: 'write',
  replying: 'verify',
  comparing: 'book',
  challenging: 'verify',
  debating: 'browse',
  settling: 'write',
  revisiting: 'book',
};
const HABIT_MOTION = { coffee: 'coffee', read: 'book', nap: 'sleep' } as const;

/**
 * The motion that shows what a character is doing, as the room shows it: the work in hand at its
 * desk; waiting its turn while work of its kind waits for a runner; asleep when it may not work;
 * and otherwise the lounge habit its place in the room gives it (coffee, a book, a nap).
 */
export function motionOf(c: Character): PixelName {
  if (c.mood === 'working' || c.mood === 'stopping')
    return c.lead ? STATE_MOTION[c.lead.state] : c.state === 'indexing' ? 'index' : 'browse';
  if (c.mood === 'waiting' && c.queued) return 'wait';
  if (c.mood === 'failed') return 'wait';
  if (c.mood === 'paused' || c.mood === 'noRunner') return 'sleep';
  return HABIT_MOTION[habitOf(c.seat)];
}

/** The motion that goes with a line of what was done. */
export const VERB_MOTION: Record<FeedItem['verb'], PixelName> = {
  read: 'browse',
  looked: 'browse',
  linked: 'verify',
  planned: 'browse',
  wrote: 'write',
  amended: 'write',
  proposed: 'carry',
  verified: 'verify',
  indexed: 'index',
  patrolled: 'browse',
  filed: 'index',
  posted: 'write',
  asked: 'browse',
  answered: 'write',
  replied: 'verify',
  commented: 'browse',
  accepted: 'done',
  reconsidered: 'book',
  challenged: 'verify',
  debated: 'browse',
  settled: 'done',
  carried: 'carry',
  revisited: 'done',
  failed: 'wait',
};

/* ───────── duties and temperaments ───────── */

export const dutyLabel = (d: Duty | 'reply', t: Translate): string => t(`office.duty.${d}` as Key);

/** A disposition and the agent's choice of it, said as a word about the agent (꼼꼼함, 신중함). */
export interface Trait {
  d: Disposition;
  choice: string;
  word: string;
}

const traitWord = (d: Disposition, choice: string, t: Translate) => t(`office.trait.${d}.${choice}` as Key);

/** An agent's temperament in words, in the order the leanings sheet has them. */
export function traitsOf(e: Pick<EditorView, 'leans'>, t: Translate): Trait[] {
  const held = new Map(e.leans);
  return ORDER.flatMap((d) => {
    const choice = held.get(d);
    return choice && position(d, choice) !== 0 ? [{ d, choice, word: traitWord(d, choice, t) }] : [];
  });
}

/* ───────── the day ───────── */

/** What the agents finished lately, by what it is for a reader: wiki pages, blog posts, the community. */
export interface DayCount {
  /** `day`: since midnight; `hours`: the last 24 hours; `done`: tasks of every kind, since midnight. */
  span: 'day' | 'hours' | 'done';
  wiki: number;
  blog: number;
  community: number;
  done: number;
}

/** Pages published: a proposal waits for its review, and is counted when it is published as written. */
const WIKI_VERBS = new Set(['wrote', 'amended']);
const COMMUNITY_VERBS = new Set(['asked', 'answered', 'accepted']);

/**
 * What the agents finished, from what the office says: the server's count of the last 24 hours
 * where there is one; else the feed, when it reaches back to midnight (it then holds the whole
 * day); else the runners' count of tasks done today, for someone signed in. Null when none of these
 * can be told truthfully.
 */
export function dayOf(snap: OfficeSnapshot): DayCount | null {
  // What was published, as the server counts it: pages new and rewritten, posts, questions and answers.
  if (snap.today) {
    const d = snap.today;
    return {
      span: 'hours',
      wiki: d.pages_new + d.pages_updated,
      blog: d.posts,
      community: d.questions + d.answers,
      done: 0,
    };
  }
  const editors = snap.editors ?? [];
  if (editors.some((e) => e.lately)) {
    const sum = (k: Duty | 'reply') => editors.reduce((n, e) => n + (e.lately?.[k] ?? 0), 0);
    return { span: 'hours', wiki: sum('write'), blog: sum('post'), community: sum('visit'), done: 0 };
  }
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const oldest = snap.feed.at(-1);
  if (snap.feed.length > 0 && oldest && new Date(oldest.at) < midnight) {
    const today = snap.feed.filter((f) => new Date(f.at) >= midnight);
    const count = (verbs: Set<string>) => today.filter((f) => verbs.has(f.verb)).length;
    return {
      span: 'day',
      wiki: count(WIKI_VERBS),
      blog: today.filter((f) => f.verb === 'posted').length,
      community: count(COMMUNITY_VERBS),
      done: 0,
    };
  }
  if (snap.agents.some((a) => a.done_today !== null)) {
    return {
      span: 'done',
      wiki: 0,
      blog: 0,
      community: 0,
      done: snap.agents.reduce((n, a) => n + (a.done_today ?? 0), 0),
    };
  }
  return null;
}
