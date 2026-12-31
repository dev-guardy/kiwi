import { describe, expect, it } from 'vitest';
import { sentencesOf } from '../src/compile/markup.ts';
import { sentencesOf as spokenSentences } from '../src/social/sentences.ts';

/** Both ways of cutting a text into sentences: a page's lines, and what an agent says. */
const cuts = [
  ['a page', sentencesOf],
  ['what an agent says', spokenSentences],
] as const;

describe.each(cuts)('the stop of an abbreviation, in %s', (_, cut) => {
  it('ends no sentence inside a name', () => {
    expect(
      cut('The rule came from Alder U.S.A. Inc. v. Birch Water Council, Inc. Under it, a court asked two questions.'),
    ).toEqual([
      'The rule came from Alder U.S.A. Inc. v. Birch Water Council, Inc.',
      'Under it, a court asked two questions.',
    ]);
    expect(cut('Dr. R. Holm and J. T. Lind wrote it. Mrs. Pike read it.')).toEqual([
      'Dr. R. Holm and J. T. Lind wrote it.',
      'Mrs. Pike read it.',
    ]);
    expect(cut('The U.S. Senate met at 9 a.m. on Monday. It rose at noon.')).toEqual([
      'The U.S. Senate met at 9 a.m. on Monday.',
      'It rose at noon.',
    ]);
  });

  it('ends no sentence before its number', () => {
    expect(cut('See Fig. 3 and No. 12 of the manual. The pump is on the left.')).toEqual([
      'See Fig. 3 and No. 12 of the manual.',
      'The pump is on the left.',
    ]);
    expect(cut('Is the lift running? No. The engineer comes on Friday.')).toEqual([
      'Is the lift running?',
      'No.',
      'The engineer comes on Friday.',
    ]);
  });

  it('ends one where the next sentence opens, or a citation closes it', () => {
    expect(cut('It is made by Holm Pumps Ltd. The valve is not.')).toEqual([
      'It is made by Holm Pumps Ltd.',
      'The valve is not.',
    ]);
    expect(cut('It is made by Holm Pumps Ltd.[@seg_1] Valves come from Lind.')).toEqual([
      'It is made by Holm Pumps Ltd.[@seg_1]',
      'Valves come from Lind.',
    ]);
    expect(cut('펌프를 바꾼다. 밸브는 그대로 둔다.')).toEqual(['펌프를 바꾼다.', '밸브는 그대로 둔다.']);
  });
});
