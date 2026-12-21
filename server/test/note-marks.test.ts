/**
 * The note numbers in a source's text, set small and raised where the source set them (web/src/note-marks.ts): only
 * figures in brackets right after what they annotate; the notes themselves, bracketed words and links stay text.
 */
import { describe, expect, it } from 'vitest';
import { noteMarks } from '../../web/src/note-marks.ts';

describe('note marks in a source', () => {
  it('takes apart the numbers a transcript wrote after a word', () => {
    expect(noteMarks('통합을 전제로 한 것이다[1,2]. 각 군의 노력을 조정했다[3, 4].')).toEqual([
      { words: '통합을 전제로 한 것이다' },
      { note: '1,2' },
      { words: '. 각 군의 노력을 조정했다' },
      { note: '3,4' },
      { words: '.' },
    ]);
  });

  it('takes the mark a printed encyclopedia page and Markdown set after a sentence', () => {
    expect(noteMarks('1998년에 창설되었다.[12]')).toEqual([{ words: '1998년에 창설되었다.' }, { note: '12' }]);
    expect(noteMarks('위원회가 정한다[^2]')).toEqual([{ words: '위원회가 정한다' }, { note: '2' }]);
    expect(noteMarks('예규 제3–5호를 따른다[3–5]')).toEqual([{ words: '예규 제3–5호를 따른다' }, { note: '3–5' }]);
  });

  it('takes the marks Korean print sets against a word, a figure and a parenthesis', () => {
    expect(noteMarks('입장인바,16)17)18) 1차로 직위해제한 후 가능할 것임19).')).toEqual([
      { words: '입장인바,' },
      { note: '16' },
      { note: '17' },
      { note: '18' },
      { words: ' 1차로 직위해제한 후 가능할 것임' },
      { note: '19' },
      { words: '.' },
    ]);
  });

  it('leaves an item numbered at the start of a line, a parenthesised figure and a year as text', () => {
    for (const text of ['1) 첫째 사유', '다음 (2) 항목', '2026) 기준', '제3조 1) 적용'])
      expect(noteMarks(text)).toEqual([{ words: text }]);
  });

  it('leaves the note itself, bracketed words, a link and a spaced bracket as text', () => {
    for (const text of [
      '[1] 국방부, 2026년 업무계획',
      '[별표 1]에 따른다',
      '근거[1](https://example.org)',
      '목록 [2]',
      '배열[a]',
    ])
      expect(noteMarks(text)).toEqual([{ words: text }]);
  });

  it("leaves a date's day and a number's last digits as text, after a period or a comma that follows a figure", () => {
    for (const text of ["개정 국방부예규 제 90호('72. 7.14)", '총액(1,234) 중', '비율(1.5)과', "제정('70. 8. 8)"])
      expect(noteMarks(text)).toEqual([{ words: text }]);
    // After a sentence's period, a figure and a parenthesis is a note all the same.
    expect(noteMarks('규정을 따른다.3) 다음')).toEqual([
      { words: '규정을 따른다.' },
      { note: '3' },
      { words: ' 다음' },
    ]);
  });

  it('gives back text with no mark as it is', () => {
    expect(noteMarks('')).toEqual([{ words: '' }]);
    expect(noteMarks('제3조(목적)')).toEqual([{ words: '제3조(목적)' }]);
  });
});
