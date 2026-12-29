/**
 * What an original holds is found, whatever its shape: the rows of a register beyond those its text shows, a cell
 * longer than a passage, the columns of a wide sheet and the last sheets of a large workbook, the lines under a list of contents, and the names and numbers a word processor counts itself
 * (parse/sheet.ts, parse/hwp.ts, segment/segmenter.ts). No model and no database.
 */
import { describe, expect, it } from 'vitest';
import { config } from '../src/config.ts';
import { words } from '../src/content/index.ts';
import { captionNumbered, withMark } from '../src/parse/hwp.ts';
import { parseCsv, parseXlsx } from '../src/parse/sheet.ts';
import type { Line, ParsedFile } from '../src/parse/types.ts';
import { alignSegments } from '../src/segment/align.ts';
import { segmentFile } from '../src/segment/segmenter.ts';
import { estimateTokens } from '../src/util/text.ts';
import { makeXlsx, makeZip } from './helpers/formats.ts';

const file = (lines: Line[], format = 'hwp'): ParsedFile => ({ format, lines, warnings: [] }) as unknown as ParsedFile;
const register = (n: number) => [
  ['관리번호', '품명', '보관 장소', '수량'],
  ...Array.from({ length: n }, (_, i) => [
    `가람-${String(i + 1).padStart(5, '0')}`,
    `접이식 의자 ${(i * 37) % 991}호`,
    `별관 ${(i % 7) + 1}층`,
    (i * 13) % 50,
  ]),
];

describe('the rows of a long sheet', () => {
  const parsed = parseXlsx(makeXlsx(register(5000), { name: '비품' }));
  const seg = segmentFile(parsed);
  // The rows a sheet shows are set aside to be found as well (tables/tally.ts); these are those it does not.
  const runs = seg.segments.filter((s) => s.kind === 'rows' && s.key.startsWith('rows:'));

  it('are all in some passage, each run under the row that names its columns', () => {
    const all = seg.segments.map((s) => s.text).join('\n');
    for (let i = 1; i <= 5000; i++) expect(all).toContain(`| 가람-${String(i).padStart(5, '0')} |`);
    expect(runs.length).toBeGreaterThan(50);
    for (const r of runs) {
      expect(r.text.startsWith('| 관리번호 | 품명 | 보관 장소 | 수량 |\n')).toBe(true);
      expect(estimateTokens(r.text)).toBeLessThan(700);
    }
  });

  it('are named by their numbers in the sheet, and nothing is written from them', () => {
    const { sheetRows, sheetTailRows } = config.parse;
    expect(
      runs[0]!.label.startsWith(
        words.parse
          .sheetRows('비품', sheetRows + 1, 0)
          .split('~')[0]!
          .split('–')[0]!,
      ),
    ).toBe(true);
    expect(runs.every((r) => !r.material)).toBe(true);
    // The rows shown at the foot are not kept twice.
    expect(runs.at(-1)!.text).not.toContain(`가람-0${5000 - sheetTailRows + 1}`);
    expect(parsed.warnings).toEqual([words.parse.sheetLong('비품', 5001, sheetRows, sheetTailRows)]);
    expect(parsed.stats?.rowsOmitted).toBeUndefined();
  });

  it('are read under the head of their own table, where the sheet holds several', () => {
    const { sheetRows, sheetTailRows } = config.parse;
    const rows = [
      ...register(sheetRows - 1),
      [],
      ['2분기 반납 현황'],
      ['회원', '반납일', '연체'],
      ...Array.from({ length: sheetTailRows + 40 }, (_, i) => [`회원 ${i + 1}`, `6월 ${(i % 30) + 1}일`, i % 9]),
    ];
    const both = segmentFile(parseXlsx(makeXlsx(rows, { name: '비품' }))).segments;
    const kept = both.filter((s) => s.kind === 'rows' && s.text.includes('| 회원 1 |'));
    expect(kept).toHaveLength(1);
    expect(kept[0]!.text.startsWith('| 2분기 반납 현황 |\n| 회원 | 반납일 | 연체 |\n')).toBe(true);
    const tail = both.find((s) => s.text.includes(`| 회원 ${sheetTailRows + 40} |`))!;
    expect(tail.text).toContain('| 회원 | 반납일 | 연체 |\n');
    expect(tail.text).not.toContain('| 관리번호 |');
  });

  it('stand in the order of the sheets, before the next one', () => {
    const at = seg.segments.map((s) => s.ordinal);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(new Set(at).size).toBe(at.length);
  });

  it('stay the passages they were when a row is put in among them', () => {
    const more = register(5000);
    more.splice(2500, 0, ['가람-새것', '이동식 칠판', '본관 1층', 1]);
    const next = segmentFile(parseXlsx(makeXlsx(more, { name: '비품' }))).segments.filter(
      (s) => s.kind === 'rows' && s.key.startsWith('rows:'),
    );
    const was = new Set(runs.map((r) => r.norm_hash));
    // The run the row is in, those whose ends moved with it, and the last, which gains the row pushed off the text.
    expect(next.filter((r) => !was.has(r.norm_hash)).length).toBeLessThan(8);
    const aligned = alignSegments(
      runs.map((r, i) => ({ id: `s${i}`, key: r.key, kind: r.kind, norm_hash: r.norm_hash, text: r.text })),
      next,
    );
    const same = aligned.matches.filter((m) => m.change === 'same').length;
    expect(same).toBeGreaterThan(next.length - 8);
  });

  it('of a comma-separated file are kept the same way', () => {
    const text = register(3000)
      .map((r) => r.join(','))
      .join('\n');
    const csv = segmentFile(parseCsv(new Uint8Array(Buffer.from(text)), 'csv'));
    const all = csv.segments.map((s) => s.text).join('\n');
    for (const i of [1, 999, 1000, 1001, 2345, 2990, 2991, 3000])
      expect(all).toContain(`| 가람-${String(i).padStart(5, '0')} |`);
  });
});

