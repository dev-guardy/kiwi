/**
 * How far a reading can be trusted, passage by passage (parse/quality.ts), and what a
 * reading keeps beside the text: the running headers and footers it took out, and the
 * page numbers the file prints or declares (parse/pdf.ts).
 */
import { describe, expect, it } from 'vitest';
import { parseFile } from '../src/parse/index.ts';
import { tablesUnderPeriods } from '../src/parse/pdf.ts';
import {
  NUMBERS_UNTRUSTED,
  numberRuns,
  numbersWithoutTable,
  PASSAGE_FLAGS,
  type PassageLike,
  passageCounts,
  passageFlags,
} from '../src/parse/quality.ts';
import { extractionOf } from '../src/parse/status.ts';
import type { Line } from '../src/parse/types.ts';
import { fixture, makeTextPdf } from './helpers/formats.ts';

describe('rows of numbers without their table', () => {
  it('knows a table row that lost its table', () => {
    for (const t of [
      '91.9 88.4 102.2',
      '매출액 1,128 1,346 1,503',
      '영업이익률(%) 12.3 (3.4) △1.2 45%',
      '2024A 2025E 2026F',
      '-12.5 +3.0%p 1,234,567',
    ])
      expect(numbersWithoutTable(t), t).toBe(true);
  });

  it('leaves sentences with numbers in them alone', () => {
    for (const t of [
      '제12조(목적) 이 규정은 2026년 1월 1일부터 시행한다.',
      '1 2',
      '전년 대비 3.2% 증가한 1,234억원을 기록했다',
      'Page 3 of 10',
      '',
    ])
      expect(numbersWithoutTable(t), t).toBe(false);
  });

  it('finds a row joined with the sentences around it', () => {
    expect(numberRuns('Sales by quarter, as reported. 91.9 88.4 102.2 97.0 The figures are in billions.')).toEqual([
      '91.9 88.4 102.2 97.0',
    ]);
    expect(numberRuns('2024년 3월 15일 12시 30분에 열린 회의')).toEqual([]);
    expect(numberRuns('1 2 3')).toEqual([]);
  });

  it('marks such lines when a PDF is read, and only those', async () => {
    const page = [
      { x: 60, y: 780, text: 'Revenue grew in every quarter of the year under review.' },
      { x: 60, y: 760, text: '91.9 88.4 102.2 97.0' },
      { x: 60, y: 740, text: 'Margins held at the level of the year before.' },
    ];
    const parsed = await parseFile(makeTextPdf([page]), 'pdf');
    expect(parsed.lines.filter((l) => l.quality).map((l) => [l.text.trim(), l.quality])).toEqual([
      ['91.9 88.4 102.2 97.0', ['table_flattened']],
    ]);
  });

  it('marks the rows of a spreadsheet whose formulas have no value kept', async () => {
    const parsed = await parseFile(fixture('sample.xlsx'), 'xlsx');
    expect(parsed.lines.filter((l) => l.quality).map((l) => [l.text, l.quality])).toEqual([
      ['| 합계 |  | 250,000,000 |  |  |', ['value_missing']],
    ]);
  });
});

