/**
 * How a table is written as rows of text, whatever file it is from (parse/table.ts), and what a row of it is read under
 * when the table is cut (util/table.ts, segment/segmenter.ts, search/lines.ts, search/parts.ts).
 */
import { describe, expect, it } from 'vitest';
import { exportedCells } from '../src/parse/hwp.ts';
import {
  apartAtBoxes,
  apartAtHeads,
  inCell,
  rowLine,
  rowLines,
  type TableCell,
  tableRows,
  tablesOf,
} from '../src/parse/table.ts';
import type { Line } from '../src/parse/types.ts';
import { bestLines, unitsOf } from '../src/search/lines.ts';
import { partsOf } from '../src/search/parts.ts';
import { segmentFile } from '../src/segment/segmenter.ts';
import { headRows, rowsAbove } from '../src/util/table.ts';

/** A cell: its paragraphs with "/" between them, and how far it reaches. */
const c = (text: string, colSpan = 1, rowSpan = 1): TableCell => ({
  paras: text.split('/').filter(Boolean),
  colSpan,
  rowSpan,
});
const written = (cells: TableCell[][]) => tableRows(cells).map((r) => r.join(' | '));

describe('the rows of a table', () => {
  it('say a cell as wide as the table once: its title, a section of it, a note in it', () => {
    expect(
      written([
        [c('가람시 도서관 이용 현황', 3)],
        [c('구분'), c('회원'), c('대출')],
        [c('1. 본관', 3)],
        [c('평일'), c('120'), c('340')],
        [c('2. 별관', 3)],
        [c('평일'), c('40'), c('90')],
      ]),
    ).toEqual([
      '가람시 도서관 이용 현황',
      '구분 | 회원 | 대출',
      '1. 본관',
      '평일 | 120 | 340',
      '2. 별관',
      '평일 | 40 | 90',
    ]);
  });

  it('keep a value under each column it holds for', () => {
    expect(
      written([
        [c('구분', 1, 2), c('2025년', 2), c('2026년', 2)],
        [c('상반기'), c('하반기'), c('상반기'), c('하반기')],
        [c('대출'), c('10'), c('20'), c('30'), c('40')],
        [c('휴관'), c('없음', 4)],
      ]),
    ).toEqual([
      '구분 | 2025년 | 2025년 | 2026년 | 2026년',
      '구분 | 상반기 | 하반기 | 상반기 | 하반기',
      '대출 | 10 | 20 | 30 | 40',
      '휴관 | 없음 | 없음 | 없음 | 없음',
    ]);
  });

  it('say once a title drawn a little short of the table, and not a value with nothing beside it', () => {
    expect(
      written([
        [c('필름 이관 목록', 3), c('')],
        [c('상자'), c('이름'), c('연도'), c('비고')],
        [c('1'), c('개관 기념'), c('1998'), c('')],
        [c(''), c('확인', 2), c('')],
      ]),
    ).toEqual(['필름 이관 목록 |  |  | ', '상자 | 이름 | 연도 | 비고', '1 | 개관 기념 | 1998 | ', ' | 확인 | 확인 | ']);
  });

  it('make no column of an edge drawn a little aside in one row', () => {
    const plain = (name: string, n: string) => [c(name, 2), c(n, 2)];
    expect(
      written([
        plain('구분', '좌석'),
        plain('열람실', '80'),
        plain('강당', '120'),
        [c('서고'), c('0', 3)],
        plain('회의실', '12'),
        plain('안내대', '2'),
      ]),
    ).toEqual(['구분 | 좌석', '열람실 | 80', '강당 | 120', '서고 | 0', '회의실 | 12', '안내대 | 2']);
  });

  it('say the cells of a form once each: its columns are only where the cells of other rows end', () => {
    expect(
      written([
        [c('이용 신청서', 12)],
        [c('접수번호', 3), c('', 1), c('접수일', 5), c('', 3)],
        [c('성명', 2), c('', 4), c('전화번호', 2), c('', 4)],
        [c('주소', 1), c('', 11)],
        [c('이용 기간', 5), c('', 2), c('이용 목적', 3), c('', 2)],
      ]),
    ).toEqual([
      '이용 신청서',
      '접수번호 |  | 접수일 | ',
      '성명 |  | 전화번호 | ',
      '주소 | ',
      '이용 기간 |  | 이용 목적 | ',
    ]);
  });

  it('are made of the lists typed side by side in one row of cells', () => {
    expect(
      written([
        [c('구역'), c('좌석 수')],
        [c('열람실/강당/회의실'), c('80/120/12')],
        [c('합계'), c('212')],
      ]),
    ).toEqual(['구역 | 좌석 수', '열람실 | 80', '강당 | 120', '회의실 | 12', '합계 | 212']);
    // With a label that stands for all of them, and of an old text beside a new one.
    expect(written([[c('본관'), c('열람실/강당/회의실'), c('80/120/12')]])).toEqual([
      '본관 | 열람실 | 80',
      '본관 | 강당 | 120',
      '본관 | 회의실 | 12',
    ]);
    expect(written([[c('제3조(대출)/1. 두 주/<신 설>'), c('제3조(대출)/1. 세 주/2. 연장은 한 번')]])).toEqual([
      '제3조(대출) | 제3조(대출)',
      '1. 두 주 | 1. 세 주',
      '<신 설> | 2. 연장은 한 번',
    ]);
  });

  it('leave paragraphs that only happen to be as many in their cells', () => {
    expect(
      written([
        [
          c('신청자의/회원증 사본/(앞뒤 모두)'),
          c('사진이 있는 것으로 낸다./분실한 때에는 신고서를 낸다./늦어도 전날까지 낸다.'),
        ],
      ]),
    ).toEqual([
      '신청자의 회원증 사본 (앞뒤 모두) | 사진이 있는 것으로 낸다. 분실한 때에는 신고서를 낸다. 늦어도 전날까지 낸다.',
    ]);
  });

  it('of a bar chart drawn with cells are what the bars are of, and what stands on each', () => {
    expect(
      written([
        [c('56.8%'), c(''), c('')],
        [c('어린이', 1, 3), c('36.8%'), c('')],
        [c('청소년', 1, 2), c('25.8%')],
        [c('어른')],
      ]),
    ).toEqual(['어린이 | 청소년 | 어른', '56.8% | 36.8% | 25.8%']);
    // Figures side by side over their names are a table as it stands.
    expect(
      written([
        [c('120명'), c('40명')],
        [c('본관'), c('별관')],
      ]),
    ).toEqual(['120명 | 40명', '본관 | 별관']);
  });

  it('are left out when they say nothing, and are one line inside a cell', () => {
    expect(
      written([
        [c('가'), c('나')],
        [c(''), c('')],
      ]),
    ).toEqual(['가 | 나']);
    expect(
      inCell([
        [c('이름'), c('자리')],
        [c('가람'), c('3번')],
      ]),
    ).toBe('이름 / 자리 ; 가람 / 3번');
    // Read one after another, the columns a head stands over say nothing by its being repeated.
    expect(
      inCell([
        [c('구분', 1, 2), c('이용자', 3)],
        [c('어린이'), c('청소년'), c('어른')],
        [c('평일'), c('7'), c('7'), c('12')],
      ]),
    ).toBe('구분 / 이용자 ; 구분 / 어린이 / 청소년 / 어른 ; 평일 / 7 / 7 / 12');
  });
});

