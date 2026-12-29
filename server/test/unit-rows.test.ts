/**
 * A row that tells how many people a unit has, against the list it is told from (compile/write/unit-rows.ts): code
 * counted them, so code says whether the row is right. The company is made up.
 */
import { describe, expect, it } from 'vitest';
import { inheritCites } from '../src/compile/write/lines.ts';
import { settleCounts, unitRow } from '../src/compile/write/unit-rows.ts';

const LIST = {
  id: 'seg_l',
  text: [
    '| Division | Team | Surname | First name | Post |',
    '| Finance |  | Walsh | Vera | Finance Director |',
    '| Finance | Payroll | Bell | Chris | Payroll Manager |',
    '| Sales | Payroll | Novak | Susan | Clerk |',
  ].join('\n'),
  units: [
    { name: 'Finance', depth: 0, people: 15 },
    { name: 'Payroll', depth: 1, people: 4 },
    { name: 'Sales', depth: 0, people: 9 },
    { name: 'Payroll', depth: 1, people: 3 },
  ],
};
const of = (row: string) => unitRow(row, [LIST]);

describe('a row of a unit and its people', () => {
  it('stands on the count where the two agree, whoever names the unit it lies in', () => {
    expect(of('| Finance | 15 |')).toEqual({ id: 'seg_l', lines: [], somebody: false });
    expect(of('| Finance | Payroll | 4 people |')).toMatchObject({ id: 'seg_l' });
    expect(of('| Sales | **Payroll** | 3 [@seg_l] |')).toMatchObject({ id: 'seg_l' });
    expect(of('| 〃 | Payroll | 3 |')).toMatchObject({ id: 'seg_l' });
  });

  it('stands on the line of whoever it names as well', () => {
    expect(of('| Finance | Vera Walsh (Finance Director) | 15 |')).toEqual({
      id: 'seg_l',
      lines: ['| Finance |  | Walsh | Vera | Finance Director |'],
      somebody: true,
    });
    expect(of('| Finance | Vera Novak (Finance Director) | 15 |')).toBeUndefined();
  });

  it('does not where the number is another, or is of another unit, or there are two', () => {
    expect(of('| Finance | 14 |')).toBeUndefined();
    expect(of('| Finance | Payroll | 3 |')).toBeUndefined();
    expect(of('| Finance | 15 | 4 |')).toBeUndefined();
    expect(of('| Purchasing | 15 |')).toBeUndefined();
    expect(unitRow('| Finance | 15 |', [{ id: 'seg_x', text: '| Finance | 15 |' }])).toBeUndefined();
  });

  it('is cited to the list where its writer cited none', () => {
    const table = ['## Units', '', '| Unit | People |', '|---|---|', '| Finance | 15 |', '| Purchasing | 7 |'];
    const cited = inheritCites(table, [LIST]);
    expect(cited[4]).toBe('| Finance | 15 [@seg_l] |');
    expect(cited[5]).toBe('| Purchasing | 7 |');
  });
});

describe('the numbers of people in a table of units', () => {
  const OFFICE = {
    id: 'seg_o',
    text: '| 본부 | 부서 | 성명 |\n| 경영본부 | 인사팀 | 강나연 |\n| 영업본부 | 영업팀 (정원 9명) | 한도영 |',
    units: [
      { name: '감사실', depth: 0, people: 4 },
      { name: '경영본부', depth: 0, people: 26 },
      { name: '기획팀', depth: 1, people: 5 },
      { name: '인사팀', depth: 1, people: 7 },
      { name: '영업본부', depth: 0, people: 14 },
      { name: '영업팀', depth: 1, people: 7 },
      { name: '해외팀', depth: 1, people: 6 },
    ],
  };
  const table = (...rows: string[]) => ['| 본부 | 팀 | 인원 |', '|---|---|---|', ...rows];
  const settled = (...rows: string[]) => settleCounts(table(...rows), [OFFICE]).slice(2);

  it('gives a team its own number where the row has that of its division, and writes ditto marks out', () => {
    expect(
      settled(
        '| 감사실 | (없음) | 4명[@seg_o] |',
        '| 경영본부 | 기획팀 | 26명[@seg_o] |',
        '| 〃 | 인사팀 | 〃 [@seg_o] |',
        '| 영업본부 | 영업팀 | 7명[@seg_o] |',
        '| 〃 | 해외팀 | 6명[@seg_o] |',
      ),
    ).toEqual([
      '| 감사실 | (없음) | 4명[@seg_o] |',
      '| 경영본부 | 기획팀 | 5명[@seg_o] |',
      '| 경영본부 | 인사팀 | 7명[@seg_o] |',
      '| 영업본부 | 영업팀 | 7명[@seg_o] |',
      '| 영업본부 | 해외팀 | 6명[@seg_o] |',
    ]);
  });

  it('cites the number to the list it was counted in, beside whatever else the row cites', () => {
    const rows = settled(
      '| 경영본부 | 인사팀 | 강나연 팀장 | 7명[@seg_chart] |',
      '| 영업본부 | 영업팀 | 최태윤 팀장[@seg_chart] | 7명 |',
      '| 영업본부 | 해외팀 | 홍지호 팀장 | 6명[@seg_o] |',
    );
    expect(rows).toEqual([
      '| 경영본부 | 인사팀 | 강나연 팀장 | 7명[@seg_chart][@seg_o] |',
      '| 영업본부 | 영업팀 | 최태윤 팀장[@seg_chart] | 7명[@seg_o] |',
      '| 영업본부 | 해외팀 | 홍지호 팀장 | 6명[@seg_o] |',
    ]);
  });

  it('leaves a number the source itself says of the unit, and a column of something else', () => {
    const stated = ['| 감사실 | | 4 |', '| 영업본부 | 해외팀 | 6 |', '| 영업본부 | 영업팀 | 9 |'];
    expect(settled(...stated)).toEqual(stated);
    const rooms = ['| 감사실 | | 301 |', '| 경영본부 | 인사팀 | 302 |', '| 영업본부 | 영업팀 | 7 |'];
    expect(settled(...rooms)).toEqual(rooms);
  });

  it('does not choose between units of one name', () => {
    const two = {
      id: 'seg_t',
      text: '',
      units: [
        { name: 'Finance', depth: 0, people: 15 },
        { name: 'Payroll', depth: 1, people: 4 },
        { name: 'Sales', depth: 0, people: 9 },
        { name: 'Payroll', depth: 1, people: 3 },
      ],
    };
    const rows = ['| Finance | 15 |', '| Sales | 9 |', '| Payroll | 12 |'];
    expect(settleCounts(['| Team | People |', '|---|---|', ...rows], [two]).slice(2)).toEqual(rows);
  });
});
