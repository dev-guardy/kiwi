import { bigrams, diceSimilarity } from '../util/text.ts';

/**
 * Aligns the segments of a new version of a document with the previous version.
 *
 * The result drives everything that happens on a revision: unchanged segments keep
 * their identity (and every citation to them), modified ones become new segments
 * that remember what they replaced, and removed ones are reported so the articles
 * that relied on them are rebuilt.
 */

export interface OldSegment {
  id: string;
  key: string;
  kind: string;
  norm_hash: string;
  text: string;
}

export interface NewSegment {
  ordinal: number;
  key: string;
  kind: string;
  norm_hash: string;
  text: string;
}

export type Change = 'same' | 'modified' | 'added';

export interface Alignment {
  /** One entry per new segment, in order. */
  matches: Array<{ ordinal: number; change: Change; prev?: string; similarity?: number; renumbered?: boolean }>;
  /** Old segment ids with no successor. */
  removed: string[];
}

const CONFIDENT = 0.82; // near-identical text regardless of numbering
const SAME_KEY = 0.3; // same article number: accept even a heavy rewrite
const FUZZY = 0.55; // different number: must clearly be the same text

export function alignSegments(oldSegs: OldSegment[], newSegs: NewSegment[]): Alignment {
  const matches: Alignment['matches'] = newSegs.map((s) => ({ ordinal: s.ordinal, change: 'added' as Change }));
  const oldUsed = new Set<string>();
  const newDone = new Set<number>();

  // 1. Identical text.
  const byHash = new Map<string, OldSegment[]>();
  for (const o of oldSegs) {
    const list = byHash.get(o.norm_hash);
    if (list) list.push(o);
    else byHash.set(o.norm_hash, [o]);
  }
  newSegs.forEach((n, i) => {
    const o = byHash.get(n.norm_hash)?.find((x) => !oldUsed.has(x.id));
    if (!o) return;
    oldUsed.add(o.id);
    newDone.add(i);
    matches[i] = { ordinal: n.ordinal, change: 'same', prev: o.id, similarity: 1 };
  });

  const oldLeft = () => oldSegs.filter((o) => !oldUsed.has(o.id));
  const grams = new Map<string, Map<string, number>>();
  const gramsOf = (id: string, text: string) => {
    let g = grams.get(id);
    if (!g) {
      g = bigrams(text);
      grams.set(id, g);
    }
    return g;
  };
  const sim = (o: OldSegment, n: NewSegment) =>
    diceSimilarity(gramsOf(`o:${o.id}`, o.text), gramsOf(`n:${n.ordinal}`, n.text));

  const pairUp = (threshold: number, sameKeyOnly: boolean) => {
    const candidates: Array<{ i: number; o: OldSegment; s: number }> = [];
    const olds = oldLeft();
    newSegs.forEach((n, i) => {
      if (newDone.has(i)) return;
      for (const o of olds) {
        if (o.kind !== n.kind) continue;
        if (sameKeyOnly && o.key !== n.key) continue;
        // The rows of a register are many and alike: known by their words or by their place, never by likeness.
        if (n.kind === 'rows' && !sameKeyOnly) continue;
        const s = sim(o, n);
        if (s >= threshold) candidates.push({ i, o, s });
      }
    });
    candidates.sort((a, b) => b.s - a.s);
    for (const c of candidates) {
      if (newDone.has(c.i) || oldUsed.has(c.o.id)) continue;
      const n = newSegs[c.i]!;
      newDone.add(c.i);
      oldUsed.add(c.o.id);
      matches[c.i] = {
        ordinal: n.ordinal,
        change: 'modified',
        prev: c.o.id,
        similarity: c.s,
        renumbered: c.o.key !== n.key,
      };
    }
  };

  // 2. Near-identical text anywhere: catches renumbering after an insertion.
  pairUp(CONFIDENT, false);
  // 3. Same article number with real edits.
  pairUp(SAME_KEY, true);
  // 4. Moved and edited.
  pairUp(FUZZY, false);

  return { matches, removed: oldLeft().map((o) => o.id) };
}
