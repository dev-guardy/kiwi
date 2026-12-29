/**
 * Parts that name themselves inside their own line or by their kind: the clauses of an agreement (segment/clauses.ts),
 * the chapters of a book under it (segment/ranks.ts), and the appendix of a rule in a file of its own (segment/annex.ts).
 */
import { describe, expect, it } from 'vitest';
import { rowLines } from '../src/parse/table.ts';
import type { Line, ParsedFile } from '../src/parse/types.ts';
import { byClauses } from '../src/segment/clauses.ts';
import { byRank, rankOf } from '../src/segment/ranks.ts';
import { segmentFile } from '../src/segment/segmenter.ts';

const lines = (...said: string[]): Line[] => said.map((text) => ({ text }));
const file = (of: Line[], format = 'docx') => segmentFile({ format, lines: of, warnings: [] } as unknown as ParsedFile);
const SAYS =
  'The keeper lights the lamp an hour before the sun goes down, keeps it lit until the last boat is in, and answers to the harbour for every night on which it was not lit or was lit too late for a boat to be brought in by it.';

describe('the clauses of an agreement', () => {
  const agreement = lines(
    'KEEPER AGREEMENT',
    `1. Services. ${SAYS}`,
    `2. Fees and Payment. ${SAYS}`,
    `3. Term and Termination. ${SAYS}`,
    `4. Limitation of Liability. ${SAYS}`,
    `5. Governing Law. ${SAYS}`,
  );
  it('go by the number and the name run into the line their text begins on', () => {
    expect(byClauses(agreement).flatMap((l) => (l.called ? [l.called] : []))).toEqual([
      '1. Services',
      '2. Fees and Payment',
      '3. Term and Termination',
      '4. Limitation of Liability',
      '5. Governing Law',
    ]);
  });
  it('are none where a list says what to do, or names stand with nothing under them', () => {
    const steps = lines(
      ...['Light the lamp.', 'Wipe the glass.', 'Carry the oil.', 'Write the log.'].map((t, i) => `${i + 1}. ${t}`),
    );
    expect(byClauses(steps)).toBe(steps);
    const names = lines(...['Services', 'Fees', 'Term', 'Liability', 'Law'].map((t, i) => `${i + 1}. ${t}`));
    expect(byClauses(names)).toBe(names);
  });
});

describe('the parts of a book', () => {
  it('lie in one another by their kind where the file marks all alike', () => {
    expect(rankOf('Book II')).toBeLessThan(rankOf('Chapter 3'));
    expect(rankOf('제2편 등대')).toBeLessThan(rankOf('제1장 켜는 때'));
    expect(rankOf('Booking a boat')).toBe(-1);
    const heads: Line[] = ['Book I', 'Chapter I', 'Chapter II', 'Book II', 'Chapter I', 'Chapter II'].map((text) => ({
      text,
      heading: 2,
    }));
    expect(byRank(heads).map((l) => l.heading)).toEqual([2, 3, 3, 2, 3, 3]);
  });

  it('go by their number and their name where those are two headings', () => {
    const { segments } = file([
      { text: 'CHAPTER I', heading: 2 },
      { text: 'THE LAMPS', heading: 2 },
      { text: SAYS },
      { text: 'CHAPTER II', heading: 2 },
      { text: 'THE BOATS', heading: 2 },
      { text: `${SAYS} So it is for boats.` },
    ]);
    expect(segments.map((s) => s.label)).toEqual(['CHAPTER I THE LAMPS', 'CHAPTER II THE BOATS']);
  });
});

describe("a rule's appendix in a file of its own", () => {
  it('goes by its number, and the file by the rule it is of', () => {
    const { header, segments } = file(
      rowLines([
        '| ■ 도서관법 시행규칙 [별표 2] <개정 2023. 1. 2.> | 〃 | (2쪽 중 1쪽) |',
        '| 열람실의 시설 기준(제3조제1항 관련) | 〃 | 〃 |',
        '| 구분 | 넓이 | 좌석 |',
        '| 큰 열람실 | 200㎡ | 80석 |',
      ]),
      'hwp',
    );
    expect(header.title).toBe('도서관법 시행규칙 [별표 2] 열람실의 시설 기준');
    expect(segments.map((s) => [s.kind, s.key, s.label])).toEqual([
      ['appendix', '별표 2', '[별표 2] 열람실의 시설 기준'],
    ]);
  });
  it('is no rule where the file is a plan that something is attached to', () => {
    const { segments } = file(
      [
        { text: '붙임 1 등대 점검 계획' },
        { text: '점검 대상', heading: 1 },
        { text: SAYS },
        { text: '점검 방법', heading: 1 },
        { text: SAYS },
        { text: '점검 일정', heading: 1 },
        { text: SAYS },
      ] as Line[],
      'hwp',
    );
    expect(segments.map((s) => s.kind)).not.toContain('appendix');
    expect(segments.map((s) => s.label)).toContain('점검 방법');
  });
});
