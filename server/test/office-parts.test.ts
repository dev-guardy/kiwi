/**
 * What Office files hold besides their running text, read where it stands: a Word document's charts (as the table of
 * their numbers) and its headers and footers (each once, ahead of the text); a worksheet's charts, text boxes and
 * notes on cells; and what the HWP engine's text export has that the structured reading missed, put back in order.
 * Every file here is made in the test.
 */
import { describe, expect, it } from 'vitest';
import { parseDocx } from '../src/parse/docx.ts';
import { equationText } from '../src/parse/equation.ts';
import { putBack } from '../src/parse/put-back.ts';
import { parseXlsx } from '../src/parse/sheet.ts';
import type { Line } from '../src/parse/types.ts';
import { storedZip } from '../src/parse/zip.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const pkg = (parts: Record<string, string>) => storedZip(Object.entries(parts).map(([n, x]) => [n, enc(x)] as const));
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const CHART = `<?xml version="1.0" encoding="UTF-8"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
<c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>분기별 출하량</a:t></a:r></a:p></c:rich></c:tx></c:title>
<c:plotArea><c:barChart><c:ser><c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>출하량</c:v></c:pt></c:strCache></c:strRef></c:tx>
<c:cat><c:strRef><c:strCache><c:ptCount val="2"/><c:pt idx="0"><c:v>1분기</c:v></c:pt><c:pt idx="1"><c:v>2분기</c:v></c:pt></c:strCache></c:strRef></c:cat>
<c:val><c:numRef><c:numCache><c:formatCode>#,##0</c:formatCode><c:ptCount val="2"/><c:pt idx="0"><c:v>1250</c:v></c:pt><c:pt idx="1"><c:v>1730</c:v></c:pt></c:numCache></c:numRef></c:val>
</c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;

function docx(): Uint8Array {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const run = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
  return pkg({
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId5" Type="${REL}/chart" Target="charts/chart1.xml"/><Relationship Id="rId6" Type="${REL}/header" Target="header1.xml"/><Relationship Id="rId7" Type="${REL}/footer" Target="footer1.xml"/></Relationships>`,
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${W}" xmlns:r="${REL}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><w:body>
${run('가람시 물류 현황 보고')}
<w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId5"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
${run('출하량은 2분기에 늘었다.')}
<w:sectPr><w:headerReference w:type="default" r:id="rId6"/><w:footerReference w:type="default" r:id="rId7"/></w:sectPr></w:body></w:document>`,
    'word/charts/chart1.xml': CHART,
    'word/header1.xml': `<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="${W}"><w:p><w:r><w:t>가람시 물류과 · 대외비</w:t></w:r></w:p></w:hdr>`,
    'word/footer1.xml': `<?xml version="1.0" encoding="UTF-8"?><w:ftr xmlns:w="${W}"><w:p><w:r><w:t xml:space="preserve">Page </w:t></w:r><w:fldSimple w:instr=" PAGE "><w:r><w:t>3</w:t></w:r></w:fldSimple></w:p></w:ftr>`,
  });
}

describe('a Word document', () => {
  it('reads a chart as the table of its numbers, where it stands', async () => {
    const texts = (await parseDocx(docx())).lines.map((l) => l.text);
    const at = texts.findIndex((t) => /분기별 출하량/.test(t));
    expect(at).toBe(texts.indexOf('가람시 물류 현황 보고') + 1);
    expect(texts.slice(at + 2, at + 4)).toEqual(['| 1분기 | 1,250 |', '| 2분기 | 1,730 |']);
    expect(texts.indexOf('출하량은 2분기에 늘었다.')).toBe(at + 4);
  });

  it('keeps what its header says once, ahead of the text, and not a page number', async () => {
    const lines = (await parseDocx(docx())).lines;
    expect(lines[0]).toMatchObject({ text: '가람시 물류과 · 대외비', part: true });
    expect(lines.some((l) => /Page/.test(l.text))).toBe(false);
  });
});

describe('a worksheet', () => {
  it('reads its notes, its text boxes and its charts after its rows, in their order on the sheet', () => {
    const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const XDR = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
    const book = pkg({
      '[Content_Types].xml': `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`,
      '_rels/.rels': `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      'xl/workbook.xml': `<?xml version="1.0"?><workbook xmlns="${S}" xmlns:r="${REL}"><sheets><sheet name="출하" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      'xl/worksheets/sheet1.xml': `<?xml version="1.0"?><worksheet xmlns="${S}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>분기</t></is></c><c r="B1" t="inlineStr"><is><t>출하량</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>1분기</t></is></c><c r="B2"><v>1250</v></c></row></sheetData></worksheet>`,
      'xl/worksheets/_rels/sheet1.xml.rels': `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/drawing" Target="../drawings/drawing1.xml"/><Relationship Id="rId2" Type="${REL}/comments" Target="../comments1.xml"/></Relationships>`,
      'xl/drawings/drawing1.xml': `<?xml version="1.0"?><xdr:wsDr xmlns:xdr="${XDR}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="${REL}">
<xdr:twoCellAnchor><xdr:from><xdr:col>3</xdr:col><xdr:row>5</xdr:row></xdr:from><xdr:graphicFrame><a:graphic><a:graphicData><c:chart r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame></xdr:twoCellAnchor>
<xdr:twoCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:row>3</xdr:row></xdr:from><xdr:sp><xdr:txBody><a:p><a:r><a:t>단위: 톤, 출처: 물류과 집계</a:t></a:r></a:p></xdr:txBody></xdr:sp></xdr:twoCellAnchor></xdr:wsDr>`,
      'xl/drawings/_rels/drawing1.xml.rels': `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/chart" Target="../charts/chart1.xml"/></Relationships>`,
      'xl/charts/chart1.xml': CHART,
      'xl/comments1.xml': `<?xml version="1.0"?><comments xmlns="${S}"><authors><author>Kim</author></authors><commentList><comment ref="B2" authorId="0"><text><r><t>Kim:</t></r><r><t xml:space="preserve">
잠정치</t></r></text></comment></commentList></comments>`,
    });
    const texts = parseXlsx(book).lines.map((l) => l.text);
    const note = texts.indexOf('B2: 잠정치');
    const box = texts.indexOf('단위: 톤, 출처: 물류과 집계');
    const chart = texts.findIndex((t) => /분기별 출하량/.test(t));
    expect(note).toBeGreaterThan(texts.indexOf('| 1분기 | 1250 |'));
    // Row 2's note, then the box from row 4, then the chart from row 6.
    expect(note).toBeLessThan(box);
    expect(box).toBeLessThan(chart);
    expect(texts).toContain('| 2분기 | 1,730 |');
  });
});

