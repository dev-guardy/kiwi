/**
 * An agent's leanings as a sheet: nine scales of three choices each, grouped by the work they act
 * on, each with the number its choice sets as the server works it out (agents/params.ts,
 * leaningNumbers). The office card and the console's profile form draw the same sheet
 * (Leanings.tsx); this is what both read. Pure.
 */
import type { Disposition, Dispositions, Kind, Role } from '../admin/editors/types';
import type { Translate } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { fmtNum } from '../util';

/** What each leaning sets, as GET /api/agents and POST /api/admin/editors/effects give it. */
export interface LeaningNumbers {
  explore: { breadth: number; closeness: number };
  unfamiliar: { picks: number };
  assertive: { confidence: number; holdOnMinor: boolean };
  counter: { searchesPerClaim: number; searchedClaims: number; conflictStarts: boolean };
  /** 1: a new page never becomes an extension. */
  extend: { overlap: number };
  merge: { nameNear: number; sharedShare: number };
}

/** The three choices of each leaning, from one pole to the other; the middle is how the wiki works without profiles. */
export const CHOICES: { [K in Disposition]: readonly [Dispositions[K], Dispositions[K], Dispositions[K]] } = {
  focus: ['recent', 'balanced', 'consolidate'],
  explore: ['low', 'medium', 'high'],
  unfamiliar: ['low', 'medium', 'high'],
  assertive: ['cautious', 'balanced', 'bold'],
  extend: ['extend', 'balanced', 'new'],
  reader: ['newcomer', 'general', 'expert'],
  length: ['brief', 'standard', 'detailed'],
  counter: ['low', 'medium', 'high'],
  merge: ['merge', 'balanced', 'separate'],
  voice: ['plain', 'warm', 'witty'],
  angle: ['practical', 'balanced', 'principle'],
  curiosity: ['answer', 'balanced', 'ask'],
};

export const NEUTRAL = Object.fromEntries(
  (Object.keys(CHOICES) as Disposition[]).map((d) => [d, CHOICES[d][1]]),
) as unknown as Dispositions;

export type GroupKey = 'find' | 'write' | 'review' | 'organise' | 'ask';
type Groups = ReadonlyArray<{ key: GroupKey; rows: readonly Disposition[] }>;

/** The rows by what they act on, in the order work goes: finding it, writing, reviewing, organising. A wiki editor's. */
export const GROUPS: Groups = [
  { key: 'find', rows: ['focus', 'explore', 'unfamiliar', 'assertive', 'extend'] },
  { key: 'write', rows: ['reader', 'length'] },
  { key: 'review', rows: ['counter'] },
  { key: 'organise', rows: ['merge'] },
];

/** The leanings that mean something for each kind of agent (server: agents/profiles.ts, KIND_TRAITS), by the work they act on. */
const KIND_GROUPS: Record<Kind, Groups> = {
  wiki: GROUPS,
  blog: [
    { key: 'write', rows: ['voice', 'angle', 'reader', 'length'] },
    { key: 'find', rows: ['focus', 'explore'] },
  ],
  community: [
    { key: 'ask', rows: ['curiosity', 'angle', 'focus', 'explore'] },
    { key: 'write', rows: ['voice', 'reader', 'length'] },
    { key: 'review', rows: ['counter'] },
  ],
  // A personality whole: the editor-in-chief reads all of it to give the work out (server: agents/orchestrator.ts).
  any: [
    { key: 'write', rows: ['voice', 'angle', 'reader', 'length'] },
    { key: 'review', rows: ['counter', 'assertive'] },
    { key: 'find', rows: ['focus', 'explore', 'unfamiliar', 'extend'] },
    { key: 'organise', rows: ['merge'] },
    { key: 'ask', rows: ['curiosity'] },
  ],
};
export const groupsFor = (kind: Kind | undefined): Groups => KIND_GROUPS[kind ?? 'wiki'];

/** Every leaning in sheet order. */
export const ORDER: readonly Disposition[] = [...GROUPS.flatMap((g) => g.rows), 'voice', 'angle', 'curiosity'];

/**
 * The kinds of work in which a leaning changes anything (agents/params.ts): an agent without any
 * of them is not changed by it, whatever it is set to.
 */
