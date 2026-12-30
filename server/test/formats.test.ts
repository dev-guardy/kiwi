/**
 * Every format taken in: how it is recognised, what reading it gives, what it reports as
 * lost (the extraction status), and the limits that keep a hostile file from holding the
 * worker. The fixtures are synthetic (test/fixtures/formats/README.md). Formats read
 * through LibreOffice are tested with a stub converter that hands back what LibreOffice
 * made of the fixture once, so no LibreOffice is needed here.
 */
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { config } from '../src/config.ts';
import { words } from '../src/content/index.ts';
import { readPoorly } from '../src/ingest/figures.ts';
import { processingState } from '../src/ingest/state.ts';
import { htmlLines, parseHtml } from '../src/parse/html.ts';
import { detectFormat, type FileFormat, parseFile, storable } from '../src/parse/index.ts';
import { parseIsolated } from '../src/parse/isolate.ts';
import { decodeWords, mailAttachments } from '../src/parse/mail.ts';
import { officeConvert } from '../src/parse/office.ts';
import { garbledFonts, garbledText } from '../src/parse/pdf.ts';
import {
  acceptedExtensions,
  acceptedName,
  FORMATS,
  formatList,
  formatSpec,
  sniffedMime,
} from '../src/parse/registry.ts';
import { formatNumber, general, parseCsv, parseXlsx, sniffDelimiter } from '../src/parse/sheet.ts';
import { extractionOf, failureOf } from '../src/parse/status.ts';
import { type Extraction, type Line, type ParsedFile, ParseFailure, UnsupportedFormat } from '../src/parse/types.ts';
import { segmentFile } from '../src/segment/segmenter.ts';
import { fixture, makeCompound, makeTextPdf, makeXlsx, makeZip, STUB_SOFFICE } from './helpers/formats.ts';

const texts = (lines: Line[]) => lines.map((l) => l.text);
const rows = (lines: Line[]) => lines.filter((l) => l.table).map((l) => l.text);
const limits = { rows: 10, tail: 3, columns: 4, cells: 100_000 };
const timed = async <T>(fn: () => Promise<T>) => {
  const t = performance.now();
  const value = await fn();
  return { value, ms: performance.now() - t };
};

// ───────────────────────── detection ─────────────────────────

describe('detection', () => {
  const expected: Array<[string, FileFormat]> = [
    ['sample.xlsx', 'xlsx'],
    ['sample.xls', 'xls'],
    ['sample.ods', 'ods'],
    ['sample-cp949.csv', 'csv'],
    ['sample.tsv', 'tsv'],
    ['sample.doc', 'doc'],
    ['sample.odt', 'odt'],
    ['sample.rtf', 'rtf'],
    ['sample.odp', 'odp'],
    ['sample.html', 'html'],
    ['sample.mht', 'mht'],
    ['sample.eml', 'eml'],
    ['sample.epub', 'epub'],
    ['sample.tiff', 'tiff'],
    ['scanned.pdf', 'pdf'],
    ['odd-text.pdf', 'pdf'],
    ['encrypted.pdf', 'pdf'],
    ['signature-only.hwp3', 'hwp3'],
    ['sample-hwpml.hwp', 'hwp'],
  ];
  it.each(expected)('recognises %s as %s, whatever it is called', (name, format) => {
    const data = fixture(name);
    expect(detectFormat(data, name)).toBe(format);
    // The bytes decide where the format has a signature; text formats go by their name.
    if (!['csv', 'tsv', 'html', 'mht', 'eml'].includes(format)) expect(detectFormat(data, 'renamed.bin')).toBe(format);
  });

  it('lists every format it can return in the registry, each with a reader', () => {
    const ids = new Set(FORMATS.map((f) => f.id));
    for (const [, format] of expected) expect(ids.has(format)).toBe(true);
    for (const f of FORMATS) expect(typeof f.parse).toBe('function');
    expect(new Set(FORMATS.map((f) => f.id)).size).toBe(FORMATS.length);
  });

  it('derives the accepted names from the registry', () => {
    const ext = acceptedExtensions();
    for (const e of [
      'pdf',
      'hwp',
      'hwpx',
      'docx',
      'doc',
      'odt',
      'rtf',
      'pptx',
      'ppt',
      'odp',
      'xlsx',
      'xls',
      'ods',
      'csv',
      'tsv',
      'html',
      'htm',
      'mht',
      'eml',
      'msg',
      'vtt',
      'srt',
      'epub',
      'md',
      'txt',
      'png',
      'jpg',
      'tif',
      'tiff',
      'zip',
    ])
      expect(ext).toContain(e);
    for (const e of ['exe', 'psd', 'numbers', '7z']) expect(ext).not.toContain(e);
    expect(acceptedName('규정.HWP')).toBe(true);
    expect(acceptedName('영상.mp4')).toBe(true);
    expect(acceptedName('그림.psd')).toBe(false);
    expect(acceptedName('확장자없음')).toBe(true);
    const listed = formatList();
    expect(listed.find((f) => f.id === 'doc')).toMatchObject({ converter: 'docx', extensions: ['doc', 'dot', 'wps'] });
    expect(listed.find((f) => f.id === 'zip')).toMatchObject({ container: 'archive', available: true });
  });

  it('reads HWPML, the XML form of 한글, by its root element whatever the name says', () => {
    const hwpml = new TextEncoder().encode(
      '<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE HWPML [\n\t<!ENTITY nbsp\t"&#160;">\n]>\n<HWPML Version="2.1"><HEAD SecCnt="1"/></HWPML>',
    );
    expect(detectFormat(hwpml, '도서관법(법률)(제19573호)(20240126).hwp')).toBe('hwp');
    expect(detectFormat(hwpml, '법률.hml')).toBe('hwp');
    expect(detectFormat(hwpml, '이름없음')).toBe('hwp');
    expect(acceptedName('법률.hml')).toBe(true);
    // Other XML named .hwp is what it is, not a document of 한글.
    expect(detectFormat(new TextEncoder().encode('<?xml version="1.0"?><rooms><room/></rooms>'), 'x.hwp')).toBe('xml');
  });

  it('tells the binary office formats apart by the streams in their container', () => {
    expect(detectFormat(makeCompound([['WordDocument', new Uint8Array(10)]]), 'x.doc')).toBe('doc');
    expect(detectFormat(makeCompound([['Workbook', new Uint8Array(10)]]), 'x.xls')).toBe('xls');
    expect(detectFormat(makeCompound([['Book', new Uint8Array(10)]]), 'old.xls')).toBe('xls');
    expect(detectFormat(makeCompound([['FileHeader', new Uint8Array(10)]]), 'misnamed.doc')).toBe('hwp');
    expect(detectFormat(makeCompound([['VisioDocument', new Uint8Array(10)]]), 'quay.vsd')).toBe('vsd');
    expect(detectFormat(makeCompound([['VisioDocument', new Uint8Array(10)]]), 'misnamed.doc')).toBe('vsd');
    // A letter of an old home office suite, which the converter reads as a Word file; by its name, for the streams are common.
    expect(detectFormat(makeCompound([['CONTENTS', new Uint8Array(10)]]), 'letter.wps')).toBe('doc');
    expect(detectFormat(makeCompound([['MN0', new Uint8Array(10)]]), 'letter.wps')).toBe('doc');
    expect(() => detectFormat(makeCompound([['EncryptedPackage', new Uint8Array(10)]]), 'a.docx')).toThrow(
      expect.objectContaining({ reason: 'encrypted' }),
    );
    expect(detectFormat(makeCompound([['__properties_version1.0', new Uint8Array(10)]]), 'mail.msg')).toBe('msg');
  });

  it('tells the ZIP-based formats apart by their parts, and takes any other ZIP as an archive', () => {
    const odf = (mime: string) =>
      makeZip([
        { name: 'mimetype', data: mime },
        { name: 'content.xml', data: '<x/>' },
      ]);
    expect(detectFormat(odf('application/vnd.oasis.opendocument.text'), 'a.zip')).toBe('odt');
    expect(detectFormat(odf('application/vnd.oasis.opendocument.spreadsheet'), 'a')).toBe('ods');
    expect(detectFormat(odf('application/vnd.oasis.opendocument.presentation'), 'a')).toBe('odp');
    expect(detectFormat(odf('application/epub+zip'), 'a')).toBe('epub');
    expect(detectFormat(odf('application/hwp+zip'), 'a')).toBe('hwpx');
    expect(detectFormat(makeXlsx([['a']]), 'report.bin')).toBe('xlsx');
    expect(detectFormat(makeZip([{ name: '규정/a.pdf', data: '%PDF-1.4' }]), '묶음.zip')).toBe('zip');
    expect(
      detectFormat(
        makeZip([
          { name: 'xl/workbook.bin', data: 'x' },
          { name: '[Content_Types].xml', data: 'spreadsheetml.' },
        ]),
        'a.xlsb',
      ),
    ).toBe('xlsb');
    const apple = makeZip([{ name: 'Index/Document.iwa', data: 'x' }]);
    expect(detectFormat(apple, '발표.key')).toBe('key');
    expect(detectFormat(apple, '보고.pages')).toBe('pages');
    // Its figures came out wrong through the converter: refused, with what to do instead.
    expect(() => detectFormat(apple, '예산.numbers')).toThrow(words.parse.saveAs('numbers', 'xlsx'));
  });

  it('refuses other archives by name, and binary data under a text name', () => {
    const cases: Array<[number[], string]> = [
      [[0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 4], '7z'],
      [[...Buffer.from('Rar!\x1a\x07\x01\x00', 'latin1')], 'RAR'],
      [[...Buffer.from('ALZ\x01\x0a\x00\x00\x00', 'latin1')], 'ALZ'],
      [[...Buffer.from('EGGA\x00\x01\x00\x00', 'latin1')], 'EGG'],
      [[...Buffer.from('MSCF\0\0\0\0', 'latin1')], 'CAB'],
    ];
    for (const [bytes, kind] of cases) {
      const data = new Uint8Array([...bytes, ...new Uint8Array(40)]);
      expect(() => detectFormat(data, 'a.bin')).toThrow(words.parse.archiveKind(kind));
    }
    const binary = new Uint8Array([0x41, 0x42, 0x00, 0x01, 0x02]);
    for (const name of ['a.txt', 'a.csv', 'a.html', 'a.eml'])
      expect(() => detectFormat(binary, name)).toThrow(expect.objectContaining({ reason: 'notText' }));
    expect(() => detectFormat(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]), 'movie.mp4')).toThrow(
      expect.objectContaining({ reason: 'format' }),
    );
  });

  it('knows a page or a mail without a name by how it begins', () => {
    expect(detectFormat(new Uint8Array(Buffer.from('<!DOCTYPE html><html><body>x</body></html>')), 'download')).toBe(
      'html',
    );
    expect(detectFormat(new Uint8Array(Buffer.from('From: a@b\r\nTo: c@d\r\nSubject: x\r\n\r\nbody')), 'message')).toBe(
      'eml',
    );
  });
});

