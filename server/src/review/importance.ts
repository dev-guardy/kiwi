/**
 * When a change is important enough to be reviewed by another perspective before it is published.
 *
 * The rules are explicit and counted from the two texts, never asked of a model: an administrator
 * can read them here and in the settings, and a test shows each one. A change none of them
 * catches is published as the publishing policy says (settings.ts, compile/proposals.ts), as it
 * was before agents reviewed one another.
 *
 *   new_synthesis    a new page that draws on two or more documents (a synthesis nobody has
 *                    read yet: the kind of page where sources are most easily over-joined)
 *   removed_claims   cited claims taken out: 3 or more, or 2 or more that are a fifth or more of
 *                    the cited claims the page had
 *   many_claims      claims added and removed together: 8 or more, and at least 40% of the claims
 *                    the page had
 *   conflict         the change touches a claim that cites a passage the page was known to
 *                    disagree with another passage about (revision meta.conflicts, patrol.ts)
 *   attribution      2 or more claims say the same words but now cite other documents than before
 *
 * Pure: no database, no model.
 */
import type { Claim } from '../compile/change.ts';

export type ImportanceRule = 'new_synthesis' | 'removed_claims' | 'many_claims' | 'conflict' | 'attribution';

export interface Important {
  rule: ImportanceRule;
  /** How many claims (or documents, for a new synthesis) the rule counted. */
  count: number;
}

export const IMPORTANCE = {
  synthesisDocuments: 2,
  removedMin: 3,
  removedSomeMin: 2,
  removedShare: 0.2,
  manyMin: 8,
  manyShare: 0.4,
  attributionMin: 2,
} as const;

export interface ChangeFacts {
  /** No page existed before this text. */
  isNew: boolean;
  /** The page is written across documents (a concept, a synthesis), not from one document. */
  acrossDocuments: boolean;
  /** Documents the new text cites. */
  documents: number;
  before: Claim[];
  after: Claim[];
  /** The document a cited passage belongs to. */
  docOf: (segmentId: string) => string | undefined;
  /** Pairs of passages the page was known to disagree about (revision meta.conflicts.items). */
  conflicts: Array<{ a: string; b: string }>;
}

export function importance(f: ChangeFacts): Important[] {
  const out: Important[] = [];
  if (f.isNew && f.acrossDocuments && f.documents >= IMPORTANCE.synthesisDocuments)
    out.push({ rule: 'new_synthesis', count: f.documents });

  const afterKeys = new Set(f.after.map((c) => c.key));
  const beforeKeys = new Set(f.before.map((c) => c.key));
  const cited = f.before.filter((c) => c.cites.length > 0);
  const removed = cited.filter((c) => !afterKeys.has(c.key));
  if (
    removed.length >= IMPORTANCE.removedMin ||
    (removed.length >= IMPORTANCE.removedSomeMin && removed.length >= cited.length * IMPORTANCE.removedShare)
  ) {
    out.push({ rule: 'removed_claims', count: removed.length });
  }

  const added = f.after.filter((c) => !beforeKeys.has(c.key));
  const gone = f.before.filter((c) => !afterKeys.has(c.key));
  const touched = added.length + gone.length;
  if (!f.isNew && touched >= IMPORTANCE.manyMin && touched >= f.before.length * IMPORTANCE.manyShare)
    out.push({ rule: 'many_claims', count: touched });

  if (f.conflicts.length) {
    const disputed = new Set(f.conflicts.flatMap((c) => [c.a, c.b]));
    const hits = [...added, ...gone].filter((c) => c.cites.some((s) => disputed.has(s))).length;
    if (hits > 0) out.push({ rule: 'conflict', count: hits });
  }

  const was = new Map(f.before.map((c) => [c.key, c]));
  const docs = (c: Claim) => new Set(c.cites.map(f.docOf).filter((d): d is string => !!d));
  let moved = 0;
  for (const c of f.after) {
    const old = was.get(c.key);
    if (!old) continue;
    const a = docs(old);
    const b = docs(c);
    if (a.size && b.size && ![...b].some((d) => a.has(d))) moved++;
  }
  if (moved >= IMPORTANCE.attributionMin) out.push({ rule: 'attribution', count: moved });
  return out;
}

/** What a reviewer is needed for: looking for counter-evidence (new syntheses, disagreements) or checking what was taken out and changed. */
export const reviewNeed = (rules: Important[]): 'counter' | 'verify' =>
  rules.some((r) => r.rule === 'new_synthesis' || r.rule === 'conflict') ? 'counter' : 'verify';
