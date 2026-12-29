import { describe, expect, it } from 'vitest';
import { tableLines } from '../src/parse/pdf.ts';
import { alignedTables } from '../src/parse/pdf-aligned.ts';
import { advance, type TextRun } from '../src/parse/pdf-table.ts';

const H = 8;
/** As wide as the letters print, near enough. */
const width = (str: string) => [...str].reduce((n, c) => n + advance(c), 0) * H;
/** Words that begin at a place, or end at one: a column of figures is set flush right. */
const from = (x: number, str: string, y: number): TextRun => ({ str, x, y, w: width(str), h: H });
const to = (right: number, str: string, y: number): TextRun => from(right - width(str), str, y);
const over = (middle: number, str: string, y: number): TextRun => from(middle - width(str) / 2, str, y);

/** A row: its label at the left, its figures flush right at the ends of the columns. */
const row = (y: number, label: string, ends: number[], figures: string[], left = 40): TextRun[] => [
  ...(label ? [from(left, label, y)] : []),
  ...figures.flatMap((f, i) => (f ? [to(ends[i]!, f, y)] : [])),
];
const read = (runs: TextRun[]) => {
  const { tables, rest } = alignedTables(runs);
  return {
    tables: tables.map((t) => tableLines(t, 800).map((l) => l.text.replace(/\|\s+(?=\|)/g, '| '))),
    rest: rest.map((r) => r.str),
  };
};