// ───────────────────────── spreadsheets ─────────────────────────

describe("what a file's text may hold", () => {
  it('is kept without the characters a database cannot hold or a reader cannot see', async () => {
    expect(storable('제1조\u0000(목적)\u0007 이 \u009f내규는\t창고\n운영을 정한다.')).toBe(
      '제1조(목적) 이 내규는\t창고\n운영을 정한다.',
    );
    // Half of a surrogate pair that lost its other half is replaced; a whole pair is a character like any other.
    expect(storable('앞\ud83d뒤')).toBe('앞\ufffd뒤');
    expect(storable('앞\udc00뒤')).toBe('앞\ufffd뒤');
    expect(storable('창고 📦 점검')).toBe('창고 📦 점검');
    // Whatever the format: a text file with a NUL in the middle of a line is read without it.
    const parsed = await parseFile(
      new TextEncoder().encode('창고 운영 내규\n제1조(목적) 이 내규는 창\u0001고 운영에 필요한 사항을 정한다.\n'),
      'txt',
    );
    expect(parsed.lines.map((l) => l.text).join('\n')).toContain('이 내규는 창고 운영에 필요한 사항을 정한다.');
    expect(parsed.lines.every((l) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(l.text))).toBe(true);
  });
});

describe('spreadsheets', () => {
  it('reads an XLSX as the spreadsheet shows it: sheet headings, tables, merged cells, formats, notes', async () => {
    const { value: parsed, ms } = await timed(() => parseFile(fixture('sample.xlsx'), 'xlsx'));
    expect(ms).toBeLessThan(2000);
    expect(parsed.titleHint).toBe('2026 예산 집행 현황 (시험용)');
    expect(parsed.lines.filter((l) => l.heading).map((l) => l.text)).toEqual(['예산', '인원']);
    expect(texts(parsed.lines)).toContain('2026년 지점 예산 집행 현황 (시험용 가상 자료)');
    expect(rows(parsed.lines)).toEqual([
      '| 구분 | 항목 | 예산 | 집행 | 집행률 |',
      '| 동부 | 교육훈련 | 120,000,000 | 95,500,000 | 79.58% |',
      '| 동부 | 시설 | 80,000,000 | 40,000,000 | 50.00% |',
      '| 서부 | 장비정비 | 50,000,000원 | 12,500,000원 | 25.00% |',
      '| 합계 |  | 250,000,000 |  |  |',
      '| 기준일 | 2026-12-01 | 2026년 12월 1일 |',
      '| 지점 | 인원 | 상주 |',
      '| 제1시험지점 | 1234 | TRUE |',
      '| 제2시험지점 | 987.5 | FALSE |',
    ]);
    // The note under the table is a line of its own, not a row.
    expect(parsed.lines.find((l) => l.text.startsWith('※'))?.table).toBeUndefined();
    // The hidden sheet is not read, the empty one gives nothing, and both are said.
    expect(texts(parsed.lines).join(' ')).not.toContain('비밀 아님');
    expect(parsed.stats).toMatchObject({ sheetsHidden: 1, formulasUncomputed: 1 });
    expect(parsed.warnings).toEqual([words.parse.sheetsHidden(1), words.parse.formulasUncomputed(1)]);
    expect(extractionOf(parsed, undefined, { segments: 3, tokens: 200 })).toMatchObject({
      status: 'partial',
      reason: 'sheets_hidden',
      unit: 'sheet',
      at: { formulas_uncomputed: [1] },
    });
    // Every line says which sheet it is on: its place among the tabs a reader sees (the hidden one is not a tab, the empty one is).
    expect(parsed.lines.filter((l) => l.heading).map((l) => [l.text, l.page])).toEqual([
      ['예산', 1],
      ['인원', 3],
    ]);
    expect(parsed.lines.every((l) => l.page === 1 || l.page === 3)).toBe(true);
  });

  it('formats numbers as a spreadsheet does', () => {
    const cases: Array<[number, string, string]> = [
      [1234567.891, '#,##0', '1,234,568'],
      [1234567.891, '#,##0.00', '1,234,567.89'],
      [-1234.5, '#,##0;(#,##0)', '(1,235)'],
      [0.256, '0.0%', '25.6%'],
      [0.1 + 0.2, 'General', '0.3'],
      [46363, 'yyyy-mm-dd', '2026-12-07'],
      [46363, 'yyyy"년" m"월" d"일"', '2026년 12월 7일'],
      [46363.5, 'yyyy-mm-dd h:mm', '2026-12-07 12:00'],
      [46363.75, 'h:mm AM/PM', '6:00 PM'],
      [46363.75, '[$-412]h:mm AM/PM', '6:00 오후'],
      [46363, '[$-412]yyyy"년" mmmm d"일" dddd', '2026년 12월 7일 월요일'],
      [46363, 'yyyy.mm.dd(aaa)', '2026.12.07(월)'],
      [46363, 'mmm d, yyyy', 'Dec 7, 2026'],
      [1.5, '[h]:mm', '36:00'],
      [1234567, '#,##0,"천원"', '1,235천원'],
      [-1234567, '"₩"#,##0', '-₩1,234,567'],
      [1234567, '[$₩-412]#,##0', '₩1,234,567'],
      [12345.678, '0.00E+00', '1.23E+04'],
      [0, '#,##0;-#,##0;"-"', '-'],
      [123, '000000', '000123'],
      [5, '0.###', '5'],
      [1500, '[>=1000]#,##0,"K";0', '2K'],
    ];
    for (const [v, code, shown] of cases) expect(formatNumber(v, code), `${code}`).toBe(shown);
    expect(formatNumber(43831, 'yyyy-mm-dd', true)).toBe('2024-01-02');
    expect(general(123456789012345.67)).toBe('123456789012346');
  });

  it('reads CSV in CP949 and TSV with a byte order mark, quotes and line breaks in fields', async () => {
    const csv = await parseFile(fixture('sample-cp949.csv'), 'csv');
    // The record after the empty line goes on with the table, in its columns: nothing in it names columns of its own.
    expect(rows(csv.lines)).toEqual([
      '| 구분 | 예산(원) | 비고 |',
      '| 동부 | 1,200,000 | 쉼표, 포함 |',
      '| 서부 | 800000 | 줄 바꿈 |',
      '| 남부 | 650000 |  |',
    ]);
    const tsv = await parseFile(fixture('sample.tsv'), 'tsv');
    expect(rows(tsv.lines)).toEqual([
      '| 지점 | 인원 | 비고 |',
      '| 제1시험지점 | 120 | 따옴표 "안" 글자 |',
      '| 제2시험지점 | 95 |  |',
    ]);
  });

  it('finds the delimiter', () => {
    expect(sniffDelimiter('a;b;c\n1;2;3\n4;5;6\n', ',')).toBe(';');
    expect(sniffDelimiter('a|b\n1|2\n', ',')).toBe('|');
    expect(sniffDelimiter('"a,b";c\n"1,2";3\n', ',')).toBe(';');
    expect(sniffDelimiter('이름,값\n가,1\n', '\t')).toBe(',');
    const sep = parseCsv(new Uint8Array(Buffer.from('sep=;\n이름;값\n가;1\n')), 'csv', limits);
    expect(rows(sep.lines)).toEqual(['| 이름 | 값 |', '| 가 | 1 |']);
  });

  it('keeps the head and the tail of a long sheet, says how many rows are left out, and repeats the header', () => {
    const lines = ['번호,값', ...Array.from({ length: 50 }, (_, i) => `${i + 1},${(i + 1) * 10}`)].join('\n');
    const parsed = parseCsv(new Uint8Array(Buffer.from(lines)), 'csv', limits);
    expect(texts(parsed.lines)).toEqual([
      '| 번호 | 값 |',
      ...Array.from({ length: 9 }, (_, i) => `| ${i + 1} | ${(i + 1) * 10} |`),
      words.parse.sheetRowsOmitted(38),
      '| 번호 | 값 |',
      '| 48 | 480 |',
      '| 49 | 490 |',
      '| 50 | 500 |',
    ]);
    expect(parsed.stats).toEqual({ rowsOmitted: 38 });
    expect(parsed.warnings).toEqual([words.parse.sheetCut('CSV', 51, 13)]);
    const xlsx = parseXlsx(
      makeXlsx([['번호', '값'], ...Array.from({ length: 50 }, (_, i) => [i + 1, (i + 1) * 10])], { name: '목록' }),
      limits,
    );
    expect(texts(xlsx.lines)).toEqual(['목록', ...texts(parsed.lines)]);
    // The tab's name is the name of a part, never taken for the workbook's title (ingest/cover.ts).
    expect(xlsx.lines[0]).toMatchObject({ text: '목록', part: true });
    expect(xlsx.stats).toMatchObject({ rowsOmitted: 38 });
  });

  it('cuts wide tables to the column limit and says so', () => {
    const parsed = parseXlsx(
      makeXlsx([
        ['a', 'b', 'c', 'd', 'e', 'f'],
        [1, 2, 3, 4, 5, 6],
      ]),
      limits,
    );
    expect(rows(parsed.lines)).toEqual(['| a | b | c | d |', '| 1 | 2 | 3 | 4 |']);
    expect(parsed.stats?.columnsOmitted).toBe(2);
    expect(parsed.warnings).toEqual([words.parse.sheetColumnsCut('Sheet1', 6, 4)]);
  });

  it('reads a large sheet quickly and within its limits', async () => {
    const big = [
      'a,b,c,d',
      ...Array.from({ length: 200_000 }, (_, i) => `${i},항목 ${i},"따옴표, 안",${i * 1.5}`),
    ].join('\r\n');
    const { value: parsed, ms } = await timed(async () => parseCsv(new Uint8Array(Buffer.from(big)), 'csv'));
    const { sheetRows, sheetTailRows, sheetFoundRows } = config.parse;
    expect(parsed.stats?.rowsOmitted).toBe(200_001 - sheetRows - sheetTailRows - sheetFoundRows);
    expect(parsed.records?.[0]?.rows.length).toBe(sheetFoundRows);
    expect(parsed.lines.length).toBeLessThanOrEqual(config.parse.sheetRows + config.parse.sheetTailRows + 2);
    expect(ms).toBeLessThan(5000);
    const sheet = makeXlsx([['a', 'b'], ...Array.from({ length: 50_000 }, (_, i) => [i, `값 ${i}`])]);
    const read = await timed(async () => parseXlsx(sheet));
    // Every row of this one is either in the text or kept to be found.
    expect(read.value.stats?.rowsOmitted).toBeUndefined();
    expect(read.value.records?.[0]?.rows.length).toBe(50_001 - sheetRows - sheetTailRows);
    expect(read.ms).toBeLessThan(5000);
  });

  it('does not hang on a sheet whose rows never close', () => {
    const zip = makeZip([
      {
        name: '_rels/.rels',
        data: '<Relationships><Relationship Id="r" Type="x/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      },
      { name: 'xl/workbook.xml', data: '<workbook><sheets><sheet name="s" r:id="rId1"/></sheets></workbook>' },
      {
        name: 'xl/_rels/workbook.xml.rels',
        data: '<Relationships><Relationship Id="rId1" Type="x/worksheet" Target="worksheets/s.xml"/></Relationships>',
      },
      {
        name: 'xl/worksheets/s.xml',
        data: `<worksheet><sheetData>${'<row r="1"><c r="A1" t="inlineStr"><is><t>x'.repeat(50_000)}`,
        deflate: true,
      },
    ]);
    const t = performance.now();
    expect(() => parseXlsx(zip, limits)).not.toThrow();
    expect(performance.now() - t).toBeLessThan(3000);
  });
});

// ───────────────────────── web pages, mail, books ─────────────────────────

describe('HTML', () => {
  it('keeps the main text, lists, tables and pictures inside the file, and drops the rest', async () => {
    const parsed = await parseFile(fixture('sample.html'), 'html');
    expect(parsed.titleHint).toBe('2026년 동계 시험 훈련 안내');
    expect(texts(parsed.lines)).toEqual([
      '2026년 동계 시험 훈련 안내',
      '이 문서는 시험용 가상 공지입니다.',
      '실제 지점과 관계가 없습니다.',
      '1. 일정',
      '1) 집결: 12월 7일',
      '2) 훈련: 12월 8일 ~ 10일',
      '- 준비물: 방한복',
      '- 비고: 없음',
      '표 1. 참가 인원',
      '| 구분 | 지점 | 인원 |',
      '| 동부 | 시험1지점 | 120 |',
      '| 동부 | 시험2지점 | 95 |',
      '| 서부 | 미정 | 미정 |',
      '훈련 지역 약도',
      '코드 1줄',
      '코드 2줄',
    ]);
    expect(parsed.lines.filter((l) => l.heading).map((l) => [l.heading, l.text])).toEqual([
      [1, '2026년 동계 시험 훈련 안내'],
      [2, '1. 일정'],
    ]);
    expect(parsed.lines.find((l) => l.figure)?.figure).toMatchObject({
      mime: 'image/png',
      width: 160,
      height: 100,
      caption: '훈련 지역 약도',
    });
    // The picture and the frame that live elsewhere are counted, never fetched.
    expect(parsed.stats).toEqual({ remoteSkipped: 2 });
    expect(extractionOf(parsed, undefined, { segments: 2, tokens: 120 })).toMatchObject({
      status: 'partial',
      reason: 'remote_skipped',
    });
  });

  it('reads a page without marked main content minus its navigation, in its declared encoding', async () => {
    // EUC-KR bytes for 제목, 메뉴, 본문 & 내용, 주소: the page as an older Korean site serves it.
    const euc = (hex: string) => Buffer.from(hex, 'hex').toString('latin1');
    const page = `<html><head><meta http-equiv="Content-Type" content="text/html; charset=euc-kr"><title>${euc('c1a6b8f1')}</title></head><body><div id="gnb">${euc('b8deb4ba')}</div><div class="content"><p>${euc('babbb9ae202620b3bbbfeb')}&nbsp;&#54620;&#xAE00;</p></div><div id="footer">${euc('c1d6bcd2')}</div></body></html>`;
    const parsed = await parseHtml(new Uint8Array(Buffer.from(page, 'latin1')));
    expect(texts(parsed.lines)).toEqual(['본문 & 내용 한글']);
    expect(parsed.titleHint).toBe('제목');
    // Saved again as UTF-8 with the old declaration left in: the bytes win.
    const resaved = await parseHtml(
      new Uint8Array(Buffer.from('<meta charset="euc-kr"><p>다시 저장한 쪽</p>', 'utf-8')),
    );
    expect(texts(resaved.lines)).toEqual(['다시 저장한 쪽']);
    // Declared "unicode" and holding a letter to a byte: whatever can be read of the declaration is not UTF-16.
    const plain = await parseHtml(
      new Uint8Array(Buffer.from('<meta charset="unicode"><p>Harbour rules</p>', 'latin1')),
    );
    expect(texts(plain.lines)).toEqual(['Harbour rules']);
  });

  it('survives what browsers survive: unclosed tags, stray end tags, deep nesting', async () => {
    const r = await htmlLines('<p>하나<p>둘</span><ul><li>셋<li>넷</ul><table><tr><td>a<td>b<tr><td>c<td>d</table>');
    expect(texts(r.lines)).toEqual(['하나', '둘', '- 셋', '- 넷', '| a | b |', '| c | d |']);
    const script = await htmlLines('<script type="x">var a = "</scripted>";</script language><p>스크립트 다음 글</p>');
    expect(texts(script.lines)).toEqual(['스크립트 다음 글']);
    const t = performance.now();
    // End tags that never end, brackets that never close, dots that lead nowhere: each looked for once.
    await htmlLines(`<p>앞 글</p><script>${'</script '.repeat(20_000)}`);
    for (const said of ['<', '부칙 <', '···· ', '.'])
      segmentFile({
        format: 'html',
        warnings: [],
        lines: (await htmlLines(`<p>${said.repeat(30_000)}</p>`)).lines,
      });
    const deep = await htmlLines(`${'<div>'.repeat(100_000)}깊은 글${'</div>'.repeat(100_000)}`);
    expect(texts(deep.lines)).toEqual(['깊은 글']);
    expect(performance.now() - t).toBeLessThan(5000);
  });
});

describe('mail', () => {
  it('reads a mail: subject, who and when, the HTML body with its own pictures, the names of its attachments', async () => {
    const parsed = await parseFile(fixture('sample.eml'), 'eml');
    expect(parsed.titleHint).toBe('시험 메일: 동계 훈련 일정 안내');
    expect(texts(parsed.lines)).toEqual([
      '시험 메일: 동계 훈련 일정 안내',
      '보낸 사람: 홍길동 <sender@example.invalid>',
      '받는 사람: 시험 수신자 <to@example.invalid>',
      '참조: cc@example.invalid',
      '보낸 날짜: Mon, 7 Dec 2026 09:30:00 +0900',
      '안녕하세요. 시험 메일 본문입니다.',
      '| 항목 | 내용 |',
      '| 장소 | 시험장 |',
      '약도',
      '첨부 파일: 계획서.txt',
    ]);
    expect(parsed.lines.find((l) => l.figure)?.figure).toMatchObject({ width: 160, height: 100 });
    expect(parsed.stats).toEqual({ remoteSkipped: 1 });
  });

  it('hands the attachments over as files of their own, without signatures or pictures the body shows', () => {
    const files = mailAttachments(fixture('sample.eml'));
    expect(files.map((f) => f.name)).toEqual(['계획서.txt']);
    expect(Buffer.from(files[0]!.data).toString('utf-8')).toContain('시험용 계획서');
  });

  it('decodes encoded words, joining a character split between two of them', () => {
    const bytes = Buffer.from('한글', 'utf-8');
    const split = `=?utf-8?B?${bytes.subarray(0, 4).toString('base64')}?= =?utf-8?B?${bytes.subarray(4).toString('base64')}?=`;
    expect(decodeWords(split)).toBe('한글');
    expect(decodeWords('=?ks_c_5601-1987?B?x9Gx2w==?= 제목')).toBe('한글 제목');
    expect(decodeWords('=?UTF-8?Q?=ED=95=9C_=EA=B8=80?=')).toBe('한 글');
  });

  it('reads at most so many parts of a mail, and counts the rest', async () => {
    const limits = config.parse as { mailParts: number };
    const before = limits.mailParts;
    limits.mailParts = 3;
    try {
      const parts = Array.from(
        { length: 6 },
        (_, i) => `--b\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n부분 ${i + 1}\r\n`,
      ).join('');
      const mail = `From: a@example.invalid\r\nSubject: =?utf-8?B?${Buffer.from('많은 부분').toString('base64')}?=\r\nContent-Type: multipart/mixed; boundary="b"\r\n\r\n${parts}--b--\r\n`;
      const parsed = await parseFile(new Uint8Array(Buffer.from(mail)), 'eml');
      // The mail itself and two of its parts are read; four parts are not.
      expect(parsed.stats).toEqual({ partsSkipped: 4 });
      expect(texts(parsed.lines)).toContain('부분 1');
      expect(extractionOf(parsed, undefined, { segments: 1, tokens: 20 })).toMatchObject({
        status: 'partial',
        reason: 'parts_skipped',
      });
    } finally {
      limits.mailParts = before;
    }
  });

  it('reads a saved web page (MHT) with the pictures saved in it', async () => {
    const parsed = await parseFile(fixture('sample.mht'), 'mht');
    expect(texts(parsed.lines)).toEqual(['저장된 페이지', '웹 보관 파일의 본문입니다.', '보관된 그림']);
    expect(parsed.titleHint).toBe('저장된 페이지');
    expect(parsed.media?.size).toBe(1);
  });
});

describe('EPUB', () => {
  it('reads the chapters in spine order with the book’s own pictures', async () => {
    const parsed = await parseFile(fixture('sample.epub'), 'epub');
    expect(parsed.titleHint).toBe('시험 교범 (가상)');
    // Its name stands over its text, though no chapter prints it.
    expect(parsed.lines[0]).toMatchObject({ text: '시험 교범 (가상)', heading: 1 });
    expect(texts(parsed.lines)).toEqual([
      '시험 교범 (가상)',
      '제1장 총칙',
      '이 교범은 시험용이다.',
      '그림 1-1 구성도',
      '제2장 절차',
      '절차는 다음과 같다.',
    ]);
    expect(parsed.media?.size).toBe(1);
  });
});

// ───────────────────────── PDFs that are not text ─────────────────────────

describe('PDFs without usable text', () => {
  it('sends every page of a scanned PDF to the vision model as a page to read', async () => {
    const parsed = await parseFile(fixture('scanned.pdf'), 'pdf');
    expect(parsed.lines.length).toBe(2);
    expect(parsed.lines.map((l) => [l.page, l.figure?.scan])).toEqual([
      [1, true],
      [2, true],
    ]);
    // Unread, it is not a document with no text: it needs reading.
    expect(extractionOf(parsed, undefined, { segments: 0, tokens: 0 })).toMatchObject({
      status: 'needs_ocr',
      reason: 'scans_unread',
      counts: { pages: 2, pages_scanned: 2, pages_unread: 2 },
      unit: 'page',
      at: { pages_scanned: [1, 2], pages_unread: [1, 2] },
    });
    expect(
      extractionOf(parsed, { scansRead: 2, scansUnread: 0, unread: 0, failed: 0 }, { segments: 4, tokens: 600 }),
    ).toMatchObject({ status: 'ok' });
  });

  it('reads a page whose text is garbled, or drawn as outlines, from its picture, and keeps good pages as text', async () => {
    const parsed = await parseFile(fixture('odd-text.pdf'), 'pdf');
    expect(parsed.lines.filter((l) => l.figure?.scan).map((l) => l.page)).toEqual([1, 3]);
    expect(parsed.lines.filter((l) => !l.figure).map((l) => [l.page, l.text.trim()])).toEqual([
      [2, 'This page has ordinary text that extracts cleanly.'],
      [2, 'It stays as text.'],
    ]);
    expect(parsed.stats).toMatchObject({ pagesGarbled: 2, at: { pages_garbled: [1, 3] } });
    expect(parsed.warnings).toContain(words.parse.pdfGarbled(2));
  });

  it('reads a page set in two columns down each column, and keeps one-column pages as they were', async () => {
    const words8 = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel'];
    const sentence = (i: number, n: number) => Array.from({ length: n }, (_, k) => words8[(i + k) % 8]).join(' ');
    const single = Array.from({ length: 20 }, (_, i) => ({
      x: 60,
      y: 780 - i * 16,
      text: `Line ${i + 1}: ${sentence(i, 12)}`,
    }));
    // A title and an abstract across the page, then two columns, then a footer across: as papers are set.
    const paper = [
      { x: 60, y: 800, text: 'A Study of Docks and Parking' },
      { x: 60, y: 780, text: `Abstract: ${sentence(0, 14)}` },
      { x: 60, y: 766, text: sentence(2, 15) },
      ...Array.from({ length: 20 }, (_, i) => [
        { x: 50, y: 730 - i * 16, text: `Left ${i + 1} ${sentence(i, 6)}` },
        { x: 315, y: 730 - i * 16, text: `Right ${i + 1} ${sentence(i + 3, 6)}` },
      ]).flat(),
      { x: 200, y: 40, text: 'Working note 2026-03, page 2 of 3' },
    ];
    // Labels beside values, as on a form: read across, as meant.
    const form = Array.from({ length: 15 }, (_, i) => [
      { x: 50, y: 780 - i * 20, text: `Field ${i + 1}` },
      { x: 320, y: 780 - i * 20, text: `Value ${sentence(i, 5)}` },
    ]).flat();
    const parsed = await parseFile(makeTextPdf([single, paper, form]), 'pdf');
    const page = (n: number) => parsed.lines.filter((l) => l.page === n).map((l) => l.text.trim());
    expect(page(1)).toEqual(single.map((l) => l.text));
    const two = page(2);
    expect(two.slice(0, 3)).toEqual(['A Study of Docks and Parking', `Abstract: ${sentence(0, 14)}`, sentence(2, 15)]);
    expect(two.slice(3, 23)).toEqual(Array.from({ length: 20 }, (_, i) => `Left ${i + 1} ${sentence(i, 6)}`));
    expect(two.slice(23, 43)).toEqual(Array.from({ length: 20 }, (_, i) => `Right ${i + 1} ${sentence(i + 3, 6)}`));
    expect(two[43]).toBe('Working note 2026-03, page 2 of 3');
    expect(page(3)[0]).toMatch(/^Field 1\s+Value/);
    // Read in its order, the page is not reported.
    expect(parsed.stats?.pagesOrderUncertain).toBeUndefined();
    expect(extractionOf(parsed, undefined, { segments: 3, tokens: 900 })).toMatchObject({ status: 'ok' });
  });

  it('reads a sidebar beside the text down each, as a report sets its first page', async () => {
    const facts = [
      'Rating Buy',
      'Target price W48,000',
      'Current price W36,250',
      'Upside 32.4%',
      'Market cap (Wbn) 435',
      'Free float (%) 61.5',
      'Beta (12M) 1.21',
      '52-week high (W) 41,800',
      '52-week low (W) 22,650',
      'Foreign ownership 7.2%',
      'Shares (mn) 12.0',
      'Avg. turnover (Wbn) 3',
    ];
    const words8 = ['charger', 'demand', 'scooter', 'capacity', 'plant', 'growth', 'margin', 'order'];
    const sentence = (i: number) =>
      `${i + 1}. The ${Array.from({ length: 7 }, (_, k) => words8[(i + k) % 8]).join(' ')} rises`;
    // The sidebar set to a spacing of its own (14 pt), the text to its own (16 pt), as reports set them.
    const page = [
      ...facts.map((text, i) => ({ x: 40, y: 760 - i * 14, text })),
      ...Array.from({ length: 14 }, (_, i) => ({ x: 215, y: 760 - i * 16, text: sentence(i) })),
    ];
    const parsed = await parseFile(makeTextPdf([page]), 'pdf');
    expect(parsed.lines.map((l) => l.text.trim())).toEqual([
      ...facts,
      ...Array.from({ length: 14 }, (_, i) => sentence(i)),
    ]);
  });

  it('reads two tables side by side one after the other', async () => {
    const left = Array.from({ length: 8 }, (_, i) => ({
      x: 50,
      y: 760 - i * 16,
      text: `Revenue${i} 32,766 66,193 97,147 230,341`,
    }));
    const right = Array.from({ length: 8 }, (_, i) => ({
      x: 320,
      y: 760 - i * 16,
      text: `Assets${i} 30,468 42,279 68,921 166,387`,
    }));
    const parsed = await parseFile(makeTextPdf([[...left, ...right]]), 'pdf');
    expect(parsed.lines.map((l) => l.text.split(' ')[0])).toEqual([...left, ...right].map((l) => l.text.split(' ')[0]));
    expect(parsed.stats?.pagesOrderUncertain).toBeUndefined();
  });

  it('says which pages it cannot tell how to read: text beside numbers that have no labels', async () => {
    const rows = Array.from({ length: 10 }, (_, i) => [
      { x: 50, y: 760 - i * 16, text: `The segment grew in quarter ${i + 1} as orders came in` },
      {
        x: 320,
        y: 760 - i * 16,
        text: `${i + 10}.5 ${i + 20}.1 ${i + 30}.7 ${i + 40}.2 ${i + 50}.9 ${i + 60}.3 ${i + 70}.4 ${i + 80}.6 ${i + 90}.8`,
      },
    ]).flat();
    // A title across the page: one page with a gap down the middle, not two pages printed side by side.
    const title = {
      x: 50,
      y: 800,
      text: 'Segment results by quarter, with the figures for each quarter beside the text',
    };
    const parsed = await parseFile(makeTextPdf([[title, ...rows]]), 'pdf');
    expect(parsed.stats).toMatchObject({ pagesOrderUncertain: 1, at: { pages_order_uncertain: [1] } });
    expect(parsed.warnings).toContain(words.parse.pdfOrderUncertain([1]));
    // Read across, as before: each line with the numbers beside it.
    expect(parsed.lines[1]!.text).toMatch(/quarter 1 .*10\.5/);
    expect(extractionOf(parsed, undefined, { segments: 3, tokens: 900 })).toMatchObject({
      status: 'ok',
      counts: { pages_order_uncertain: 1 },
      at: { pages_order_uncertain: [1] },
    });
  });

  it('tells a sheet set across its whole width from those with two pages on them', async () => {
    const two = (n: number) =>
      Array.from({ length: 12 }, (_, i) => [
        { x: 50, y: 540 - i * 16, text: `Page ${n * 2 - 1} line ${i + 1} of the first page, of which there are many` },
        { x: 460, y: 540 - i * 16, text: `Page ${n * 2} line ${i + 1} of the second page, of which there are many` },
      ]).flat();
    // An appendix as wide as the sheet, each of its lines printed in two runs that meet near the middle.
    const across = Array.from({ length: 12 }, (_, i) => [
      { x: 170, y: 540 - i * 16, text: `Form ${i + 1}: the applicant writes here the reason for the` },
      { x: 402, y: 540 - i * 16, text: `leave that is asked for, and signs under it ${i + 1}` },
    ]).flat();
    const parsed = await parseFile(makeTextPdf([two(1), two(2), two(3), two(4), across], { landscape: true }), 'pdf');
    expect(parsed.warnings).toContain(words.parse.pdfSeveralUp(2));
    const lines = parsed.lines.map((l) => l.text);
    const at = (text: string) => lines.findIndex((l) => l.startsWith(text));
    expect(at('Page 1 line 9 of')).toBeGreaterThan(-1);
    expect(at('Page 1 line 9 of')).toBeLessThan(at('Page 2 line 3 of'));
    expect(lines).toContain(
      'Form 7: the applicant writes here the reason for the leave that is asked for, and signs under it 7',
    );
  });

  it('does not take a list and its figures, set apart without rules, for two pages side by side', async () => {
    const list = (landscape: boolean) => {
      const [x, top] = landscape ? [440, 540] : [310, 760];
      const rows = Array.from({ length: 14 }, (_, i) => [
        { x: 50, y: top - i * 18, text: `Harbour lamp no. ${i + 1}` },
        { x, y: top - i * 18, text: `${i + 3},500 won` },
      ]).flat();
      return parseFile(makeTextPdf([rows], { landscape }), 'pdf');
    };
    for (const parsed of [await list(false), await list(true)]) {
      expect(parsed.warnings).toEqual([]);
      expect(parsed.lines.map((l) => l.text.replace(/\s+/g, ' '))).toContain('Harbour lamp no. 5 7,500 won');
    }
  });

  it('does not take slides with two boxes side by side for sheets with two pages on them', async () => {
    const boxes = (n: number) => [
      { x: 50, y: 800, text: `Slide ${n}` },
      ...Array.from({ length: 8 }, (_, i) => [
        { x: 50, y: 500 - i * 16, text: `Left ${n}.${i + 1} says` },
        { x: 320, y: 500 - i * 16, text: `Right ${n}.${i + 1} says` },
      ]).flat(),
    ];
    const text = (n: number) =>
      Array.from({ length: 13 }, (_, i) => [
        { x: 50, y: 760 - i * 16, text: `Point ${n}.${i + 1}: orders came in faster than the plants` },
        { x: 268, y: 760 - i * 16, text: `could build, and prices rose with them` },
      ]).flat();
    const slides = [boxes(1), boxes(2), boxes(3), text(4), boxes(5), boxes(6), boxes(7), text(8), boxes(9), text(10)];
    const parsed = await parseFile(makeTextPdf([...slides, boxes(11), boxes(12)]), 'pdf');
    expect(parsed.lines.map((l) => l.text)).toContain(
      'Point 8.7: orders came in faster than the plants could build, and prices rose with them',
    );
  });

  it('keeps a running header with a gap in it out of the columns', async () => {
    const page = (n: number) => [
      { x: 50, y: 815, text: 'SECTOR UPDATE' },
      { x: 480, y: 815, text: 'Autos' },
      ...Array.from({ length: 12 }, (_, i) => [
        { x: 50, y: 740 - i * 16, text: `Left ${n}.${i + 1} words of the left column here` },
        { x: 315, y: 740 - i * 16, text: `Right ${n}.${i + 1} words of the right column here` },
      ]).flat(),
      // A line across the page below the columns: the page is one page in columns, not two pages side by side.
      {
        x: 50,
        y: 300,
        text: `Summary of part ${['one', 'two', 'three', 'four'][n - 1]}: the two columns above are read one after the other, left first.`,
      },
    ];
    const parsed = await parseFile(makeTextPdf([1, 2, 3, 4].map(page)), 'pdf');
    expect(parsed.lines.some((l) => /SECTOR|Autos/.test(l.text))).toBe(false);
    expect(parsed.stats?.furniture).toEqual(expect.arrayContaining([expect.stringMatching(/^SECTOR UPDATE\s+Autos$/)]));
    expect(parsed.lines.filter((l) => l.page === 1).map((l) => l.text.split(' ')[0])).toEqual([
      ...Array(12).fill('Left'),
      ...Array(12).fill('Right'),
      'Summary',
    ]);
  });

  it('gives each cell its own text when one run is printed across a ruling between cells', async () => {
    // Two columns ruled at x = 104; "2026-Q1 2,003" is one run reaching from the first cell into the second.
    const x = [60, 104, 200, 260];
    const y = [700, 680, 660, 640];
    const rules: Array<[number, number, number, number]> = [
      ...y.map((v): [number, number, number, number] => [x[0]!, v, x[3]!, v]),
      ...x.map((v): [number, number, number, number] => [v, y[0]!, v, y[3]!]),
    ];
    const text = [
      { x: 64, y: 686, text: 'Quarter' },
      { x: 108, y: 686, text: 'Towed (count)' },
      { x: 204, y: 686, text: 'Fees' },
      { x: 64, y: 666, text: '2026-Q1 2,003' },
      { x: 204, y: 666, text: '60.1' },
      { x: 64, y: 646, text: '2026-Q2' },
      { x: 108, y: 646, text: '2,404' },
      { x: 204, y: 646, text: '72.1' },
    ];
    const parsed = await parseFile(makeTextPdf([text], { rules: [rules] }), 'pdf');
    expect(parsed.lines.filter((l) => l.table).map((l) => l.text)).toEqual([
      '| Quarter | Towed (count) | Fees |',
      '| 2026-Q1 | 2,003 | 60.1 |',
      '| 2026-Q2 | 2,404 | 72.1 |',
    ]);
  });

  it('reads a chart drawn with grid lines as a picture, not as a table', async () => {
    // A chart's grid: lines across at each tick, the value labels sitting on the lines, and two upright edges.
    const ticks = [700, 670, 640, 610, 580];
    const rules: Array<[number, number, number, number]> = [
      ...ticks.map((y): [number, number, number, number] => [100, y, 400, y]),
      [100, 580, 100, 700],
      [250, 580, 250, 700],
      [400, 580, 400, 700],
    ];
    const labels = ticks.map((y, i) => ({ x: 104, y: y - 3.5, text: String((4 - i) * 25) }));
    const text = [
      { x: 60, y: 760, text: 'Figure 3. Monthly rides, thousand' },
      ...labels,
      { x: 60, y: 540, text: 'Rides grew in every month of the half year.' },
    ];
    const parsed = await parseFile(makeTextPdf([text], { rules: [rules] }), 'pdf');
    expect(parsed.lines.some((l) => l.table && !l.figure)).toBe(false);
    const figure = parsed.lines.find((l) => l.figure);
    expect(figure?.figure?.caption).toMatch(/100 75 50 25 0/);
    // Its words are the picture's, not lines of text; the text around it stays.
    expect(parsed.lines.filter((l) => !l.figure).map((l) => l.text.trim())).toEqual([
      'Figure 3. Monthly rides, thousand',
      'Rides grew in every month of the half year.',
    ]);
  });

  it('reads many small ruled boxes with a word or two each as a diagram, not as tables', async () => {
    const box = (x: number, y: number): Array<[number, number, number, number]> => [
      [x, y, x + 80, y],
      [x, y + 30, x + 80, y + 30],
      [x, y, x, y + 30],
      [x + 40, y, x + 40, y + 30],
      [x + 80, y, x + 80, y + 30],
    ];
    const at = [
      [80, 600],
      [220, 600],
      [360, 600],
      [220, 500],
    ] as const;
    const rules = at.flatMap(([x, y]) => box(x, y));
    const words4 = ['Camera', 'Planner', 'Motor', 'Sensor'];
    const text = [
      { x: 60, y: 760, text: 'How the robot decides' },
      ...at.map(([x, y], i) => ({ x: x + 4, y: y + 10, text: words4[i]! })),
    ];
    const parsed = await parseFile(makeTextPdf([text], { rules: [rules] }), 'pdf');
    expect(parsed.lines.some((l) => l.table && !l.figure)).toBe(false);
    expect(parsed.lines.find((l) => l.figure)?.figure?.caption).toMatch(/Camera.*Planner.*Motor.*Sensor/);
  });

  it('judges garbled text by its characters', () => {
    expect(garbledText('이 쪽의 글자는 정상적으로 추출된 한국어 문장입니다.')).toBe(false);
    expect(garbledText('ÀÌ ÂÊÀÇ ±ÛÀÚ´Â ¹®ÀÚÇ¥ ¾øÀÌ ³Ö¾îÁ® ±úÁ® ³ª¿É´Ï´Ù.')).toBe(true);
    expect(garbledText('')).toBe(true);
    expect(garbledText('Les élèves étudièrent à l’école pendant l’été, déjà fatigués.')).toBe(false);
    expect(garbledText('ÇÑ±Û')).toBe(false);
    // Letters that all stand the same distance from the ones printed: a font that gives the numbers of its glyphs.
    const said =
      'The keeper lights the lamp an hour before the sun sets and writes the hour in the book of the harbour.';
    expect(garbledText(said.replace(/[A-Za-z]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 31)))).toBe(true);
    expect(garbledText(said)).toBe(false);
    expect(garbledText(`${'OO/XX OO/XX '.repeat(12)}${'등대 점검 결과를 이와 같이 적는다. '.repeat(12)}`)).toBe(false);
  });

  it('judges garbled a map that scattered glyphs over unused scripts and symbols, and not text with bullets or in several scripts', () => {
    // A slide's text layer read through a font whose map sends glyph numbers to arbitrary code points.
    expect(garbledText('ⲏፏէ ϴὓ Ἳᄔ 3 ೛᜷᭧#ೣ☐↷⚀#⬓૛♫Ꮏ/#┇㑏#⚀ᠻ#⛟ᢸ☟#㐳㒀#❋⛰# ệဃ : Bloomberg, NH ⥣ệ⃔Ӄ უᡓ▏ᐯᒷ')).toBe(true);
    // A government report's boxes and circles, a Japanese sentence in three scripts, Greek in a formula, Hindi.
    expect(
      garbledText(
        '□ (국가채무) 국가채무비율은 ‘27년 50%대 중반 수준으로 관리 ○ 증가폭은 다소 증가 ● 이후 매년 감소 ※ 연도별 증가폭',
      ),
    ).toBe(false);
    expect(
      garbledText('経済成長率は2024年に2.9%へ鈍化するとIMFは予測しているが、インフレは落ち着く見込みである。'),
    ).toBe(false);
    expect(
      garbledText('The variance σ² and the mean μ of the sample give the interval α = 0.05 for β coefficients.'),
    ).toBe(false);
    expect(garbledText('भारत की अर्थव्यवस्था 2024 में तेज़ी से बढ़ी और मुद्रास्फीति नियंत्रण में रही।')).toBe(false);
  });

  it('drops the text of a garbled font, and reads the page from its picture when that font held a share of it', () => {
    const ok = Array.from({ length: 10 }, () => ({ str: '정상적으로 추출된 본문 문장입니다. ', font: 'f1' }));
    const garbage = { str: 'ⲏፏէ ϴὓ Ἳᄔ ೛᜷᭧ ☐↷⚀ ⬓૛♫Ꮏ ┇㑏 ⚀ᠻ ⛟ᢸ☟ 㐳㒀 ❋⛰', font: 'f2' };
    const bullets = { str: '', font: 'f3' };
    // A slide title in a garbled font beside the body: what it holds would be missed.
    expect(garbledFonts([...ok, garbage])).toEqual({ fonts: new Set(['f2']), unreadable: true });
    // The body alone, and a symbol font too short to judge: read as text.
    expect(garbledFonts([...ok, bullets])).toEqual({ fonts: new Set(), unreadable: false });
    expect(garbledFonts([])).toEqual({ fonts: new Set(), unreadable: false });
  });

  it('reports a password-protected PDF as encrypted', async () => {
    const err = await parseFile(fixture('encrypted.pdf'), 'pdf').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ParseFailure);
    expect(failureOf(err)).toEqual({ status: 'encrypted', reason: 'password', counts: {} });
  });
});

