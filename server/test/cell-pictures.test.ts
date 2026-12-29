/**
 * Pictures standing in table cells (parse/cell-pictures.ts, pdf-figures.ts picturesInCells): a column
 * of portraits beside names stays in its rows as tokens, instead of turning into one strip of faces
 * set apart from the table; and a page that copies the table shows them where they stood (api/seo.ts).
 */
import { describe, expect, it } from 'vitest';
import { bodyHtml, collapseTableCitations } from '../src/api/seo.ts';
import { cellPicture, picturesIn, withoutPictures } from '../src/parse/cell-pictures.ts';
import { type Box, picturesInCells } from '../src/parse/pdf-figures.ts';
import { type PdfTable, type TextRun, tableCells } from '../src/parse/pdf-table.ts';
import { expandCells } from '../src/parse/table.ts';

const A = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const B = '0f1e2d3c4b5a69788796a5b4c3d2e1f0';

describe('picture tokens', () => {
  it('names a picture by the first sixteen digits of its hash, however a model spells the word', () => {
    expect(cellPicture(A)).toBe('{{그림:a1b2c3d4e5f60718}}');
    expect(picturesIn(`${cellPicture(A)} 대장 {{사진 : 0F1E2D3C4B5A6978}} {{원문:seg_x}}`)).toEqual([
      'a1b2c3d4e5f60718',
      '0f1e2d3c4b5a6978',
    ]);
    // Other lengths are not pictures.
    expect(picturesIn('{{그림:a1b2c3}}')).toEqual([]);
  });

  it('leaves search the words of a row, spaces closed up', () => {
    expect(withoutPictures(`| 기획조정실장 | ${cellPicture(A)} | 부이사관 |`)).toBe('| 기획조정실장 | | 부이사관 |');
  });

  it('shows a picture once where its cell starts, the rows it spans repeating only its words', () => {
    const cells = [
      [
        { paras: [cellPicture(A), '가람구'], rowSpan: 2, colSpan: 1 },
        { paras: ['구청장'], rowSpan: 1, colSpan: 1 },
      ],
      [{ paras: ['부구청장'], rowSpan: 1, colSpan: 1 }],
    ];
    expect(expandCells(cells)).toEqual([
      [`${cellPicture(A)} 가람구`, '구청장'],
      ['가람구', '부구청장'],
    ]);
  });

  it('puts a cell’s pictures above its words', () => {
    const table: PdfTable = {
      left: 0,
      right: 200,
      top: 100,
      bottom: 0,
      rows: [[{ rowSpan: 1, colSpan: 1, left: 0, right: 200, runs: [], pictures: [A] }]],
    };
    expect(tableCells(table, () => '대장')).toEqual([[{ rowSpan: 1, colSpan: 1, paras: [cellPicture(A), '대장'] }]]);
  });
});