describe('flags of a passage', () => {
  const passages: PassageLike[] = [
    { ordinal: 0, text: 'Introduction', page_start: 1, page_end: 1 },
    { ordinal: 1, text: 'Revenue\n91.9  88.4 102.2', page_start: 2, page_end: 2 },
    { ordinal: 2, text: '[그림]', page_start: 3, page_end: 3, media: { hash: 'unread' } },
    { ordinal: 3, text: '[그림] 매출 추이', page_start: 3, page_end: 3, media: { hash: 'read' } },
    { ordinal: 4, text: 'Left column then right column', page_start: 4, page_end: 5 },
    { ordinal: 5, text: 'Transcribed from the scan', page_start: 6, page_end: 6 },
    { ordinal: 6, text: 'No page at all' },
  ];
  const figure = (hash: string, reading?: boolean): Line => ({
    text: '',
    page: 3,
    figure: {
      hash,
      mime: 'image/png',
      width: 400,
      height: 300,
      ...(reading ? { reading: { kind: 'chart', description: '매출 추이', text: '' } } : {}),
    } as Line['figure'],
  });
  const lines: Line[] = [
    { text: 'Introduction', page: 1 },
    { text: '91.9 88.4 102.2', page: 2, quality: ['table_flattened'] },
    figure('unread'),
    figure('read', true),
  ];

  it('comes from the places the reading recorded, the lines it marked and the pictures nobody read', () => {
    const flags = passageFlags(lines, passages, {
      unit: 'page',
      at: {
        pages_order_uncertain: [4],
        tables_lost: [5],
        pages_low_quality: [6],
        pages_scanned: [6, 7],
        pages_unread: [7],
      },
    });
    expect(Object.fromEntries(flags)).toEqual({
      1: { flags: ['table_flattened'], pages: [2] },
      2: { flags: ['figure_unread'], pages: [3] },
      4: { flags: ['table_broken', 'order_uncertain'], pages: [4, 5] },
      5: { flags: ['ocr_low_quality', 'from_picture'], pages: [6] },
    });
    expect(passageCounts(flags)).toEqual({
      passages_flagged: 4,
      passages_table_flattened: 1,
      passages_figure_unread: 1,
      passages_table_broken: 1,
      passages_order_uncertain: 1,
      passages_ocr_low_quality: 1,
      passages_from_picture: 1,
    });
    expect([...flags.values()].filter((q) => q.flags.some((f) => NUMBERS_UNTRUSTED.has(f))).length).toBe(3);
  });

  it('does not take a lost table on a slide or a sheet for a broken table on a page', () => {
    expect(passageFlags([], passages, { unit: 'slide', at: { tables_lost: [5] } }).size).toBe(0);
  });

  it('gives no flag where nothing was found', () => {
    expect(passageFlags([{ text: 'Introduction', page: 1 }], passages, { unit: 'page', at: {} }).size).toBe(0);
    expect(passageCounts(new Map())).toEqual({});
  });

  it('keeps the names it announced', () => {
    expect(PASSAGE_FLAGS).toEqual([
      'table_flattened',
      'table_broken',
      'value_missing',
      'ocr_low_quality',
      'order_uncertain',
      'figure_unread',
      'from_picture',
      'from_recording',
      'from_conversation',
    ]);
  });
});

