import { describe, expect, it } from 'vitest';
import { findTables, type Rulings, type TextRun, tableCells } from '../src/parse/pdf-table.ts';
import { expandCells, rowLine } from '../src/parse/table.ts';

const run = (str: string, x: number, y: number): TextRun => ({ str, x, y, w: str.length * 8, h: 10 });
const text = (runs: TextRun[]) => runs.map((r) => r.str).join(' ');

/**
 *  y=300 ┌────────┬────────┬────────┐
 *        │ 구분   │ 대상   │ 직위   │
 *  y=280 ├────────┼────────┼────────┤
 *        │        │ 상황실 │ 상주   │
 *  y=260 │ 교통국 ├────────┼────────┤     "교통국" spans two rows: no ruling under it.
 *        │        │ 견인반 │ 근무   │
 *  y=240 └────────┴────────┴────────┘
 *       x=100    200      300      400
 */
function grid(): Rulings {
  return {
    h: [
      { y: 300, x1: 100, x2: 400 },
      { y: 280, x1: 100, x2: 400 },
      { y: 260, x1: 200, x2: 400 },
      { y: 240, x1: 100, x2: 400 },
    ],
    v: [100, 200, 300, 400].map((x) => ({ x, y1: 240, y2: 300 })),
  };
}

describe('tables from ruling lines', () => {
  it('rebuilds rows and merged cells', () => {
    const runs = [
      run('구분', 120, 287),
      run('대상', 220, 287),
      run('직위', 320, 287),
      run('교통국', 120, 257),
      run('상황실', 220, 267),
      run('상주', 320, 267),
      run('견인반', 220, 247),
      run('근무', 320, 247),
      run('표 밖의 글', 100, 320),
    ];
    const taken = new Set<TextRun>();
    const tables = findTables(grid(), runs, taken);
    expect(tables).toHaveLength(1);
    expect(taken.size).toBe(8); // the line above the table stays in the text flow
    const rows = expandCells(tableCells(tables[0]!, text)).map(rowLine);
    expect(rows).toEqual(['| 구분 | 대상 | 직위 |', '| 교통국 | 상황실 | 상주 |', '| 교통국 | 견인반 | 근무 |']);
  });

  it('reads a table drawn without its outer left and right borders', () => {
    const r = grid();
    r.v = r.v.filter((l) => l.x !== 100 && l.x !== 400);
    const tables = findTables(
      r,
      [run('구분', 120, 287), run('교통국', 120, 257), run('상황실', 220, 267), run('근무', 320, 247)],
      new Set(),
    );
    expect(tables).toHaveLength(1);
    expect(tables[0]!.rows[0]!.length).toBe(3);
  });

  it('joins a ruling drawn in pieces', () => {
    const r = grid();
    r.v = r.v.flatMap((l) => [
      { x: l.x, y1: 240, y2: 270 },
      { x: l.x + 0.3, y1: 270, y2: 300 },
    ]);
    const tables = findTables(r, [run('구분', 120, 287), run('상황실', 220, 267)], new Set());
    expect(tables).toHaveLength(1);
    expect(tables[0]!.rows).toHaveLength(3);
  });

  it('leaves a frame around text, an underline and an empty box alone', () => {
    const frame: Rulings = {
      h: [
        { y: 300, x1: 100, x2: 400 },
        { y: 240, x1: 100, x2: 400 },
      ],
      v: [
        { x: 100, y1: 240, y2: 300 },
        { x: 400, y1: 240, y2: 300 },
      ],
    };
    expect(findTables(frame, [run('테두리 안의 글', 120, 270)], new Set())).toEqual([]);
    expect(findTables({ h: [{ y: 100, x1: 50, x2: 300 }], v: [] }, [run('밑줄 친 글', 60, 104)], new Set())).toEqual(
      [],
    );
    expect(findTables(grid(), [run('표 밖의 글', 100, 320)], new Set())).toEqual([]);
  });

  it('does not take a diagram for a table', () => {
    // Two boxes joined by connector lines: the region between them is not a rectangle.
    const d: Rulings = {
      h: [
        { y: 300, x1: 100, x2: 200 },
        { y: 270, x1: 100, x2: 200 },
        { y: 285, x1: 200, x2: 300 },
        { y: 240, x1: 300, x2: 400 },
        { y: 200, x1: 300, x2: 400 },
        { y: 200, x1: 100, x2: 150 },
      ],
      v: [
        { x: 100, y1: 270, y2: 300 },
        { x: 200, y1: 270, y2: 300 },
        { x: 300, y1: 200, y2: 285 },
        { x: 400, y1: 200, y2: 240 },
        { x: 150, y1: 200, y2: 270 },
      ],
    };
    expect(findTables(d, [run('시장', 120, 280), run('부시장', 320, 215)], new Set())).toEqual([]);
  });
});

describe('expandCells', () => {
  it('repeats a short label down its span and marks a long text with a ditto', () => {
    const long = '24시간 상시근무체계를 유지하는 교통상황실의 상주근무자로서 상황실장이 지정한 사람';
    const grid = expandCells([
      [
        { paras: ['교통국'], rowSpan: 2, colSpan: 1 },
        { paras: ['상황실'], rowSpan: 1, colSpan: 1 },
        { paras: [long], rowSpan: 2, colSpan: 1 },
      ],
      [{ paras: ['견인1팀'], rowSpan: 1, colSpan: 1 }],
    ]);
    expect(grid).toEqual([
      ['교통국', '상황실', long],
      ['교통국', '견인1팀', '〃'],
    ]);
  });
});
