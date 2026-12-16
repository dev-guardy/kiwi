/**
 * What a word adds to the words before it. A second answer that says what the first said, in other words and with the
 * same passages, is noise to a reader and the plainest sign of a machine: people who agree vote and move on. So an
 * answer is weighed sentence by sentence against those already given, and one that adds too little is not posted (the
 * member votes for the answer it agrees with instead: social/answer.ts).
 */
import { sentencesOf } from './sentences.ts';

/** Of a sentence's pairs of letters, the share another text holds for it to be said already there. */
const SAID = 0.7;

const pairsOf = (text: string): Set<string> => {
  const s = text.replace(/[^\p{L}\p{N}]+/gu, '');
  const out = new Set<string>();
  for (let i = 0; i + 1 < s.length; i++) out.add(s.slice(i, i + 2));
  return out;
};

const sentencesIn = (plain: string) =>
  plain
    .split('\n')
    .map((l) => l.replace(/^\s*(?:[-*+]|\d{1,2}[.)])\s+/, '').trim())
    .filter(Boolean)
    .flatMap((l) => sentencesOf(l));

/**
 * The share of a text (by letters) in sentences none of `earlier` said already, from 0 (all said) to 1 (all new), and
 * the earlier text that said the most of it. Texts are plain (social/ground.ts, plainOf). Pure.
 */
export function noveltyOf(plain: string, earlier: readonly string[]): { novel: number; closest: number | null } {
  const theirs = earlier.map(pairsOf);
  const sentences = sentencesIn(plain);
  let total = 0;
  let fresh = 0;
  const covered = new Array<number>(earlier.length).fill(0);
  for (const s of sentences) {
    const mine = pairsOf(s);
    const size = s.replace(/[^\p{L}\p{N}]+/gu, '').length;
    if (mine.size < 4) continue;
    total += size;
    let best = -1;
    let bestShare = 0;
    theirs.forEach((t, k) => {
      let shared = 0;
      for (const p of mine) if (t.has(p)) shared++;
      const share = shared / mine.size;
      if (share > bestShare) {
        bestShare = share;
        best = k;
      }
    });
    if (bestShare >= SAID && best >= 0) covered[best]! += size;
    else fresh += size;
  }
  if (total === 0) return { novel: 0, closest: null };
  const most = Math.max(...covered, 0);
  return { novel: fresh / total, closest: most > 0 ? covered.indexOf(most) : null };
}
