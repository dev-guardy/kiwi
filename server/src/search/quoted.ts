/**
 * Words copied out of a source: a sentence pasted into the search box to find where it stands.
 *
 * The retrievers find the passage nearly always, among the pages written from it, and a page that says the same in its
 * own words went first: whoever pasted a line of a directive was shown an account of it, and had to open the source to
 * look for the line. A passage that says the query word for word is what was asked for, as a place asked for by its
 * number is. Compared by letters and figures alone: a line pasted from a printed page breaks and spaces its words where
 * the page did. Pure.
 */
import { lettersOf } from './said.ts';

/** From this many letters, and words, on: fewer are a name or a set phrase, which many passages have. */
const LEAST_LETTERS = 14;
const LEAST_WORDS = 4;
/** In a script that spells sounds a word is longer: a phrase of four short English words is no quotation. */
const LEAST_LATIN = 24;

/** What a passage must hold to say `query` word for word; nothing where the query is too short to be a quotation. */
export function copiedWords(query: string): string | undefined {
  const letters = lettersOf(query);
  const words = query.trim().split(/\s+/).length;
  if (words < LEAST_WORDS || letters.length < LEAST_LETTERS) return undefined;
  const latin = (letters.match(/[a-z]/g) ?? []).length;
  return latin > letters.length / 2 && letters.length < LEAST_LATIN ? undefined : letters;
}

/** Whether a passage says the words `copiedWords` gave. */
export const says = (text: string, words: string): boolean => lettersOf(text).includes(words);