// ───────────────────────── formats read through LibreOffice ─────────────────────────

describe('HWPML', () => {
  it('reads the XML form of 한글 with the HWP reader, no converter needed', async () => {
    const parsed = await parseFile(fixture('sample-hwpml.hwp'), 'hwp');
    expect(texts(parsed.lines)).toEqual([
      '시험 법령 (가상)',
      '제1조(목적) 이 법은 HWPML 문서를 읽는지 확인하기 위한 가상의 법이다.',
    ]);
    expect(parsed.stats?.convertedTo).toBeUndefined();
  });
});

describe('formats read through a converter', () => {
  // The configuration is read-only to the server; the test points it at the stub.
  const office = config.office as { soffice?: string };
  const before = office.soffice;
  afterEach(() => {
    office.soffice = before;
    delete process.env.STUB_MODE;
    delete process.env.STUB_PIDS;
  });

  const cases: Array<[string, FileFormat, (p: ParsedFile) => void]> = [
    // A Word table's rows are written as every format's are (table.ts, rowLine).
    [
      'sample.doc',
      'doc',
      (p) => expect(rows(p.lines)).toEqual(['| 구분 | 일자 | 장소 |', '| 집결 | 12월 7일 | 시험장 |']),
    ],
    [
      'sample.odt',
      'odt',
      (p) => expect(p.lines.filter((l) => l.heading).map((l) => l.text)).toEqual(['시험 계획서 (가상)', '1. 목적']),
    ],
    [
      'sample.rtf',
      'rtf',
      (p) =>
        expect(texts(p.lines)).toEqual([
          '시험 공문 (가상)',
          'RTF 변환 시험용 본문입니다.',
          '| 항목 | 내용 |',
          '| 장소 | 시험장 |',
          '끝.',
        ]),
    ],
    [
      'sample.xls',
      'xls',
      (p) => expect(rows(p.lines)).toEqual(['| 지점 | 인원 |', '| 시험1지점 | 120 |', '| 시험2지점 | 95 |']),
    ],
    ['sample.ods', 'ods', (p) => expect(texts(p.lines)[0]).toBe('인원현황')],
    ['sample.odp', 'odp', (p) => expect(texts(p.lines)).toContain('집결은 12월 7일, 장소는 시험장입니다.')],
    ['sample.tiff', 'tiff', (p) => expect(p.lines.every((l) => l.figure?.scan)).toBe(true)],
    ['signature-only.hwp3', 'hwp3', (p) => expect(p.lines.length).toBeGreaterThan(0)],
  ];
  it.each(cases)('reads %s as %s after conversion', async (name, format, check) => {
    office.soffice = STUB_SOFFICE;
    const parsed = await parseFile(fixture(name), format);
    check(parsed);
    // HWP 3.0 is read by the HWP engine; LibreOffice reads what it cannot (here, a file that is its signature alone).
    expect(parsed.stats?.convertedTo).toBe(formatSpec(format)!.converter ?? 'docx');
  });

  it('has a workbook calculated that was written without the results of its formulas', async () => {
    office.soffice = undefined;
    const asWritten = await parseFile(fixture('uncalculated.xlsx'), 'xlsx');
    expect(rows(asWritten.lines)).toEqual([
      '| Item | Qty | Price | Amount | Due |',
      '| Desk lamp | 4 | 32.5 |  |  |',
      '| Chair | 12 | 89.9 |  |  |',
      '| Shelf | 3 | 140 |  |  |',
    ]);
    expect(asWritten.stats?.formulasUncomputed).toBe(13);
    office.soffice = STUB_SOFFICE;
    const parsed = await parseFile(fixture('uncalculated.xlsx'), 'xlsx');
    // The results stand in the look their cells have.
    expect(rows(parsed.lines)).toEqual([
      '| Item | Qty | Price | Amount | Due |',
      '| Desk lamp | 4 | 32.5 | 130.00 | 2026-03-02 |',
      '| Chair | 12 | 89.9 | 1,078.80 | 2026-03-03 |',
      '| Shelf | 3 | 140 | 420.00 | 2026-03-04 |',
      '| Total | 19 |  | 1,628.80 |  |',
      '| Share of chairs | 66.2% |',
      '| Name | Order of Desk lamp |',
      '| Broken | #DIV/0! |',
      '| Even | TRUE |',
    ]);
    // What the converter could not calculate stays empty, and is counted.
    expect(parsed.stats?.formulasUncomputed).toBe(1);
    // A workbook is read as it is written when the converter fails.
    process.env.STUB_MODE = 'fail';
    expect(rows((await parseFile(fixture('uncalculated.xlsx'), 'xlsx')).lines)).toEqual(rows(asWritten.lines));
  });

  it('reads a converted deck as slides', async () => {
    office.soffice = STUB_SOFFICE;
    const parsed = await parseFile(fixture('sample.odp'), 'odp');
    expect(parsed.format).toBe('pptx');
    expect(parsed.lines.filter((l) => l.heading).map((l) => l.page)).toEqual([1, 2]);
  });

  it('says plainly when there is no converter, when it fails, and when it gives nothing', async () => {
    office.soffice = undefined;
    expect(failureOf(await parseFile(fixture('sample.doc'), 'doc').catch((e: unknown) => e))).toMatchObject({
      status: 'unsupported',
      reason: 'converter_missing',
    });
    office.soffice = '/nonexistent/soffice';
    expect(failureOf(await parseFile(fixture('sample.doc'), 'doc').catch((e: unknown) => e))).toMatchObject({
      status: 'unsupported',
      reason: 'converter_missing',
    });
    office.soffice = STUB_SOFFICE;
    process.env.STUB_MODE = 'fail';
    const failed = await parseFile(fixture('sample.doc'), 'doc').catch((e: unknown) => e);
    expect(failureOf(failed)).toMatchObject({ status: 'failed', reason: 'conversion_failed' });
    expect((failed as Error).message).toBe(words.parse.conversionFailed('doc'));
    process.env.STUB_MODE = 'silent';
    expect(failureOf(await parseFile(fixture('sample.xls'), 'xls').catch((e: unknown) => e))).toMatchObject({
      status: 'failed',
      reason: 'conversion_failed',
    });
  });

  it('stops a converter that runs too long, with everything it started', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'stub-'));
    try {
      process.env.STUB_MODE = 'hang';
      process.env.STUB_PIDS = join(dir, 'pids');
      const t = performance.now();
      const err = await officeConvert(fixture('sample.doc'), 'doc', 'docx', {
        soffice: STUB_SOFFICE,
        timeoutSeconds: 1,
      }).catch((e: unknown) => e);
      expect(failureOf(err)).toMatchObject({ status: 'failed', reason: 'conversion_timeout' });
      expect(performance.now() - t).toBeLessThan(8000);
      const pids = (await readFile(join(dir, 'pids'), 'utf-8')).trim().split(/\s+/).map(Number);
      expect(pids).toHaveLength(2);
      // Neither the converter nor the child it started outlives the limit.
      await new Promise((r) => setTimeout(r, 300));
      for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 20_000);
});

