/**
 * Tables ruled only round their blocks (parse/pdf-crowded.ts): one ruled cell holds many rows, or the figures of many
 * columns, and each figure must be read in the row and the column it stands in. Drawn here by hand in page units; every
 * name in them is made up.
 */
import { describe, expect, it } from 'vitest';
import { withoutCrowding } from '../src/parse/pdf-crowded.ts';
import { isPlotted, linesOf, textOf } from '../src/parse/pdf-runs.ts';
import type { PdfCell, PdfTable, TextRun } from '../src/parse/pdf-table.ts';

const H = 10;
const widthOf = (str: string) => [...str].reduce((w, ch) => w + (/[가-힣]/.test(ch) ? H : H * 0.55), 0);
const run = (str: string, x: number, y: number): TextRun => ({ str, x, y, w: widthOf(str), h: H });

/** One line of a cell: where it stands, and its words: centred, or each at its own place across. */
type Row = [number, string | Array<[number, string]>];
function cell(left: number, right: number, lines: Row[], more: Partial<PdfCell> = {}): PdfCell {
  const runs = lines.flatMap(([y, words]) =>
    typeof words === 'string'
      ? [run(words, (left + right - widthOf(words)) / 2, y)]
      : words.map(([x, str]) => run(str, x, y)),
  );
  return { rowSpan: 1, colSpan: 1, left, right, top: 720, bottom: 100, runs, ...more };
}
/** Lines from the left edge of their cell, one under the other. */
const text = (left: number, top: number, pitch: number, lines: string[]): Row[] =>
  lines.map((l, i) => [top - i * pitch, [[left + 5, l]]]);
const table = (rows: PdfCell[][]): PdfTable => ({ left: 0, right: 600, top: 720, bottom: 100, rows });
const read = (rows: PdfCell[][]) =>
  withoutCrowding(table(rows)).rows.map((row) =>
    row.map(
      (c) =>
        `${c.rowSpan > 1 ? `${c.rowSpan}× ` : ''}${linesOf(c.runs)
          .map((l) => textOf(l.runs))
          .join(' / ')}`,
    ),
  );

describe('figures of many columns in one ruled cell', () => {
  it('each goes to its quarter and its row, the name beside it', () => {
    const quarters: Array<[number, string]> = [
      [110, '1Q26'],
      [160, '2Q26'],
      [210, '3Q26'],
    ];
    const line = (a: string, b: string, c: string): Array<[number, string]> => [
      [113, a],
      [163, b],
      [213, c],
    ];
    const rows = read([
      [cell(0, 100, [[700, '(억원)']]), cell(100, 260, [[700, quarters]])],
      [
        cell(0, 100, text(0, 680, 15, ['매출액', '영업이익', '순이익'])),
        cell(100, 260, [
          [680, line('410', '432', '455')],
          [665, line('41', '39', '52')],
          [650, line('30', '28', '40')],
        ]),
      ],
    ]);
    expect(rows).toEqual([
      ['(억원)', '1Q26', '2Q26', '3Q26'],
      ['매출액', '410', '432', '455'],
      ['영업이익', '41', '39', '52'],
      ['순이익', '30', '28', '40'],
    ]);
  });

  it('a heading over two columns heads both, and the one beside it keeps its own', () => {
    const rows = read([
      [
        cell(0, 100, [[690, '구분']]),
        cell(100, 320, [
          [
            700,
            [
              [128, '수정 전'],
              [238, '수정 후'],
            ],
          ],
          [
            685,
            [
              [110, '2025'],
              [165, '2026'],
              [220, '2025'],
              [275, '2026'],
            ],
          ],
        ]),
      ],
      [
        cell(0, 100, text(0, 660, 15, ['매출액', '순이익', '배당금'])),
        cell(
          100,
          320,
          [660, 645, 630].map((y, i) => [
            y,
            [
              [110, `${31 + i}0`],
              [165, `${41 + i}0`],
              [220, `${51 + i}0`],
              [275, `${61 + i}0`],
            ],
          ]),
        ),
      ],
    ]);
    expect(rows[0]).toEqual(['구분', '수정 전 / 2025', '수정 전 / 2026', '수정 후 / 2025', '수정 후 / 2026']);
    expect(rows.slice(1)).toEqual([
      ['매출액', '310', '410', '510', '610'],
      ['순이익', '320', '420', '520', '620'],
      ['배당금', '330', '430', '530', '630'],
    ]);
  });

  it('ticks under their heads stand under the one that was ticked', () => {
    const heads: Array<[number, string]> = [
      [110, '징계'],
      [150, '경고'],
      [190, '주의'],
    ];
    const rows = read([
      [cell(0, 100, [[700, '위반 행위']]), cell(100, 220, [[700, heads]])],
      ...(
        [
          ['무단 반출', 115],
          ['점검 누락', 155],
          ['기록 지연', 195],
        ] as const
      ).map(([name, x], i) => [
        cell(0, 100, [[680 - i * 20, name]]),
        cell(100, 220, [[680 - i * 20, [[x, '◉']] as Array<[number, string]>]]),
      ]),
    ]);
    expect(rows).toEqual([
      ['위반 행위', '징계', '경고', '주의'],
      ['무단 반출', '◉', '', ''],
      ['점검 누락', '', '◉', ''],
      ['기록 지연', '', '', '◉'],
    ]);
  });
});

