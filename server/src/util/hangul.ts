/** Hangul helpers for autocomplete: jamo keys, initial-consonant keys, keyboard-layout recovery. */

import { MIDDLE_DOTS, unmarked, withinEditsInside } from './text.ts';

const CHO = [
  'ㄱ',
  'ㄲ',
  'ㄴ',
  'ㄷ',
  'ㄸ',
  'ㄹ',
  'ㅁ',
  'ㅂ',
  'ㅃ',
  'ㅅ',
  'ㅆ',
  'ㅇ',
  'ㅈ',
  'ㅉ',
  'ㅊ',
  'ㅋ',
  'ㅌ',
  'ㅍ',
  'ㅎ',
];
const JUNG = [
  'ㅏ',
  'ㅐ',
  'ㅑ',
  'ㅒ',
  'ㅓ',
  'ㅔ',
  'ㅕ',
  'ㅖ',
  'ㅗ',
  'ㅘ',
  'ㅙ',
  'ㅚ',
  'ㅛ',
  'ㅜ',
  'ㅝ',
  'ㅞ',
  'ㅟ',
  'ㅠ',
  'ㅡ',
  'ㅢ',
  'ㅣ',
];
const JONG = [
  '',
  'ㄱ',
  'ㄲ',
  'ㄳ',
  'ㄴ',
  'ㄵ',
  'ㄶ',
  'ㄷ',
  'ㄹ',
  'ㄺ',
  'ㄻ',
  'ㄼ',
  'ㄽ',
  'ㄾ',
  'ㄿ',
  'ㅀ',
  'ㅁ',
  'ㅂ',
  'ㅄ',
  'ㅅ',
  'ㅆ',
  'ㅇ',
  'ㅈ',
  'ㅊ',
  'ㅋ',
  'ㅌ',
  'ㅍ',
  'ㅎ',
];

// Compound vowels and final consonants are typed as two keys; split them so a
// half-typed syllable ("킥보ㄷ") is a prefix of the finished word's key.
const SPLIT: Record<string, string> = {
  ㅘ: 'ㅗㅏ',
  ㅙ: 'ㅗㅐ',
  ㅚ: 'ㅗㅣ',
  ㅝ: 'ㅜㅓ',
  ㅞ: 'ㅜㅔ',
  ㅟ: 'ㅜㅣ',
  ㅢ: 'ㅡㅣ',
  ㄳ: 'ㄱㅅ',
  ㄵ: 'ㄴㅈ',
  ㄶ: 'ㄴㅎ',
  ㄺ: 'ㄹㄱ',
  ㄻ: 'ㄹㅁ',
  ㄼ: 'ㄹㅂ',
  ㄽ: 'ㄹㅅ',
  ㄾ: 'ㄹㅌ',
  ㄿ: 'ㄹㅍ',
  ㅀ: 'ㄹㅎ',
  ㅄ: 'ㅂㅅ',
};
const split = (j: string) => SPLIT[j] ?? j;

// NFKC folds full-width letters and composes decomposed syllables, but it also
// turns a lone typed consonant ("ㄱ") into a conjoining one that matches nothing,
// and glues "ㄱㅏ" into "가". Standalone jamo are therefore left as typed.
function base(s: string): string {
  return s
    .replace(MIDDLE_DOTS, '')
    .replace(/[^\u3131-\u318e]+/g, (run) => unmarked(run.normalize('NFKC')))
    .toLowerCase()
    .replace(/[\s_]+/g, '');
}

/** "킥보드" → "킥보드" (lower-cased, no spaces): prefix matching on whole syllables. */
export function syllableKey(s: string): string {
  return base(s);
}

