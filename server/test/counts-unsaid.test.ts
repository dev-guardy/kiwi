/**
 * How many there are of something, where the page says it and its source does not: a model asked for a summary counts what
 * it read, and miscounts (compile/numbers.ts, countsUnsaid; compile/stated.ts, countsIn).
 */
import { describe, expect, it } from 'vitest';
import { countedIn, countsUnsaid, missingFigures } from '../src/compile/numbers.ts';

const from = (text: string) => [{ id: 'seg_a', document_id: 'doc_a', text }];
const DATES = from(
  [
    '| 일정 | 날짜 | 담당 |',
    '| 시무식 | 2027. 1. 4.(월) 09:00 | 총무팀 |',
    '| 주주총회 | 2027. 3. 26.(금) 10:00 | 회계팀 |',
    '| 소방훈련 | 2027. 9. 9.(목) 15:00 | 총무팀 |',
    '| 사업계획 제출 | 2027. 10. 29.(금)까지 | 각 본부 |',
    '- 경영회의: 매주 월요일 08:30',
    '- 급여 지급일: 매월 25일',
  ].join('\n'),
);

describe('a count the source does not give', () => {
  it('is told where counting comes to another number, though a date or an hour of the source has the figure', () => {
    expect(countsUnsaid('시무식, 주주총회 등 10개의 일정과 2개의 정례 일정이 있다.[@seg_a]', DATES)).toEqual(['10']);
    expect(countsUnsaid('시무식, 주주총회 등 5개의 일정이 있다.[@seg_a]', DATES)).toEqual(['5']);
  });

  it('is none where the rows, the kinds of a column or the items of a list are as many', () => {
    expect(countsUnsaid('시무식, 주주총회 등 4개의 일정과 2개의 정례 일정이 있다.[@seg_a]', DATES)).toEqual([]);
    expect(countsUnsaid('일정을 맡은 곳은 3곳이다.[@seg_a]', DATES)).toEqual([]);
  });

  it('counts the items of one level apart from those under them', () => {
    const chart = from(
      '- 대표이사\n◦ 지원본부\n▪ 기획실\n▪ 총무팀\n▪ 회계팀\n◦ 영업본부\n▪ 국내팀\n▪ 해외팀\n◦ 감사실\n◦ 고객센터\n◦ 품질실',
    );
    expect(countsUnsaid('대표이사 아래 5개 조직이 있고, 지원본부에는 3개 부서가 있다.[@seg_a]', chart)).toEqual([]);
    expect(countsUnsaid('대표이사 아래 6개 조직이 있다.[@seg_a]', chart)).toEqual(['6']);
  });

  it('reads a number the source writes out in words, and leaves days, hours and what the line lists itself', () => {
    const en = from('The dock has six bays and is fixed with eight bolts. It opens on 9 March 2026.');
    expect(countsUnsaid('도크에는 6개의 자리가 있고 8개의 볼트로 고정한다.[@seg_a]', en)).toEqual([]);
    expect(countsUnsaid('The dock has 9 bays.[@seg_a]', en)).toEqual(['9']);
    expect(countsUnsaid('2026년 3월 9일에 연다.[@seg_a]', en)).toEqual([]);
    expect(countsUnsaid('가온점, 누리점, 다온점, 라온점, 마루점 등 5개 매장이 있다.[@seg_a]', en)).toEqual([]);
  });
});

describe('a count that is right, though no figure of the source says it', () => {
  const duties = '| 담당 | 직급 | 업무 |\n| 김하나 | 부장 | 총괄 |\n| 이두리 | 과장 | 급여 |\n| 박세라 | 대리 | 채용 |';
  it('is no invention: the rows are as many, or the words say so', () => {
    const counted = countedIn([duties, 'Two docks were set up at each of eleven stations.']);
    expect(counted('팀원 3명의 업무를 적는다.', '3')).toBe(true);
    expect(counted('Docks stand at 11 stations.', '11')).toBe(true);
    expect(counted('팀원 7명의 업무를 적는다.', '7')).toBe(false);
  });

  it('holds of a count, and of no measure', () => {
    const counted = countedIn([duties]);
    expect(counted('3일 안에 낸다.', '3')).toBe(false);
    expect(counted('within 3 days', '3')).toBe(false);
    const rows = from(
      `| 이름 | 부서 |\n${Array.from({ length: 12 }, (_, i) => `| 사람${'가나다라마바사아자차카타'[i]} | 총무 |`).join('\n')}`,
    );
    expect(missingFigures('명단에는 12명이 있다.', rows)).toEqual([]);
    expect(missingFigures('명단에는 15명이 있다.', rows)).toEqual(['15']);
    expect(missingFigures('12일까지 낸다.', rows)).toEqual(['12']);
  });
});