describe('many rows in one row of the rulings', () => {
  it('a heading of several rows, with no figure beside it, is a row of its own', () => {
    const rows = read([
      [
        cell(0, 100, text(0, 700, 15, ['저장장치', '가형', '나형'])),
        cell(100, 160, [
          [685, '12.5'],
          [670, '14.0'],
        ]),
        cell(160, 220, [
          [685, '20.1'],
          [670, '18.3'],
        ]),
      ],
    ]);
    expect(rows).toEqual([
      ['저장장치', '', ''],
      ['가형', '12.5', '20.1'],
      ['나형', '14.0', '18.3'],
    ]);
  });

  it('a name in the middle of the rows is the name of them all', () => {
    const rows = read([
      [
        cell(0, 80, [
          [692, '가람정밀'],
          [679, '(009900)'],
        ]),
        cell(80, 140, [
          [700, '2026'],
          [685, '2027'],
          [670, '2028'],
        ]),
        cell(140, 200, [
          [700, '11.8'],
          [685, '20.5'],
          [670, '29.0'],
        ]),
      ],
    ]);
    expect(rows).toEqual([
      ['3× 가람정밀 / (009900)', '2026', '11.8'],
      ['2027', '20.5'],
      ['2028', '29.0'],
    ]);
  });

  it('codes beside what they mean, a meaning of two lines level with its code', () => {
    const rows = read([
      [
        cell(0, 40, [
          [700, '코드'],
          [675, 'GA'],
          [640, 'GB'],
          [605, 'GC'],
        ]),
        cell(40, 240, [
          [700, '의미'],
          [681, [[45, 'Field operations (specify which)']]],
          [669, [[45, '비행장 특정 운항']]],
          [646, [[45, 'Wide area operations (specify)']]],
          [634, [[45, '광역 운항']]],
          [611, [[45, 'All radio aids except those named']]],
          [599, [[45, '모든 무선 시설']]],
        ]),
      ],
    ]);
    expect(rows).toEqual([
      ['코드', '의미'],
      ['GA', 'Field operations (specify which) / 비행장 특정 운항'],
      ['GB', 'Wide area operations (specify) / 광역 운항'],
      ['GC', 'All radio aids except those named / 모든 무선 시설'],
    ]);
  });

  it('names that wrapped in a narrow column are one row each, by the space between them', () => {
    const rows = read([
      [
        cell(0, 50, [
          [700, '구분'],
          [660, '높은'],
          [646, '권력거리'],
          [580, '낮은'],
          [566, '권력거리'],
        ]),
        cell(50, 200, [
          [700, '특성'],
          ...text(50, 667, 14, ['- 중앙에서 정하는 구조', '- 보상과 권위에서 큰', '격차']),
          ...text(50, 580, 14, ['- 수평으로 짜인 조직', '- 대등한 권한']),
        ]),
      ],
    ]);
    expect(rows).toEqual([
      ['구분', '특성'],
      ['높은 / 권력거리', '- 중앙에서 정하는 구조 / - 보상과 권위에서 큰 / 격차'],
      ['낮은 / 권력거리', '- 수평으로 짜인 조직 / - 대등한 권한'],
    ]);
  });

  it('a heading run together with the first row under it is parted from it across the table', () => {
    const rows = read([
      [
        cell(0, 60, [
          [700, '고도'],
          [668, '상층'],
        ]),
        cell(60, 160, [
          [700, '한대'],
          [674, '3,000-8,000m'],
          [661, '(9-26kft)'],
        ]),
        cell(160, 260, [
          [700, '온대'],
          [674, '5,000-13,000m'],
          [661, '(16-42kft)'],
        ]),
      ],
      [cell(0, 60, [[630, '중층']]), cell(60, 160, [[630, '2,000m']]), cell(160, 260, [[630, '2,500m']])],
    ]);
    expect(rows).toEqual([
      ['고도', '한대', '온대'],
      ['상층', '3,000-8,000m / (9-26kft)', '5,000-13,000m / (16-42kft)'],
      ['중층', '2,000m', '2,500m'],
    ]);
  });

  it('marks here and there: no column fills the rows, all of them together do', () => {
    const marks = (ys: number[]): Row[] => ys.map((y) => [y, 'O']);
    const names = ['구분', '항로', '접근', '감시', '정밀', '지상'];
    const y = (k: number) => 700 - k * 19;
    const rows = read([
      [
        cell(
          0,
          40,
          names.map((n, k) => [y(k), n]),
        ),
        cell(40, 90, [[y(0), '항로관제'], ...marks([y(1), y(3)])]),
        cell(90, 140, [[y(0), '접근관제'], ...marks([y(1), y(2), y(3)])]),
        cell(140, 190, [[y(0), '유도관제'], ...marks([y(2), y(3), y(4)])]),
        cell(190, 240, [[y(0), '지상관제'], ...marks([y(5)])]),
      ],
    ]);
    expect(rows).toEqual([
      ['구분', '항로관제', '접근관제', '유도관제', '지상관제'],
      ['항로', 'O', 'O', '', ''],
      ['접근', '', 'O', 'O', ''],
      ['감시', 'O', 'O', 'O', ''],
      ['정밀', '', '', 'O', ''],
      ['지상', '', '', '', 'O'],
    ]);
  });
});