describe('a table set in a cell of a Hangul table', () => {
  it('is kept beside the text of its cell', () => {
    const [[box]] = exportedCells(
      '<table><tr><td><p>당직 명단</p><table><tr><td>이름</td><td>시간</td></tr><tr><td>가람</td><td>18시</td></tr></table></td></tr></table>',
    ) as [[ReturnType<typeof exportedCells>[0][0]]];
    expect(box.paras).toEqual(['당직 명단', '이름 / 시간 ; 가람 / 18시']);
    expect(tableRows(box.tables!.get(1)!)).toEqual([
      ['이름', '시간'],
      ['가람', '18시'],
    ]);
  });

  it('is a table of its own where its cell is as wide as the table round it', () => {
    const wide = { ...c('명단', 2), holds: true };
    const rows = [[c('구분'), c('값')], [c('날짜'), c('1일')], [wide], [c('비고'), c('없음')]];
    expect(apartAtBoxes(rows, (cell) => 'holds' in cell)).toEqual([rows.slice(0, 2), [[wide]], rows.slice(3)]);
    expect(apartAtBoxes(rows, () => false)).toEqual([rows]);
  });
});

describe('tables set one under another in one grid', () => {
  const rows = [
    [c('1. 본관', 7)],
    [c('구분', 3), c('책', 2), c('필름', 2)],
    [c('서고'), c('고정식', 2), c('99m²', 2), c('30m²', 2)],
    [c('서고'), c('이동식', 2), c('60m²', 2), c('20m²', 2)],
    [c('비고: 필름은 따로 둔다.', 7)],
    [c('2. 분관', 7)],
    [c('구분', 4), c('책', 1), c('필름', 2)],
    [c('서고', 2), c('고정식', 2), c('50m²', 1), c('10m²', 2)],
  ];

  it('are tables of their own, each with its title and its columns', () => {
    expect(tablesOf(rows)).toEqual([
      [
        ['1. 본관'],
        ['구분', '구분', '책', '필름'],
        ['서고', '고정식', '99m²', '30m²'],
        ['서고', '이동식', '60m²', '20m²'],
        ['비고: 필름은 따로 둔다.'],
      ],
      [['2. 분관'], ['구분', '구분', '책', '필름'], ['서고', '고정식', '50m²', '10m²']],
    ]);
  });

  it('stay one where the head said again has the same columns, or no title stands over it', () => {
    const said = (cell: TableCell) => cell.paras.join(' ');
    const again = [rows[0]!, rows[1]!, rows[2]!, rows[5]!, rows[1]!, rows[3]!];
    expect(apartAtHeads(again, said)).toEqual([again]);
    const bare = [rows[1]!, rows[2]!, rows[6]!, rows[7]!];
    expect(apartAtHeads(bare, said)).toEqual([bare]);
    expect(apartAtHeads([rows[0]!], said)).toEqual([[rows[0]!]]);
  });
});

