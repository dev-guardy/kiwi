import { describe, expect, it } from 'vitest';
import { koreanAloud } from '../src/util/aloud.ts';

describe('Korean as it is read, in Latin letters', () => {
  it('reads each syllable', () => {
    expect(koreanAloud('별빛도서관 서고 이전 계획')).toBe('Byeolbitdoseogwan Seogo Ijeon Gyehoek');
    expect(koreanAloud('한가람')).toBe('Hangaram');
    expect(koreanAloud('구미')).toBe('Gumi');
    expect(koreanAloud('옥천')).toBe('Okcheon');
  });

  it('carries a last consonant over to a vowel, and says two that meet as they are spoken', () => {
    expect(koreanAloud('할아버지')).toBe('Harabeoji');
    expect(koreanAloud('종로')).toBe('Jongno');
    expect(koreanAloud('신라')).toBe('Silla');
    expect(koreanAloud('설날')).toBe('Seollal');
    expect(koreanAloud('국립')).toBe('Gungnip');
    expect(koreanAloud('독립문')).toBe('Dongnimmun');
    expect(koreanAloud('왕십리')).toBe('Wangsimni');
    expect(koreanAloud('대관령')).toBe('Daegwallyeong');
    expect(koreanAloud('압구정')).toBe('Apgujeong');
    expect(koreanAloud('없음')).toBe('Eopseum');
    expect(koreanAloud('닭이')).toBe('Dalgi');
  });

  it('leaves everything else as it stands, and says nothing of a text without Hangul', () => {
    expect(koreanAloud('2027년 (제3관) Plan B')).toBe('2027Nyeon (Je3Gwan) Plan B');
    expect(koreanAloud('明石海峡大橋')).toBeUndefined();
    // Letters written apart, as some systems name files.
    expect(koreanAloud('별빛'.normalize('NFD'))).toBe('Byeolbit');
  });
});