describe('alignedTables', () => {
  const ends = [200, 250, 300, 350];
  const years = row(700, '(십억원)', ends, ['2024', '2025', '2026E', '2027E']);

  it('puts figures set under each other back under their years', () => {
    const { tables, rest } = read([
      from(40, '가온로보틱스 실적 전망', 730),
      ...years,
      ...row(686, '매출액', ends, ['1,204', '1,377', '1,512', '1,690']),
      ...row(672, '판매 및 관리비', ends, ['310', '442', '455', '470']),
      ...row(658, '영업이익', ends, ['88', '-12', '95', '131']),
      from(40, '자료: 한빛증권 추정', 630),
    ]);
    expect(tables).toEqual([
      [
        '| (십억원) | 2024 | 2025 | 2026E | 2027E |',
        '| 매출액 | 1,204 | 1,377 | 1,512 | 1,690 |',
        '| 판매 및 관리비 | 310 | 442 | 455 | 470 |',
        '| 영업이익 | 88 | -12 | 95 | 131 |',
      ],
    ]);
    expect(rest).toEqual(['가온로보틱스 실적 전망', '자료: 한빛증권 추정']);
  });

  it('reads two tables side by side as two, each under its own name', () => {
    const right = ends.map((e) => e + 330);
    const beside = (y: number, label: string, figures: string[]) => row(y, label, right, figures, 370);
    const { tables } = read([
      from(40, '손익계산서', 716),
      from(370, '재무상태표', 716),
      ...years,
      ...beside(700, '(십억원)', ['2024', '2025', '2026E', '2027E']),
      ...row(686, '매출액', ends, ['1,204', '1,377', '1,512', '1,690']),
      ...beside(686, '유동자산', ['640', '702', '755', '811']),
      ...row(672, '영업이익', ends, ['88', '102', '95', '131']),
      ...beside(672, '부채총계', ['410', '433', '429', '440']),
    ]);
    expect(tables.map((t) => [t[0], t.at(-1)])).toEqual([
      ['| 손익계산서 |', '| 영업이익 | 88 | 102 | 95 | 131 |'],
      ['| 재무상태표 |', '| 부채총계 | 410 | 433 | 429 | 440 |'],
    ]);
  });

  it('says a name over several columns of each, and keeps the column no figure stands in', () => {
    const six = [180, 220, 260, 320, 360, 400];
    const parts = ['변경 전', '변경 후', '차이'];
    const { tables } = read([
      over(207, '2026E', 714),
      over(347, '2027E', 714),
      ...row(700, '(십억원)', six, [...parts, ...parts]),
      ...row(686, '매출액', six, ['1,377', '1,402', '1.8', '', '1,690', 'n/a']),
      ...row(672, '영업이익', six, ['88', '91', '3.4', '', '131', 'n/a']),
    ]);
    expect(tables[0]).toEqual([
      '| (십억원) | 2026E | 2026E | 2026E | 2027E | 2027E | 2027E |',
      '| | 변경 전 | 변경 후 | 차이 | 변경 전 | 변경 후 | 차이 |',
      '| 매출액 | 1,377 | 1,402 | 1.8 | | 1,690 | n/a |',
      '| 영업이익 | 88 | 91 | 3.4 | | 131 | n/a |',
    ]);
  });

  it('knows how far a name reaches by where the names under it begin again, though it stands off their middle', () => {
    const four = [200, 250, 310, 360];
    const { tables } = read([
      from(178, 'PER', 714),
      from(288, 'PSR', 714),
      ...row(700, '(배)', four, ['2026E', '2027E', '2026E', '2027E']),
      ...row(686, '가온로보틱스', four, ['27.5', '24.5', '10.6', '8.9']),
      ...row(672, '등대', four, ['18.9', '17.5', '7.3', '5.8']),
    ]);
    expect(tables[0]!.slice(0, 2)).toEqual(['| (배) | PER | PER | PSR | PSR |', '| | 2026E | 2027E | 2026E | 2027E |']);
  });

  it('writes a name of two lines and its unit in one cell, and leaves the title over the head in the text', () => {
    const three = [200, 270, 340];
    const { tables, rest } = read([
      from(40, '투자지표', 740),
      to(340, '(단위: 원, 배, %)', 740),
      ...row(712, '', three, ['전년동기', '장부금액', '비중']),
      ...row(702, '구분', three, ['대비', '(십억원)', '(%)']),
      ...row(686, '등대 사업', three, ['1.9', '469', '27.9']),
      ...row(672, '부두 사업', three, ['-0.4', '572', '31.5']),
    ]);
    expect(tables[0]![0]).toBe('| 구분 | 전년동기 대비 | 장부금액 (십억원) | 비중 (%) |');
    expect(rest).toEqual(['투자지표', '(단위: 원, 배, %)']);
  });

  it('takes a rating under the dates for a row, not for a name', () => {
    const { tables } = read([
      ...row(700, '제시일자', ends, ['26.02.23', '26.01.30', '25.11.19', '25.10.29']),
      ...row(686, '투자의견', ends, ['Buy', 'Buy', 'Buy', 'Buy']),
      ...row(672, '목표주가', ends, ['1,450', '1,250', '910', '840']),
      ...row(658, '괴리율', ends, ['', '(29.6)', '(14.0)', '(12.4)']),
    ]);
    expect(tables[0]!.slice(0, 3)).toEqual([
      '| 제시일자 | 26.02.23 | 26.01.30 | 25.11.19 | 25.10.29 |',
      '| 투자의견 | Buy | Buy | Buy | Buy |',
      '| 목표주가 | 1,450 | 1,250 | 910 | 840 |',
    ]);
  });

  it('keeps the words among and after the figures in columns of their own', () => {
    const line = (y: number, day: string, rate: string, price: string, off: string, note: string) => [
      from(40, day, y),
      from(110, rate, y),
      to(210, price, y),
      to(260, off, y),
      from(275, note, y),
    ];
    const { tables } = read([
      ...line(700, '제시일', '의견', '목표가', '괴리율', '비고'),
      ...line(686, '2026-04-07', 'Buy', '280,000', '-24.1', '담당자 변경'),
      ...line(672, '2026-01-28', 'Buy', '250,000', '-18.2', '지분 17.23% 반영'),
      ...line(658, '2025-11-03', 'Hold', '170,000', '-31.2', '정기 조정'),
    ]);
    expect(tables[0]).toEqual([
      '| 제시일 | 의견 | 목표가 | 괴리율 | 비고 |',
      '| 2026-04-07 | Buy | 280,000 | -24.1 | 담당자 변경 |',
      '| 2026-01-28 | Buy | 250,000 | -18.2 | 지분 17.23% 반영 |',
      '| 2025-11-03 | Hold | 170,000 | -31.2 | 정기 조정 |',
    ]);
  });

  it('puts a name set in two lines round its figures into one row', () => {
    const { tables } = read([
      ...years,
      ...row(686, '매출액', ends, ['1,204', '1,377', '1,512', '1,690']),
      from(40, '지배주주', 666),
      ...row(661, '', ends, ['88', '102', '95', '131']),
      from(40, '순이익', 656),
      ...row(636, '배당금', ends, ['10', '12', '12', '14']),
    ]);
    expect(tables[0]).toContain('| 지배주주 순이익 | 88 | 102 | 95 | 131 |');
  });

  it('reads lines without a label under the year written on the first of them', () => {
    const { tables } = read([
      ...row(700, '연도', [150, ...ends].slice(1), ['대수', '원가', '단가', '매출']),
      ...row(686, '2028', ends, ['10,000', '50,991', '30,595', '321']),
      ...row(672, '', ends, ['20,000', '37,659', '22,595', '475']),
      ...row(658, '2029', ends, ['30,000', '33,214', '19,929', '628']),
      ...row(644, '', ends, ['40,000', '30,992', '18,595', '781']),
    ]);
    expect(tables[0]!.slice(0, 3)).toEqual([
      '| 연도 | 대수 | 원가 | 단가 | 매출 |',
      '| 2028 | 10,000 | 50,991 | 30,595 | 321 |',
      '| | 20,000 | 37,659 | 22,595 | 475 |',
    ]);
  });

  it('finds no table in the scales on both sides of a chart', () => {
    const marks = [0, 1, 2, 3, 4, 5, 6].flatMap((k) => [
      to(80, `${600 - k * 100},000`.replace(/^0,000$/, '0'), 700 - k * 14),
      to(320, String(160 - k * 20), 700 - k * 14),
    ]);
    const { tables, rest } = read([from(50, '주가(좌, 원)', 714), from(270, '지수 대비(우)', 714), ...marks]);
    expect(tables).toEqual([]);
    expect(rest).toHaveLength(marks.length + 2);
  });

  it('leaves the scale of a chart beside a table out of it', () => {
    const three = [150, 200, 250];
    const { tables, rest } = read([
      ...row(700, '(십억원)', three, ['2024', '2025', '2026E']),
      ...row(686, '매출액', three, ['1,204', '1,377', '1,512']),
      ...row(672, '영업이익', three, ['88', '102', '95']),
      ...row(658, '순이익', three, ['61', '70', '66']),
      // One figure set in two parts, as some programs print it.
      ...['300,0 00', '250,0 00', '200,0 00', '150,0 00', '100,0 00'].map((m, k) => to(300, m, 686 - k * 9)),
    ]);
    expect(tables[0]).toEqual([
      '| (십억원) | 2024 | 2025 | 2026E |',
      '| 매출액 | 1,204 | 1,377 | 1,512 |',
      '| 영업이익 | 88 | 102 | 95 |',
      '| 순이익 | 61 | 70 | 66 |',
    ]);
    expect(rest).toHaveLength(5);
  });

  it('finds no table in prose with figures in it', () => {
    const lines = [
      '1960년 1월 1일에 문을 연 별빛도서관은 장서 3 만 권과 좌석 120 석으로 시작했다.',
      '1972년 5월 3일에 자리를 옮기며 장서 8 만 권과 좌석 340 석을 두었고',
      '1988년 9월 2일에는 어린이실 2 곳과 서고 4 층을 더했다.',
    ];
    const runs = lines.map((l, k) => from(40, l, 700 - k * 14));
    expect(alignedTables(runs)).toEqual({ tables: [], rest: runs });
  });

  it('takes from a run the words that are in the table and leaves the others', () => {
    const three = [200, 260, 320];
    const { tables, rest } = read([
      ...row(700, '(명)', three, ['2024', '2025', '2026']),
      ...row(686, '사서', three, ['12', '14', '15']),
      ...row(672, '사서보', three, ['7', '7', '9']),
      // Written as one run: the last figure, and the sentence of the column beside.
      {
        str: '21 문을 여는 시간은 9시부터',
        x: 320 - width('21'),
        y: 658,
        w: width('21 문을 여는 시간은 9시부터'),
        h: H,
      },
      ...row(658, '자원봉사', three.slice(0, 2), ['19', '20']),
    ]);
    expect(tables[0]!.at(-1)).toBe('| 자원봉사 | 19 | 20 | 21 |');
    expect(rest).toEqual(['문을', '여는', '시간은', '9시부터']);
  });

  it('reads a statement whose labels are led to their figures by dots, with the sign of its currency set apart', () => {
    const two = [300, 360];
    const led = (y: number, label: string, figures: string[]) => [
      from(40, label, y),
      from(40 + width(label) + 4, '. . . . . . . . . . . .', y),
      ...figures.map((f, i) => to(two[i]!, f, y)),
    ];
    const { tables, rest } = read([
      from(40, 'Earnings of the harbour company by its lines of work, in thousands, as the board was told', 730),
      ...row(700, '', two, ['2023', '2022']),
      ...led(686, 'Ferries', ['$ 5,428', '$ (30)']),
      ...led(672, 'Warehouses and cranes', ['9,567', '6,484']),
      ...led(658, 'Fuel', ['5,087', '5,946']),
    ]);
    expect(tables).toEqual([
      [
        '| | 2023 | 2022 |',
        '| Ferries | $5,428 | $(30) |',
        '| Warehouses and cranes | 9,567 | 6,484 |',
        '| Fuel | 5,087 | 5,946 |',
      ],
    ]);
    expect(rest).toEqual(['Earnings of the harbour company by its lines of work, in thousands, as the board was told']);
  });

  it('keeps thousands set apart by a space in one cell', () => {
    const three = [200, 260, 320];
    const { tables } = read([
      ...row(700, 'Region', three, ['2019', '2020', '2021']),
      ...row(686, 'North', three, ['1 612.4', '1 817.0', '2 307.2']),
      ...row(672, 'South', three, ['544.8', '650.6', '1 012.5']),
    ]);
    expect(tables[0]!.slice(1)).toEqual([
      '| North | 1 612.4 | 1 817.0 | 2 307.2 |',
      '| South | 544.8 | 650.6 | 1 012.5 |',
    ]);
  });

  it('takes no sentence over a table for its head, nor the end of a bracket for a figure', () => {
    const two = [260, 320];
    const { tables, rest } = read([
      from(40, 'Delivery', 720),
      from(200, 'The lamp will be kept in stock until at least the end of the year after next', 720),
      ...row(700, 'Price', two, ['1GB', '$45']),
      ...row(686, '', two, ['2GB', '$77.50']),
      ...row(672, '', two, ['4GB', '$110']),
    ]);
    expect(tables.flat().join(' ')).not.toMatch(/lamp/);
    expect(rest.join(' ')).toMatch(/The lamp will be kept in stock until/);
    const led = read([
      ...row(700, 'Share', two, ['Ann', 'Ben']),
      ...row(686, 'Rent', two, ['1,000', '1,000']),
      ...row(672, 'Food (1/6 of', two, ['', '']),
      ...row(658, '$6,000)', two, ['900', '950']),
      ...row(644, 'Fares', two, ['120', '80']),
      ...row(630, 'Total', two, ['2,020', '2,030']),
    ]);
    expect(led.tables[0]!.slice(2)).toEqual([
      '| Food (1/6 of |',
      '| $6,000) | 900 | 950 |',
      '| Fares | 120 | 80 |',
      '| Total | 2,020 | 2,030 |',
    ]);
  });
});
