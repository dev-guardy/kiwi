import { describe, expect, it } from 'vitest';
import { countMentions, needle } from '../src/compile/mentions.ts';
import { withinEdits } from '../src/util/text.ts';

describe('countMentions', () => {
  it('lets a Korean name run on into a particle but not start mid-word', () => {
    expect(countMentions('특별휴가를 신청한다. 특별휴가는 유급이다.', needle('특별휴가'))).toBe(2);
    expect(countMentions('비특별휴가', needle('특별휴가'))).toBe(0);
  });

  it('wants a Latin name to end where a word ends', () => {
    const dock = needle('DOCK');
    expect(countMentions('DOCK 운영사 선정', dock)).toBe(1);
    expect(countMentions('DOCK는 민간 주도형 사업이다', dock)).toBe(1);
    expect(countMentions('Post-DOCK, DOCK타운', dock)).toBe(2);
    expect(countMentions('A DOCKER called', dock)).toBe(0);
  });

  it('counts an acronym only where it is written in capitals', () => {
    expect(needle('DOCK').acronym).toBe(true);
    expect(needle('GR-ITS').acronym).toBe(true);
    expect(needle('G-Mobility').acronym).toBe(false);
    expect(countMentions('Useful docks for applicants', needle('DOCK'))).toBe(0);
    expect(countMentions('g-mobility 누리집과 G-Mobility 포털', needle('G-Mobility'))).toBe(2);
  });

  it('does not find a number inside a longer one', () => {
    expect(countMentions('국번 없이 4840', needle('4840'))).toBe(1);
    expect(countMentions('총 48400건', needle('4840'))).toBe(0);
  });

  it('still accepts a bare normal form', () => {
    expect(countMentions('당직 근무는 24시간이다', '당직근무')).toBe(1);
  });
});

describe('withinEdits', () => {
  it('measures edits up to the limit', () => {
    expect(withinEdits('ㄷㅏㅇㅈㅣㄱㄱㅡㄴㅁㅠ', 'ㄷㅏㅇㅈㅣㄱㄱㅡㄴㅁㅜ', 1)).toBe(true);
    expect(withinEdits('abc', 'abcd', 1)).toBe(true);
    expect(withinEdits('abc', 'axyd', 1)).toBe(false);
    expect(withinEdits('', 'ab', 1)).toBe(false);
    expect(withinEdits('same', 'same', 0)).toBe(true);
  });
});
