/**
 * A long passage of a source given by the lines of it that answer (search/lines.ts). No model and no database.
 */
import { describe, expect, it } from 'vitest';
import { answeredByALine, bestLines, unitsOf } from '../src/search/lines.ts';
import { estimateTokens } from '../src/util/text.ts';

describe('the units a passage is read in', () => {
  it('are its lines, a long line cut where a sentence ends, and a row of a table whole', () => {
    const long = `${'The trial began on Tuesday. '.repeat(20)}The jury was sworn in on Wednesday.`;
    const units = unitsOf(`The article opens.\n${long}\n| Year | Profit |\n| 2023 | 4.1 |`);
    expect(units[0]).toBe('The article opens.');
    // Six hundred characters are two units of whole sentences, together the line.
    const cut = units.slice(1, -2);
    expect(cut.length).toBe(2);
    expect(cut.every((u) => u.length <= 400 && u.endsWith('.'))).toBe(true);
    expect(cut.join(' ')).toBe(long);
    // A line of a few sentences is one unit.
    expect(unitsOf('The trial began. The jury was sworn in.')).toEqual(['The trial began. The jury was sworn in.']);
    expect(units.slice(-2)).toEqual(['| Year | Profit |', '| 2023 | 4.1 |']);
    // A line is cut by what it says, not by its letters: Korean in pieces of the same size as English.
    const korean = '점검은 매월 실시하며 결과는 다음 달 5일까지 보고한다. '.repeat(12).trim();
    const pieces = unitsOf(korean);
    expect(pieces.length).toBeGreaterThan(2);
    expect(pieces.every((u) => estimateTokens(u) <= 110)).toBe(true);
    expect(pieces.join(' ')).toBe(korean);
    // The marks of lines left out before or after a part given are no line.
    expect(unitsOf('…\nA line.\n…')).toEqual(['A line.']);
  });
});

describe('prose broken across lines where it was printed', () => {
  it('is read as the sentences it is, and lines that end their sentences stay as they are', () => {
    const printed = [
      'The stranger nodded violently. "Not on Earth, he isn\'t. Those busybody',
      'anura make sure of that. What a place!"',
      "He told me about it. Women were scarce on Venus, and he hadn't been",
      'able to find any who were willing to come.',
    ].join('\n');
    expect(unitsOf(printed)).toEqual([
      'The stranger nodded violently. "Not on Earth, he isn\'t. Those busybody anura make sure of that. What a place!"',
      "He told me about it. Women were scarce on Venus, and he hadn't been able to find any who were willing to come.",
    ]);
    // News set as a paragraph to a line, rows and items: as they stand.
    expect(unitsOf('Google paid $26.3 billion in 2021.\nApple got $18 billion of it.')).toEqual([
      'Google paid $26.3 billion in 2021.',
      'Apple got $18 billion of it.',
    ]);
    expect(unitsOf('The profit by year\n| Year | Profit |\n| 2023 | 4.1 |')).toEqual([
      'The profit by year',
      '| Year | Profit |',
      '| 2023 | 4.1 |',
    ]);
    expect(unitsOf('Duties of the officer\n- inspect the depot\n- report by the 5th\n1. Forms are kept')).toEqual([
      'Duties of the officer',
      '- inspect the depot',
      '- report by the 5th',
      '1. Forms are kept',
    ]);
    expect(unitsOf('점검은 매월 실시하며 결과는 다음 달\n5일까지 보고한다.\n가. 서식은 별지에 따른다')).toEqual([
      '점검은 매월 실시하며 결과는 다음 달 5일까지 보고한다.',
      '가. 서식은 별지에 따른다',
    ]);
    // The items of a Korean report end with no full stop, and each opens with its mark: they stand apart.
    expect(
      unitsOf(
        'ㅇ 초3, 중1 학생 등 대상 독서교육 지원 확대\n• 초3은 교과학습이 시작되는 단계로 집중지원 필요\n※ 미국(텍사스주) : 3~8학년 대상 학업성취도평가 실시',
      ),
    ).toEqual([
      'ㅇ 초3, 중1 학생 등 대상 독서교육 지원 확대',
      '• 초3은 교과학습이 시작되는 단계로 집중지원 필요',
      '※ 미국(텍사스주) : 3~8학년 대상 학업성취도평가 실시',
    ]);
    // The marks of lines left out are no prose to run on with.
    expect(unitsOf('…\nhalf of a sentence\n…')).toEqual(['half of a sentence']);
    // A title that ends with no stop runs on into what follows it: one unit, not a scrap.
    expect(unitsOf('Title of the article\nThe trial began.')).toEqual(['Title of the article The trial began.']);
  });
});

