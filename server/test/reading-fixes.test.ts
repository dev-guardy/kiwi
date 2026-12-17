/**
 * Words a picture was misread as, corrected after a second look at the picture (ingest/reading-fixes.ts).
 */
import { describe, expect, it } from 'vitest';
import { applyFixes, fixedReading, fixesFor, wordFixes } from '../src/ingest/reading-fixes.ts';

const fixes = [
  { misread: '대통령실보문부(이하 함함)', printed: '합동참모본부(이하 합참)' },
  { misread: '함함', printed: '합참' },
];

describe('a reading corrected after a second look at the picture', () => {
  it('replaces every misread place, the longest first so a shorter one inside it does not break it', () => {
    expect(applyFixes('○ 대통령실보문부(이하 함함)는 6월 4일 세미나를 열었다. 함함은 협력을 추진한다.', fixes)).toBe(
      '○ 합동참모본부(이하 합참)는 6월 4일 세미나를 열었다. 합참은 협력을 추진한다.',
    );
  });

  it('keeps only the fixes that change something, and none that would stand for a single letter', () => {
    // The longer fix counts too: its word 함함 is misread there as well.
    expect(fixesFor(['함함은 협력을 추진한다.'], fixes).map((f) => f.printed)).toEqual([
      '합동참모본부(이하 합참)',
      '합참',
    ]);
    expect(fixesFor(['다른 글'], fixes)).toEqual([]);
    expect(fixesFor(['가나다'], [{ misread: '가', printed: '카' }])).toEqual([]);
    expect(fixesFor(['같은 말'], [{ misread: '같은 말', printed: '같은 말' }])).toEqual([]);
  });

  it('corrects a page reading line by line and keeps the fixes with it', () => {
    const page = fixedReading({ kind: 'page' as const, lines: ['함함은 세미나를 열었다.'], figures: [] }, fixes);
    expect(page.lines).toEqual(['합참은 세미나를 열었다.']);
    expect((page as { fixes?: unknown[] }).fixes).toHaveLength(2);
  });

  it('corrects what a figure was read to say', () => {
    const figure = fixedReading({ kind: 'screenshot', description: '함함의 게시물', text: '함함' }, fixes);
    expect([figure.description, figure.text]).toEqual(['합참의 게시물', '합참']);
  });
});

describe('the same misread word elsewhere', () => {
  const one = [{ misread: '대통령실보문부(이하 함함)', printed: '합동참모본부(이하 합참)' }];

  it('is the same misreading, where a word starts with it', () => {
    expect(wordFixes(one[0]!)).toEqual([
      { misread: '대통령실보문부', printed: '합동참모본부' },
      { misread: '함함', printed: '합참' },
    ]);
    expect(applyFixes('대통령실보문부(이하 함함)는 세미나를 열었다. 함함은 협력을 추진한다.', one)).toBe(
      '합동참모본부(이하 합참)는 세미나를 열었다. 합참은 협력을 추진한다.',
    );
  });

  it('is not taken from inside another word, nor from a fix whose sides do not line up word for word', () => {
    expect(applyFixes('한함함은', one)).toBe('한함함은');
    expect(wordFixes({ misread: '가나 다라', printed: '가나다라' })).toEqual([]);
  });
});