describe('what a PDF prints beside its text', () => {
  const body = (n: number) => [
    { x: 60, y: 800, text: 'Quarterly Review 2026' },
    { x: 60, y: 760, text: `Section ${n}: the findings of this part of the review are set out below in full.` },
    { x: 60, y: 740, text: 'Each finding is followed by the evidence it rests on and the action proposed.' },
    { x: 60, y: 720, text: 'The actions are owned by the teams named against them in the annex.' },
  ];

  it('takes running headers and page numbers out of the text, and keeps them on record', async () => {
    const pages = [1, 2, 3, 4].map((n) => [...body(n), { x: 290, y: 30, text: `- ${n + 2} -` }]);
    const parsed = await parseFile(makeTextPdf(pages), 'pdf');
    const text = parsed.lines.map((l) => l.text).join('\n');
    expect(text).not.toContain('Quarterly Review 2026');
    expect(text).not.toMatch(/- \d -/);
    expect(parsed.stats).toMatchObject({ furnitureRemoved: 8 });
    expect(parsed.stats?.furniture).toEqual(expect.arrayContaining(['Quarterly Review #', '- # -']));
    expect(extractionOf(parsed, undefined, { segments: 4, tokens: 400 })).toMatchObject({
      status: 'ok',
      counts: { furniture_removed: 8 },
      removed: { furniture: expect.arrayContaining(['- # -']) },
    });
    // The numbers printed at the foot are the pages' printed numbers: two ahead of their place in the file.
    expect(parsed.pageLabels).toEqual(['3', '4', '5', '6']);
  });

  it('takes the page labels a PDF declares before any number it prints', async () => {
    const pages = [1, 2, 3, 4].map((n) => [...body(n), { x: 290, y: 30, text: `- ${n + 10} -` }]);
    const parsed = await parseFile(
      makeTextPdf(pages, { pageLabels: '<< /Nums [0 << /S /r >> 2 << /S /D >>] >>' }),
      'pdf',
    );
    expect(parsed.pageLabels).toEqual(['i', 'ii', '1', '2']);
  });

  it('gives no printed number where neighbouring pages do not agree', async () => {
    const printed = [7, 2, 9, 30];
    const pages = printed.map((p, i) => [...body(i + 1), { x: 290, y: 30, text: String(p) }]);
    expect((await parseFile(makeTextPdf(pages), 'pdf')).pageLabels).toBeUndefined();
    // A number on some pages only: only where a neighbour agrees.
    const some = [1, 2, 3, 4].map((n) => [...body(n), ...(n === 4 ? [] : [{ x: 290, y: 30, text: String(n + 4) }])]);
    expect((await parseFile(makeTextPdf(some), 'pdf')).pageLabels).toEqual(['5', '6', '7', null]);
  });

  /** A page's own text, unlike any other page's, from `top` down. */
  const prose = (n: number, top = 700) =>
    ['The plant in part', 'Orders for the line in part', 'The margin outlook in part'].map((t, i) => ({
      x: 60,
      y: top - i * 20,
      text: `${t} ${['one', 'two', 'three', 'four', 'five', 'six'][n - 1]} is set out here.`,
    }));
  const all = (parsed: { lines: Line[] }) => parsed.lines.map((l) => l.text.trim());

  it('takes headers that alternate between facing pages, though each is on fewer pages than a running header', async () => {
    // Six pages: none over the cover, the company over the even pages and the analyst over the odd.
    const pages = [1, 2, 3, 4, 5, 6].map((n) => [
      ...(n === 1 ? [] : [{ x: 60, y: 815, text: n % 2 ? 'Kim Analyst 1234-5678' : 'Hanbit Robotics (900560)' }]),
      ...prose(n),
    ]);
    const parsed = await parseFile(makeTextPdf(pages), 'pdf');
    expect(all(parsed)).toEqual([1, 2, 3, 4, 5, 6].flatMap((n) => prose(n).map((l) => l.text)));
    expect(parsed.stats?.furniture).toEqual(expect.arrayContaining(['Kim Analyst #-#', 'Hanbit Robotics (#)']));
  });

  it('takes a header of two lines, the second standing below the page edge', async () => {
    const pages = [1, 2, 3, 4, 5].map((n) => [
      { x: 60, y: 815, text: 'SECTOR UPDATE' },
      { x: 60, y: 745, text: 'Hanbit Robotics (900560)' },
      ...prose(n),
    ]);
    const parsed = await parseFile(makeTextPdf(pages), 'pdf');
    expect(all(parsed)).toEqual([1, 2, 3, 4, 5].flatMap((n) => prose(n).map((l) => l.text)));
  });

  it('keeps the note under the last chart of each page, which ends the page wherever the chart stops', async () => {
    const stops = [300, 420, 250, 380, 330, 460];
    const pages = stops.map((y, i) => [...prose(i + 1), { x: 60, y, text: 'Source: Company data' }]);
    const parsed = await parseFile(makeTextPdf(pages), 'pdf');
    expect(all(parsed).filter((t) => t === 'Source: Company data')).toHaveLength(6);
    // Where it keeps its place, the same line is a running footer.
    const footer = stops.map((_, i) => [...prose(i + 1), { x: 60, y: 240, text: 'Source: Company data' }]);
    expect(all(await parseFile(makeTextPdf(footer), 'pdf'))).not.toContain('Source: Company data');
  });

  it('keeps a running header set again as a title in the text, but not as a heading', async () => {
    // The company over the even pages; on the fifth, under the analyst, its name heads the financial statements.
    const pages = [1, 2, 3, 4, 5, 6].map((n) => [
      ...(n === 1 ? [] : [{ x: 60, y: 815, text: n % 2 ? 'Kim Analyst 1234-5678' : 'Hanbit Robotics (900560)' }]),
      ...(n === 5
        ? [
            { x: 60, y: 760, text: 'Hanbit Robotics (900560)', size: 14 },
            { x: 60, y: 738, text: 'Income statement', size: 14 },
          ]
        : []),
      ...prose(n),
    ]);
    const parsed = await parseFile(makeTextPdf(pages), 'pdf');
    const five = parsed.lines.filter((l) => l.page === 5);
    expect(five.map((l) => l.text.trim()).slice(0, 2)).toEqual(['Hanbit Robotics (900560)', 'Income statement']);
    expect(five[0]!.scale).toBeUndefined();
    expect(five[1]!.scale).toBeGreaterThanOrEqual(1.2);
  });
});

