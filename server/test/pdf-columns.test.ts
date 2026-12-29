/**
 * What a page of a PDF is read by before its lines are lines: the columns it is set in (pdf-columns.ts), words printed
 * twice in one place (pdf-doubled.ts), marks set above or beside a line (pdf-rows.ts), numbers of lines in the margin
 * (pdf-numbered.ts), and which lines of a paragraph wrapped (margins.ts). No file: the runs are written out here.
 */
import { describe, expect, it } from 'vitest';
import { marginsOf, wrapped } from '../src/parse/margins.ts';
import { accentsOnLetters } from '../src/parse/pdf-accents.ts';
import {
  beginsColumn,
  columnStarts,
  columnsOfPages,
  pairedColumns,
  readDown,
  type SetRun,
} from '../src/parse/pdf-columns.ts';
import { printedOnce } from '../src/parse/pdf-doubled.ts';
import { withoutLineNumbers } from '../src/parse/pdf-numbered.ts';
import { hungAtTheirFirstLine, type RowItem, withRaised } from '../src/parse/pdf-rows.ts';

/** A line of text in small print: 8 units high, as wide as said or half a square to a letter. */
const run = (str: string, x: number, y: number, w = str.length * 4, h = 8): SetRun => ({ str, x, y, w, h });

describe('a page of three columns and more', () => {
  const WORDS = 'the keeper of the lamp writes down the hour';
  const COLS = [40, 220, 400];
  /** A page of three columns, 160 wide with 20 between them, every line full. */
  const page = (lines: number, from = 700) =>
    Array.from({ length: lines }, (_, i) => COLS.map((x, k) => run(`${WORDS} ${k}`, x, from - i * 10, 160))).flat();

  it('is known by where its lines start, though no line leaves a band empty between two of them', () => {
    expect(columnStarts(page(30))).toEqual(COLS);
    // Two columns are read by the band between them, and one is no page of columns.
    expect(columnStarts(page(30).filter((r) => r.x === 40))).toBeUndefined();
  });

  it('is no table: its cells do not fill the columns', () => {
    const table = Array.from({ length: 30 }, (_, i) =>
      COLS.map((x, k) => run(k ? `${120 + i}` : `등대 ${i}`, x, 700 - i * 10, 20)),
    ).flat();
    expect(columnStarts(table)).toBeUndefined();
    // Nor where a row reaches across with figures.
    const figures = Array.from({ length: 30 }, (_, i) =>
      COLS.flatMap((x) => [
        run(`${i}`, x, 700 - i * 10, 12),
        run('4,120', x + 60, 700 - i * 10, 20),
        run('5,030', x + 135, 700 - i * 10, 20),
      ]),
    ).flat();
    expect(columnStarts(figures)).toBeUndefined();
  });

  it('is known on a page with few lines of it by the pages like it', () => {
    const short = COLS.slice(0, 2).flatMap((x) =>
      Array.from({ length: 6 }, (_, i) => run(`${WORDS} ${i}`, x, 200 - i * 10, 160)),
    );
    expect(columnStarts(short)).toBeUndefined();
    const all = columnsOfPages([page(30), page(30), page(30), short]);
    expect(all[3]).toEqual(COLS);
  });

  it('is read down each column, and past a table that lies over some of them', () => {
    type R = { name: string; spans: Array<[number, number]> };
    const line = (name: string, k: number): R => ({ name, spans: [[COLS[k]!, COLS[k]! + 160]] });
    const three = (at: string): R => ({ name: at, spans: COLS.map((x): [number, number] => [x, x + 160]) });
    const rows: R[] = [
      { name: 'title', spans: [[40, 560]] },
      ...['a', 'b', 'c', 'd'].flatMap((at) => [line(`1${at}`, 0), line(`2${at}`, 1), line(`3${at}`, 2)]),
      { name: 'table', spans: [[40, 380]] },
      ...['e', 'f', 'g', 'h'].flatMap((at) => [line(`1${at}`, 0), line(`2${at}`, 1), line(`3${at}`, 2)]),
    ];
    const read = readDown(rows, COLS, 595);
    expect(read.flatMap((s) => s.rows.map((r) => r.name)).join(' ')).toBe(
      'title 1a 1b 1c 1d 2a 2b 2c 2d table 1e 1f 1g 1h 2e 2f 2g 2h 3a 3b 3c 3d 3e 3f 3g 3h',
    );
    expect(read.filter((s) => s.column).length).toBeGreaterThan(3);
    // Lines that take the whole width are no columns.
    expect(readDown([three('x')], COLS, 595)).toHaveLength(1);
  });
});

