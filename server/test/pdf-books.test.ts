/** Books as they are typeset: two columns, chapters opened by a drawn title, heads and page numbers over the pages. */
import { describe, expect, it } from 'vitest';
import { parseFile } from '../src/parse/index.ts';
import { marginsOf } from '../src/parse/margins.ts';
import { textSize, titleInBox } from '../src/parse/title-box.ts';
import { partNames, underParts } from '../src/segment/parts.ts';
import { segmentFile } from '../src/segment/segmenter.ts';
import { makeTextPdf } from './helpers/formats.ts';

const LEFT = 60;
const RIGHT = 310;
type Run = { x: number; y: number; text: string; size?: number };
/** A column of text, each line as wide as the column. */
const column = (x: number, name: string, from = 700, lines = 24): Run[] =>
  Array.from({ length: lines }, (_, i) => ({
    x,
    y: from - i * 18,
    text: `${name} line ${i + 1} tells of the harbour${i === lines - 1 ? '.' : ' and its lamps'}`,
  }));
const flat = (lines: Array<{ text: string }>) => lines.map((l) => l.text).join('\n');

describe('a book in two columns', () => {
  const page = (n: number): Run[] => [...column(LEFT, `P${n}L`), ...column(RIGHT, `P${n}R`)];

  it('reads a page of short lines, or of a few under a picture, down the columns of the book', async () => {
    const few: Run[] = [
      ...column(LEFT, 'fewL', 200, 3),
      ...column(RIGHT, 'fewR', 200, 3),
      { x: 200, y: 700, text: 'Figure 1. The harbour', size: 10 },
    ];
    const items: Run[] = Array.from({ length: 14 }, (_, i) => [
      { x: LEFT, y: 700 - i * 18, text: `(${i + 1}) lamp` },
      { x: RIGHT, y: 700 - i * 18, text: `(${i + 15}) buoy` },
    ]).flat();
    const { lines } = await parseFile(makeTextPdf([1, 2, 3, 4, 5, 6].map(page).concat([few, items])), 'pdf');
    const text = flat(lines);
    expect(text).toMatch(/fewL line 3[^\n]*\nfewR line 1/);
    expect(text).toMatch(/\(14\) lamp\n\(15\) buoy/);
    expect(text).not.toMatch(/lamp.*buoy/);
  });

  it('reads the same page across where nothing says the document is set in columns', async () => {
    const row = (i: number): Run[] => [
      { x: LEFT, y: 700 - i * 18, text: `lamp ${i}` },
      { x: RIGHT, y: 700 - i * 18, text: `${i * 7}` },
    ];
    const { lines } = await parseFile(makeTextPdf([Array.from({ length: 14 }, (_, i) => row(i)).flat()]), 'pdf');
    expect(flat(lines)).toMatch(/lamp 3 +21/);
  });

  /** A line of letters all as wide as one another in Helvetica, so that every line of a column ends in one place. */
  const even = (at: string) => `${at} a heap had begun and no one had hung up a hood`;
  const wide = [...even('begun')].reduce((n, c) => n + (c === ' ' ? 2.78 : 5.56), 0);
  /** A number in two of those letters. */
  const word = (n: number) => `${'abdeghnopqu'[n % 11]}${'abdeghnopqu'[Math.floor(n / 11)]}`;
  /** The second column of a page in small print begins no further off than a word of a justified line. */
  const NEAR = LEFT + wide + 11;
  const narrow = (n: number, from = 640, lines = 26): Run[] =>
    [LEFT, NEAR].flatMap((x, k) =>
      Array.from({ length: lines }, (_, i) => ({ x, y: from - i * 12, text: even(`${'ab'[k]}${word(n)}${word(i)}`) })),
    );

  it('reads down two columns with no more room between them than between two words', async () => {
    const { lines } = await parseFile(makeTextPdf([1, 2, 3].map((n) => narrow(n))), 'pdf');
    expect(lines.filter((l) => l.text.includes('hood')).length).toBe(3 * 52);
    expect(flat(lines)).not.toMatch(/hood +b/);
    expect(lines[0]!.text).toMatch(/^abaaa /);
    expect(lines[26]!.text).toMatch(/^bbaaa /);
  });

  it('takes the head off a page smaller than its sheet, printed over both columns', async () => {
    const headed = (n: number): Run[] => [
      { x: LEFT, y: 660, text: 'Harbour Rules' },
      { x: NEAR + 120, y: 660, text: `Rule ${n}.${n * 3}` },
      ...narrow(n),
    ];
    const { lines } = await parseFile(makeTextPdf([1, 2, 3, 4, 5, 6].map(headed)), 'pdf');
    expect(flat(lines)).not.toMatch(/Harbour Rules|Rule \d/);
  });

  it('takes the head of a chapter off its pages, and keeps it as the part they belong to', async () => {
    const chapter = (name: string, from: number): Run[][] =>
      Array.from({ length: 8 }, (_, i) => [
        { x: LEFT, y: 810, text: name },
        ...page(from + i),
        { x: 290, y: 30, text: `${name === 'Tides' ? 1 : 2}-${i + 1}` },
      ]);
    const book = await parseFile(makeTextPdf([...chapter('Tides', 1), ...chapter('Lighthouses', 9)]), 'pdf');
    expect(flat(book.lines)).not.toMatch(/Tides|Lighthouses/);
    expect(book.pageParts?.[0]).toBe('Tides');
    expect(book.pageParts?.[15]).toBe('Lighthouses');
    expect(book.pageLabels?.slice(6, 10)).toEqual(['1-7', '1-8', '2-1', '2-2']);
    const { segments } = segmentFile(book);
    expect(segments.at(-1)!.path).toEqual(['Lighthouses']);
    expect(segments[0]!.path).toEqual(['Tides']);
  });

  it('takes off a head of two lines, whose second names the part', async () => {
    const part = (name: string, from: number): Run[][] =>
      Array.from({ length: 8 }, (_, i) => [
        { x: LEFT, y: 800, text: `Cite as: 12 H.R. ____ (2020)      ${from + i}` },
        { x: LEFT + 120, y: 772, text: name },
        ...page(from + i),
      ]);
    const { lines } = await parseFile(
      makeTextPdf([...part('Opinion of the Harbour Board', 1), ...part('MARLOW, J., dissenting', 9)]),
      'pdf',
    );
    expect(flat(lines)).not.toMatch(/Cite as|Opinion of the Harbour|MARLOW/);
  });

  it('names the part by the line over facing pages, not by the case on one side and how it is cited on the other', async () => {
    const paper = (name: string, from: number, count: number): Run[][] =>
      Array.from({ length: count }, (_, i) => [
        // Each paper counts its pages from 1 again.
        {
          x: LEFT,
          y: 800,
          text: (i + 1) % 2 ? `Cite as: 12 H.R. ____ (2020)      ${i + 1}` : `${i + 1}      MARLOW v. LAMPS`,
        },
        { x: LEFT + 120, y: 772, text: name },
        ...page(from + i),
      ]);
    const { pageParts } = await parseFile(
      makeTextPdf([
        ...paper('Opinion of the Harbour Board', 1, 12),
        ...paper('BUOY, J., concurring', 13, 5),
        ...paper('MARLOW, J., dissenting', 18, 9),
      ]),
      'pdf',
    );
    expect([...new Set(pageParts)]).toEqual([
      'Opinion of the Harbour Board',
      'BUOY, J., concurring',
      'MARLOW, J., dissenting',
    ]);
  });
});