describe('the columns of a sheet wider than a table is written', () => {
  const wide = [
    ['성명', '부서', ...Array.from({ length: 178 }, (_, i) => `항목 ${i + 1}`)],
    ...Array.from({ length: 30 }, (_, r) => [
      `직원 ${r + 1}`,
      `가람 ${(r % 4) + 1}과`,
      ...Array.from({ length: 178 }, (_, i) => r * 1000 + i + 1),
    ]),
  ];

  it('are found beside the names of their rows, and the sheet says how many there are', () => {
    const parsed = parseXlsx(makeXlsx(wide, { name: '실적' }));
    const seg = segmentFile(parsed);
    const further = seg.segments.filter((s) => s.kind === 'rows' && s.key.startsWith('rows:'));
    const last = further.find((s) => s.text.includes('| 직원 30 |'))!;
    expect(last.text.split('\n')[0]).toMatch(/^\| 성명 \| 부서 \| 항목 99 \|.*\| 항목 178 \|$/);
    expect(last.text).toMatch(/\| 직원 30 \| 가람 2과 \| 29,?099 \|.*\| 29,?178 \|$/m);
    expect(last.label).toContain('CW');
    expect(last.label).toContain('FX');
    expect(parsed.lines.map((l) => l.text)).toContain(words.parse.sheetColumnsFound(80));
    // Nothing was left out, so nothing is reported as left out.
    expect(parsed.warnings).toEqual([]);
    expect(parsed.stats?.columnsOmitted).toBeUndefined();
  });

  it('are reported as not read where nothing is kept to be found', () => {
    const parsed = parseXlsx(makeXlsx(wide), { rows: 1000, tail: 10, columns: 100, cells: 200_000 });
    expect(parsed.stats?.columnsOmitted).toBe(80);
    expect(parsed.records).toBeUndefined();
  });
});