describe('a page of two columns with little room between them', () => {
  const WORDS = 'the keeper of the lamp writes down the hour';
  const [A, B] = [40, 220];
  /** Two columns 168 wide, 12 between them: no more than a justified line of print this small leaves between words. */
  const page = (lines: number) =>
    Array.from({ length: lines }, (_, i) => [A, B].map((x) => run(WORDS, x, 700 - i * 10, 168))).flat();

  it('is known by where its lines start', () => {
    expect(pairedColumns([page(30)])[0]).toEqual([A, B]);
    // Lines over the whole width show no second column.
    const whole = Array.from({ length: 30 }, (_, i) => run(WORDS, A, 700 - i * 10, 348));
    expect(pairedColumns([whole])[0]).toBeUndefined();
  });

  it('has its edge where entries begin, not where they go on', () => {
    /** Works listed with their numbers out in the margin: a line in three begins at the edge. */
    const works = Array.from({ length: 30 }, (_, i) =>
      [A, B].map((x) => (i % 3 ? run(WORDS, x + 20, 700 - i * 10, 148) : run(`[${i}] ${WORDS}`, x, 700 - i * 10, 168))),
    ).flat();
    expect(pairedColumns([works])[0]).toEqual([A, B]);
    // Few of them on the page: the edge is that of the pages before.
    const few = works.filter((r) => r.x > B || r.x === A + 20 || r.y > 680);
    expect(pairedColumns([page(30), page(30), few])[2]).toEqual([A, B]);
  });

  it('parts a line there, however near what is before it ends', () => {
    expect(beginsColumn(run('the hour', B, 700), { end: 208, h: 8 }, B)).toBe(true);
    expect(beginsColumn(run('the hour', B + 12, 700), { end: 208, h: 8 }, B)).toBe(true);
    // A word of a line that runs on over the edge, and one a space away.
    expect(beginsColumn(run('the hour', B + 12, 700), { end: 226, h: 8 }, B)).toBe(false);
    expect(beginsColumn(run('the hour', B, 700), { end: 217, h: 8 }, B)).toBe(false);
  });
});

describe('an accent printed as a sign of its own', () => {
  const said = (...runs: Array<[string, number, number]>) =>
    accentsOnLetters(runs.map(([str, x, w]) => run(str, x, 700, w))).map((r) => r.str);

  it('is put on the letter it stands over, the one after it or the one before', () => {
    // As TeX sets it: the sign, then the letter under it.
    expect(said(['Marie Du\u00b4', 40, 50], ['eclair', 86, 30])).toEqual(['Marie Du', '\u00e9clair']);
    // As others do: the letter, then the sign over it, a space after it now and then.
    expect(said(['Lu', 40, 12], ['\u00a8 bke', 47, 20])).toEqual(['L\u00fc', 'bke']);
    expect(said(['Mart\u00b4', 40, 24], ['\u0131nez', 60, 20]).join('')).toBe('Mart\u00ednez');
  });

  it('is left where it is a sign: a prime, an angle, a hat in a formula, an accent beside its word', () => {
    for (const runs of [
      [
        ['5\u00b4', 40, 10],
        ['20', 48, 10],
      ],
      [
        ['x\u02c6', 40, 10],
        ['\u03c1', 46, 6],
      ],
      [
        ['don\u00b4', 40, 20],
        ['a', 64, 5],
      ],
    ] as Array<Array<[string, number, number]>>)
      expect(said(...runs)).toEqual(runs.map(([s]) => s));
  });
});

describe('words printed more than once in one place', () => {
  const at = (str: string, x: number, w: number, y = 500) => ({ str, x, y, w, h: 10 });
  const said = (items: ReturnType<typeof at>[]) => printedOnce(items).map((i) => i.str);

  it('are read once: a line printed again a hair away, and pieces that go over one another', () => {
    expect(said([at('등대 점검', 50, 43), at('등대 점검', 50.4, 43)])).toEqual(['등대 점검']);
    expect(said([at('등대', 50, 20), at('대지', 60, 20), at('지기', 70, 20)]).join('')).toBe('등대지기');
  });

  it('are left as they are where they only stand close, or say different things', () => {
    expect(said([at('등대', 50, 20), at('지기', 70, 20)])).toEqual(['등대', '지기']);
    expect(said([at('등대 점검', 50, 43), at('사본', 60, 20)])).toEqual(['등대 점검', '사본']);
    // The same word twice in a line is said twice.
    expect(said([at('5', 50, 5), at('5', 90, 5)])).toEqual(['5', '5']);
  });
});

