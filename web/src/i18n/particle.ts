/**
 * Korean particles that depend on how the word before them ends: 을/를, 이/가, 은/는, 과/와, 으로/로.
 *
 * A message names the pair after the variable, `{name:이/가}`, and the right one is chosen from the
 * value: by its last syllable's final consonant, by how a trailing digit is read aloud, and for
 * Latin letters by the few that end in a consonant sound when read in Korean. (The server has the
 * same rule in `util/hangul.ts`; the two packages share no code.)
 */

/** 0 no final consonant, 1 a final consonant, 2 the final ㄹ (which takes 로, not 으로). */
type Ending = 0 | 1 | 2;

// 영 일 이 삼 사 오 육 칠 팔 구; a trailing 0 in a longer number is 십, 백, 천, 만.
const DIGIT: Ending[] = [1, 2, 0, 1, 0, 0, 1, 2, 2, 0];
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
  if (ch >= '0' && ch <= '9') return DIGIT[Number(ch)]!;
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