describe('the sheets that come after a workbook has used up its cells', () => {
  it('are read by their first rows, and the rest of them is found', () => {
    const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const rels = (body: string) =>
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;
    const months = Array.from({ length: 12 }, (_, m) => m + 1);
    const sheet = (m: number) =>
      `<worksheet><sheetData>${Array.from({ length: 200 }, (_, r) => `<row r="${r + 1}">${[r ? `${m}월 ${r}번째 건` : '건명', r ? `${m * 1000 + r}원` : '금액'].map((t, k) => `<c r="${'AB'[k]}${r + 1}" t="inlineStr"><is><t>${t}</t></is></c>`).join('')}</row>`).join('')}</sheetData></worksheet>`;
    const book = makeZip([
      {
        name: '_rels/.rels',
        data: rels(`<Relationship Id="r" Type="${REL}/officeDocument" Target="xl/workbook.xml"/>`),
      },
      {
        name: 'xl/workbook.xml',
        data: `<workbook xmlns:r="${REL}"><sheets>${months.map((m) => `<sheet name="${m}월" sheetId="${m}" r:id="r${m}"/>`).join('')}</sheets></workbook>`,
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        data: rels(months.map((m) => `<Relationship Id="r${m}" Type="${REL}/worksheet" Target="s${m}.xml"/>`).join('')),
      },
      ...months.map((m) => ({ name: `xl/s${m}.xml`, data: sheet(m) })),
    ]);
    const parsed = parseXlsx(book, { rows: 1000, tail: 10, columns: 100, cells: 1000, found: 50_000 });
    const all = segmentFile(parsed)
      .segments.map((s) => s.text)
      .join('\n');
    for (const m of months)
      for (const r of [1, 100, 199]) expect(all).toContain(`| ${m}월 ${r}번째 건 | ${m * 1000 + r}원 |`);
    expect(parsed.stats?.sheetsSkipped).toBeUndefined();
    // The last sheet is written about from its beginning and its end, not row by row.
    expect(parsed.lines.filter((l) => l.text.startsWith('| 12월 '))).toHaveLength(39);
  });
});

describe('a cell longer than a passage', () => {
  it('is read to its end and cut at the ends of its sentences', () => {
    const answer = Array.from(
      { length: 220 },
      (_, i) => `${i + 1}번째 안내로, 대관 신청은 사용일 ${i + 3}일 전까지 접수한다.`,
    ).join(' ');
    const parsed = parseXlsx(
      makeXlsx([
        ['질의', '답변'],
        ['대관 신청 기한', answer],
      ]),
    );
    const { segments } = segmentFile(parsed, { maxTokens: 600 });
    const all = segments.map((s) => s.text).join('\n');
    for (const i of [1, 60, 130, 220]) expect(all).toContain(`${i}번째 안내로, 대관 신청은 사용일 ${i + 2}일 전까지`);
    expect(Math.max(...segments.map((s) => s.tokens))).toBeLessThan(1300);
  });
});

describe('a list of contents', () => {
  const contents: Line[] = [
    { text: '별빛도서관 운영 현황' },
    { text: '목 차' },
    { text: 'Ⅰ. 일반 현황' },
    { text: 'Ⅱ. 추진 과제' },
  ];

  it('takes nothing of a report written in short lines with it', () => {
    const body = ['Ⅰ. 일반 현황', '□ 정원 12명', '□ 장서 8만 권', 'Ⅱ. 추진 과제', '□ 야간 개관', '□ 이동 도서관 2대'];
    const all = segmentFile(file([...contents, ...body.map((text) => ({ text }))]))
      .segments.map((s) => `${s.path.join(' ')} ${s.label} ${s.text}`)
      .join('\n');
    for (const line of body) expect(all).toContain(line.replace(/^□ /, ''));
  });

  it('takes nothing of the slides after its own', () => {
    const lines: Line[] = [
      ...contents.map((l) => ({ ...l, page: 1 })),
      { text: '정원 12명', page: 2 },
      { text: '장서 8만 권', page: 2 },
      { text: '야간 개관', page: 3 },
    ];
    const all = segmentFile(file(lines, 'pptx'))
      .segments.map((s) => s.text)
      .join('\n');
    for (const line of ['정원 12명', '장서 8만 권', '야간 개관']) expect(all).toContain(line);
  });
});