const ACTS_IN: Record<Disposition, readonly Role[]> = {
  // What it takes first: new pages or upkeep, organising, and where it looks for topics; what a blogger or member reads.
  focus: ['write', 'discover', 'organise', 'post', 'community'],
  explore: ['discover', 'post', 'community'],
  unfamiliar: ['discover'],
  // The confidence a new page needs, and whether a reviewer holds a change over a minor problem.
  assertive: ['discover', 'review'],
  extend: ['discover'],
  reader: ['write', 'post', 'community'],
  length: ['write', 'post', 'community'],
  // Searches when it reviews, and whether disagreements are where it looks for topics; how often a member checks answers.
  counter: ['review', 'discover', 'community'],
  merge: ['organise'],
  voice: ['post', 'community'],
  angle: ['post', 'community'],
  curiosity: ['community'],
};

export const applies = (d: Disposition, roles: readonly string[]): boolean => ACTS_IN[d].some((r) => roles.includes(r));

/** The position of a choice on its scale: -1, 0 (the middle, as usual) or 1. */
export function position(d: Disposition, choice: string): -1 | 0 | 1 {
  const i = (CHOICES[d] as readonly string[]).indexOf(choice);
  return i === 0 ? -1 : i === 2 ? 1 : 0;
}

/** The dispositions from the office's `leans`: every one it does not name is in the middle. */
export function dispositionsOf(leans: ReadonlyArray<readonly [string, string]>): Dispositions {
  const out = { ...NEUTRAL } as Record<string, string>;
  for (const [d, choice] of leans)
    if (d in CHOICES && (CHOICES[d as Disposition] as readonly string[]).includes(choice)) out[d] = choice;
  return out as unknown as Dispositions;
}

/** The word at each end of a scale, and "usual" in the middle. */
export function choiceWord(t: Translate, d: Disposition, choice: string): string {
  return position(d, choice) === 0 ? t('agents.form.usual') : t(`agents.lean.${d}.${choice}` as Key);
}

/** What the chosen value does, in a sentence: the console's own note for it. */
export function choiceNote(t: Translate, d: Disposition, choice: string): string {
  if (position(d, choice) !== 0) return t(`agents.d.${d}.${choice}.note` as Key);
  return t(d === 'counter' ? 'agents.d.counter.medium.note' : 'agents.d.usual.note');
}

const percent = (share: number) => fmtNum(Math.round(share * 100));

/**
 * What a row says at its right: the number its choice sets, for the kind of work this agent does;
 * the choice in a word where a leaning sets no number; "not applicable" where it does none of the
 * work the leaning acts on. Null while the numbers are not known (a server older than this page).
 */
export function rowValue(
  t: Translate,
  d: Disposition,
  choice: string,
  roles: readonly string[],
  n: LeaningNumbers | null | undefined,
): string | null {
  if (!applies(d, roles)) return t('agents.lean.na');
  // A blogger's and a member's leanings are said in words: the numbers below are the wiki's.
  const social = roles.includes('post') || roles.includes('community');
  if (social || d === 'reader' || d === 'length' || d === 'focus') return choiceWord(t, d, choice);
  if (!n) return null;
  switch (d) {
    case 'explore':
      return t('agents.lean.v.breadth', { n: fmtNum(n.explore.breadth) });
    case 'unfamiliar':
      return t.n('agents.lean.v.picks', n.unfamiliar.picks);
    case 'assertive':
      // A reviewer that looks for no topics: what it holds a change over is what the leaning does.
      return roles.includes('discover')
        ? t('agents.lean.v.confidence', { n: fmtNum(n.assertive.confidence, 2) })
        : t(n.assertive.holdOnMinor ? 'agents.lean.v.holds.minor' : 'agents.lean.v.holds.major');
    case 'extend':
      return n.extend.overlap >= 1
        ? t('agents.lean.v.never')
        : t('agents.lean.v.overlap', { n: percent(n.extend.overlap) });
    case 'counter':
      return roles.includes('review')
        ? t('agents.lean.v.searches', { n: n.counter.searchesPerClaim })
        : t(n.counter.conflictStarts ? 'agents.lean.v.conflict.on' : 'agents.lean.v.conflict.off');
    case 'merge':
      return t('agents.lean.v.alike', { n: percent(n.merge.nameNear) });
    default:
      return choiceWord(t, d, choice);
  }
}

/** How many leanings are held away from the middle, and which, for the signature's words. */
export function awayFromUsual(dispositions: Dispositions): Disposition[] {
  return ORDER.filter((d) => position(d, dispositions[d]) !== 0);
}
