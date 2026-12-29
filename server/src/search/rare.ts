/**
 * The name a query leaves in other letters than its own, and what is written of it.
 *
 * "GRX의 2024년 순이익은?" names one company and asks of it what is asked of many. Every company's statement in the wiki
 * holds the year and the profit; the one source that writes of GRX is in English and shares nothing else with the
 * question. By its words it is no match, as most of them are missing; by meaning the others stand nearer, which are
 * tables of just such figures. Of eleven such questions not one passage given named the company, and the answer was
 * that the wiki has nothing on it. So where the best of what was found does not write the name, what does write it is
 * searched on its own (search/query.ts), the nearest to the question first.
 *
 * Only a word in other letters: it is there because the thing is called so. The seldomest word of a question in one
 * script is as often how somebody puts it (리포트, 대금), and passages that write it push out what answers: measured,
 * four questions in a hundred lost theirs.
 */
import { unmarked } from '../util/text.ts';

/** Words of a query looked at, at the most. */
const WORDS_MOST = 10;
/** A number with its counter or its unit: 28조, 2028년, 3월, 12%. The place it names is found otherwise (search/clause.ts). */
const NUMBERED = /^[\d.,]+\p{L}{0,2}$/u;

/** The fields a passage writes a word in: its own, and what it stands under. */
const WRITTEN_IN = ['text', 'heading', 'title', 'about', 'within', 'issuers'];

/** The words of a query (its key words, search/understand.ts) that may be a name. Pure. */
export const wordsOf = (key: string): string[] =>
  [...new Set(key.split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')))]
    .filter((w) => w.length > 1 && /\p{L}/u.test(w) && !NUMBERED.test(w))
    .slice(0, WORDS_MOST);

/** What a passage must meet to write the word. */
export const writes = (word: string): Record<string, unknown> => ({
  multi_match: { query: word, type: 'phrase', fields: WRITTEN_IN },
});

/** How many passages the reader may open write each word. */
export const countsQuery = (words: string[], filters: unknown[]): Record<string, unknown> => ({
  size: 0,
  query: { bool: { filter: filters } },
  aggs: { of: { filters: { filters: Object.fromEntries(words.map((w, i) => [`w${i}`, writes(w)])) } } },
});

const HANGUL = /\p{Script=Hangul}/u;

/** The words left in other letters than most of the query: GRX in a Korean question, 가온 in an English one. Pure. */
export function inOtherLetters(words: string[]): string[] {
  const hangul = words.filter((w) => HANGUL.test(w));
  const other = words.filter((w) => !HANGUL.test(w));
  return hangul.length >= other.length ? other : hangul;
}

/** The word the fewest passages write, where any does. Pure. */
export function rarestOf(words: string[], counts: number[]): string | undefined {
  let best: number | undefined;
  for (const [i, n] of counts.entries()) if (n > 0 && (best === undefined || n < counts[best]!)) best = i;
  return best === undefined ? undefined : words[best];
}

const plain = (text: string) => unmarked(text.normalize('NFKC')).replace(/\s+/g, '').toLowerCase();

/** Whether a text writes the word, however it is spaced. Pure. */
export const holds = (word: string, texts: Array<string | undefined>): boolean =>
  texts.some((t) => !!t && plain(t).includes(plain(word)));