describe('where the lines of a column end (margins.ts)', () => {
  const line = (text: string, right: number, y: number) => ({ text, right, y, left: 60, size: 10 });
  it('takes the edge most lines reach, not that of the longest', () => {
    const lines = [
      ...Array.from({ length: 6 }, (_, i) =>
        line('등대는 해가 지면 저절로 켜지고 해가 뜨면 꺼지도', 300, 700 - i * 18),
      ),
      line('등대는 해가 지면 저절로 켜지고 해가 뜨면 꺼지도 록 한 줄이 넘쳤다', 340, 500),
    ];
    expect(marginsOf(lines as never)[0]).toBeCloseTo(300, 0);
  });
});

describe('a title in a drawn box (title-box.ts)', () => {
  const run = (str: string, x: number, y: number, h: number) => ({ str, x, y, w: str.length * h * 0.6, h });
  it('is read as text, its number in front', () => {
    const number = run('3', 122, 632, 33);
    const unit = run('장', 140, 631, 17);
    const title = [run('별자리와 계절', 190, 646, 26), run('Stars and Seasons', 190, 620, 18), number, unit];
    const moved = titleInBox(title, 10.5)!;
    expect(moved.map((m) => m.run.str)).toEqual(['장', '3']);
    expect(moved.every((m) => m.y === 646 && m.x < 190)).toBe(true);
    expect(moved[1]!.x).toBeLessThan(moved[0]!.x);
  });
  it('is nothing else: a chart with a large figure, a diagram of small words, a box of text', () => {
    expect(titleInBox([run('45%', 100, 600, 30), run('가람 별빛', 100, 560, 9)], 10)).toBeUndefined();
    expect(titleInBox([run('접수', 100, 600, 10), run('검토', 200, 600, 10)], 10)).toBeUndefined();
    expect(
      titleInBox([run('매출', 100, 600, 20), run('120', 200, 600, 20), run('135', 260, 600, 20)], 10),
    ).toBeUndefined();
    expect(titleInBox([], 10)).toBeUndefined();
  });
  it('is measured against the size of the page', () => {
    expect(
      textSize([
        { str: '제목', h: 20 },
        { str: '본문은 이 크기로 길게 이어진다', h: 10.4 },
      ]),
    ).toBe(10.5);
  });
});

describe('the part of a document a passage belongs to (parts.ts)', () => {
  const passage = (label: string, page: number, path: string[] = []) => ({ label, path, page_start: page });
  const parts = partNames([
    '회사 분석 가람전자',
    '회사 분석 가람전자',
    '회사 분석 별빛제강',
    '회사 분석 한빛운수',
    null,
  ]);

  it('names whose statement it is, without the words every head opens with', () => {
    const out = underParts([passage('재무상태표', 1), passage('재무상태표', 3), passage('맺음말', 5)], parts);
    expect(out.map((p) => p.path)).toEqual([['가람전자'], ['별빛제강'], []]);
  });
  it('says it once: not where a heading above, or its own label, does', () => {
    const out = underParts([passage('별빛제강(012345)', 3), passage('실적', 4, ['한빛운수 분석'])], parts);
    expect(out.map((p) => p.path)).toEqual([[], ['한빛운수 분석']]);
  });
  it('stands under the volume and over the chapter', () => {
    const [p] = underParts([passage('1.2 밀물', 1, ['2편. 바다', '1장 물때'])], ['항구 이야기 Harbours']);
    expect(p!.path).toEqual(['2편. 바다', '항구 이야기 Harbours', '1장 물때']);
  });
  it('is said by either of the languages of the head', () => {
    const [p] = underParts([passage('별의 밝기', 1)], ['별의 밝기 Brightness of Stars']);
    expect(p!.path).toEqual([]);
  });
});