describe('what a word processor counts itself', () => {
  const printed = ['표 1 자료형', '그림 2. 구조도', '<표 3> 대관 요금(단위: 원)', '표 4 자료형'];

  it('gives a caption the number it is printed with', () => {
    expect(captionNumbered('표   자료형', printed)).toBe('표 1 자료형');
    expect(captionNumbered('그림 . 구조도', printed)).toBe('그림 2. 구조도');
    expect(captionNumbered('<표 > 대관 요금(단위: 원)', printed)).toBe('<표 3> 대관 요금(단위: 원)');
  });

  it('takes each printed line once, and leaves a caption alone that has its number or is not on the page', () => {
    const used = new Set<number>();
    expect(captionNumbered('표   자료형', printed, used)).toBe('표 1 자료형');
    expect(captionNumbered('표   자료형', printed, used)).toBe('표 4 자료형');
    expect(captionNumbered('표 7 요금표', printed)).toBe('표 7 요금표');
    expect(captionNumbered('표   없는 이름', printed)).toBe('표 없는 이름');
  });

  it('is not troubled by the signs a caption may hold', () => {
    expect(captionNumbered('표   비율 (%) [A-B] {x}|y/z^$.*+?\\', ['표 5 비율 (%) [A-B] {x}'])).toContain('표 5 비율');
    expect(captionNumbered('<그림 >a-b', ['<그림 9>a-b'])).toBe('<그림 9>a-b');
  });

  it('gives a paragraph the number of its style, and none to one numbered by hand', () => {
    const page = ['1. 대관 대상과 범위', '가. 신청 방법과 기한', '- 준비물 목록 안내', '1.1. 이용 시간 안내'];
    expect(withMark('대관 대상과 범위', page)).toBe('1. 대관 대상과 범위');
    expect(withMark('신청 방법과 기한', page)).toBe('가. 신청 방법과 기한');
    expect(withMark('준비물 목록 안내', page)).toBe('- 준비물 목록 안내');
    expect(withMark('1. 이용 시간 안내', page)).toBe('1. 이용 시간 안내');
    expect(withMark('쪽에 없는 문단입니다', page)).toBe('쪽에 없는 문단입니다');
    // A word before it on the page is no mark, though it is one letter.
    expect(withMark('부서장은 이를 알린다', ['각 부서장은 이를 알린다'])).toBe('부서장은 이를 알린다');
  });
});

describe('the tables of one sheet', () => {
  const lines = (rows: unknown[][]) =>
    parseXlsx(makeXlsx(rows as never, { name: '현황' })).lines.filter((l) => l.table);

  it('are told apart at an empty row under which columns are named', () => {
    const read = lines([
      ['구분', '회원', '대출'],
      ['본관', 120, 340],
      [],
      ['담당', '전화', '내선'],
      ['안내대', 1234, 10],
    ]);
    expect(read.filter((l) => l.begins).map((l) => l.text)).toEqual([
      '| 구분 | 회원 | 대출 |',
      '| 담당 | 전화 | 내선 |',
    ]);
  });

  it('are one where the rows after an empty row go on, each value under its column', () => {
    const read = lines([['구분', '회원', '비고', '대출'], ['본관', 120, '증축', 340], [], ['별관', 40, '', 90]]);
    expect(read.filter((l) => l.begins)).toHaveLength(1);
    expect(read.at(-1)!.text).toBe('| 별관 | 40 |  | 90 |');
  });
});
