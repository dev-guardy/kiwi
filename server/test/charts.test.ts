/**
 * What a chart says, read from the values it keeps (parse/chart.ts): its axes' names, where the unit is; the labels on
 * its points; the boxes typed over it; and the kinds of chart added in 2016, in a Word document and in a workbook. What
 * people wrote in the comments of a slide deck (parse/pptx.ts). Every file and every name here is made up.
 */
import { describe, expect, it } from 'vitest';
import { parseDocx } from '../src/parse/docx.ts';
import { parsePptx } from '../src/parse/pptx.ts';
import { parseXlsx } from '../src/parse/sheet.ts';
import { storedZip } from '../src/parse/zip.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const pkg = (parts: Record<string, string>) =>
  storedZip(Object.entries(parts).map(([n, x]) => [n, enc(`<?xml version="1.0" encoding="UTF-8"?>${x}`)] as const));
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
const C = `xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" ${A} xmlns:r="${REL}"`;
const CX = `xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex" ${A} xmlns:r="${REL}"`;
const MC = 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';
const rels = (...list: Array<[id: string, type: string, target: string]>) =>
  `<Relationships xmlns="${PKG}">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${type.includes(':') ? type : `${REL}/${type}`}" Target="${target}"/>`).join('')}</Relationships>`;
const rich = (t: string) => `<c:tx><c:rich><a:p><a:r><a:t>${t}</a:t></a:r></a:p></c:rich></c:tx>`;
const points = (list: Array<string | number>) => list.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join('');

const docxWith = (chart: string, tag: string, more: Record<string, string> = {}) =>
  parseDocx(
    pkg({
      '_rels/.rels': rels(['rId1', 'officeDocument', 'word/document.xml']),
      'word/_rels/document.xml.rels': rels(['rId5', 'chart', 'charts/chart1.xml']),
      'word/document.xml': `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${REL}" ${C} ${CX.replace(A, '').replace(/xmlns:r="[^"]+"/, '')}><w:body><w:p><w:r><w:t>연간 실적 보고</w:t></w:r></w:p><w:p><w:r><w:drawing><a:graphic><a:graphicData>${tag}</a:graphicData></a:graphic></w:drawing></w:r></w:p></w:body></w:document>`,
      'word/charts/chart1.xml': chart,
      ...more,
    }),
  ).then((r) => r.lines.map((l) => l.text));

const WATERFALL = `<cx:chartSpace ${CX}><cx:chartData>
<cx:data id="0"><cx:strDim type="cat"><cx:lvl ptCount="3"><cx:pt idx="0">연초</cx:pt><cx:pt idx="1">증액</cx:pt><cx:pt idx="2">연말</cx:pt></cx:lvl></cx:strDim>
<cx:numDim type="val"><cx:lvl ptCount="3" formatCode="#,##0"><cx:pt idx="0">1200</cx:pt><cx:pt idx="1">350</cx:pt><cx:pt idx="2">1550</cx:pt></cx:lvl></cx:numDim></cx:data></cx:chartData>
<cx:chart><cx:title><cx:tx><cx:txData><cx:v>예산 증감</cx:v></cx:txData></cx:tx></cx:title><cx:plotArea><cx:plotAreaRegion>
<cx:series layoutId="waterfall"><cx:tx><cx:txData><cx:v>예산액</cx:v></cx:txData></cx:tx><cx:dataId val="0"/></cx:series>
<cx:series layoutId="paretoLine" ownerIdx="0"/></cx:plotAreaRegion></cx:plotArea></cx:chart></cx:chartSpace>`;

describe('a chart', () => {
  it('is read with the names of its axes, the labels on its points and the boxes typed over it', async () => {
    const chart = `<c:chartSpace ${C}><c:chart><c:title>${rich('사업소별 견인')}</c:title><c:plotArea><c:barChart><c:ser>
