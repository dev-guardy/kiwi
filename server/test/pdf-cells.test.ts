/**
 * The words of a table cell whose lines wrapped (parse/pdf.ts, tableLines): joined without a space where a word was
 * cut, with one where a line ended a word. Tables drawn here by hand, in page units, the way a browser or a word
 * processor prints them: words set in from the rulings, a narrow column centred. Every word here is made up.
 */
import { describe, expect, it } from 'vitest';
import { tableLines } from '../src/parse/pdf.ts';
import type { PdfCell, PdfTable, TextRun } from '../src/parse/pdf-table.ts';

const H = 10;
const PAGE = 800;
/** Lines of a cell as runs: each [text, x where it starts] one line under the other, Hangul a glyph wide. */
function cell(left: number, right: number, lines: Array<[string, number, number?]>, top = 700): PdfCell {
  const runs: TextRun[] = lines.map(([str, x, h = H], i) => ({
    str,
    x,
    y: top - i * (H + 4),
    w: [...str].reduce((w, ch) => w + (/[가-힣]/.test(ch) ? h : h * 0.55), 0),
    h,
  }));
  return { rowSpan: 1, colSpan: 1, left, right, runs };
}
const table = (rows: PdfCell[][]): PdfTable => ({ left: 0, right: 600, top: 720, bottom: 100, rows });
const texts = (t: PdfTable) => tableLines(t, PAGE).map((l) => l.text);

describe('the words of a wrapped table cell', () => {
  it('joins a name cut in a narrow centred column, the column two letters wide', () => {
    // Column 100–130: two letters fit (22 of 30 less the padding); a three-letter name wraps after two.
    const t = table([
      [cell(0, 100, [['기획처', 10]]), cell(100, 130, [['한솔', 105]])],
      [
        cell(0, 100, [['재정처', 10]]),
        cell(
          100,
          130,
          [
            ['서도', 105],
            ['윤', 110],
          ],
          680,
        ),
      ],
    ]);
    expect(texts(t)).toEqual(['| 기획처 | 한솔 |', '| 재정처 | 서도윤 |']);
  });

  it('keeps the space where a line ended a word and left room for more, as a table broken by words does', () => {
    // Column 0–150: room for about fourteen letters; "가람시 기획조정실" (9) wrapped, the next word too long for the rest.
    const t = table([
      [
        cell(0, 150, [
          ['가람시 기획조정실', 5],
          ['정책기획관', 5],
        ]),
        cell(150, 260, [['한솔', 160]]),
      ],
      [cell(0, 150, [['가람시 재정관리국장', 5]], 660), cell(150, 260, [['서도윤', 160]], 660)],
    ]);
    expect(texts(t)[0]).toBe('| 가람시 기획조정실 정책기획관 | 한솔 |');
  });

  it('joins what a table broken by letters cut wherever a word stood, its lines filled to the last letter', () => {
    const t = table([
      [
        cell(0, 60, [['가람시청', 5]]),
        cell(60, 120, [
          ['시민위원', 65],
          ['장', 65],
        ]),
      ],
      [cell(0, 60, [['나래군청', 5]], 660), cell(60, 120, [['정책관', 65]], 660)],
    ]);
    expect(texts(t)[0]).toBe('| 가람시청 | 시민위원장 |');
  });

  it('keeps apart two lines printed at different sizes, a small number over a name', () => {
    const t = table([
      [
        cell(0, 60, [
          ['제7대', 15, 7],
          ['한솔비', 15],
        ]),
        cell(60, 120, [
          ['제8대', 75, 7],
          ['서도윤', 75],
        ]),
      ],
    ]);
    expect(texts(t)[0]).toBe('| 제7대 한솔비 | 제8대 서도윤 |');
  });

  it('reads the lines of a box alone in its column as before: centred lines that never reach the ruling stay apart', () => {
    const box = table([
      [
        cell(0, 300, [
          ['가람시 시민참여', 100],
          ['정책자문회의', 110],
        ]),
      ],
    ]);
    expect(
      tableLines(box, PAGE)
        .map((l) => l.text)
        .join(' '),
    ).toContain('가람시 시민참여 정책자문회의');
  });
});

describe('a page turned on its side', () => {
  it('is read as it is shown, line by line, not word by word', async () => {
    const { makeTextPdf } = await import('./helpers/formats.ts');
    const { parsePdf } = await import('../src/parse/pdf.ts');
    // Shown upright, each line runs left to right; in the page's own space it runs up the page, one run a word.
    const words = (x: number, ws: string[]) => ws.map((text, i) => ({ x, y: 100 + i * 60, text }));
    const pdf = makeTextPdf([[...words(120, ['Harbour', 'rules', 'apply']), ...words(140, ['to', 'every', 'quay'])]], {
      rotate: true,
    });
    const parsed = await parsePdf(pdf);
    expect(parsed.lines.map((l) => l.text).filter((t) => /\w/.test(t))).toEqual([
      'Harbour rules apply',
      'to every quay',
    ]);
  });
});

describe('words drawn twice in the same place', () => {
  it('are read once, not letter by letter in turn', async () => {
    const { makeTextPdf } = await import('./helpers/formats.ts');
    const { parsePdf } = await import('../src/parse/pdf.ts');
    // A heading printed again over itself, as a page drawn over its template is.
    const heading = [
      { x: 80, y: 700, text: 'Contents' },
      { x: 80, y: 700, text: 'Contents' },
    ];
    const pdf = makeTextPdf([[...heading, { x: 80, y: 660, text: 'The harbour rules apply to every quay.' }]]);
    const parsed = await parsePdf(pdf);
    expect(parsed.lines.map((l) => l.text).filter((t) => /\w/.test(t))).toEqual([
      'Contents',
      'The harbour rules apply to every quay.',
    ]);
  });
});
