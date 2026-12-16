/**
 * Tables a layout model found, filled with the page's own text (parse/pdf-layout.ts), and a Docling document read for
 * them (parse/layout.ts). No model and no service: the layouts are written out here.
 */
import { describe, expect, it } from 'vitest';
import { fromDocling, type LayoutCell, type PageLayout } from '../src/parse/layout.ts';
import { layoutDrawings, layoutTables, onPage, PICTURE_WORDS } from '../src/parse/pdf-layout.ts';
import type { TextRun } from '../src/parse/pdf-table.ts';

/** A run of text with its baseline at y, 8 points high, 5 points to a character. */
const run = (str: string, x: number, y: number): TextRun => ({ str, x, y, w: str.length * 5, h: 8 });
/** A cell over a row band [y1, y2] and a column band [x1, x2]. */
const cell = (
  row: number,
  col: number,
  x1: number,
  x2: number,
  y1: number,
  y2: number,
  span: Partial<Pick<LayoutCell, 'rowSpan' | 'colSpan'>> = {},
): LayoutCell => ({
  row,
  col,
  rowSpan: span.rowSpan ?? 1,
  colSpan: span.colSpan ?? 1,
  box: { x1, x2, y1, y2 },
  header: row === 0,
});
/** The text of each cell of a table, row by row. */
const texts = (t: ReturnType<typeof layoutTables>[number]) =>
  t.rows.map((r) => r.map((c) => c.runs.map((x) => x.str).join(' ')));

// A table of returns as a broker's report prints one, without rulings: an empty corner, three periods, two rows; and
// under it, inside the box the model drew round the table, a note.
const returns: PageLayout = {
  width: 600,
  height: 800,
  pictures: [],
  tables: [
    {
      box: { x1: 20, x2: 200, y1: 590, y2: 660 },
      rows: 3,
      cols: 4,
      cells: [
        cell(0, 1, 90, 120, 648, 658),
        cell(0, 2, 125, 155, 648, 658),
        cell(0, 3, 160, 195, 648, 658),
        cell(1, 0, 20, 85, 632, 642),
        cell(1, 1, 90, 120, 632, 642),
        cell(1, 2, 125, 155, 632, 642),
        cell(1, 3, 160, 195, 632, 642),
        cell(2, 0, 20, 85, 616, 626),
        cell(2, 1, 90, 120, 616, 626),
        cell(2, 2, 125, 155, 616, 626),
        cell(2, 3, 160, 195, 616, 626),
      ],
    },
  ],
};
const returnRuns = () => [
  run('1개월', 92, 650),
  run('6개월', 127, 650),
  run('12개월', 162, 650),
  run('가나전자', 22, 634),
  run('(%)', 52, 634),
  run('-3.1', 95, 634),
  run('-12.0', 128, 634),
  run('4.4', 170, 634),
  run('지수대비', 22, 618),
  run('-2.0', 95, 618),
  run('-20.5', 128, 618),
  run('-7.7', 165, 618),
  // A note under the table, within the box drawn round it, across its columns.
  run('※ 투자의견 기준: 4 이상 매수, 3 중립', 22, 595),
];

