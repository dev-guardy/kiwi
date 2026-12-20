/**
 * Words a picture was misread as, corrected after a second look at the picture (ingest/reading-fixes.ts).
 */
import { describe, expect, it } from 'vitest';
import { applyFixes, fixedReading, fixesFor, wordFixes } from '../src/ingest/reading-fixes.ts';

const fixes = [
  { misread: '기휙조정실(이하 기쪼실)', printed: '기획조정실(이하 기조실)' },
  { misread: '기쪼실', printed: '기조실' },
];

describe('a reading corrected after a second look at the picture', () => {
  it('replaces every misread place, the longest first so a shorter one inside it does not break it', () => {
    expect(applyFixes('○ 기휙조정실(이하 기쪼실)는 6월 4일 세미나를 열었다. 기쪼실은 협력을 추진한다.', fixes)).toBe(
      '○ 기획조정실(이하 기조실)는 6월 4일 세미나를 열었다. 기조실은 협력을 추진한다.',
    );
  });

  it('keeps only the fixes that change something, and none that would stand for a single letter', () => {
    // The longer fix counts too: its word 기쪼실 is misread there as well.
    expect(fixesFor(['기쪼실은 협력을 추진한다.'], fixes).map((f) => f.printed)).toEqual([
      '기획조정실(이하 기조실)',
      '기조실',
    ]);
    expect(fixesFor(['다른 글'], fixes)).toEqual([]);
    expect(fixesFor(['가나다'], [{ misread: '가', printed: '카' }])).toEqual([]);
    expect(fixesFor(['같은 말'], [{ misread: '같은 말', printed: '같은 말' }])).toEqual([]);
  });

  it('corrects a page reading line by line and keeps the fixes with it', () => {
    const page = fixedReading({ kind: 'page' as const, lines: ['기쪼실은 세미나를 열었다.'], figures: [] }, fixes);
    expect(page.lines).toEqual(['기조실은 세미나를 열었다.']);
    expect((page as { fixes?: unknown[] }).fixes).toHaveLength(2);
  });

  it('corrects what a figure was read to say', () => {
    const figure = fixedReading({ kind: 'screenshot', description: '기쪼실의 게시물', text: '기쪼실' }, fixes);
    expect([figure.description, figure.text]).toEqual(['기조실의 게시물', '기조실']);
  });
});

describe('the same misread word elsewhere', () => {
  const one = [{ misread: '기휙조정실(이하 기쪼실)', printed: '기획조정실(이하 기조실)' }];

  it('is the same misreading, where a word starts with it', () => {
    expect(wordFixes(one[0]!)).toEqual([
      { misread: '기휙조정실', printed: '기획조정실' },
      { misread: '기쪼실', printed: '기조실' },
    ]);
    expect(applyFixes('기휙조정실(이하 기쪼실)는 세미나를 열었다. 기쪼실은 협력을 추진한다.', one)).toBe(
      '기획조정실(이하 기조실)는 세미나를 열었다. 기조실은 협력을 추진한다.',
    );
  });

  it('is not taken from inside another word, nor from a fix whose sides do not line up word for word', () => {
    expect(applyFixes('한기쪼실은', one)).toBe('한기쪼실은');
    expect(wordFixes({ misread: '가나 다라', printed: '가나다라' })).toEqual([]);
  });
});
