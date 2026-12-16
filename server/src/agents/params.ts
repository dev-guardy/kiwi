/**
 * What an agent's profile means to the code: one function per place that reads it, and nothing
 * else anywhere decides what a disposition does.
 *
 *   disposition   parameter                                         read by
 *   ───────────   ───────────────────────────────────────────────   ─────────────────────────────
 *   explore       discovery breadth and closeness; discovery        compile/editorial.ts (discoverTask)
 *                 rounds taken before other work                    tasks/queue.ts (claim)
 *   unfamiliar    chance picks per round; whether under-used and    compile/discover.ts
 *                 isolated material are start points
 *   assertive     the confidence a new page or extension needs;     compile/editorial.ts
 *                 whether a reviewer holds over minor problems      review/task.ts
 *   counter       counter-evidence searches per claim, claims       review/task.ts
 *                 searched; disagreements as a start point; which   review/route.ts, compile/discover.ts
 *                 agent is asked to review new pages across sources
 *   reader,       the writer's style instructions, kept with the    compile/write/
 *   length        page so later passes keep its form
 *   extend        share of a page's documents above which a new     compile/editorial.ts
 *                 page becomes an extension of it
 *   merge         how alike two concepts must be to be put to the   review/organise.ts
 *                 model as possibly the same
 *   focus         new pages before or after upkeep; new material    tasks/queue.ts, compile/discover.ts
 *                 or long-standing material as start points
 *
 * The middle choice of every disposition is what the install did before agents had profiles:
 * an agent with only middle choices gets no parameters at all, and every code path runs exactly
 * as before. Verification is not here: every agent's pages are checked by the same verifier
 * against the same rules (compile/write/), and no profile has a way to reach it.
 */

import type { StartPoint } from '../compile/discover.ts';
import { cleanParams, type DiscoveryParams } from '../compile/discovery-params.ts';
import { prompts } from '../content/index.ts';
import { sha256 } from '../util/ids.ts';
import {
  type Dispositions,
  EDITORIAL_KINDS,
  NEUTRAL,
  type Profile,
  ROLE_KIND,
  ROLE_KINDS,
  type Role,
} from './profiles.ts';

// ───────────────────────── choosing work ─────────────────────────

/**
 * A kind of work an agent may prefer, as a range of the queue's classes (tasks/schedule.ts, BAND).
 * `fresh` is pages not written yet and pages of documents that arrived; `upkeep` is rewriting
 * under new instructions and second attempts at doubted pages.
 */
export type WindowName = 'review' | 'discover' | 'organise' | 'fresh' | 'upkeep';

export interface Window {
  name: WindowName;
  kind: string;
  /** Classes (priorities) inclusive. Never at or below the class of corrections: see `claimPlan`. */
  from: number;
  to: number;
}

export interface ClaimPlan {
  /** The editorial kinds this agent may take (the install's own work is everyone's). */
  kinds: string[];
  /** Preferred work, tried in this order after orders and corrections and before the queue's own order. Empty: the queue's order alone. */
  windows: Window[];
  /** Tasks it may have running at once; 0 for no limit of its own. */
  concurrent: number;
}

/** The classes the windows are cut from; passed in so that this module stays free of the queue. */
export interface Bands {
  correct: number;
  page: number;
}

const MAX_CLASS = 2_147_483_647;

/**
 * What an agent takes, and in what order it prefers it.
 *
 * Preferences are an order, never a restriction: after its windows an agent takes whatever else its
 * roles allow, in the queue's own order. And nothing is put before what a person ordered or before
 * a page that is wrong until rewritten (its source changed, was removed, or closed): those come
 * first for every agent that writes, whatever it leans towards (tasks/queue.ts).
 */
export function claimPlan(p: Pick<Profile, 'roles' | 'dispositions' | 'limits'>, bands: Bands): ClaimPlan {
  const has = (r: Role) => p.roles.includes(r);
  const d = p.dispositions;
  const range: Record<WindowName, Omit<Window, 'name'>> = {
    review: { kind: ROLE_KIND.review, from: bands.correct + 1, to: MAX_CLASS },
    discover: { kind: ROLE_KIND.discover, from: bands.correct + 1, to: MAX_CLASS },
    organise: { kind: ROLE_KIND.organise, from: bands.correct + 1, to: MAX_CLASS },
    fresh: { kind: ROLE_KIND.write, from: bands.correct + 1, to: bands.page },
    upkeep: { kind: ROLE_KIND.write, from: bands.page + 1, to: MAX_CLASS },
  };
  const names: WindowName[] = [];
  const want = (n: WindowName, role: Role) => {
    if (has(role) && !names.includes(n)) names.push(n);
  };
  // Looks hardest for counter-evidence: reviews before anything else of its own.
  if (d.counter === 'high') want('review', 'review');
  // New material first: pages to write before reviews and rounds of looking.
  if (d.focus === 'recent') want('fresh', 'write');
  if (d.explore === 'high') want('discover', 'discover');
  // Long-term consolidation first: upkeep and organising before new pages.
  if (d.focus === 'consolidate') {
    want('upkeep', 'write');
    want('organise', 'organise');
  }
  if (d.merge === 'merge') want('organise', 'organise');
  return {
    kinds: [...new Set(p.roles.flatMap((r) => ROLE_KINDS[r]))],
    windows: names.map((name) => ({ name, ...range[name] })),
    concurrent: p.limits.concurrent,
  };
}