describe('a table a layout model found', () => {
  it('is filled with the page’s own text, an empty corner kept empty and every cell in its column', () => {
    const runs = returnRuns();
    const taken = new Set<TextRun>();
    const [table] = layoutTables(returns, runs, taken, []);
    expect(texts(table!)).toEqual([
      ['', '1개월', '6개월', '12개월'],
      ['가나전자 (%)', '-3.1', '-12.0', '4.4'],
      ['지수대비', '-2.0', '-20.5', '-7.7'],
    ]);
    // It stands from its first row's top to its last row's bottom, not over the note its box took in.
    expect(table).toMatchObject({ left: 20, right: 200, top: 658, bottom: 616 });
  });

  it('leaves a note in its box but in no row of it to the text, and takes every other run once', () => {
    const runs = returnRuns();
    const taken = new Set<TextRun>();
    layoutTables(returns, runs, taken, []);
    const note = runs.find((r) => r.str.startsWith('※'))!;
    expect(taken.has(note)).toBe(false);
    expect([...taken].length).toBe(runs.length - 1);
  });

  it('is not used where the rulings found a table or a chart’s lines a drawing', () => {
    const taken = new Set<TextRun>();
    expect(layoutTables(returns, returnRuns(), taken, [{ x1: 18, x2: 205, y1: 588, y2: 662 }])).toEqual([]);
    expect(taken.size).toBe(0);
  });

  it('places a run no drawn cell holds by the row and the column it stands in', () => {
    // The model drew no cell for the last row's last figure.
    const layout: PageLayout = {
      ...returns,
      tables: [{ ...returns.tables[0]!, cells: returns.tables[0]!.cells.filter((c) => !(c.row === 2 && c.col === 3)) }],
    };
    const [table] = layoutTables(layout, returnRuns(), new Set(), []);
    expect(texts(table!)[2]).toEqual(['지수대비', '-2.0', '-20.5', '-7.7']);
  });

  it('gives the text of a cell drawn over another’s place to the cell drawn there first', () => {
    // Two cells over the place of row 1, column 1: the second's text is not lost.
    const layout: PageLayout = {
      ...returns,
      tables: [{ ...returns.tables[0]!, cells: [...returns.tables[0]!.cells, cell(1, 1, 93, 118, 633, 641)] }],
    };
    const taken = new Set<TextRun>();
    const [table] = layoutTables(layout, returnRuns(), taken, []);
    expect(texts(table!)[1]).toEqual(['가나전자 (%)', '-3.1', '-12.0', '4.4']);
    expect(taken.size).toBe(12);
  });

  it('keeps a cell that spans columns once, where it starts', () => {
    const layout: PageLayout = {
      width: 600,
      height: 800,
      pictures: [],
      tables: [
        {
          box: { x1: 0, x2: 100, y1: 0, y2: 40 },
          rows: 2,
          cols: 2,
          cells: [cell(0, 0, 0, 100, 22, 38, { colSpan: 2 }), cell(1, 0, 0, 48, 2, 18), cell(1, 1, 52, 100, 2, 18)],
        },
      ],
    };
    const [table] = layoutTables(layout, [run('Heading', 10, 26), run('a', 10, 6), run('b', 60, 6)], new Set(), []);
    expect(table!.rows.map((r) => r.map((c) => [c.colSpan, c.runs.map((x) => x.str).join(' ')]))).toEqual([
      [[2, 'Heading']],
      [
        [1, 'a'],
        [1, 'b'],
      ],
    ]);
  });

  it('is no table with fewer than two cells that hold text', () => {
    const taken = new Set<TextRun>();
    expect(layoutTables(returns, [run('1개월', 92, 650)], taken, [])).toEqual([]);
    expect(taken.size).toBe(0);
  });
});

describe('a picture a layout model found', () => {
  const chart = { x1: 300, x2: 560, y1: 100, y2: 300 };
  // A chart's axis: years under it and ticks beside it, numbers in rows that no table holds.
  const axis = () => [
    run('1992 1995 1998 2001 2004', 310, 105),
    run('800', 302, 290),
    run('400', 302, 200),
    run('0', 302, 110),
  ];

  it('is a drawing, its words its own, where nothing else on the page found it', () => {
    const page: PageLayout = { width: 600, height: 800, tables: [], pictures: [chart] };
    expect(layoutDrawings(page, axis(), new Set(), [])).toEqual([chart]);
  });

  it('is left alone where a table or a drawing already stands, and where its words are more than a caption holds', () => {
    const page: PageLayout = { width: 600, height: 800, tables: [], pictures: [chart] };
    expect(layoutDrawings(page, axis(), new Set(), [{ x1: 298, x2: 562, y1: 98, y2: 302 }])).toEqual([]);
    // A box of prose the model took for a picture keeps its text.
    const prose = Array.from({ length: 12 }, (_, k) => run('A line of a paragraph that runs on', 305, 290 - k * 15));
    expect(prose.map((r) => r.str).join(' ').length).toBeGreaterThan(PICTURE_WORDS);
    expect(layoutDrawings(page, prose, new Set(), [])).toEqual([]);
  });

  it('takes a label astride its edge, the box grown to hold it, and leaves the caption under it', () => {
    const page: PageLayout = { width: 600, height: 800, tables: [], pictures: [chart] };
    // The axis's last year runs past the box's right edge; the caption stands below the box.
    const [drawing] = layoutDrawings(
      page,
      [...axis(), run('2025', 552, 105), run('그림 14. 생산량 추이', 310, 88)],
      new Set(),
      [],
    );
    expect(drawing).toEqual({ x1: 300, x2: 572, y1: 100, y2: 300 });
  });

  it('is left alone in the band of the running header or footer: a logo by the page number', () => {
    const logo = { x1: 480, x2: 560, y1: 20, y2: 50 };
    const page: PageLayout = { width: 600, height: 800, tables: [], pictures: [logo, chart] };
    expect(layoutDrawings(page, [run('6', 500, 30)], new Set(), [], { below: 64, above: 736 })).toEqual([chart]);
  });
});