describe('rows under a head of periods', () => {
  const at = (text: string, page = 1): Line => ({ text, page });
  const texts = (lines: Line[]) => lines.map((l) => `${l.table ? 'T ' : ''}${l.text}`);

  it('sets the rows under three periods or more as a table', () => {
    const lines = [
      at('포괄손익계산서'),
      at('(억원) 2024 2025 2026F'),
      at('매출액 1,462 1,503 1,720'),
      at('영업이익 129 152 - '),
      at('주: K-IFRS 연결 기준'),
    ];
    expect(texts(tablesUnderPeriods(lines))).toEqual([
      '포괄손익계산서',
      'T | (억원) | 2024 | 2025 | 2026F |',
      'T | 매출액 | 1,462 | 1,503 | 1,720 |',
      'T | 영업이익 | 129 | 152 | - |',
      '주: K-IFRS 연결 기준',
    ]);
  });

  it('ends the table at a row of another count, a row without a label, or another page', () => {
    const head = at('2023A 2024A 2025F');
    const rows = [at('매출액 1 2 3'), at('영업이익 4 5 6')];
    expect(texts(tablesUnderPeriods([head, ...rows, at('순이익 7 8'), at('EPS 9 10 11')])).slice(3)).toEqual([
      '순이익 7 8',
      'EPS 9 10 11',
    ]);
    expect(texts(tablesUnderPeriods([head, ...rows, at('1 2 3')])).at(-1)).toBe('1 2 3');
    expect(texts(tablesUnderPeriods([head, rows[0]!, at('영업이익 4 5 6', 2)]))).toEqual([
      '2023A 2024A 2025F',
      '매출액 1 2 3',
      '영업이익 4 5 6',
    ]);
  });

  it('leaves a head over one row, two periods, or prose as it was', () => {
    for (const lines of [
      [at('2023A 2024A 2025F'), at('매출액 1 2 3')],
      [at('2024 2025'), at('매출액 1 2'), at('영업이익 3 4')],
      [at('매출은 2024 2025 2026 연속 증가했다'), at('매출액 1 2 3'), at('영업이익 4 5 6')],
    ])
      expect(tablesUnderPeriods(lines)).toEqual(lines);
  });

  it('keeps two statements printed side by side under one line of two heads side by side', () => {
    const lines = [
      at('(억원) 2024 2025 2026F (억원) 2024 2025 2026F'),
      at('매출액 412 438 465 유동자산 236 251 270'),
      at('(순이익률, %) 8.4 9.0 9.6 부채총계 118 109 101'),
      at('순부채 (52) (71) (88)'),
    ];
    expect(texts(tablesUnderPeriods(lines))).toEqual([
      'T | (억원) | 2024 | 2025 | 2026F | (억원) | 2024 | 2025 | 2026F |',
      'T | 매출액 | 412 | 438 | 465 | 유동자산 | 236 | 251 | 270 |',
      'T | (순이익률, %) | 8.4 | 9.0 | 9.6 | 부채총계 | 118 | 109 | 101 |',
      // One side only: which side cannot be told from the text, so the row is left as it was read.
      '순부채 (52) (71) (88)',
    ]);
  });
});
