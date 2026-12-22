import { describe, expect, it } from 'vitest';
import {
  chosungKey,
  composeJamo,
  isChosungOnly,
  jamoKey,
  mistypedIn,
  qwertyToHangul,
  qwertyToJamo,
  syllableKey,
  withParticle,
} from '../src/util/hangul.ts';

describe('autocomplete keys', () => {
  it('keeps typed consonants as typed', () => {
    // NFKC would turn these into conjoining jamo that match no stored key.
    expect(isChosungOnly('ㄱㄹ')).toBe(true);
    expect(syllableKey('ㄱㄹ')).toBe('ㄱㄹ');
    expect(chosungKey('기록물')).toBe('ㄱㄹㅁ');
    expect(chosungKey('기록물').startsWith(syllableKey('ㄱㄹ'))).toBe(true);
  });

  it('makes a half-typed syllable a prefix of the finished word', () => {
    expect(jamoKey('킥보드').startsWith(jamoKey('킥보ㄷ'))).toBe(true);
    expect(jamoKey('관리').startsWith(jamoKey('과'))).toBe(true); // ㅘ is typed as ㅗ then ㅏ
    expect(jamoKey('값').startsWith(jamoKey('갑'))).toBe(true); // ㅄ is typed as ㅂ then ㅅ
  });

  it('ignores spacing and letter case, and folds full-width letters', () => {
    expect(syllableKey('가람시 기록관리 규정')).toBe('가람시기록관리규정');
    expect(syllableKey('ＡＢＣ abc')).toBe('abcabc');
    expect(chosungKey('RD 도크')).toBe('rdㄷㅋ');
  });

  it('composes decomposed syllables (file names from macOS)', () => {
    expect(syllableKey('기록'.normalize('NFD'))).toBe('기록');
  });

  it('reads text typed with the English layout active', () => {
    expect(qwertyToJamo('rlfhr')).toBe(jamoKey('기록'));
    expect(qwertyToJamo('abc 123')).toBeUndefined();
  });
});

describe('composeJamo', () => {
  it('composes syllables the way a keyboard does', () => {
    expect(composeJamo('ㅅㅣㄱㅏㄴㅇㅗㅣㄱㅡㄴㅁㅜ')).toBe('시간외근무');
    expect(composeJamo('ㄷㅏㅇㅈㅣㄱ')).toBe('당직');
  });
  it('moves a final consonant to the next syllable when a vowel follows', () => {
    expect(composeJamo('ㄱㅏㅂㅅㅇㅣ')).toBe('값이');
    expect(composeJamo('ㄱㅏㅂㅅㅏ')).toBe('갑사');
    expect(composeJamo('ㅇㅣㄹㄱㅇㅓ')).toBe('읽어');
  });
  it('keeps jamo that form no syllable', () => {
    expect(composeJamo('ㄴㄷㅁ')).toBe('ㄴㄷㅁ');
    expect(composeJamo('ㅏㅏ')).toBe('ㅏㅏ');
    expect(composeJamo('ㄸㅏㄸ')).toBe('따ㄸ');
  });
});

describe('qwertyToHangul', () => {
  it('recovers Korean typed on the English layout', () => {
    expect(qwertyToHangul('tlrksdhlrmsan')).toBe('시간외근무');
    expect(qwertyToHangul('ekdwlr rmsan')).toBe('당직 근무');
    expect(qwertyToHangul('rPdir')).toBe('계약');
  });
  it('gives nothing when the keys do not all land in syllables', () => {
    expect(qwertyToHangul('search')).toBeUndefined();
    expect(qwertyToHangul('pdf')).toBeUndefined();
    expect(qwertyToHangul('mcp 2')).toBeUndefined();
  });
});

describe('particles', () => {
  it('follows the final consonant of the last syllable', () => {
    expect(withParticle('순찰', '을', '를')).toBe('순찰을');
    expect(withParticle('다시 쓰기', '을', '를')).toBe('다시 쓰기를');
    expect(withParticle('홍길동', '이', '가')).toBe('홍길동이');
    expect(withParticle('관리자', '이', '가')).toBe('관리자가');
  });

  it('gives 로 after a final ㄹ', () => {
    expect(withParticle('서울', '으로', '로')).toBe('서울로');
    expect(withParticle('부산', '으로', '로')).toBe('부산으로');
    expect(withParticle('서울', '을', '를')).toBe('서울을');
  });

  it('reads a trailing digit aloud', () => {
    expect([1, 2, 3, 4, 6, 7, 10, 12].map((n) => withParticle(String(n), '으로', '로'))).toEqual([
      '1로',
      '2로',
      '3으로',
      '4로',
      '6으로',
      '7로',
      '10으로',
      '12로',
    ]);
  });

  it('looks past closing quotes and brackets, and does not guess at what it cannot read', () => {
    expect(withParticle('‘당직신고’', '을', '를')).toBe('‘당직신고’를');
    expect(withParticle('글 3편 (2편은 그대로 둠)', '을', '를')).toBe('글 3편 (2편은 그대로 둠)을');
    expect(withParticle('Agent 3', '이', '가')).toBe('Agent 3이');
    expect(withParticle('admin', '이', '가')).toBe('admin이');
    expect(withParticle('—', '을', '를')).toBe('—을(를)');
  });
});

describe('a particle after a title that ends in a stop', () => {
  it('follows the last syllable, not the question or exclamation mark', async () => {
    const { withParticle } = await import('../src/util/hangul.ts');
    expect(withParticle('「내가 만든 문서, 30년 뒤에도 읽힐까?」', '을', '를')).toBe(
      '「내가 만든 문서, 30년 뒤에도 읽힐까?」를',
    );
    expect(withParticle('「그렇다!」', '이', '가')).toBe('「그렇다!」가');
  });
});

describe('mistypedIn', () => {
  it('finds a name a slip of the finger away, as a whole or among its words', () => {
    expect(mistypedIn('근무성적평졍', '근무성적평정')).toBe(true);
    expect(mistypedIn('시간외근무수댱', '공무원의 시간외근무수당 규정')).toBe(true);
    expect(mistypedIn('개인정보호 훈령', '가람시 개인정보보호 훈령')).toBe(true);
    expect(mistypedIn('사이버기간 훈령', '사이버기강 통합관리 훈령')).toBe(true);
    expect(mistypedIn('verificaton report', 'Verification report 2026')).toBe(true);
  });
  it('is not for a name typed as it is, nor for a short word that is another word', () => {
    expect(mistypedIn('근무성적평정', '근무성적평정')).toBe(false);
    expect(mistypedIn('훈련', '훈령')).toBe(false);
    expect(mistypedIn('기록물평가심의휘 구성', '기록물평가심의회')).toBe(false);
    expect(mistypedIn('', '근무성적평정')).toBe(false);
  });
});