describe('a page’s layout on the page as read', () => {
  it('moves to the page’s own origin, and is not used on a page of another size', () => {
    const moved = onPage(returns, [10, 20, 610, 820])!;
    expect(moved.tables[0]!.box).toEqual({ x1: 30, x2: 210, y1: 610, y2: 680 });
    expect(moved.tables[0]!.cells[0]!.box).toEqual({ x1: 100, x2: 130, y1: 668, y2: 678 });
    expect(onPage(returns, [0, 0, 600, 800])).toBe(returns);
    expect(onPage(returns, [0, 0, 612, 792])).toBeUndefined();
    expect(onPage({ ...returns, pictures: [{ x1: 1, x2: 2, y1: 3, y2: 4 }] }, [10, 20, 610, 820])!.pictures).toEqual([
      { x1: 11, x2: 12, y1: 23, y2: 24 },
    ]);
  });
});

describe('a Docling document read for its tables', () => {
  it('gives each page its tables and their cells in PDF space, boxes measured from the top or the bottom alike', () => {
    const pages = fromDocling({
      pages: { '3': { size: { width: 600, height: 800 } } },
      tables: [
        {
          prov: [{ page_no: 3, bbox: { l: 20, t: 660, r: 200, b: 590, coord_origin: 'BOTTOMLEFT' } }],
          data: {
            num_rows: 2,
            num_cols: 2,
            table_cells: [
              {
                bbox: { l: 20, t: 140, r: 85, b: 150, coord_origin: 'TOPLEFT' },
                start_row_offset_idx: 0,
                end_row_offset_idx: 1,
                start_col_offset_idx: 0,
                end_col_offset_idx: 2,
                column_header: true,
              },
              {
                bbox: { l: 20, t: 160, r: 85, b: 168, coord_origin: 'TOPLEFT' },
                start_row_offset_idx: 1,
                end_row_offset_idx: 2,
                start_col_offset_idx: 0,
                end_col_offset_idx: 1,
              },
              // A cell the model placed nowhere is no cell.
              { start_row_offset_idx: 1, end_row_offset_idx: 2, start_col_offset_idx: 1, end_col_offset_idx: 2 },
            ],
          },
        },
        // A table on a page the document does not have is left out.
        {
          prov: [{ page_no: 9, bbox: { l: 0, t: 10, r: 10, b: 0, coord_origin: 'BOTTOMLEFT' } }],
          data: { num_rows: 1, num_cols: 1, table_cells: [] },
        },
      ],
      pictures: [{ prov: [{ page_no: 3, bbox: { l: 300, t: 500, r: 560, b: 700, coord_origin: 'TOPLEFT' } }] }],
    });
    expect(pages[3]!.pictures).toEqual([{ x1: 300, x2: 560, y1: 100, y2: 300 }]);
    expect(Object.keys(pages)).toEqual(['3']);
    expect(pages[3]!.tables).toEqual([
      {
        box: { x1: 20, x2: 200, y1: 590, y2: 660 },
        rows: 2,
        cols: 2,
        cells: [
          { row: 0, col: 0, rowSpan: 1, colSpan: 2, box: { x1: 20, x2: 85, y1: 650, y2: 660 }, header: true },
          { row: 1, col: 0, rowSpan: 1, colSpan: 1, box: { x1: 20, x2: 85, y1: 632, y2: 640 }, header: false },
        ],
      },
    ]);
  });
});