<c:tx><c:strRef><c:strCache>${points(['견인'])}</c:strCache></c:strRef></c:tx>
<c:dLbls><c:dLbl><c:idx val="1"/>${rich('▲ 12% (최고)')}</c:dLbl><c:dLbl><c:idx val="0"/>${rich('[VALUE]')}</c:dLbl></c:dLbls>
<c:cat><c:strRef><c:strCache>${points(['가람', '별빛'])}</c:strCache></c:strRef></c:cat>
<c:val><c:numRef><c:numCache><c:formatCode>#,##0</c:formatCode>${points([1250, 1730])}</c:numCache></c:numRef></c:val></c:ser></c:barChart>
<c:catAx><c:title>${rich('사업소')}</c:title></c:catAx><c:valAx><c:axPos val="l"/><c:title>${rich('견인(건)')}</c:title></c:valAx></c:plotArea></c:chart>
<c:userShapes r:id="rId9"/></c:chartSpace>`;
    const texts = await docxWith(chart, '<c:chart r:id="rId5"/>', {
      'word/charts/_rels/chart1.xml.rels': rels(['rId9', 'chartUserShapes', '../drawings/drawing1.xml']),
      'word/drawings/drawing1.xml': `<c:userShapes ${C} xmlns:cdr="http://schemas.openxmlformats.org/drawingml/2006/chartDrawing"><cdr:relSizeAnchor><cdr:sp><cdr:txBody><a:p><a:r><a:t>3월부터 집계 방식 바뀜</a:t></a:r></a:p></cdr:txBody></cdr:sp></cdr:relSizeAnchor></c:userShapes>`,
    });
    expect(texts.slice(2)).toEqual([
      expect.stringContaining('견인(건)'),
      '| 사업소 | 견인 |',
      '| 가람 | 1,250 |',
      '| 별빛 | 1,730 (▲ 12% (최고)) |',
      expect.stringContaining('3월부터 집계 방식 바뀜'),
    ]);
  });

  it('of points placed by two numbers has the name of the axis along its foot over the first', async () => {
    const xy = `<c:chartSpace ${C}><c:chart><c:plotArea><c:scatterChart><c:ser><c:xVal><c:numRef><c:numCache>${points([1, 2])}</c:numCache></c:numRef></c:xVal><c:yVal><c:numRef><c:numCache>${points([10, 20])}</c:numCache></c:numRef></c:yVal></c:ser></c:scatterChart>
<c:valAx><c:axPos val="b"/><c:title>${rich('근속(년)')}</c:title></c:valAx><c:valAx><c:axPos val="l"/><c:title>${rich('수당(만원)')}</c:title></c:valAx></c:plotArea></c:chart></c:chartSpace>`;
    const texts = await docxWith(xy, '<c:chart r:id="rId5"/>');
    expect(texts.some((t) => t.startsWith('| 근속(년) |'))).toBe(true);
    expect(texts.some((t) => !t.startsWith('|') && t.includes('수당(만원)'))).toBe(true);
  });

  it('that keeps none of what it drew leaves no empty table', async () => {
    const bare = `<c:chartSpace ${C}><c:chart><c:plotArea><c:barChart><c:ser><c:val><c:numRef><c:f>x</c:f></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
    expect(await docxWith(bare, '<c:chart r:id="rId5"/>')).toEqual(['연간 실적 보고']);
  });

  it('of the kinds added in 2016 is read from a Word document', async () => {
    const texts = await docxWith(WATERFALL, '<cx:chart r:id="rId5"/>');
    expect(texts[1]).toContain('예산 증감');
    expect(texts.slice(2)).toEqual([
      expect.stringMatching(/예산액 \|$/),
      '| 연초 | 1,200 |',
      '| 증액 | 350 |',
      '| 연말 | 1,550 |',
    ]);
  });

  it('of the kinds added in 2016 is read from a workbook, and what stands in for it in an older Excel is not', () => {
    const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const at = (row: number) => `<xdr:from><xdr:col>1</xdr:col><xdr:row>${row}</xdr:row></xdr:from>`;
    const box = (t: string) => `<xdr:sp><xdr:txBody><a:p><a:r><a:t>${t}</a:t></a:r></a:p></xdr:txBody></xdr:sp>`;
    const texts = parseXlsx(
      pkg({
        '_rels/.rels': rels(['rId1', 'officeDocument', 'xl/workbook.xml']),
        'xl/workbook.xml': `<workbook xmlns="${S}" xmlns:r="${REL}"><sheets><sheet name="예산" sheetId="1" r:id="rId1"/></sheets></workbook>`,
        'xl/_rels/workbook.xml.rels': rels(['rId1', 'worksheet', 'worksheets/sheet1.xml']),
        'xl/worksheets/sheet1.xml': `<worksheet xmlns="${S}"><sheetData><row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>2</v></c></row></sheetData></worksheet>`,
        'xl/worksheets/_rels/sheet1.xml.rels': rels(['rId1', 'drawing', '../drawings/drawing1.xml']),
        'xl/drawings/drawing1.xml': `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" ${CX} ${MC}>
<xdr:twoCellAnchor>${at(3)}<mc:AlternateContent><mc:Choice Requires="cx1"><xdr:graphicFrame><a:graphic><a:graphicData><cx:chart r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame></mc:Choice><mc:Fallback>${box('이 버전에서는 볼 수 없는 차트')}</mc:Fallback></mc:AlternateContent></xdr:twoCellAnchor>
<xdr:twoCellAnchor>${at(9)}<xdr:grpSp>${box('묶음 안의 설명')}<xdr:grpSp>${box('안쪽 묶음의 설명')}</xdr:grpSp></xdr:grpSp></xdr:twoCellAnchor></xdr:wsDr>`,
        'xl/drawings/_rels/drawing1.xml.rels': rels(['rId1', 'chartEx', '../charts/chartEx1.xml']),
        'xl/charts/chartEx1.xml': WATERFALL,
      }),
    ).lines.map((l) => l.text);
    expect(texts).toContain('| 증액 | 350 |');
    expect(texts.join('\n')).not.toContain('볼 수 없는');
    expect(texts.slice(-2)).toEqual(['묶음 안의 설명', '안쪽 묶음의 설명']);
  });
});