describe('marks set above a line or beside it', () => {
  const item = (str: string, x: number, y: number, h = 10): RowItem => ({ str, x, y, w: str.length * h * 0.5, h });
  const text = (rows: RowItem[][]) => rows.map((r) => r.map((i) => i.str.trim()).join(' '));

  it('puts figures set high into their line as such, from the row they made of their own', () => {
    const rows = [[item('1)', 90, 504, 6)], [item('생산량 35.2', 40, 500)]];
    expect(text(withRaised(rows))).toEqual(['생산량 35.2 ¹⁾']);
    expect(text(withRaised([[item('10', 40, 500), item('4', 51, 504, 6)]]))).toEqual(['10 ⁴']);
    // As large as the line, or far above it, they are figures of their own.
    expect(text(withRaised([[item('12', 90, 512)], [item('생산량', 40, 500)]]))).toEqual(['12', '생산량']);
  });

  it('reads a large mark before the first line it is hung beside', () => {
    const rows = [
      [item('등대 불이 꺼졌는데', 80, 510)],
      [item('Q7', 40, 503, 18)],
      [item('누구에게 알리나요?', 80, 496)],
    ];
    expect(text(hungAtTheirFirstLine(rows))).toEqual(['Q7 등대 불이 꺼졌는데', '누구에게 알리나요?']);
  });

  it('leaves a heading in large letters where it stands', () => {
    const rows = [[item('운영 시간', 40, 540, 18)], [item('등대는 해가 지면 켠다', 40, 510)]];
    expect(text(hungAtTheirFirstLine(rows))).toEqual(['운영 시간', '등대는 해가 지면 켠다']);
  });
});

describe('pages whose lines are numbered in the margin', () => {
  const item = (str: string, x: number, y: number): RowItem => ({ str, x, y, w: str.length * 5, h: 10 });
  const page = (from = 1) =>
    Array.from({ length: 12 }, (_, i) => [
      item(String(i + from), i + from > 9 ? 60 : 65, 700 - i * 20),
      item('the lamps are lit at dusk', 90, 700 - i * 20),
    ]).flat();

  it('are read without the numbers', () => {
    const [first] = withoutLineNumbers([page(), page()]);
    expect(first!.every((i) => i.str === 'the lamps are lit at dusk')).toBe(true);
    // Numbers that go on over the pages, and every fifth line numbered.
    expect(withoutLineNumbers([page(), page(13)])[1]!).toHaveLength(12);
    const fifth = Array.from({ length: 30 }, (_, i) => [
      ...((i + 1) % 5 ? [] : [item(String(i + 1), i + 1 > 9 ? 60 : 65, 780 - i * 20)]),
      item('the lamps are lit at dusk', 90, 780 - i * 20),
    ]).flat();
    expect(withoutLineNumbers([fifth, fifth])[0]!).toHaveLength(30);
  });

  it('are not a table with a numbered first column, nor one page alone', () => {
    const table = Array.from({ length: 12 }, (_, i) => [
      item(String(i + 1), 60, 700 - i * 20),
      item('등대', 90, 700 - i * 20),
      item('12', 220, 700 - i * 20),
      item('야간', 320, 700 - i * 20),
    ]).flat();
    expect(withoutLineNumbers([table, table])[0]).toHaveLength(48);
    expect(withoutLineNumbers([page(), [item('끝', 90, 700)]])[0]).toHaveLength(24);
  });
});

describe('which lines of a paragraph wrapped', () => {
  /** A paragraph set ragged: every line ends where its next word no longer fits a column of 300 units. */
  const ragged = (texts: string[]) => {
    const width = (t: string) => [...t].reduce((n, c) => n + (c === ' ' ? 3 : 10), 0);
    return texts.map((text, i) => ({ text, left: 50, right: 50 + width(text), size: 10, rel: 0.2 + i * 0.02 }));
  };

  it('is told by the word that would not have fitted, where the text is set to no measure', () => {
    const lines = ragged([
      '등대지기는 해가 지기 한 시간 전에 등대에 올라가',
      '유리의 소금기를 닦고 기름이 충분한지 살펴본',
      '다음에 불을 켜며 안개가 짙은 날에는 나팔도',
      '함께 울린다.',
      '당번은 이튿날 아침에 바뀐다.',
      '인계할 때에는 날씨와 지나간 배의 수를 적은',
      '장부를 넘긴다.',
    ]);
    expect(wrapped(lines, marginsOf(lines))).toEqual([true, true, true, false, false, true, false]);
  });

  it('is not guessed for lines a list ends on purpose', () => {
    const lines = ragged(['등대 불 켜기', '유리 닦기', '장부 적기', '나팔 점검', '기름 채우기']);
    expect(wrapped(lines, marginsOf(lines))).toEqual([false, false, false, false, false]);
  });
});
