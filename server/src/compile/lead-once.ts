/**
 * A lead that says a thing once. A writer that has put a page's opening together sometimes says the same again in the
 * next sentence: with its proviso as a sentence of its own, more shortly, or as of a later month ("As of November the
 * keeper is …. As of December the keeper is …."). It is the first thing anybody reads of a page, and what a list or a
 * search shows of it. Pure.
 */
import { citedIds, sentencesOf } from './markup.ts';
import { figures } from './numbers.ts';
import { holdsInOrder, tokensOf, withoutOpener } from './shape.ts';

/** Letters from which two sentences alike are one said twice. */
const LEAST = 15;
/** A share of its letters, two by two, that stand in the earlier sentence as well. */
const SAID = 0.85;
/** Letters more that make the later one the fuller of the two. */
const FULLER = 20;
const NOT = /아니|않|못|없|제외|\b(?:not|no|never|except|without)\b|n't\b/gi;
/** The day, month or year a sentence is true of. */
const AS_OF =
  /(\d{4})년(?:\s*(\d{1,2})월(?:\s*(\d{1,2})일)?)?\s*(?:현재|기준)(?:으로)?(?:\s*,)?\s*|\b[Aa]s of (?:(\d{1,2}) )?(?:([A-Z][a-z]{2})[a-z]* )?(?:(\d{1,2}), )?(\d{4}),?\s*/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** When a sentence says it is true of, as a number that grows with time. */
function dayOf(sentence: string): number | undefined {
  const m = AS_OF.exec(sentence);
  if (!m) return undefined;
  const [year, month, day] = m[1] ? [m[1], m[2], m[3]] : [m[7], m[5] ? MONTHS.indexOf(m[5]) + 1 : 0, m[4] ?? m[6]];
  return Number(year) * 10_000 + Number(month ?? 0) * 100 + Number(day ?? 0);
}

const pairsOf = (words: readonly string[]): string[] => {
  const letters = Array.from(words.join(''));
  return letters.slice(1).map((letter, i) => letters[i] + letter);
};
/** What a word begins with, whatever ending it takes: "규정과" and "규정은" are one word. */
const stemOf = (word: string): string => word.slice(0, Math.max(2, Math.ceil(word.length * 0.6)));
/**
 * Whether nearly all of a sentence stands in another: its letters, every word but for its ending, every figure, and as
 * many a "not". One word that is new is often all there is to say ("harassment" after "assault", with the same scale).
 */
function saidIn(sentence: string, other: string): boolean {
  const [words, there] = [tokensOf(sentence), tokensOf(other)];
  const pairs = pairsOf(words);
  const known = new Set(pairsOf(there));
  if (pairs.filter((p) => known.has(p)).length < pairs.length * SAID) return false;
  if (!words.every((w) => there.some((x) => x.startsWith(stemOf(w))))) return false;
  const numbers = new Set(figures(other));
  const nots = (x: string) => x.match(NOT)?.length ?? 0;
  return figures(sentence).every((n) => numbers.has(n)) && nots(sentence) === nots(other);
}

/** Its sentences, each said once; the copy that stays takes what the other cited besides. */
export function leadOnce(lead: string): string {
  const kept: string[] = [];
  for (const sentence of sentencesOf(lead)) {
    const words = tokensOf(withoutOpener(sentence));
    const cites = citedIds(sentence);
    const at =
      words.join('').length < LEAST
        ? -1
        : kept.findIndex((k) => {
            const there = citedIds(k);
            const [then, now] = [dayOf(k), dayOf(sentence)];
            const bare = (x: string) => tokensOf(withoutOpener(x).replace(AS_OF, '')).join('');
            // Of two days it was true of, the later is what is known now, whichever source says it.
            if (then && now && then !== now) return bare(k) === bare(sentence);
            if (cites.length && there.length && !cites.some((id) => there.includes(id))) return false;
            const before = tokensOf(withoutOpener(k));
            if (before.join('').length < LEAST) return false;
            return holdsInOrder(before, words) || holdsInOrder(words, before) || saidIn(sentence, k);
          });
    if (at < 0) {
      kept.push(sentence);
      continue;
    }
    const first = kept[at]!;
    const [then, now] = [dayOf(first) ?? 0, dayOf(sentence) ?? 0];
    if (then !== now) {
      if (now > then) kept[at] = sentence;
      continue;
    }
    const fuller = words.join('').length > tokensOf(withoutOpener(first)).join('').length + FULLER;
    const [stays, goes] = fuller ? [sentence, first] : [first, sentence];
    const extra = citedIds(goes).filter((id) => !citedIds(stays).includes(id));
    kept[at] = stays + extra.map((id) => `[@${id}]`).join('');
  }
  return kept.length === sentencesOf(lead).length ? lead : kept.join(' ');
}
