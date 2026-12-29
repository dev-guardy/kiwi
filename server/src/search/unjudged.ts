/**
 * Where the passages stand that a page's sections were written from, when no cross-encoder says how well each answers.
 *
 * In a wiki that has pages on its sources, the pages say what the sources say, in more of the words people ask with, and
 * without a judge they filled what an answer is written from: with the reranker of a wiki of nine hundred pages down,
 * the passage that holds the answer was among what was given for 24% of the questions asked of it, where it had been for 95%.
 * But a section names the passages it was written from. What it earned in the search is passed on to them, to each as far
 * as it has the question's words, so that a passage three good sections cite stands above any of the three.
 *
 * Pure.
 */
import { lettersOf } from './said.ts';

/** What a section earned, and the passages it cites. */
export interface Citing {
  stands: number;
  cites: readonly string[];
}

/** Pairs of letters standing side by side in a text, spacing apart: a word of Korean is known by them whatever ends it. */
const pairsOf = (text: string): Set<string> => {
  const s = [...lettersOf(text)];
  const out = new Set<string>();
  for (let i = 0; i + 2 <= s.length; i++) out.add(s[i]! + s[i + 1]!);
  return out;
};

/**
 * How much of what the question asks with each text has, 0 to 1 of the text that has the most of it: pairs of letters
 * few of the texts have count for more than those all of them have.
 */
export function wordsShared(question: string, texts: readonly string[]): number[] {
  const asked = [...pairsOf(question)];
  const have = texts.map(pairsOf);
  const weight = new Map(asked.map((p) => [p, Math.log(1 + texts.length / (1 + have.filter((h) => h.has(p)).length))]));
  const share = have.map((h) => asked.reduce((sum, p) => sum + (h.has(p) ? weight.get(p)! : 0), 0));
  const most = Math.max(...share, 0);
  return share.map((s) => (most > 0 ? s / most : 0));
}

/** The passage that has the most of the question's words earns this many times what the section that cites it earned: it stands above it. */
const PASSED_ON = 3;

/** What each cited passage earns of the sections that cite it, by its id. */
export function passedOn(sections: readonly Citing[], shared: ReadonlyMap<string, number>): Map<string, number> {
  const earned = new Map<string, number>();
  for (const s of sections)
    for (const id of new Set(s.cites)) {
      const has = shared.get(id);
      if (has !== undefined) earned.set(id, (earned.get(id) ?? 0) + s.stands * PASSED_ON * has);
    }
  return earned;
}