describe('what is one text stays one', () => {
  const same = (row: PdfCell[]) => {
    const given = table([row]);
    expect(withoutCrowding(given)).toBe(given);
  };

  it('two paragraphs of as many lines side by side', () => {
    same([
      cell(0, 134, text(0, 700, 16, ['바깥 기관과 맺은 협력 및', '기술협력 관련 양해각서,', '약정사항 등'])),
      cell(
        134,
        420,
        text(134, 700, 16, [
          '양해각서 체결을 추진하는 과정에서 안쪽의 결',
          '정이나 전략이 상대에게 먼저 알려지면 그 뒤',
          '협상이 제한될 수 있음',
        ]),
      ),
    ]);
  });

  it('a name cut over as many lines as there are items beside it', () => {
    same([
      cell(0, 36, [
        [700, '개량'],
        [688, '레이드'],
        [676, '사항'],
      ]),
      cell(36, 150, text(36, 700, 12, ['- 기본 성능', '- 탐지 능력', '- 통신 기능'])),
    ]);
  });

  it('dates written with spaces, over a note of their own', () => {
    same([
      cell(0, 60, [
        [700, [[8, '’20. 10. 5.']]],
        [686, [[8, '’21. 3. 12.']]],
      ]),
      cell(60, 300, text(60, 700, 14, ['처음 정하고 이듬해 봄에 한 번 고쳐 지금의 글', '이 되었다']).slice(0, 2)),
    ]);
  });
});

describe('a chart drawn in a cell of a table', () => {
  const ticks = (values: string[], step = 18) => values.map((v, i) => run(v, 20, 700 - i * step));

  it('is told by its scale: figures one under the other, falling by one step', () => {
    expect(
      isPlotted([...ticks(['120', '100', '80', '60', '40', '20', '0']), run('25.1', 40, 580), run('25.7', 90, 580)]),
    ).toBe(true);
  });

  it('is no column of figures that happen to fall, nor of years', () => {
    expect(isPlotted(ticks(['120', '97', '88', '61', '40', '12']))).toBe(false);
    expect(isPlotted(ticks(['매출액', '영업이익', '순이익', '배당금']))).toBe(false);
  });
});
