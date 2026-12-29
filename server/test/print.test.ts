/**
 * The headings of a file of paragraphs by how they are printed (parse/print.ts), of a 한글 document made by the engine
 * that reads it and of a Word document, and the titles set in a row of a table of their own (parse/table.ts).
 */
import { describe, expect, it } from 'vitest';
import { parseFile } from '../src/parse/index.ts';
import { lookOf, markPrinted, type Print, printOf } from '../src/parse/print.ts';
import { loadRhwp } from '../src/parse/rhwp.ts';
import { titleInRow } from '../src/parse/table.ts';
import type { Line } from '../src/parse/types.ts';
import { segmentFile } from '../src/segment/segmenter.ts';
import { makeZip } from './helpers/formats.ts';

const TEXT = '등대는 해가 지기 한 시간 전에 불을 켜고 해가 뜬 뒤에 끄며 그 시각을 장부에 적는다.';
const body: Print = { size: 11, font: '바탕', share: 1 };
const bold: Print = { ...body, font: '바탕-Bold' };
const large = (size: number): Print => ({ ...body, size });

/** What of these paragraphs is a heading, and how deep. */
function headed(...said: Array<string | [text: string, print: Print, more?: Partial<Line>]>): string[] {
  const prints = new Map<Line, Print>();
  const lines = said.map((s): Line => {
    const [text, print, more] = typeof s === 'string' ? [s, body] : s;
    const line = { text, page: 1, ...more };
    prints.set(line, print);
    return line;
  });
  markPrinted(lines, prints);
  return lines.flatMap((l) => (l.printed ? [`${l.printed} ${l.text}`] : []));
}

describe('the print of a paragraph', () => {
  it('is that of most of its letters, the brackets at its end left out', () => {
    const big = lookOf('돋움', 16, true);
    const small = lookOf('바탕', 11, false);
    expect(
      printOf([
        ['등대 보수', big],
        ['(3,180백만원)', small],
      ]),
    ).toEqual({ size: 16, font: '돋움-Bold', share: 1 });
    expect(
      printOf([
        ['큰 ', big],
        ['등대를 고치는 데 드는 돈', small],
      ]),
    ).toMatchObject({ size: 11, font: '바탕' });
    expect(printOf([['···', big]])).toBeUndefined();
  });
});

describe('headings of a file of paragraphs', () => {
  it('are in a larger or a heavier face than the text, a level to a size', () => {
    expect(
      headed(
        ['등대 안내서', large(24)],
        TEXT,
        ['불을 켜기 전에', large(16)],
        TEXT,
        ['유리 닦기', bold],
        TEXT,
        ['기름 채우기', bold],
        TEXT,
        ['안개가 낀 날', large(16)],
        TEXT,
      ),
    ).toEqual(['1 불을 켜기 전에', '2 유리 닦기', '2 기름 채우기', '1 안개가 낀 날']);
  });

  it('nest by their numbers where the print is the same', () => {
    expect(
      headed(
        ['Ⅰ. 추진 근거', bold],
        TEXT,
        ['1. 등대법', bold],
        TEXT,
        ['① 켜는 때', bold],
        TEXT,
        ['2. 항만본부 지침', bold],
        TEXT,
        ['Ⅱ. 추진 방향', bold],
        TEXT,
      ),
    ).toEqual(['1 Ⅰ. 추진 근거', '2 1. 등대법', '3 ① 켜는 때', '2 2. 항만본부 지침', '1 Ⅱ. 추진 방향']);
  });

  it('are none of what a form sets in bold: a field, a box to tick, who signs and when', () => {
    expect(
      headed(
        TEXT,
        ['등대지기 모집', bold],
        TEXT,
        ['지원 기간 : 3월 2일부터', bold],
        TEXT,
        ['연락처: 041-000-0000', bold],
        TEXT,
        ['□ 예 □ 아니오', bold],
        TEXT,
        ['해당없음', bold],
        TEXT,
        ['항만본부장 귀하', bold],
        TEXT,
        ['2026. 3. 2.', bold],
        TEXT,
        ['등대지기의 일', bold],
        TEXT,
      ),
    ).toEqual(['1 등대지기 모집', '1 등대지기의 일']);
  });

  it('are what stands in a box of its own, and none of what the contents list', () => {
    const boxed = { ...body, boxed: true };
    expect(
      headed(
        ['목 차', large(16)],
        ['Ⅰ. 추진 근거 1', large(14)],
        ['Ⅱ. 추진 방향 3', large(14)],
        TEXT,
        ['Ⅰ 추진 근거', boxed],
        TEXT,
        TEXT,
        ['Ⅱ 추진 방향', boxed],
        TEXT,
        ['붙임 1 등대 목록', boxed],
        TEXT,
      ).filter((h) => !h.endsWith('목 차')),
    ).toEqual(['1 Ⅰ 추진 근거', '1 Ⅱ 추진 방향', '1 붙임 1 등대 목록']);
  });

  it('say how much larger than the text a line is', () => {
    const line: Line = { text: '등대 안내서', page: 1 };
    const text: Line = { text: TEXT, page: 1 };
    markPrinted(
      [line, text],
      new Map([
        [line, large(22)],
        [text, body],
      ]),
    );
    expect([line.scale, text.scale]).toEqual([2, undefined]);
  });
});