describe('pictures in cells', () => {
  const page = { width: 595, height: 842 };
  const run = (str: string): TextRun => ({ str, x: 0, y: 0, w: 10, h: 10 });
  /** Rows 60pt high from y=700 down, columns at 50 | 200 | 300 | 500: position, photograph, name. */
  const roster = (rows: number, words = true) => ({
    rows: Array.from({ length: rows }, (_, r) => {
      const top = 700 - r * 60;
      const at = (left: number, right: number, str: string) => ({
        rowSpan: 1,
        left,
        right,
        top,
        bottom: top - 60,
        runs: str ? [run(str)] : [],
      });
      return [at(50, 200, words ? `직책 ${r}` : ''), at(200, 300, ''), at(300, 500, words ? `이름 ${r}` : '')];
    }),
  });
  const portrait = (r: number): Box => ({ x1: 215, x2: 285, y1: 700 - r * 60 - 55, y2: 700 - r * 60 - 5 });

  it('keeps each photograph of a column in its own row, not joined into one strip', () => {
    const { cells, rest } = picturesInCells([portrait(0), portrait(1), portrait(2)], [roster(3)], page);
    expect(rest).toEqual([]);
    expect(cells.map((c) => [c.table, c.row, c.cell])).toEqual([
      [0, 0, 1],
      [0, 1, 1],
      [0, 2, 1],
    ]);
  });

  it('joins the pieces one picture is painted in, and keeps it within its cell', () => {
    const top = { x1: 190, x2: 285, y1: 670, y2: 702 };
    const bottom = { x1: 215, x2: 285, y1: 645, y2: 670 };
    const { cells } = picturesInCells([top, bottom], [roster(2)], page);
    expect(cells).toEqual([{ table: 0, row: 0, cell: 1, x1: 200, x2: 285, y1: 645, y2: 700 }]);
  });

  it('leaves a page’s own figures, specks and pictures beside no words to the figures as before', () => {
    const outside = { x1: 60, x2: 400, y1: 100, y2: 300 };
    const speck = { x1: 240, x2: 246, y1: 670, y2: 676 };
    expect(picturesInCells([outside, speck], [roster(2)], page).rest).toEqual([outside, speck]);
    // A table of pictures alone is a figure laid out in a grid, not rows that name things.
    expect(picturesInCells([portrait(0), portrait(1)], [roster(2, false)], page).cells).toEqual([]);
    // A large picture in a box ruled round it, one cell by itself, stays a figure.
    const boxed = { rows: [[{ rowSpan: 1, left: 50, right: 545, top: 800, bottom: 300, runs: [run('그림 1')] }]] };
    const big = { x1: 60, x2: 535, y1: 320, y2: 780 };
    expect(picturesInCells([big], [boxed], page).rest).toEqual([big]);
  });
});

describe('a page that copies a table of pictures', () => {
  const cites = {
    number: (id: string) => ({ seg_t: 1 })[id],
    href: (id: string) => `/d/doc_1#${id}`,
    label: (n: number) => `출처 ${n}`,
    picture: (digits: string) => (digits === 'a1b2c3d4e5f60718' ? 'seg_t' : undefined),
  };

  it('marks a table whose rows rest on one source once, at the end of its head', () => {
    const body = '| 직책 | 이름 |\n|---|---|\n| 의장 [@seg_t] | 갑 [@seg_t] |\n| 총장 | 을 [@seg_t] |';
    expect(collapseTableCitations(body)).toBe('| 직책 | 이름 [@seg_t] |\n|---|---|\n| 의장 | 갑 |\n| 총장 | 을 |');
    // Rows on different sources keep their own marks.
    const mixed = '| 직책 | 이름 |\n|---|---|\n| 의장 | 갑 [@seg_t] |\n| 총장 | 을 [@seg_u] |';
    expect(collapseTableCitations(mixed)).toBe(mixed);
    // A column of nothing but marks goes with them.
    const column = '| 대상 | 방법 | 근거 |\n|---|---|---|\n| 관장 | 임명 | [@seg_t] |\n| 사서 | 시험 | [@seg_t] |';
    expect(collapseTableCitations(column)).toBe(
      '| 대상 | 방법 [@seg_t] |\n|---|---|\n| 관장 | 임명 |\n| 사서 | 시험 |',
    );
    const apart = column.replace('시험 | [@seg_t]', '시험 | [@seg_u]');
    expect(collapseTableCitations(apart)).toBe(apart);
  });

  it('shows a picture the cited passage holds where it stood, and nothing for one it does not', () => {
    const body = `| 직책 | 사진 | 이름 |\n|---|---|---|\n| 의장 | ${cellPicture(A)} | 갑 [@seg_t] |\n| 총장 | ${cellPicture(B)} | 을 [@seg_t] |`;
    const html = bodyHtml(body, '', cites);
    expect(html).toContain(
      '<td><img class="cell-picture" src="/api/media/seg_t/a1b2c3d4e5f60718" alt="" loading="lazy" decoding="async"></td>',
    );
    expect(html).not.toContain('0f1e2d3c4b5a6978');
    expect(html).not.toContain('{{');
    // One mark for the table, in its head.
    expect(html.match(/class="cite"/g)).toHaveLength(1);
    expect(html).toMatch(/<th>이름⁠<a class="cite"/);
  });
});