describe('what a row is read under', () => {
  const rows = [
    '| 가람시 도서관 현황 |',
    '| 구분 | 회원 |',
    '| 1. 본관 |',
    '| 평일 | 120 |',
    '| 주말 | 80 |',
    '| 2. 별관 |',
    '| 평일 | 40 |',
  ];

  it('is the title of its table, the row that names its columns, and the row that names its section', () => {
    expect(headRows(rows)).toBe(2);
    expect(rowsAbove(rows, 4)).toEqual([0, 1, 2]);
    expect(rowsAbove(rows, 5)).toEqual([0, 1]);
    expect(rowsAbove(rows, 6)).toEqual([0, 1, 5]);
  });

  it('is found under a title too long to be said twice', () => {
    expect(
      headRows([
        '| 가람시와 별빛시가 함께 여는 도서관의 요일별 이용 현황표 | 〃 |',
        '| 구분 | 회원 |',
        '| 평일 | 120 |',
      ]),
    ).toBe(2);
  });

  it('goes with each part of a table that is cut', () => {
    const long = (n: number) => `| ${n}호실 | ${'열람석과 사물함이 있다. '.repeat(6)}|`;
    const lines = rowLines(['| 구분 | 시설 |', '| 1. 본관 |', ...Array.from({ length: 30 }, (_, i) => long(i + 1))]);
    const parts = segmentFile({ format: 'docx', lines, warnings: [] }, { maxTokens: 700 }).segments;
    expect(parts.length).toBeGreaterThan(1);
    for (const s of parts) {
      expect(s.text).toContain('| 구분 | 시설 |');
      expect(s.text).toContain('| 1. 본관 |');
    }
    for (const part of partsOf(lines.map((l) => l.text).join('\n'), 900))
      expect(part.text.startsWith('| 구분 | 시설 |\n| 1. 본관 |')).toBe(true);
  });
});

describe('a table right under another', () => {
  const two: Line[] = [
    { text: '현황은 다음과 같다.' },
    ...rowLines(
      [
        ['구분', '회원'],
        ['평일', '120'],
      ].map(rowLine),
    ),
    ...rowLines(
      [
        ['담당', '전화'],
        ['안내대', '1234'],
      ].map(rowLine),
    ),
  ];

  it('is told from it by an empty line', () => {
    const [passage] = segmentFile({ format: 'docx', lines: two, warnings: [] }).segments;
    expect(passage!.text).toContain('| 평일 | 120 |\n\n| 담당 | 전화 |');
  });

  it('is read under its own head', () => {
    const units = unitsOf(
      '| 구분 | 회원 |\n| 평일 | 120 |\n| 주말 | 80 |\n\n| 담당 | 전화 |\n| 안내대 | 1234 |\n| 서고 | 5678 |',
    );
    const given = bestLines(units, [0, 0, 0, 0, 0, 1], 24)!;
    expect(given).toContain('| 담당 | 전화 |');
    expect(given).toContain('| 서고 | 5678 |');
    expect(given).not.toContain('| 구분 | 회원 |');
  });
});