describe('a row that is a title', () => {
  const read = (...rows: string[][]) => titleInRow(rows, (c) => c)?.text;
  it('has a number and a name and nothing else', () => {
    expect(read(['Ⅰ', '', '추진 근거'])).toBe('Ⅰ 추진 근거');
    expect(read(['붙 임 2', '', '등대 목록'])).toBe('붙임 2 등대 목록');
    expect(read(['3', '안개가 낀 날'])).toBe('3 안개가 낀 날');
  });
  it('is none where it is a row of what a table says', () => {
    expect(read(['1', '등대', '3개'])).toBeUndefined();
    expect(read(['구분', '밝기'])).toBeUndefined();
    expect(read(['1', '큰 등'], ['2', '작은 등'])).toBeUndefined();
    expect(read(['1', '37'])).toBeUndefined();
  });
});

describe('a 한글 document', () => {
  it('is cut at what it prints large, with the title of a part in a table of one row', async () => {
    const { HwpDocument } = await loadRhwp();
    const doc = HwpDocument.createEmpty();
    let data: Uint8Array;
    try {
      doc.createBlankDocument();
      let para = 0;
      const write = (text: string, format?: object) => {
        doc.insertText(0, para, 0, text);
        if (format) doc.applyCharFormat(0, para, 0, [...text].length, JSON.stringify(format));
        doc.splitParagraph(0, para, [...text].length);
        para++;
        if (format) doc.applyCharFormat(0, para, 0, 0, JSON.stringify({ fontSize: 1000, bold: false }));
      };
      write('등대 점검 계획', { fontSize: 2400, bold: true });
      write(TEXT);
      write('불을 켜기 전에', { fontSize: 1600, bold: true });
      write(`${TEXT} ${TEXT}`);
      write('안개가 낀 날', { fontSize: 1600, bold: true });
      write(`${TEXT} ${TEXT}`);
      data = doc.exportHwp();
    } finally {
      doc.free();
    }
    const parsed = await parseFile(data, 'hwp');
    expect(parsed.lines.filter((l) => l.printed).map((l) => l.text)).toEqual(['불을 켜기 전에', '안개가 낀 날']);
    expect(segmentFile(parsed).segments.map((s) => s.label)).toContain('안개가 낀 날');
  });
});

describe('a Word document', () => {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const run = (text: string, look = '') => `<w:r><w:rPr>${look}</w:rPr><w:t>${text}</w:t></w:r>`;
  const para = (text: string, look?: string, style = '') =>
    `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}</w:pPr>${run(text, look)}</w:p>`;
  const cell = (text: string) => `<w:tc>${para(text)}</w:tc>`;
  const docx = (inside: string) =>
    makeZip([
      {
        name: '[Content_Types].xml',
        data: '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
      },
      {
        name: 'word/_rels/document.xml.rels',
        data: '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
      },
      {
        name: 'word/styles.xml',
        data: `<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="20"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Big"><w:name w:val="Big"/><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style></w:styles>`,
      },
      { name: 'word/document.xml', data: `<w:document ${W}><w:body>${inside}</w:body></w:document>` },
    ] as never);

  it('is cut at what its runs and its styles print larger or bolder, where it marks no heading', async () => {
    const { lines } = await parseFile(
      docx(
        [
          para(TEXT),
          para('불을 켜기 전에', '', 'Big'),
          para(TEXT),
          para('유리 닦기', '<w:b/>'),
          para(TEXT),
          para('기름 채우기', '<w:b/>'),
          para(TEXT),
          para('안개가 낀 날', '<w:b/><w:sz w:val="32"/>'),
          para(TEXT),
          `<w:tbl><w:tr>${cell('붙임 1')}${cell('')}${cell('등대 목록')}</w:tr></w:tbl>`,
          para(TEXT),
        ].join(''),
      ),
      'docx',
    );
    expect(lines.filter((l) => l.printed).map((l) => `${l.printed} ${l.text}`)).toEqual([
      '1 불을 켜기 전에',
      '2 유리 닦기',
      '2 기름 채우기',
      '1 안개가 낀 날',
      '1 붙임 1 등대 목록',
    ]);
  });
});