describe('the comments on a slide', () => {
  it('are read after it, the plain ones and the threads with their answers', async () => {
    const P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
    const slide = (t: string) =>
      `<p:sld ${P} ${A}><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
    const said = (t: string) => `<p188:txBody><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p188:txBody>`;
    const lines = (
      await parsePptx(
        pkg({
          '_rels/.rels': rels(['rId1', 'officeDocument', 'ppt/presentation.xml']),
          'ppt/presentation.xml': `<p:presentation ${P} xmlns:r="${REL}"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>`,
          'ppt/_rels/presentation.xml.rels': rels(
            ['rId1', 'slide', 'slides/slide1.xml'],
            ['rId2', 'slide', 'slides/slide2.xml'],
          ),
          'ppt/slides/slide1.xml': slide('추진 일정'),
          'ppt/slides/slide2.xml': slide('소요 예산'),
          'ppt/slides/_rels/slide1.xml.rels': rels(['rId1', 'comments', '../comments/comment1.xml']),
          'ppt/slides/_rels/slide2.xml.rels': rels([
            'rId1',
            'http://schemas.microsoft.com/office/2018/10/relationships/comments',
            '../comments/modernComment_1.xml',
          ]),
          'ppt/comments/comment1.xml': `<p:cmLst ${P}><p:cm authorId="0"><p:text>6월로 미루기로 함</p:text></p:cm></p:cmLst>`,
          'ppt/comments/modernComment_1.xml': `<p188:cmLst xmlns:p188="http://schemas.microsoft.com/office/powerpoint/2018/8/main" ${A}><p188:cm id="1"><p188:replyLst><p188:reply id="2">${said('2억으로 확정')}</p188:reply></p188:replyLst>${said('금액이 맞나요?')}</p188:cm></p188:cmLst>`,
        }),
      )
    ).lines;
    expect(lines.filter((l) => !l.heading).map((l) => [l.page, l.text])).toEqual([
      [1, '추진 일정'],
      [1, expect.stringMatching(/: 6월로 미루기로 함$/)],
      [2, '소요 예산'],
      [2, expect.stringMatching(/: 금액이 맞나요\? \/ 2억으로 확정$/)],
    ]);
  });
});
