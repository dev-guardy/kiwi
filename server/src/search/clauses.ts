/**
 * How many fields a lexical query is asked of, by its length.
 *
 * OpenSearch refuses a query of more than 1,024 clauses (indices.query.bool.max_clause_count, unless a
 * deployment raised it), and a lexical query is one clause for every term in every field: a word in each
 * field read word by word, and a pair of letters in each field read by pairs (search/schema.ts, `bigram`),
 * which is one for nearly every letter. A question of sixty words asked of sixteen fields is past that, and
 * the search then came back without its pages: on a benchmark of long questions, for one question in nine
 * (docs/COMPARISON.md).
 *
 * So a long question is asked of fewer fields, giving up first what it loses least by:
 *   1. the fields read by pairs of letters. They find a word inside a longer one, which a query of a name
 *      or a code needs and a question of many words does not;
 *   2. the clause that wants every word present: no passage holds every word of a question that long;
 *   3. its shortest words, the ones that say least, until what is left fits.
 * A query that fits is asked as it always was.
 *
 * The count is an estimate made without asking the analyzer, on the side of too many. Measured on 160
 * questions against the analyzers themselves: a word of a script written with spaces is one term (1.06 at
 * most), a letter of one written without is 0.44 of a term (0.58 at most), and a run of n letters is n − 1
 * pairs exactly. Pure.
 */

/** The most clauses OpenSearch takes in one query unless a deployment raised its limit. */
export const CLAUSES_MOST = 1024;

/** The share of the limit a query's words may take: the rest is for its filters and phrases, and for an estimate that was low. */
export const CLAUSES_SHARE = 0.85;

/** Terms the word analyzer makes of one letter of a script written without spaces (Korean, Chinese, Japanese, Thai). */
const TERMS_PER_SPACELESS_LETTER = 0.6;

/** Terms the code analyzer makes of one word at most: the word as written, and its parts run together. */
const TERMS_PER_CODE_WORD = 2;

const RUN = /[\p{L}\p{N}]+/gu;
const SPACELESS = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

type Read = 'word' | 'pair' | 'code';

/** How a field is read, by its name as the schema gives it (search/schema.ts). */
const readOf = (field: string): Read => {
  const name = field.split('^')[0]!;
  return name.endsWith('.bigram') || name.endsWith('.joined') ? 'pair' : name.endsWith('.code') ? 'code' : 'word';
};

/** The terms each way of reading makes of a text, at most. */
export function termsOf(text: string): Record<Read, number> {
  let word = 0;
  let pair = 0;
  for (const [run] of text.matchAll(RUN)) {
    const letters = [...run].length;
    word += SPACELESS.test(run) ? Math.ceil(letters * TERMS_PER_SPACELESS_LETTER) : 1;
    pair += Math.max(0, letters - 1);
  }
  return { word, pair, code: text.split(/\s+/).filter(Boolean).length * TERMS_PER_CODE_WORD };
}

/**
 * The most terms a text may have to be asked for as a phrase as well, its words in order (a title, a name, a phrase
 * typed in a search box): about 65 letters of Korean, 40 words of English. A phrase of a question's length is almost
 * never found, and is the costliest clause there is: the word analyzer reads a Korean word both whole and as its parts,
 * and a phrase with slop is made of every way of reading every word, so a 300-letter question asked as a phrase of a
 * page's body passed OpenSearch's limit by itself. Measured on such questions against the analyzers themselves. Pure.
 */
export const PHRASE_TERMS_MOST = 40;
export const asPhrase = (text: string): boolean => termsOf(text).word <= PHRASE_TERMS_MOST;

const cost = (text: string, fields: string[]): number => {
  const terms = termsOf(text);
  return fields.reduce((n, f) => n + terms[readOf(f)], 0);
};

export interface Lexical {
  /** The query as it is asked: as typed, unless it had to lose words. */
  q: string;
  /** The fields its words are looked for in. */
  fields: string[];
  /** The fields the clause that wants every word present reads; none when that clause is given up. */
  every: string[];
}

/**
 * A query and the fields it is asked of, within the clauses OpenSearch takes. `fields` are those any of its
 * words may be found in, `every` those of the clause that wants all of them.
 */
export function lexicalFit(
  q: string,
  fields: string[],
  every: string[],
  most = Math.floor(CLAUSES_MOST * CLAUSES_SHARE),
): Lexical {
  if (cost(q, fields) + cost(q, every) <= most) return { q, fields, every };
  const byWords = fields.filter((f) => readOf(f) !== 'pair');
  if (cost(q, byWords) + cost(q, every) <= most) return { q, fields: byWords, every };
  if (cost(q, byWords) <= most) return { q, fields: byWords, every: [] };
  // Its shortest words go first, and of words equally short the later ones; what stays keeps its order.
  const words = q.split(/\s+/).filter(Boolean);
  const order = words.map((w, i) => ({ i, letters: [...w].length })).sort((a, b) => a.letters - b.letters || b.i - a.i);
  const dropped = new Set<number>();
  const left = () => words.filter((_, i) => !dropped.has(i)).join(' ');
  for (const w of order) {
    if (dropped.size >= words.length - 1 || cost(left(), byWords) <= most) break;
    dropped.add(w.i);
  }
  let cut = left();
  // One word past the limit by itself (a text without spaces): its opening, as much as fits.
  while (cost(cut, byWords) > most && [...cut].length > 1)
    cut = [...cut].slice(0, Math.floor([...cut].length * 0.8)).join('');
  return { q: cut, fields: byWords, every: [] };
}