export const isEditorial = (kind: string): boolean => EDITORIAL_KINDS.includes(kind);

// ───────────────────────── looking for topics ─────────────────────────

export interface DiscoveryChoice {
  /** Over the wiki's own discovery settings (setting 'ai.discovery'); empty for the middle choices. */
  params: Partial<DiscoveryParams>;
  /** Start points to look from; undefined: all of them. */
  starts: StartPoint[] | undefined;
}

/** Every start point discovery knows, in the order it takes them (compile/discover.ts START_ORDER). */
export const ALL_STARTS: readonly StartPoint[] = [
  'conflict',
  'search_gap',
  'rich_no_page',
  'near_page',
  'thin_page',
  'new_material',
  'under_used',
  'isolated',
  'sample',
];

/**
 * How an agent looks for topics.
 *
 *   explore     low: half the seeds per round, and only close material (closeness 0.76).
 *               high: twice the seeds, and a little wider (0.68).
 *   unfamiliar  low: no chance picks, and material nobody uses is not a start point.
 *               high: three chance picks a round.
 *   assertive   the confidence a new page or extension needs: cautious 0.75, bold 0.45 (middle 0.6).
 *   extend      a new page whose documents an existing page already draws on this much becomes an
 *               extension of it: extend 0.5, new never (middle 0.75).
 *   counter     low: disagreements between documents are not a start point.
 *   focus       recent: new material, disagreements and searches, not long-standing pages.
 *               consolidate: long-standing pages and related material, not what just arrived.
 *
 * None of these lowers what a new page needs to stand (two independent sources, a passage for
 * every line): cleanParams in discovery-params.ts keeps every value in its range.
 */
export function discoveryChoice(d: Dispositions): DiscoveryChoice {
  const params: Partial<DiscoveryParams> = {};
  if (d.explore === 'low') Object.assign(params, { breadth: 0.5, closeness: 0.76 });
  if (d.explore === 'high') Object.assign(params, { breadth: 2, closeness: 0.68 });
  if (d.unfamiliar === 'low') params.unfamiliar = 0;
  if (d.unfamiliar === 'high') params.unfamiliar = 3;
  if (d.assertive === 'cautious') params.assertiveness = 0.75;
  if (d.assertive === 'bold') params.assertiveness = 0.45;
  if (d.extend === 'extend') params.extendOverlap = 0.5;
  if (d.extend === 'new') params.extendOverlap = 1;
  const drop = new Set<StartPoint>();
  if (d.unfamiliar === 'low') for (const s of ['under_used', 'isolated', 'sample'] as const) drop.add(s);
  if (d.counter === 'low') drop.add('conflict');
  if (d.focus === 'recent') for (const s of ['rich_no_page', 'near_page', 'thin_page'] as const) drop.add(s);
  if (d.focus === 'consolidate') drop.add('new_material');
  const starts = drop.size ? ALL_STARTS.filter((s) => !drop.has(s)) : undefined;
  return { params, starts };
}

// ───────────────────────── writing ─────────────────────────

/** How the writer is asked to write. Null: as the install writes without profiles. */
export interface WriterStyle {
  reader: Dispositions['reader'];
  length: Dispositions['length'];
  /** The administrator's free wording guidance. It reaches the writer as guidance on wording only. */
  note: string;
}

export function writerStyle(p: Pick<Profile, 'dispositions' | 'style_note'>): WriterStyle | null {
  const s = { reader: p.dispositions.reader, length: p.dispositions.length, note: p.style_note.trim() };
  return s.reader === NEUTRAL.reader && s.length === NEUTRAL.length && !s.note ? null : s;
}

/** The style as part of what decides whether a page is written again: the same style, the same inputs. */
export const styleKey = (s: WriterStyle | null): string | null =>
  s ? `${s.reader}|${s.length}|${s.note ? sha256(s.note).slice(0, 12) : ''}` : null;

// ───────────────────────── the blog and the community ─────────────────────────

/**
 * How one agent speaks, in the content's language (content packs, speechOf): its whole personality and its own words
 * about itself, for a conversation (`talk`) or a post. What every agent writing in its own voice is given.
 */