/** "킥보드" → "ㅋㅣㄱㅂㅗㄷㅡ": prefix matching while a syllable is still being composed. */
export function jamoKey(s: string): string {
  let out = '';
  for (const ch of base(s)) {
    const code = ch.charCodeAt(0);
    if (code >= 0xac00 && code <= 0xd7a3) {
      const i = code - 0xac00;
      out += CHO[Math.floor(i / 588)]! + split(JUNG[Math.floor((i % 588) / 28)]!) + split(JONG[i % 28]!);
    } else out += split(ch);
  }
  return out;
}

/** "킥보드" → "ㅋㅂㄷ": matching by initial consonants. Non-Hangul characters are kept. */
export function chosungKey(s: string): string {
  let out = '';
  for (const ch of base(s)) {
    const code = ch.charCodeAt(0);
    if (code >= 0xac00 && code <= 0xd7a3) out += CHO[Math.floor((code - 0xac00) / 588)]!;
    else out += ch;
  }
  return out;
}

export const isChosungOnly = (s: string) => /^[ㄱ-ㅎ]+$/.test(base(s));

const QWERTY: Record<string, string> = {
  q: 'ㅂ',
  w: 'ㅈ',
  e: 'ㄷ',
  r: 'ㄱ',
  t: 'ㅅ',
  y: 'ㅛ',
  u: 'ㅕ',
  i: 'ㅑ',
  o: 'ㅐ',
  p: 'ㅔ',
  a: 'ㅁ',
  s: 'ㄴ',
  d: 'ㅇ',
  f: 'ㄹ',
  g: 'ㅎ',
  h: 'ㅗ',
  j: 'ㅓ',
  k: 'ㅏ',
  l: 'ㅣ',
  z: 'ㅋ',
  x: 'ㅌ',
  c: 'ㅊ',
  v: 'ㅍ',
  b: 'ㅠ',
  n: 'ㅜ',
  m: 'ㅡ',
  Q: 'ㅃ',
  W: 'ㅉ',
  E: 'ㄸ',
  R: 'ㄲ',
  T: 'ㅆ',
  O: 'ㅒ',
  P: 'ㅖ',
};

/**
 * Text typed on a Korean keyboard with the English layout active ("wkwnvh") as the
 * jamo it was meant to be ("ㅈㅏㅈㅜㅍㅗ"). Returns undefined unless every character
 * is a letter key, so real English words containing other characters are left alone.
 */
export function qwertyToJamo(s: string): string | undefined {
  const t = s.replace(/\s+/g, '');
  if (!t || !/^[a-zA-Z]+$/.test(t)) return undefined;
  let out = '';
  for (const ch of t) {
    const j = QWERTY[ch] ?? QWERTY[ch.toLowerCase()];
    if (!j) return undefined;
    out += j;
  }
  return out;
}

const JOIN: Record<string, string> = Object.fromEntries(Object.entries(SPLIT).map(([whole, parts]) => [parts, whole]));
const isVowel = (j: string) => j >= 'ㅏ' && j <= 'ㅣ';
const isConsonant = (j: string) => j >= 'ㄱ' && j <= 'ㅎ';

/**
 * Jamo in typing order ("ㅅㅣㄱㅏㄴ") as the syllables a Korean keyboard would have
 * composed from them ("시간"). Jamo that do not form a syllable are kept as typed.
 */
export function composeJamo(jamo: string): string {
  let out = '';
  let cho = '';
  let jung = '';
  let jong = '';
  const flush = () => {
    if (cho && jung)
      out += String.fromCharCode(0xac00 + CHO.indexOf(cho) * 588 + JUNG.indexOf(jung) * 28 + JONG.indexOf(jong));
    else out += cho + jung;
    cho = jung = jong = '';
  };
  for (const j of jamo) {
    if (isVowel(j)) {
      if (jong) {
        // The final consonant, or the second half of a compound one, starts the next syllable.
        const parts = SPLIT[jong];
        const next = parts ? parts[1]! : jong;
        jong = parts ? parts[0]! : '';
        flush();
        cho = next;
        jung = j;
      } else if (jung && JOIN[jung + j]) jung = JOIN[jung + j]!;
      else {
        if (jung) flush();
        jung = j;
      }
    } else if (isConsonant(j)) {
      if (cho && jung && !jong && JONG.includes(j)) jong = j;
      else if (jong && JOIN[jong + j] && JONG.includes(JOIN[jong + j]!)) jong = JOIN[jong + j]!;
      else {
        flush();
        cho = j;
      }
    } else {
      flush();
      out += j;
    }
  }
  flush();
  return out;
}

