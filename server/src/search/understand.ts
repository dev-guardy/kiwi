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
 * adjectives are how it is asked. Each word of the query is cut where its words of the first kind end, so a
 * particle or a question typed onto a word goes with the rest ("…실장이", "…국장누구야"); English function words go
 * by the engine's own English stop list. A word with nothing of the first kind is left out; a query left with
 * nothing is searched as typed.
 *
 * A sentence can be read wrong where a word by itself is not: after another noun, a noun such as 파기 (disposal) or 해지
 * (cancellation) is taken for a verb with its ending, and what the query is about would go with how it is asked. So
 * the words are read once more each by itself, and one that is a noun on its own counts as one.
 *
 * Korean asks at the end of a word, so only the end is cut. What stands before the noun in one word is part of its
 * name, whatever it is read as: 순부채비율 is no 부채비율, and in 자기자본이익률 the first word is read as "oneself".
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
 * letters. Bound nouns and counters (조, 개, 년, 명) count where a number goes with them in the same word.
 */
const SAYS_WHAT = /^(?:NNG|NNP|NR|SN|SL|SH)$/;
const BOUND = /^NNBC?$/;

/** The question words the analyzer reads as nouns: "얼마인가요" asks for an amount and is about none. */
const ASKS = /^(?:얼마|며칠)$/;

/**
 * A suffix is the end of the noun it stands on: 영업이익률 is another figure than 영업이익, 결재권자 another matter than
 * 결재권. Not so the plural (들), nor the one that turns a noun into how something is done (적: 구체적으로).
 */
const suffixes = (x: Morpheme) => x.pos === 'XSN' && x.token !== '들' && x.token !== '적';

/** The year of a date, which a source writes with its counter or without (2031년, 2031, 2031E): asked for without. */
const YEAR = /^(?:19|20)\d\d$/;

/** A verb or an adjective made a noun (괴롭힘, 낮음), as against one put as something to do (-기). */
const nominal = (x: Morpheme) => x.pos === 'ETN' && x.token !== '기';

/** What follows a word without being of it: particles, endings, the copula. */
const FOLLOWS = /^(?:J|E|VCP|VCN)/;

const TOKENIZER = { type: 'nori_tokenizer', decompound_mode: 'mixed', discard_punctuation: true };
const FILTERS = ['lowercase', { type: 'stop', stopwords: '_english_' }];

/** How the analyzer answers `_analyze` with `explain`. */
interface Explained {
  detail?: {
    tokenizer?: { tokens?: Array<{ token: string; start_offset: number; end_offset: number; leftPOS?: string }> };
    tokenfilters?: Array<{ tokens?: Array<{ start_offset: number; end_offset: number }> }>;
  };
}

/**
 * What a word asks about that holds no noun as the analyzer reads it: a verb made a noun; a prefix with nothing after
 * it, which is then no prefix (언비, read as a verb and "non-"); a word it does not know, or takes for an exclamation
 * (머지, the technique). One letter of the last two is a cry or a slip of the hand. Where it ends, or nothing.
 */
function nounUnread(inWord: Morpheme[]): number | undefined {
  const last = inWord.filter((x) => !FOLLOWS.test(x.pos) || nominal(x)).at(-1);
  if (!last) return undefined;
  const aux = inWord.some((x) => x.pos === 'VX');
  const reads =
    (nominal(last) && !aux) || last.pos === 'XPN' || (/^(?:IC|UNKNOWN)$/.test(last.pos) && last.token.length > 1);
  return reads ? last.end : undefined;
}

/** What a word is besides a noun misread: how much or when (now, already), which one, a counter or a bound noun. */
const NEVER_MISREAD = /^(?:MA|MM|NNB)/;

/** Whether a word in which the sentence shows no noun is one by itself: a noun of two letters or more from its first. */
const nounAlone = (inWord: Morpheme[], alone: Morpheme[]): boolean =>
  !inWord.some((x) => SAYS_WHAT.test(x.pos) || NEVER_MISREAD.test(x.pos)) &&
  alone.some((x) => x.pos === 'NNG' && x.start === 0 && x.end >= 2);

/**
 * The key words of a query, given its morphemes: each word cut where its nouns and numbers end. `alone` holds how each
 * word reads by itself, its places counted from the word's own start. Pure.
 */
export function keyOf(
  query: string,
  morphemes: Morpheme[],
  alone: ReadonlyMap<string, Morpheme[]> = new Map(),
): string {
  const words: string[] = [];
  for (const m of query.matchAll(/\S+/g)) {
    const from = m.index!;
    const to = from + m[0].length;
    let inWord = morphemes.filter((x) => x.start >= from && x.end <= to);
    if (inWord.length === 0) continue;
    const own = alone.get(m[0]);
    if (own && nounAlone(inWord, own)) inWord = own.map((x) => ({ ...x, start: x.start + from, end: x.end + from }));
    const start = Math.min(...inWord.map((x) => x.start));
    const numbered = inWord.some((x) => x.pos === 'SN' || x.pos === 'NR');
    const ofYear = (x: Morpheme) => x.token === '년' && inWord.some((y) => y.end === x.start && YEAR.test(y.token));
    const says = inWord.filter(
      (x) => (SAYS_WHAT.test(x.pos) && !ASKS.test(x.token)) || (BOUND.test(x.pos) && numbered && !ofYear(x)),
    );
    let end = says.length ? Math.max(...says.map((x) => x.end)) : nounUnread(inWord);
    if (end === undefined) continue;
    if (says.length) for (const x of inWord) if (x.start === end && suffixes(x)) end = x.end;
    words.push(query.slice(start, end));
  }
  return words.join(' ');
}

const known = new Map<string, Promise<string>>();
const KNOWN_MOST = 2000;

/** Texts given to the analyzer together are read one after another; the next one's places begin one past the last's end. */
const APART = 1;

async function analyze(query: string): Promise<string> {
  const words = [...new Set(query.match(/\S+/g) ?? [])];
  const r = await os<Explained>('POST', '/_analyze', {
    tokenizer: TOKENIZER,
    filter: FILTERS,
    text: [query, ...words],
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
  const alone = new Map<string, Morpheme[]>();
  let at = query.length + APART;
  for (const w of words) {
    const end = at + w.length;
    const start = at;
    alone.set(
      w,
      morphemes
        .filter((x) => x.start >= start && x.end <= end)
        .map((x) => ({ ...x, start: x.start - start, end: x.end - start })),
    );
    at = end + APART;
  }
  return keyOf(
    query,
    morphemes.filter((x) => x.end <= query.length),
    alone,
  );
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