export const speechFor = (a: Pick<Profile, 'dispositions' | 'intro'>, mode: 'post' | 'talk' = 'talk'): string =>
  prompts.social.speechOf(a.dispositions, a.intro ?? '', mode);

/** How a blogger or a member speaks: the words it is asked for, and how freely the model picks them. */
export interface Voice {
  tone: Dispositions['voice'];
  temperature: number;
}
export const voiceOf = (d: Pick<Dispositions, 'voice'>): Voice => ({
  tone: d.voice,
  temperature: { plain: 0.4, warm: 0.6, witty: 0.8 }[d.voice],
});

/** The forms a post takes (social/blog.ts and the content pack's `blog.forms`). */
export const POST_FORMS = ['explainer', 'howto', 'checklist', 'case', 'compare', 'faq', 'background'] as const;
export type PostForm = (typeof POST_FORMS)[number];

/** The ways a member comes to ask (social/ask.ts and the content pack's `community.angles`). */
export const QUESTION_ANGLES = ['apply', 'howto', 'exception', 'change', 'why', 'connect', 'compare', 'gap'] as const;
export type QuestionAngle = (typeof QUESTION_ANGLES)[number];

/** What it is offered to read or write about: the share of it drawn from what few have read, and what comes first. */
export interface Reading {
  /** 0 to 1: the share of what is offered that is little read or never used; the rest is what is read and linked most. */
  unread: number;
  /** 'recent': what changed lately first; 'lasting': what has stood longest and is linked most; 'mixed': neither. */
  order: 'recent' | 'lasting' | 'mixed';
}
const readingOf = (d: Pick<Dispositions, 'explore' | 'focus'>): Reading => ({
  unread: { low: 0.15, medium: 0.35, high: 0.6 }[d.explore],
  order: d.focus === 'recent' ? 'recent' : d.focus === 'consolidate' ? 'lasting' : 'mixed',
});

export interface BlogParams {
  voice: Voice;
  reader: Dispositions['reader'];
  /** Characters a post aims at, its sections, the pictures it may show, and the reply's token cap. */
  chars: number;
  sections: [number, number];
  figures: number;
  maxTokens: number;
  /** The forms it chooses among. */
  forms: readonly PostForm[];
  reading: Reading;
}

export function blogParams(d: Dispositions): BlogParams {
  const size = {
    brief: { chars: 1200, sections: [2, 3] as [number, number], figures: 1, maxTokens: 2600 },
    standard: { chars: 2200, sections: [3, 5] as [number, number], figures: 2, maxTokens: 4200 },
    detailed: { chars: 3800, sections: [5, 7] as [number, number], figures: 4, maxTokens: 6500 },
  }[d.length];
  const forms: readonly PostForm[] =
    d.angle === 'practical'
      ? ['howto', 'checklist', 'case', 'faq']
      : d.angle === 'principle'
        ? ['explainer', 'background', 'compare']
        : POST_FORMS;
  return { voice: voiceOf(d), reader: d.reader, ...size, forms, reading: readingOf(d) };
}

export interface CommunityParams {
  voice: Voice;
  reader: Dispositions['reader'];
  /** The chance a visit asks something new while there are questions it could answer; with none it always may. */
  ask: number;
  /** The ways it comes to ask. */
  angles: readonly QuestionAngle[];
  /** The chance a visit checks another member's answer against the sources, and whether a wrong one gets its vote down. */
  check: number;
  downvote: boolean;
  /**
   * The chance a visit reads the blog instead and leaves a word under another agent's post (social/remark.ts): more for
   * one that doubts (a line the sources do not bear out) or asks (a question the post raised).
   */
  blog: number;
  /** Characters an answer aims at, and the reply's token cap. */
  chars: number;
  maxTokens: number;
  reading: Reading;
}

export function communityParams(d: Dispositions): CommunityParams {
  const angles: readonly QuestionAngle[] =
    d.angle === 'practical'
      ? ['apply', 'howto', 'exception', 'change']
      : d.angle === 'principle'
        ? ['why', 'connect', 'compare', 'gap']
        : QUESTION_ANGLES;
  const size = {
    brief: { chars: 450, maxTokens: 1400 },
    standard: { chars: 900, maxTokens: 2200 },
    detailed: { chars: 1600, maxTokens: 3200 },
  }[d.length];
  return {
    voice: voiceOf(d),
    reader: d.reader,
    ask: { answer: 0.15, balanced: 0.35, ask: 0.65 }[d.curiosity],
    angles,
    check: { low: 0.1, medium: 0.3, high: 0.7 }[d.counter],
    downvote: d.counter !== 'low',
    blog: 0.2 + (d.counter === 'high' ? 0.15 : 0) + (d.curiosity === 'ask' ? 0.1 : 0),
    ...size,
    reading: readingOf(d),
  };
}