describe('the columns of a table whose rows are drawn unevenly', () => {
  it('stay those of its head, though its last column has no name', () => {
    expect(
      written([
        ['업무', '1월', '2월', '3월', '4월', '5월', '6월', ''].map((t) => c(t)),
        [c('설계'), c('기본', 2), c('실시'), c('', 3), c('')],
        [c('시공'), c('', 3), c('본공사', 3), c('')],
        [c('검사'), c('', 5), c('검사'), c('')],
        [c('인계'), c('', 5), c('인계'), c('')],
      ])[2],
    ).toBe('시공 |  |  |  | 본공사 | 본공사 | 본공사 | ');
  });

  it('keep two figures that share one apart', () => {
    const rows = written([
      [c('이름'), c('나이'), c('인원', 2)],
      ...Array.from({ length: 14 }, (_, i) => [c(`이름${i}`), c(String(20 + i)), c(String(i * 3), 2)]),
      [c('합계 남녀'), c('30'), c('12'), c('18')],
      [c('전체 남녀'), c('32'), c('14'), c('18')],
    ]);
    expect(rows.at(-2)).toBe('합계 남녀 | 30 | 12 / 18');
  });
});

describe('the boxes at the top of a form', () => {
  const list = [
    ['번호', '서가', '자리', '제목', '저자', '상태', '조치'].map((t) => c(t)),
    ...Array.from({ length: 9 }, (_, i) =>
      [String(i + 1), 'A', String(i), `책 ${i}`, `저자 ${i}`, '양호', '없음'].map((t) => c(t)),
    ),
  ];

  it('are said once where they share no column with the list under them', () => {
    // The boxes end in the middle of the columns of the list.
    const wide = list.map((row) => row.map((cell) => ({ ...cell, colSpan: 2 })));
    const rows = written([[c('점검 번호', 5), c('점검일', 4), c('담당', 5)], ...wide]);
    expect(rows[0]).toBe('점검 번호 | 점검일 | 담당');
    expect(rows[1]).toBe('번호 | 서가 | 자리 | 제목 | 저자 | 상태 | 조치');
    expect(rows.at(-1)).toBe('9 | A | 8 | 책 8 | 저자 8 | 양호 | 없음');
  });

  it('stay over the columns they are the head of', () => {
    const rows = written([[c('자리', 3), c('책', 2), c('점검', 2)], ...list]);
    expect(rows[0]).toBe('자리 | 자리 | 자리 | 책 | 책 | 점검 | 점검');
  });
});

describe('a row longer than a passage', () => {
  it('is cut, and the rows after it stay under the head of the table', () => {
    const long = '대관 신청을 받은 담당자는 시설의 상태와 일정을 확인하고 신청한 사람에게 결과를 알린다. '.repeat(120);
    const lines = rowLines(
      [
        ['번호', '질문', '답변'],
        ['1', '대관은 어떻게 합니까', long],
        ...Array.from({ length: 60 }, (_, i) => [String(i + 2), `질문 ${i + 2}`, `답변 ${i + 2}: 안내대에 문의한다.`]),
      ].map(rowLine),
    );
    const parts = segmentFile({ format: 'docx', lines, warnings: [] }, { maxTokens: 400 }).segments;
    const later = parts.filter((s) => /\| 답변 \d+: /.test(s.text));
    expect(later.length).toBeGreaterThan(1);
    for (const s of later) expect(s.text).toContain('| 번호 | 질문 | 답변 |');
    for (const s of later) expect(s.text.match(/\| 번호 \|/g)).toHaveLength(1);
  });

  it('is not said again before every part where a table is only the frame around a text', () => {
    const page = (n: number) =>
      `${n}쪽. 저장설비는 다른 설비와 거리를 두고 설치하며 그 둘레에 울타리를 친다. `.repeat(40);
    const lines = rowLines(
      [['■ 시설 기준 [별표 4]'], [page(1)], ...Array.from({ length: 6 }, (_, i) => [page(i + 2)])].map(rowLine),
    );
    const parts = segmentFile({ format: 'hwp', lines, warnings: [] }, { maxTokens: 700 }).segments;
    expect(parts.length).toBeGreaterThan(5);
    const said = parts.map((s) => s.text).join('\n');
    expect(said.match(/1쪽\./g)).toHaveLength(40);
    for (const s of parts) expect(s.text).toContain('[별표 4]');
  });
});