// ───────────────────────── extraction status ─────────────────────────

describe('extraction status', () => {
  const file = (over: Partial<ParsedFile>): ParsedFile => ({
    format: 'docx',
    lines: [{ text: '본문' }],
    warnings: [],
    ...over,
  });

  it('is ok when nothing was lost, and names the largest loss otherwise', () => {
    expect(extractionOf(file({}), undefined, { segments: 1, tokens: 50 })).toEqual({
      status: 'ok',
      counts: { segments: 1, tokens: 50 },
    });
    expect(
      extractionOf(file({ stats: { tablesLost: 2, remoteSkipped: 1 } }), undefined, { segments: 1, tokens: 50 }),
    ).toMatchObject({ status: 'partial', reason: 'tables_lost', counts: { tables_lost: 2, remote_skipped: 1 } });
    expect(extractionOf(file({ stats: { textOnly: true } }), undefined, { segments: 1, tokens: 50 })).toMatchObject({
      status: 'partial',
      reason: 'text_only',
    });
    expect(extractionOf(file({ pageCount: 10 }), undefined, { segments: 1, tokens: 40 })).toMatchObject({
      status: 'partial',
      reason: 'little_text',
    });
    expect(
      extractionOf(file({}), { scansRead: 0, scansUnread: 0, unread: 3, failed: 1 }, { segments: 1, tokens: 50 }),
    ).toMatchObject({ status: 'partial', reason: 'figures_unread', counts: { figures_unread: 4 } });
  });

  it('marks pages read from pictures with many characters the reader could not make out', () => {
    expect(readPoorly(['제1조(목적) 이 규정은 □□의 운영에 관하여 정한다.'])).toBe(false);
    expect(readPoorly(['제1조(목적) 이 □□은 □□□의 □영에 관하여 정□다.'])).toBe(true);
    const scans = file({
      format: 'pdf',
      pageCount: 3,
      lines: [1, 2, 3].map((p) => ({
        text: '',
        page: p,
        figure: { hash: `s${p}`, mime: 'image/jpeg', width: 800, height: 1100, scan: true },
      })),
    });
    expect(
      extractionOf(
        scans,
        { scansRead: 3, scansUnread: 0, unread: 0, failed: 0, unreadAt: [], lowQualityAt: [2] },
        { segments: 3, tokens: 900 },
      ),
    ).toMatchObject({
      status: 'partial',
      reason: 'pages_low_quality',
      counts: { pages_scanned: 3, pages_low_quality: 1 },
      at: { pages_scanned: [1, 2, 3], pages_low_quality: [2] },
    });
  });

  it('calls a deck of pictures nobody read what it is', () => {
    const picture = (page: number): Line => ({
      text: '',
      page,
      figure: { hash: `h${page}`, mime: 'image/png', width: 800, height: 600 },
    });
    const deck = file({
      format: 'pptx',
      pageCount: 3,
      lines: [1, 2, 3].flatMap((p) => [{ text: `슬라이드 ${p}`, page: p, heading: 2 }, picture(p)]),
    });
    expect(
      extractionOf(deck, { scansRead: 0, scansUnread: 0, unread: 3, failed: 0 }, { segments: 1, tokens: 12 }),
    ).toMatchObject({
      status: 'needs_ocr',
      reason: 'slides_image_only',
      counts: { slides_image_only: 3 },
      unit: 'slide',
      at: { slides_image_only: [1, 2, 3] },
    });
    // Read by the vision model, the same deck is fine.
    expect(
      extractionOf(deck, { scansRead: 0, scansUnread: 0, unread: 0, failed: 0 }, { segments: 3, tokens: 400 }).status,
    ).toBe('ok');
  });

  it('classifies what could not be read at all', () => {
    expect(failureOf(new UnsupportedFormat('encrypted', 'x'))).toMatchObject({ status: 'encrypted' });
    expect(failureOf(new UnsupportedFormat('format', 'x'))).toMatchObject({ status: 'unsupported', reason: 'format' });
    expect(failureOf(new Error(words.parse.hwpEncrypted))).toMatchObject({ status: 'encrypted' });
    expect(failureOf(new Error(words.parse.zipBomb))).toMatchObject({ status: 'failed', reason: 'too_large' });
    expect(failureOf(new Error('anything else'))).toMatchObject({ status: 'failed', reason: 'error' });
  });
});