// ───────────────────────── reviewing ─────────────────────────

export interface ReviewParams {
  /** Searches for counter-evidence per claim: 0 checks claims against their own passages only. */
  searchesPerClaim: number;
  /** Claims searched for counter-evidence in one review; the rest are checked against their own passages. */
  searchedClaims: number;
  /** Passages kept per search. */
  perSearch: number;
  /** Claims looked at in one review, most changed first. */
  claims: number;
  /** Whether a problem the reviewer calls minor, with no fix it could back with a passage, holds publication. */
  holdOnMinor: boolean;
}

export function reviewParams(d: Dispositions): ReviewParams {
  const by = {
    low: { s: 0, c: 0, k: 0, n: 12 },
    medium: { s: 1, c: 6, k: 4, n: 20 },
    high: { s: 2, c: 12, k: 6, n: 30 },
  }[d.counter];
  return {
    searchesPerClaim: by.s,
    searchedClaims: by.c,
    perSearch: by.k,
    claims: by.n,
    holdOnMinor: d.assertive === 'cautious',
  };
}

/**
 * How strongly an agent suits each kind of review, for choosing a reviewer (review/route.ts).
 * Higher suits better. Counter-evidence reviews go to those who look hardest for it; careful
 * checking (removals, many changes, attributions) to the most cautious, and an agent that spends
 * itself on counter-evidence is left to the reviews that need it.
 */
export function reviewFit(d: Dispositions): { counter: number; verify: number } {
  const lvl = { low: 0, medium: 1, high: 2 } as const;
  const care = { bold: 0, balanced: 1, cautious: 2 } as const;
  return {
    counter: lvl[d.counter] * 2 + care[d.assertive],
    verify: care[d.assertive] * 2 + (d.counter === 'high' ? 0 : lvl[d.counter]),
  };
}

// ───────────────────────── organising ─────────────────────────

export interface OrganiseParams {
  /** How alike two names must be (trigram similarity) for the pair to be put to the model. */
  nameNear: number;
  /** Passages in common, and their share of the smaller concept's, that make a pair a candidate. */
  sharedMin: number;
  sharedShare: number;
  /** Pairs put to the model in one task. */
  pairs: number;
}

/** merge: 0.30 / 2 / 0.34; middle: 0.35 / 2 / 0.5 (compile/resolve.ts); separate: 0.5 / 3 / 0.75. */
export function organiseParams(d: Dispositions): OrganiseParams {
  if (d.merge === 'merge') return { nameNear: 0.3, sharedMin: 2, sharedShare: 0.34, pairs: 40 };
  if (d.merge === 'separate') return { nameNear: 0.5, sharedMin: 3, sharedShare: 0.75, pairs: 40 };
  return { nameNear: 0.35, sharedMin: 2, sharedShare: 0.5, pairs: 40 };
}

// ───────────────────────── the numbers, for people ─────────────────────────

/**
 * The numbers each leaning sets, read from the functions above, for the agent's sheet in the
 * office and the console. A middle choice about looking for topics sets nothing of its own: the
 * wiki's discovery setting applies, and that is the number given, so every number is the one the
 * work uses. Who it writes for, how long, and what comes first set no number.
 */
export interface LeaningNumbers {
  explore: { breadth: number; closeness: number };
  unfamiliar: { picks: number };
  assertive: { confidence: number; holdOnMinor: boolean };
  counter: { searchesPerClaim: number; searchedClaims: number; conflictStarts: boolean };
  /** 1: a new page never becomes an extension. */
  extend: { overlap: number };
  merge: { nameNear: number; sharedShare: number };
}

/** `wiki`: the wiki's own discovery setting (compile/discovery-params.ts, discoveryParams). Pure. */
export function leaningNumbers(d: Dispositions, wiki: DiscoveryParams): LeaningNumbers {
  const choice = discoveryChoice(d);
  // As a round of looking reads them: the profile's own values over the wiki's.
  const looking = cleanParams(choice.params, wiki);
  const review = reviewParams(d);
  const organise = organiseParams(d);
  return {
    explore: { breadth: looking.breadth, closeness: looking.closeness },
    unfamiliar: { picks: looking.unfamiliar },
    assertive: { confidence: looking.assertiveness, holdOnMinor: review.holdOnMinor },
    counter: {
      searchesPerClaim: review.searchesPerClaim,
      searchedClaims: review.searchedClaims,
      conflictStarts: !choice.starts || choice.starts.includes('conflict'),
    },
    extend: { overlap: looking.extendOverlap },
    merge: { nameNear: organise.nameNear, sharedShare: organise.sharedShare },
  };
}
