/**
 * What a query asks about, apart from how it asks, as the morphological analyzer reads it.
 *
 * People type questions, and matched word for word the words that ask count as much as what is asked about: a
 * source that names the person or the post and never says "who" holds half of such a query's words, under the share
 * the lexical search wants, while any text with the question's pronoun and copula holds as many. So the lexical
 * search is given the words that say what is asked about (`key`); the meaning search and the cross-encoder keep the
 * question whole, whose intent is theirs to weigh.
 *
 * Which words those are is the analyzer's to say, not a list's. The search engine's Korean tokenizer (nori, its
 * dictionary) tags every morpheme with its part of speech and where it stands in the query. What is asked about is
 * nouns, numbers and words in other scripts, and a prefix or a counter that belongs to them; pronouns (the question's
 * who and what), adverbs (now, perhaps, please), determiners (which), verbs and their endings, particles and roots of
 * adjectives are how it is asked. Each word of the query is cut to the span its words of the first kind cover, so a
 * particle or a question typed onto a word goes with the rest ("…실장이", "…국장누구야"); English function words go
 * by the engine's own English stop list. A word with nothing of the first kind is left out; a query left with
 * nothing is searched as typed.
 */
import { log } from '../util/log.ts';
import { os } from './os.ts';

/** One morpheme as the analyzer gives it: its text, its part of speech (the left one of an inflected form), and its place. */
export interface Morpheme {
  token: string;
  pos: string;
  start: number;
  end: number;
}

/**
 * Parts of speech that say what is asked about: general and proper nouns, numerals, numbers, words in Latin or Chinese
 * letters. Bound nouns (조, 개, 명) count where a number goes with them in the same word, and a prefix (제) inside
 * such a span is kept with it.
 */
const SAYS_WHAT = /^(?:NNG|NNP|NR|SN|SL|SH)$/;
const BOUND = 'NNB';

const TOKENIZER = { type: 'nori_tokenizer', decompound_mode: 'mixed', discard_punctuation: true };
const FILTERS = ['lowercase', { type: 'stop', stopwords: '_english_' }];

/** How the analyzer answers `_analyze` with `explain`. */
interface Explained {
  detail?: {
    tokenizer?: { tokens?: Array<{ token: string; start_offset: number; end_offset: number; leftPOS?: string }> };
    tokenfilters?: Array<{ tokens?: Array<{ start_offset: number; end_offset: number }> }>;
  };
}

/** The key words of a query, given its morphemes: each word cut to what its nouns and numbers cover. Pure. */
export function keyOf(query: string, morphemes: Morpheme[]): string {
  const words: string[] = [];
  for (const m of query.matchAll(/\S+/g)) {
    const from = m.index!;
    const to = from + m[0].length;
    const inWord = morphemes.filter((x) => x.start >= from && x.end <= to);
    const numbered = inWord.some((x) => x.pos === 'SN' || x.pos === 'NR');
    const says = inWord.filter((x) => SAYS_WHAT.test(x.pos) || (x.pos === BOUND && numbered));
    if (says.length === 0) continue;
    const start = Math.min(...says.map((x) => x.start));
    const end = Math.max(...says.map((x) => x.end));
    // A prefix just before the span belongs to it: 제 of 제22.
    const prefix = inWord.find((x) => x.pos === 'XPN' && x.end === start);
    words.push(query.slice(prefix ? prefix.start : start, end));
  }
  return words.join(' ');
}

const known = new Map<string, Promise<string>>();
const KNOWN_MOST = 2000;

async function analyze(query: string): Promise<string> {
  const r = await os<Explained>('POST', '/_analyze', {
    tokenizer: TOKENIZER,
    filter: FILTERS,
    text: query,
    explain: true,
    attributes: ['leftPOS'],
  });
  // What the stop list left: a morpheme is kept only where a token of the filtered stream stands.
  const kept = new Set((r.detail?.tokenfilters?.at(-1)?.tokens ?? []).map((t) => `${t.start_offset}:${t.end_offset}`));
  const morphemes = (r.detail?.tokenizer?.tokens ?? [])
    .filter((t) => kept.has(`${t.start_offset}:${t.end_offset}`))
    .map((t) => ({
      token: t.token,
      pos: (t.leftPOS ?? '').split('(')[0]!,
      start: t.start_offset,
      end: t.end_offset,
    }));
  return keyOf(query, morphemes);
}

/**
 * The key words of a query: what it asks about. The query as typed when the analyzer cannot be asked, or finds nothing
 * it asks about. Asked once for a query, then remembered.
 */
export async function keyWords(query: string): Promise<string> {
  const q = query.replace(/\s+/g, ' ').trim();
  if (!q) return q;
  let p = known.get(q);
  if (!p) {
    p = analyze(q)
      .then((key) => key || q)
      .catch((e) => {
        known.delete(q);
        log.warn('a query could not be analyzed; it is searched as typed', { error: String(e).slice(0, 200) });
        return q;
      });
    if (known.size >= KNOWN_MOST) known.delete(known.keys().next().value!);
    known.set(q, p);
  }
  return p;
}
