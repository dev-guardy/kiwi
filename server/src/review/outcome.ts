/**
 * What a review comes to: the outcome of each problem found, and of the review as a whole.
 *
 * A reviewer's reply is never taken on its word. By the time a problem reaches these rules, code
 * has checked it (review/task.ts): the passages it names were shown to it, a quote of a
 * counter-passage is found word for word in that passage, and a fix was put through the same
 * verifier as every line the writer wrote. These rules only decide what follows from what was
 * checked. Pure.
 *
 *   by_evidence      the passages settle it: the claim is taken out, or replaced by one they back
 *   both_conditions  two passages both hold under different conditions: the claim now says both,
 *                    each with its condition and its passage
 *   narrowed         the claim said more than its passage: it now says what the passage says
 *   held             a real problem no checked fix settles: publication waits for a person
 *   ask_person       passages disagree and nothing in them says which holds, or the same claim
 *                    keeps being disputed: a person decides
 */

export type Issue = 'unsupported' | 'contradicted' | 'missing_condition' | 'overstated' | 'removal_unjustified';
export type FixAction = 'remove' | 'replace' | 'both' | 'none' | 'ask';
export type ItemOutcome = 'by_evidence' | 'both_conditions' | 'narrowed' | 'held' | 'ask_person';
export type ReviewOutcome = 'passed' | 'changes_applied' | 'held' | 'ask_person' | 'unreviewed';
export type Stopped = 'rounds' | 'cost' | 'time' | 'ping_pong' | 'repeat_dispute';

/** A problem as code found it to stand. */
export interface Checked {
  issue: Issue;
  severity: 'major' | 'minor';
  /** A counter-passage was named and its quote was found in it word for word. */
  counterShown: boolean;
  fix: {
    action: FixAction;
    /** The fix passed the verifier and was put into the text. */
    applied: boolean;
    /** The applied text cites a counter-passage and one of the claim's own passages. */
    citesBoth: boolean;
  };
}

export function itemOutcome(c: Checked, holdOnMinor: boolean): { outcome: ItemOutcome | null; resolved: boolean } {
  if (c.fix.action === 'ask') return { outcome: 'ask_person', resolved: false };
  if (c.fix.applied) {
    if (c.fix.action === 'both' && c.fix.citesBoth) return { outcome: 'both_conditions', resolved: true };
    if (c.fix.action === 'remove') return { outcome: 'by_evidence', resolved: true };
    if (c.issue === 'missing_condition' || c.issue === 'overstated') return { outcome: 'narrowed', resolved: true };
    return { outcome: 'by_evidence', resolved: true };
  }
  if (c.issue === 'contradicted' && c.counterShown) return { outcome: 'ask_person', resolved: false };
  if (c.severity === 'major' || holdOnMinor) return { outcome: 'held', resolved: false };
  // A minor remark with no fix that stood: shown to people, holds nothing.
  return { outcome: null, resolved: false };
}

export interface Settled {
  outcome: ItemOutcome | null;
  resolved: boolean;
}

/**
 * The review as a whole. `reviewed`: a reviewer's reply was read at all. `complete`: every claim
 * chosen for review was looked at (a limit can stop it part-way, and a part-way review never passes).
 */
export function reviewOutcome(
  items: Settled[],
  o: { reviewed: boolean; complete: boolean; stopped: Stopped | null },
): ReviewOutcome {
  if (!o.reviewed) return 'unreviewed';
  if (o.stopped === 'ping_pong' || o.stopped === 'repeat_dispute') return 'ask_person';
  if (items.some((i) => i.outcome === 'ask_person')) return 'ask_person';
  if (items.some((i) => i.outcome === 'held')) return 'held';
  if (!o.complete) return 'held';
  return items.some((i) => i.resolved) ? 'changes_applied' : 'passed';
}

/** Whether the review lets the change through, as far as the review goes (the publishing policy has the last word). */
export const reviewPassed = (o: ReviewOutcome): boolean => o === 'passed' || o === 'changes_applied';

/**
 * A text going back and forth: a fix that brings back a claim an earlier round of this review
 * took out or replaced. Keys of claims taken out so far, and keys a round's fixes bring in.
 */
export const pingPong = (takenOut: Set<string>, broughtIn: string[]): boolean => broughtIn.some((k) => takenOut.has(k));

/** Claims disputed again although an earlier review of this page settled them: left to a person, not argued over again. */
export const disputedAgain = (disputed: string[], settledBefore: Set<string>): string[] =>
  disputed.filter((k) => settledBefore.has(k));
