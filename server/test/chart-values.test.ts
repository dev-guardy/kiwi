import { describe, expect, it } from 'vitest';
import { chartsIn } from '../src/parse/pdf-chart.ts';
import type { TextRun } from '../src/parse/pdf-table.ts';

/** A word whose middle stands at x, as a chart sets its labels. */
const word = (str: string, x: number, y: number): TextRun => ({
  str,
  x: x - str.length * 2,
  y,
  w: str.length * 4,
  h: 8,
});
/** The marks of a scale at one side, evenly up from the line. */
const scale = (marks: Array<string>, x: number, foot = 100, step = 20): TextRun[] =>
  marks.map((m, i) => ({ str: m, x, y: foot + i * step, w: m.length * 4, h: 8 }));
/** Labels under a chart, forty apart. */
const under = (labels: string[], y = 88): TextRun[] => labels.map((l, i) => word(l, 100 + i * 40, y));
/** The height of a value on a scale whose foot is at 100 and whose marks stand twenty apart. */
const on = (v: number, foot: number, step: number) => 100 + ((v - foot) / step) * 20 + 3;

const YEARS = ['2022', '2023', '2024', '2025', '2026'];

describe('the values of a chart, from where its words stand', () => {
  it('gives each year its own value', () => {
    const values = [1.4, 2.7, 13, 29.3, 40.9];
    const { rows, said } = chartsIn([
      ...scale(['0', '10', '20', '30', '40', '50'], 60),
      word('(조원)', 62, 214),
      ...values.map((v, i) => word(v.toFixed(1), 100 + i * 40, on(v, 0, 10))),
      ...under(YEARS),
      word('매출액', 180, 214),
    ]);
    expect(rows).toEqual([
      '|  | 2022 | 2023 | 2024 | 2025 | 2026 |',
      '| 매출액 (조원) | 1.4 | 2.7 | 13.0 | 29.3 | 40.9 |',
    ]);
    // The marks of the scale are said by no one; the name stays with the picture.
    expect([...said].map((r) => r.str)).toContain('50');
    expect([...said].map((r) => r.str)).not.toContain('매출액');
  });

  it('tells bars and a line apart by the sign, and reads labels written in one stretch', () => {
    const { rows } = chartsIn([
      ...scale(['0', '100', '200', '300', '400'], 60),
      ...scale(['0%', '5%', '10%', '15%', '20%'], 290),
      word('매출액', 150, 214),
      word('이익률 (우, %)', 200, 214),
      ...[210, 240, 205, 260, 280].map((v, i) => word(String(v), 100 + i * 40, on(v, 0, 100))),
      ...[15.1, 16.2, 17.5].map((v, i) => word(`${v}%`, 100 + i * 40, on(v, 0, 5))),
      { str: '17.9%18.2%', x: 200, y: on(17.9, 0, 5), w: 80, h: 8 },
      { str: '3Q24 4Q24 1Q25 2Q25 3Q25', x: 92, y: 88, w: 180, h: 8 },
    ]);
    expect(rows).toEqual([
      '|  | 3Q24 | 4Q24 | 1Q25 | 2Q25 | 3Q25 |',
      '| 매출액 | 210 | 240 | 205 | 260 | 280 |',
      '| 이익률 (우, %) | 15.1% | 16.2% | 17.5% | 17.9% | 18.2% |',
    ]);
  });

  it('names a series by the scale it stands on', () => {
    const { rows } = chartsIn([
      ...scale(['0', '10', '20', '30', '40'], 60),
      ...scale(['(20)', '(10)', '0', '10', '20'], 290),
      word('(Wbn)', 62, 196),
      word('(%)', 296, 196),
      word('OP (L)', 140, 206),
      word('OP margin (R)', 210, 206),
      ...[-9.2, -4.2, 8.6, -7.8, 18].map((v, i) => word(v.toFixed(1), 100 + i * 40, on(v, -20, 10))),
      ...under(YEARS),
    ]);
    expect(rows[1]).toBe('| OP margin (R) (%) | -9.2 | -4.2 | 8.6 | -7.8 | 18.0 |');
  });

  it('gives bars side by side a row each, and leaves out the value one of them lacks', () => {
    const [first, second] = [
      [13, 22, 4, 6],
      [84, 59, undefined, 25],
    ];
    const bars = (list: Array<number | undefined>, off: number) =>
      list.flatMap((v, i) => (v === undefined ? [] : [word(String(v), 100 + i * 40 + off, on(v, 0, 20))]));
    const { rows } = chartsIn([
      ...scale(['0', '20', '40', '60', '80', '100'], 60),
      word('상반기', 140, 214),
      word('하반기', 180, 214),
      ...bars(first!, -8),
      ...bars(second!, 8),
      ...under(['헬리오스', '등대', '가온', '한빛']),
    ]);
    expect(rows).toEqual([
      '|  | 헬리오스 | 등대 | 가온 | 한빛 |',
      '| 상반기 | 13 | 22 | 4 | 6 |',
      '| 하반기 | 84 | 59 |  | 25 |',
    ]);
  });

  it('reads the steps from one amount to another', () => {
    const { rows } = chartsIn([
      ...['2,822', '+710', '-420', '-502', '1,695'].map((v, i) => word(v, 100 + i * 40, [210, 220, 205, 190, 150][i]!)),
      ...under(['4Q24', '환율', '물량', '관세', '4Q25']),
    ]);
    expect(rows[1]).toMatch(/\| 2,822 \| \+710 \| -420 \| -502 \| 1,695 \|$/);
  });

  it('reads the shares of a circle only where they make up the whole', () => {
    const circle = (last: string): TextRun[] => [
      word('헬리오스', 200, 200),
      word('45%', 200, 191),
      word('등대', 220, 120),
      word('30%', 220, 111),
      word('Minority', 90, 160),
      word('shareholders', 90, 151),
      word(last, 90, 142),
    ];
    expect(chartsIn(circle('25%')).rows).toEqual([
      '|  | 헬리오스 | 등대 | Minority shareholders |',
      expect.stringMatching(/\| 45% \| 30% \| 25% \|$/),
    ]);
    expect(chartsIn(circle('12%')).rows).toEqual([]);
  });

  it('leaves alone what is no chart: a table, a legend of years, two values that nothing tells apart', () => {
    // A row of figures under a row of years, all at one height.
    expect(
      chartsIn([...under(YEARS), ...['18', '19', '22', '23', '24'].map((v, i) => word(v, 100 + i * 40, 98))]).rows,
    ).toEqual([]);
    // Greater ones no higher than the lesser.
    expect(
      chartsIn([...under(YEARS), ...['90', '10', '80', '20', '70'].map((v, i) => word(v, 100 + i * 40, 120 + i * 10))])
        .rows,
    ).toEqual([]);
    // Two lines over the same labels.
    expect(
      chartsIn([
        ...scale(['0', '100', '200', '300'], 60),
        ...[124, 150, 156, 126, 164].map((v, i) => word(String(v), 100 + i * 40, on(v, 0, 100))),
        ...[44, 46, 26, 32, 46].map((v, i) => word(String(v), 100 + i * 40, on(v, 0, 100))),
        ...under(YEARS),
      ]).rows,
    ).toEqual([]);
  });
});