/**
 * "tlrksdhlrmsan" → "시간외근무": what was meant when Korean was typed with the English
 * layout active. Undefined unless every key lands in a complete syllable. Many English
 * words fail that test but not all ("audit" → "며얏"), so use this only when the text as
 * typed finds nothing.
 */
export function qwertyToHangul(s: string): string | undefined {
  const words = s
    .trim()
    .split(/\s+/)
    .map((w) => {
      const jamo = qwertyToJamo(w);
      return jamo ? composeJamo(jamo) : undefined;
    });
  if (!words.length || words.some((w) => !w || !/^[가-힣]+$/.test(w))) return undefined;
  return words.join(' ');
}

/**
 * Particles that depend on how the word before them ends: 을/를, 이/가, 은/는, 과/와, 으로/로.
 * Chosen by the last syllable's final consonant, by how a trailing digit is read aloud, and for
 * Latin letters by the few that end in a consonant sound when read in Korean.
 */

/** 0 no final consonant, 1 a final consonant, 2 the final ㄹ (which takes 로, not 으로). */
type Ending = 0 | 1 | 2;

// 영 일 이 삼 사 오 육 칠 팔 구; a trailing 0 in a longer number is 십, 백, 천, 만.
const DIGIT_ENDING: Ending[] = [1, 2, 0, 1, 0, 0, 1, 2, 2, 0];
// Closing marks and the stops a title may end with ("읽힐까?", "그렇다!"): the particle follows the last syllable.
const CLOSERS = /[\s'"’”)\]〉》」』.?!…~,]+$/;

function ending(word: string): Ending | null {
  const ch = word.replace(CLOSERS, '').slice(-1);
  if (!ch) return null;
  const code = ch.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) {
    const final = (code - 0xac00) % 28;
    return final === 0 ? 0 : final === 8 ? 2 : 1;
  }
  if (ch >= '0' && ch <= '9') return DIGIT_ENDING[Number(ch)]!;
  const lower = ch.toLowerCase();
  if (lower >= 'a' && lower <= 'z') return lower === 'l' ? 2 : lower === 'm' || lower === 'n' ? 1 : 0;
  return null;
}

/** `word` followed by whichever of the two particles its ending takes; both, "을(를)", when that cannot be told. */
export function withParticle(word: string, afterConsonant: string, afterVowel: string): string {
  const e = ending(word);
  if (e === null) return `${word}${afterConsonant}(${afterVowel})`;
  if (e === 0) return word + afterVowel;
  return word + (e === 2 && afterConsonant === '으로' ? afterVowel : afterConsonant);
}

/** Keystrokes a word of this many may be off and still be the word that was meant; a short one must be right. */
const slipsIn = (keys: number): number => (keys < 8 ? 0 : keys < 12 ? 1 : 2);

/**
 * Whether a name has every word typed in it, one of them a keystroke or two off ("근무성적평졍", "개인정보호 훈령"):
 * what was meant and mistyped. False for a name that has the words as they were typed, which is found without this.
 */
export function mistypedIn(typed: string, name: string): boolean {
  const words = typed.split(/\s+/).map(jamoKey).filter(Boolean);
  const keys = jamoKey(name);
  let slipped = false;
  for (const w of words) {
    if (keys.includes(w)) continue;
    const slips = slipsIn(w.length);
    if (slips === 0 || !withinEditsInside(w, keys, slips)) return false;
    slipped = true;
  }
  return slipped;
}