describe('where a file stands', () => {
  const x = (status: Extraction['status']): Extraction => ({ status, counts: {} });
  it('takes the queue’s word while the file waits or is read, and the reading’s word after', () => {
    expect(processingState({ status: 'uploaded', extraction: null, parse_task: 'queued' })).toBe('queued');
    expect(processingState({ status: 'uploaded', extraction: null })).toBe('queued');
    expect(
      processingState({ status: 'uploaded', extraction: null, parse_task: 'running', parse_activity: 'reading' }),
    ).toBe('extracting');
    expect(
      processingState({ status: 'uploaded', extraction: null, parse_task: 'running', parse_activity: 'looking' }),
    ).toBe('ocr_in_progress');
    // Read again: the queue's word until the new reading is done.
    expect(processingState({ status: 'linked', extraction: x('failed'), parse_task: 'queued' })).toBe('queued');
    expect(processingState({ status: 'linked', extraction: x('ok') })).toBe('ok');
    expect(processingState({ status: 'parsed', extraction: x('partial') })).toBe('partial');
    expect(processingState({ status: 'parsed', extraction: x('needs_ocr') })).toBe('partial');
    expect(processingState({ status: 'failed', extraction: x('encrypted') })).toBe('encrypted');
    expect(processingState({ status: 'failed', extraction: x('unsupported') })).toBe('unsupported');
    expect(processingState({ status: 'failed', extraction: x('needs_ocr') })).toBe('failed');
    expect(processingState({ status: 'failed', extraction: null })).toBe('failed');
    expect(processingState({ status: 'linked', extraction: null })).toBe('ok');
  });

  it('records the media type the bytes are, whatever the file was called', () => {
    expect(sniffedMime(fixture('sample.xlsx'), 'xlsx')).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    expect(sniffedMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'image')).toBe('image/png');
    expect(sniffedMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), 'image')).toBe('image/jpeg');
    expect(sniffedMime(fixture('sample.eml'), 'eml')).toBe('message/rfc822');
  });
});

