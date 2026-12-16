/**
 * What an amendment changed in a passage, word for word: the words taken out, and the words put in their place.
 *
 * Most amendments reword. A definition of sixty words comes back with four of them changed, and told
 * as "before it read …, now it reads …" the reader is left to find the four. A person does; a model
 * reading both sentences names a word that stood there all along, or misses the one that matters.
 * Seen in the answers of the comparison (docs/COMPARISON.md): a page of amendments said three bodies
 * "were added" to a definition of which one was already in it, left out the body that was added, and
 * the answers drawn from that page repeated it. The comparison is exact and costs nothing, so it is
 * made here and given to whoever reads the passage (segment/amended.ts) and to whoever writes about
 * the amendment (compile/write/evidence.ts).
 *
 * The two texts are compared as wholes, word by word in their order, by their letters and digits
 * (normForHash): where a line is broken and how a word is spaced or pointed is no change. Compared
 * sentence by sentence, a sentence the older file broke over two lines came out as one that had lost
 * its end, and its end as words "put in". A number at the head of a line is a place, not words: list
 * items renumbered because one above them went are not named, nor is an article or a form that kept
 * its name and changed its number. The same change made six times over in one clause is named once.
 * Text laid out letter by letter (the boxes of a form) has no words to compare.
 *
 * What is named is a rewording: a few words that went and the few that stand in their place. A longer
 * stretch taken out or put in (a sentence, a paragraph), or a sentence written anew that kept a few
 * of its words, is not one, and is told in sentences (segment/amended.ts). Texts that share less than half their words were written anew and are left
 * to speak for themselves. Pure.
 */
import { normForHash } from '../util/text.ts';

/** A run of words that went and the run that stands in its place. `out` empty: put in; `in` empty: taken out. */
export interface Rewording {
  out: string;
  in: string;
}

/** Two texts sharing at least this share of their words are one text reworded. */
const SAME_TEXT = 0.5;
/** A run longer than this many words on either side is a sentence taken out or put in, not a rewording. */
const STRETCH = 12;
/** Nor is one that is longer than this on both sides: a sentence written anew that kept a few of its words. */
const BOTH = 4;
/**
 * A rewording stands among words that stayed: of the words within NEAR of it on either side, in both texts,
 * at least this share is the same in both. Inside a sentence written anew the few words two unrelated
 * sentences happen to share line up as well, and what lies between them is no rewording.
 */
const NEAR = 8;
const AMONG_KEPT = 0.7;
/** Texts longer than this many words on either side are not compared word by word. */
const WORDS = 1500;

/** Text of which more than this share of the words are single letters is laid out, not written: a form's boxes, a spaced-out heading. */
const LAID_OUT = 0.3;

interface Word {
  text: string;
  key: string;
  /** One of the first two words of its line: where a heading's own number stands ("제38조(민원의", "【별지 제20호서식】"). */
  head: boolean;
}

/** The number of a list item at the head of a line: "3.", "12)". */
const ITEM_NUMBER = /^\d{1,3}[.)]$/;

/** A line without the number of the list item it opens: what it says, whatever its place. */
export const withoutItemNumber = (line: string): string => line.replace(/^\s*\d{1,3}[.)]\s+/, '');

/** The words of a text that carry letters or digits, each with what it is compared by; list items' numbers left out. */
const wordsOf = (text: string): Word[] =>
  text.split('\n').flatMap((line) =>
    line
      .split(/\s+/)
      .filter(Boolean)
      .filter((word, i) => !(i === 0 && ITEM_NUMBER.test(word)))
      .map((word) => ({ text: word, key: normForHash(word), head: false }))
      .filter((w) => w.key)
      .map((w, i) => (i < 2 ? { ...w, head: true } : w)),
  );

const laidOut = (words: Word[]): boolean => words.filter((w) => w.key.length === 1).length > words.length * LAID_OUT;
/** A name without its number: what "제38조(민원의" and "제28조(민원의" share. */
const unnumbered = (key: string): string => key.replace(/\d+/g, '');

/** A run of words as it is shown: without the comma, stop or colon that closes it in its sentence. */
const shown = (words: Word[]): string =>
  words
    .map((w) => w.text)
    .join(' ')
    .replace(/[,.;:]+$/, '');

/** For each word of `a`, the word of `b` it is the same as in a longest common run of both, or -1. */
function aligned(a: Word[], b: Word[]): number[] {
  const w = b.length + 1;
  const lcs = new Uint16Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      lcs[i * w + j] =
        a[i]!.key === b[j]!.key ? lcs[(i + 1) * w + j + 1]! + 1 : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
  const at = new Array<number>(a.length).fill(-1);
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i]!.key === b[j]!.key) at[i++] = j++;
    else if (lcs[(i + 1) * w + j]! >= lcs[i * w + j + 1]!) i++;
    else j++;
  }
  return at;
}

/**
 * The places where `now` was reworded from `was`, in their order: none when the two are the same
 * words, and undefined when they share too little to be one text reworded, or are too long to compare.
 */
export function rewordings(was: string, now: string): Rewording[] | undefined {
  const [a, b] = [wordsOf(was), wordsOf(now)];
  if (a.length === 0 || b.length === 0 || a.length > WORDS || b.length > WORDS) return undefined;
  if (laidOut(a) || laidOut(b)) return undefined;
  const at = aligned(a, b);
  if ((2 * at.filter((j) => j !== -1).length) / (a.length + b.length) < SAME_TEXT) return undefined;
  const out: Rewording[] = [];
  const keptB = new Set(at.filter((to) => to !== -1));
  // Of the words around a place, in both texts, the share both texts keep.
  const kept = (fromA: number, toA: number, fromB: number, toB: number): number => {
    const aroundA = [...at.slice(Math.max(0, fromA - NEAR), fromA), ...at.slice(toA, toA + NEAR)].map(
      (to) => to !== -1,
    );
    const aroundB = [
      ...Array.from({ length: Math.min(NEAR, fromB) }, (_, k) => fromB - 1 - k),
      ...Array.from({ length: Math.min(NEAR, b.length - toB) }, (_, k) => toB + k),
    ].map((at) => keptB.has(at));
    const around = [...aroundA, ...aroundB];
    return around.length ? around.filter(Boolean).length / around.length : 1;
  };
  // Between two words both texts keep: what `was` had there, and what `now` has.
  let i = 0;
  let j = 0;
  const between = (toA: number, toB: number) => {
    const [gone, come] = [a.slice(i, toA), b.slice(j, toB)];
    if (gone.length === 0 && come.length === 0) return;
    if (gone.length > STRETCH || come.length > STRETCH || (gone.length > BOTH && come.length > BOTH)) return;
    // The same letters spaced or pointed otherwise are the same words.
    if (gone.map((x) => x.key).join('') === come.map((x) => x.key).join('')) return;
    // A heading that kept its name and changed its number was renumbered, not reworded.
    if (
      gone.length === 1 &&
      come.length === 1 &&
      gone[0]!.head &&
      come[0]!.head &&
      unnumbered(gone[0]!.key) === unnumbered(come[0]!.key)
    )
      return;
    if (kept(i, toA, j, toB) < AMONG_KEPT) return;
    const place = { out: shown(gone), in: shown(come) };
    if (!out.some((o) => o.out === place.out && o.in === place.in)) out.push(place);
  };
  at.forEach((to, k) => {
    if (to === -1) return;
    between(k, to);
    i = k + 1;
    j = to + 1;
  });
  between(a.length, b.length);
  return out;
}