describe('the lines given of a passage', () => {
  const units = [
    'Headline of a round-up',
    'A paragraph on batteries.',
    'The prosecution painted him as someone who knowingly committed fraud.',
    'A paragraph on podcasts.',
    'The defense said he acted in good faith.',
  ];

  it('are the best, in the passage’s order, with … where lines are left out', () => {
    expect(bestLines(units, [0.01, 0.02, 0.9, 0.01, 0.6], 40)).toBe(
      '…\nThe prosecution painted him as someone who knowingly committed fraud.\n…\nThe defense said he acted in good faith.',
    );
    // Within the budget only the best, which is always given whatever its length.
    expect(bestLines(units, [0.01, 0.02, 0.9, 0.01, 0.6], 5)).toBe(
      '…\nThe prosecution painted him as someone who knowingly committed fraud.\n…',
    );
    // Lines that follow one another are given as one run.
    expect(bestLines(units, [0.9, 0.8, 0.01, 0.01, 0.01], 20)).toBe(
      'Headline of a round-up\nA paragraph on batteries.\n…',
    );
  });

  it('say that the passage goes on where the part they are taken from did', () => {
    const part = '…\nThe trial began.\nThe jury was sworn in.\n…';
    expect(bestLines(unitsOf(part), [0.9, 0.1], 5, part)).toBe('…\nThe trial began.\n…');
    // Lines that would be all of it are no lines: the part is given as it is, its marks with it.
    expect(bestLines(unitsOf(part), [0.9, 0.8], 40, part)).toBeUndefined();
  });

  it('give what room is left to the lines around them, and a table whole where one of its rows answers', () => {
    const story = [
      'The court sat on Monday.',
      'Her daughter testified first.',
      'The judge allowed it.',
      'A paragraph on podcasts that goes on for a while about other things entirely.',
      'Another paragraph on batteries, as long as the one before it and as far from the trial.',
    ];
    // The line that answers leans on the one before it, which says whose daughter: given with it where there is room.
    expect(bestLines(story, [0.05, 0.9, 0.04, 0.001, 0.001], 25)).toBe(
      'The court sat on Monday.\nHer daughter testified first.\nThe judge allowed it.\n…',
    );
    // Without the room, the line alone.
    expect(bestLines(story, [0.05, 0.9, 0.04, 0.001, 0.001], 5)).toBe('…\nHer daughter testified first.\n…');
    const table = [
      'The contracts of the year, and what they came to.',
      '| No. | Work | Amount |',
      '| 1 | Bridge (I) | 198,000,000 |',
      '| 2 | Bridge (II) | 141,000,000 |',
      '| 3 | Levee | 314,000,000 |',
      '| | Total | 653,000,000 |',
      'The accused was paid a salary throughout, as set out in the second table below, which is long.',
      'Further lines on other matters follow here and say nothing of the contracts at all, at length.',
    ];
    // Asked for one contract's share of the whole: its row answers, and the table comes whole, its total with it.
    expect(bestLines(table, [0.1, 0.27, 0.25, 0.92, 0.02, 0.003, 0.0002, 0.0001], 65)).toBe(
      'The contracts of the year, and what they came to.\n| No. | Work | Amount |\n| 1 | Bridge (I) | 198,000,000 |\n| 2 | Bridge (II) | 141,000,000 |\n| 3 | Levee | 314,000,000 |\n| | Total | 653,000,000 |\n…',
    );
  });

  it('give a row of a table with the rows that name its columns', () => {
    const table = [
      'The operating profit by year:',
      '| Year | Region | Profit |',
      '| 2022 | North | 3.9 |',
      '| 2023 | North | 4.1 |',
      '| 2023 | South | 2.2 |',
    ];
    expect(bestLines(table, [0.1, 0.05, 0.02, 0.95, 0.03], 15)).toBe(
      '…\n| Year | Region | Profit |\n…\n| 2023 | North | 4.1 |\n…',
    );
    // With room for more, the next best: here the line that says what the table is.
    expect(bestLines(table, [0.1, 0.05, 0.02, 0.95, 0.03], 30)).toBe(
      'The operating profit by year:\n| Year | Region | Profit |\n…\n| 2023 | North | 4.1 |\n…',
    );
  });

  it('are given only where the best line earns enough of what the whole passage earned', () => {
    expect(answeredByALine(0.76, [0.01, 0.7, 0.05])).toBe(true);
    expect(answeredByALine(0.9, [0.2, 0.3, 0.25])).toBe(false);
    expect(answeredByALine(undefined, [0.9])).toBe(false);
    expect(answeredByALine(0.5, [])).toBe(false);
  });
});