// ───────────────────────── isolation ─────────────────────────

describe('reading in a process of its own', () => {
  it('gives the same reading as in the process', async () => {
    const data = fixture('sample.xlsx');
    const inThread = await parseIsolated(data, 'xlsx');
    const here = await parseFile(data, 'xlsx');
    expect(inThread.lines).toEqual(here.lines);
    expect(inThread.stats).toEqual(here.stats);
    const html = await parseIsolated(fixture('sample.html'), 'html');
    expect(html.media?.size).toBe(1);
    expect([...html.media!.values()][0]!.data).toBeInstanceOf(Uint8Array);
  }, 30_000);

  it('passes refusals through with their reasons', async () => {
    const err = await parseIsolated(fixture('encrypted.pdf'), 'pdf').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ParseFailure);
    expect(failureOf(err)).toMatchObject({ status: 'encrypted' });
  }, 30_000);

  it('stops a reading that runs out of time or memory', async () => {
    const slow = await parseIsolated(fixture('scanned.pdf'), 'pdf', { timeoutSeconds: 0.05 }).catch((e: unknown) => e);
    expect(failureOf(slow)).toMatchObject({ status: 'failed', reason: 'timeout' });
    const big = new Uint8Array(
      Buffer.from(Array.from({ length: 400_000 }, (_, i) => `${i},${'가'.repeat(40)}`).join('\n')),
    );
    // A text file's reading keeps every line. A CSV's keeps a thousand rows, and newer Node holds a large decoded text
    // outside the heap: read as a CSV, the same bytes stayed under 16 MB on Linux.
    const hungry = await parseIsolated(big, 'txt', { memoryMb: 16 }).catch((e: unknown) => e);
    // What came back, said in the failure: a reading that was not stopped, or stopped for another reason.
    expect(failureOf(hungry), hungry instanceof Error ? hungry.message : 'the reading finished').toMatchObject({
      status: 'failed',
      reason: 'memory',
    });
    // The process that ran out is gone, and this one is still here to say so.
  }, 60_000);
});

describe('fixtures', () => {
  it('are all present', () => {
    for (const f of ['sample.xlsx', 'sample.doc', 'converted/doc.docx', 'stub-soffice.sh'])
      expect(existsSync(join(import.meta.dirname, 'fixtures', 'formats', f))).toBe(true);
  });
});