describe('a chart set on a sheet of its own', () => {
  it('is read under the name of its tab', () => {
    const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const rels = (...list: Array<[string, string]>) =>
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="${REL}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
    const { lines } = parseXlsx(
      pkg({
        '_rels/.rels': rels(['officeDocument', 'xl/workbook.xml']),
        'xl/workbook.xml': `<workbook xmlns="${S}" xmlns:r="${REL}"><sheets><sheet name="집계" sheetId="1" r:id="rId1"/><sheet name="출하 추이" sheetId="2" r:id="rId2"/></sheets></workbook>`,
        'xl/_rels/workbook.xml.rels': rels(
          ['worksheet', 'worksheets/sheet1.xml'],
          ['chartsheet', 'chartsheets/sheet1.xml'],
        ),
        'xl/worksheets/sheet1.xml': `<worksheet xmlns="${S}"><sheetData><row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>2</v></c></row></sheetData></worksheet>`,
        'xl/chartsheets/sheet1.xml': `<chartsheet xmlns="${S}" xmlns:r="${REL}"><drawing r:id="rId1"/></chartsheet>`,
        'xl/chartsheets/_rels/sheet1.xml.rels': rels(['drawing', '../drawings/drawing1.xml']),
        'xl/drawings/drawing1.xml': `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="${REL}"><xdr:absoluteAnchor><xdr:graphicFrame><a:graphic><a:graphicData><c:chart r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame></xdr:absoluteAnchor></xdr:wsDr>`,
        'xl/drawings/_rels/drawing1.xml.rels': rels(['chart', '../charts/chart1.xml']),
        'xl/charts/chart1.xml': CHART,
      }),
    );
    const at = lines.findIndex((l) => l.text === '출하 추이');
    expect(lines[at]).toMatchObject({ heading: 1, page: 2 });
    expect(lines.slice(at + 1).some((l) => l.text === '| 2분기 | 1,730 |' && l.page === 2)).toBe(true);
  });
});

describe('what the HWP engine exports and the reading missed', () => {
  it('is put back after the last line the reading has, once', () => {
    const lines: Line[] = [
      { text: '제1조(목적) 이 규정은 당직 근무에 관하여 정한다.' },
      { text: '| 구분 | 인원 |', table: true },
      { text: '제2조(편성) 당직은 두 명이 선다.' },
    ];
    const added = putBack(lines, [
      '제1조(목적) 이 규정은 당직 근무에 관하여 정한다.',
      '구분',
      '인원',
      '글상자 안의 안내문: 근무 교대는 오전 9시에 한다.',
      '제2조(편성) 당직은 두 명이 선다.',
      '글상자 안의 안내문: 근무 교대는 오전 9시에 한다.',
    ]);
    expect(added).toBe(1);
    expect(lines.map((l) => l.text)).toEqual([
      '제1조(목적) 이 규정은 당직 근무에 관하여 정한다.',
      '| 구분 | 인원 |',
      '글상자 안의 안내문: 근무 교대는 오전 9시에 한다.',
      '제2조(편성) 당직은 두 명이 선다.',
    ]);
  });

  it('is put back without the words that call it where it is a note of a cell', () => {
    const lines: Line[] = [
      { text: '| 공통 | - 소화기 사용법 숙지 - 안전모 착용에 관한 사항 |', table: true, begins: true },
      { text: '| 상영실 | - 영사기 작동법 숙지 |', table: true },
    ];
    expect(
      putBack(lines, [
        '- 소화기 사용법 숙지',
        '- 안전모1)1) 안전모: 턱끈이 있는 것으로 한다.',
        ' 착용에 관한 사항',
        '- 영사기 작동법 숙지',
      ]),
    ).toBe(1);
    expect(lines[1]).toEqual({ text: '1) 안전모: 턱끈이 있는 것으로 한다.', apart: true });
  });
});

describe('an HWP equation, read where it stands', () => {
  it('is written as a formula is typed in running text', () => {
    expect(equationText('LEFT ( {4} over {2 ^{sqrt {2}}} RIGHT )  ^{2+ sqrt {2}}')).toBe('(4/(2^√2))^(2+√2)');
    expect(equationText('{a+b} over {c}')).toBe('(a+b)/c');
    expect(equationText('f(x)=x ^{3} -3x')).toBe('f(x)=x^3-3x');
    expect(equationText('alpha + beta <= pi over 2')).toBe('α+β≤π/2');
    expect(equationText('lim _{x -> INF} {sin x} over {x}')).toBe('lim_(x→∞) (sin x)/x');
  });
});
