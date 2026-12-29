/**
 * A rule asked for, or cited, by a name shorter than its title. Pure.
 *
 * Nobody types "국가를 당사자로 하는 계약에 관한 법률 제23조". They type "국가계약법 23조", and other sources write so too. Some
 * source may say what the short name stands for ("이하 “국가계약법”이라 한다", search/linked.ts); mostly none does. But such a
 * name is made in one way: words of the title in their order, whole or cut to their first or last part, and then the kind
 * of rule it is. Of 1,132 articles of six acts asked for by the name people call the act, 66 were found.
 */
import { normName } from '../util/text.ts';

const KINDS = '법률|법|규칙|세칙|훈령|예규|규정|고시|지시|지침|내규|강령|조례|령';
const UNDER = /(?:시행규칙|시행세칙|시행령)$/;
const KIND = new RegExp(`(?:${KINDS})$`);
/** What an organisation's own rules are called, whatever kind each is: "출장 규정" for a directive on travel. */
const ANY_RULE = '규정';
const OWN_RULES = /^(?:규칙|세칙|훈령|예규|규정|고시|지시|지침|내규)$/;
/** The end of the name of an act, or of the decree or the rules under one. */
const ACT = /법(?:률)?(?:시행령|시행규칙|시행세칙)?$/;
/** Words of a title that no name is made of. */
const FILLER = /^(?:및|등|등의|등에|관한|위한|대한|하는|또는|그|이)$/;
const PARTICLE = /(?:에서|으로|의|에|을|를|과|와|로)$/;

/** A name made of words needs this many letters besides its kind, one made of single letters at least and at most these. */
const WORDS_MIN = 3;
const LETTERS_MIN = 2;
const LETTERS_MOST = 4;

interface Read {
  /** The name without its kind, word by word. */
  words: string[];
  kind: string;
  /** What carries out the rule named: 시행령, 시행규칙. */
  under: string;
}

function read(name: string): Read | undefined {
  const words = name
    .replace(/[(（[][^()（）[\]]*[)）\]]/g, ' ')
    .split(/[\s·ㆍ,，/]+/)
    .map((w) => normName(w))
    .filter(Boolean);
  let under = '';
  if (words.length && UNDER.test(words.at(-1)!)) {
    under = UNDER.exec(words.at(-1)!)![0];
    words.push(words.pop()!.slice(0, -under.length));
    if (!words.at(-1)) words.pop();
  }
  const kind = KIND.exec(words.at(-1) ?? '')?.[0];
  if (!kind) return undefined;
  words.push(words.pop()!.slice(0, -kind.length));
  return { words: words.filter(Boolean), kind: kind === '법률' ? '법' : kind, under };
}

/** Whether `stem` is cut into parts that stand in `words` in their order, each at a place `at` allows. */
function madeOf(
  stem: string,
  words: string[],
  least: number,
  at: (from: number, to: number, word: string) => boolean,
): boolean {
  const known = new Map<string, boolean>();
  // From letter `i` of the stem, in word `w` from its letter `k` on.
  const goes = (i: number, w: number, k: number): boolean => {
    if (i === stem.length) return true;
    if (w === words.length) return false;
    const key = `${i} ${w} ${k}`;
    const before = known.get(key);
    if (before !== undefined) return before;
    let yes = goes(i, w + 1, 0);
    const word = words[w]!;
    for (let from = k; !yes && from < word.length; from++)
      for (let n = Math.min(least, word.length); !yes && i + n <= stem.length && from + n <= word.length; n++) {
        if (word.slice(from, from + n) !== stem.slice(i, i + n)) break;
        yes = at(from, from + n, word) && goes(i + n, w, from + n);
      }
    known.set(key, yes);
    return yes;
  };
  return goes(0, 0, 0);
}

/** How surely a short name is made of a title: `SURE` where it is words of it and names the same kind of rule. */
export const SURE = 3;

/**
 * Reads how surely `short` is a name people make of a title: `SURE` where it is words of the title and the same kind of
 * rule; 2 where it is one short word of it ("계약 훈령") or is called a "규정" whatever kind it is; 1 where it is single
 * letters ("개보법" of "개인정보 보호법"); 0 where it is none.
 */
export function shortening(short: string): (title: string) => number {
  const s = read(short);
  const stem = s?.words.join('') ?? '';
  // A part is the first or the last of a word, or begins where one of its two-letter parts does: "청탁" of "부정청탁".
  const part = (from: number, to: number, word: string) => from % 2 === 0 || to === word.length;
  return (title) => {
    if (!s || stem.length < LETTERS_MIN || !inOrder(stem, title)) return 0;
    const t = read(title);
    if (!t || s.under !== t.under) return 0;
    const words = t.words.filter((w) => !FILLER.test(w)).map((w) => (w.length > 2 ? w.replace(PARTICLE, '') : w));
    const same = s.kind === t.kind;
    const own = OWN_RULES.test(t.kind) && (same || s.kind === ANY_RULE);
    if (stem.length < WORDS_MIN && own) return madeOf(stem, words, stem.length, (from) => from === 0) ? 2 : 0;
    if (stem.length >= WORDS_MIN && (same || own) && madeOf(stem, words, 2, part)) return same ? SURE : 2;
    if (!same || s.kind !== '법' || stem.length > LETTERS_MOST || stem[0] !== words[0]?.[0]) return 0;
    return madeOf(stem, words, 1, (from) => from % 2 === 0) ? 1 : 0;
  };
}

const inOrder = (stem: string, title: string): boolean => {
  let i = 0;
  for (const ch of title) if (ch === stem[i]) i++;
  return i === stem.length;
};

/**
 * Whether a name (in its normal form) is an act's. What an act is called for short is the act's: there is no other of that
 * name. An organisation's own rules are named alike, and one a source cites is as likely another that is not held ("가람 인사관리
 * 훈령" beside a "가람시 소속 공무원 인사관리 훈령").
 */
export const namesAct = (norm: string): boolean => ACT.test(norm);

/** Of `list`, those one of the names is most surely made of; none where that is more than `most`. */
export function shortenedBy<T>(
  names: readonly string[],
  list: readonly T[],
  o: { title: (x: T) => string; least: number; most: number },
): T[] {
  const reads = names.map(shortening);
  const by = list.map((x) => ({ x, n: Math.max(0, ...reads.map((r) => r(o.title(x)))) })).filter((r) => r.n >= o.least);
  const best = Math.max(0, ...by.map((r) => r.n));
  const held = by.filter((r) => r.n === best).map((r) => r.x);
  return held.length <= o.most ? held : [];
}
