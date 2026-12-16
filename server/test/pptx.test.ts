import { crc32, deflateRawSync } from 'node:zlib';
import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { detectFormat, parseFile } from '../src/parse/index.ts';
import { inReadingOrder, parsePptx, realDescription } from '../src/parse/pptx.ts';
import { at, child, childrenOf, descendants, parseXml } from '../src/parse/xml.ts';
import { openZip } from '../src/parse/zip.ts';

// ---------------------------------------------------------------------------
// A ZIP writer, enough to build fixtures: stored or deflated entries, no extras.
// ---------------------------------------------------------------------------

interface EntryOptions {
  deflate?: boolean;
  /** Flag bits to set on top of UTF-8 names (bit 0 marks an encrypted entry). */
  flags?: number;
  /** Lie about the uncompressed size. */
  declaredSize?: number;
  /** Lie about the checksum. */
  crc?: number;
}

function makeZip(files: Array<[name: string, content: string | Uint8Array, opts?: EntryOptions]>): Uint8Array {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content, opts = {}] of files) {
    const data = Buffer.from(typeof content === 'string' ? Buffer.from(content, 'utf8') : content);
    const stored = opts.deflate ? deflateRawSync(data) : data;
    const nameBytes = Buffer.from(name, 'utf8');
    const fields = Buffer.alloc(26);
    fields.writeUInt16LE(20, 0); // version needed
    fields.writeUInt16LE(0x800 | (opts.flags ?? 0), 2);
    fields.writeUInt16LE(opts.deflate ? 8 : 0, 4);
    fields.writeUInt32LE(opts.crc ?? crc32(data), 10);
    fields.writeUInt32LE(stored.length, 14);
    fields.writeUInt32LE(opts.declaredSize ?? data.length, 18);
    fields.writeUInt16LE(nameBytes.length, 22);
    const head = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), fields, nameBytes]);
    const tail = Buffer.alloc(16); // comment length, disk, attributes, then the local header's offset
    tail.writeUInt32LE(offset, 12);
    central.push(Buffer.concat([Buffer.from([0x50, 0x4b, 0x01, 0x02, 20, 0]), fields, tail.subarray(2), nameBytes]));
    local.push(head, stored);
    offset += head.length + stored.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...local, directory, end]));
}

describe('zip', () => {
  it('reads stored and deflated entries by name', () => {
    const zip = openZip(
      makeZip([
        ['a/plain.txt', '가나다'],
        ['b/Packed.xml', '<x>'.repeat(5000), { deflate: true }],
        ['dir/', ''],
      ]),
    );
    expect(zip.names()).toEqual(['a/plain.txt', 'b/Packed.xml']);
    expect(Buffer.from(zip.read('a/plain.txt')!).toString('utf8')).toBe('가나다');
    expect(zip.read('b/Packed.xml')!.length).toBe(15000);
    // Part names in office packages are case-insensitive.
    expect(zip.read('B/packed.XML')!.length).toBe(15000);
    expect(zip.read('missing')).toBeUndefined();
  });

  it('finds the directory behind an archive comment and rejects what is not a ZIP', () => {
    const plain = makeZip([['x', 'y']]);
    const commented = new Uint8Array(plain.length + 7);
    commented.set(plain);
    commented[plain.length - 2] = 7; // comment length in the end record
    expect(Buffer.from(openZip(commented).read('x')!).toString()).toBe('y');
    expect(() => openZip(new Uint8Array(100))).toThrow(/손상/);
    expect(() => openZip(plain.subarray(0, plain.length - 30))).toThrow(/손상/);
  });

  it('refuses encrypted entries and entries that fail their checksum', () => {
    const zip = openZip(
      makeZip([
        ['secret', 'x', { flags: 1 }],
        ['bad', 'hello', { crc: 1234 }],
        ['fine', 'ok'],
      ]),
    );
    expect(() => zip.read('secret')).toThrow(/암호/);
    expect(() => zip.read('bad')).toThrow(/손상/);
    expect(Buffer.from(zip.read('fine')!).toString()).toBe('ok');
  });

  it('stops inflating at the cap, whatever size the entry declares', () => {
    const megabyte = new Uint8Array(1024 * 1024);
    // An honest entry that is simply too big for the budget.
    const big = openZip(
      makeZip([
        ['big', megabyte, { deflate: true }],
        ['small', 'ok'],
      ]),
      { maxTotal: 1000 },
    );
    expect(() => big.read('big')).toThrow(/커지는/);
    // An entry that declares ten bytes and inflates to a megabyte.
    const liar = openZip(
      makeZip([
        ['liar', megabyte, { deflate: true, declaredSize: 10 }],
        ['small', 'ok'],
      ]),
    );
    expect(() => liar.read('liar')).toThrow(/커지는/);
    // After one overrun nothing more is inflated from that archive.
    expect(() => liar.read('small')).toThrow(/커지는/);
    // The budget is for all entries together, and reading one twice does not spend it twice.
    const two = openZip(
      makeZip([
        ['a', megabyte, { deflate: true }],
        ['b', megabyte, { deflate: true }],
      ]),
      { maxTotal: 1024 * 1024 + 10 },
    );
    expect(two.read('a')!.length).toBe(megabyte.length);
    expect(two.read('a')!.length).toBe(megabyte.length);
    expect(() => two.read('b')).toThrow(/커지는/);
  });
});

describe('xml', () => {
  it('reads elements, attributes and text with prefixes kept', () => {
    const root = parseXml(`<?xml version="1.0" encoding="UTF-8"?>
      <!DOCTYPE p:sld [ <!ENTITY big "&big;&big;"> ]>
      <p:sld xmlns:p="urn:p" show='0'><!-- a comment with <tags> -->
        <a:t note="1 &gt; 0 &amp; &quot;q&quot;" expr="a>b">R&amp;D &lt;안&gt; &#44032;&#xAC01; &big; &unknown;</a:t>
        <a:t><![CDATA[<raw> & kept]]></a:t><a:br/>
      </p:sld>`);
    const sld = child(root, 'p:sld')!;
    expect(sld.attrs.show).toBe('0');
    const [first, second] = childrenOf(sld, 'a:t');
    expect(first!.attrs).toEqual({ note: '1 > 0 & "q"', expr: 'a>b' });
    // Entities the file defines itself are never expanded.
    expect(first!.text).toBe('R&D <안> 가각 &big; &unknown;');
    expect(second!.text).toBe('<raw> & kept');
    expect(child(sld, 'a:br')).toEqual({ name: 'a:br', attrs: {}, children: [], text: '' });
    expect(child(sld, 't')).toBeUndefined();
  });

  it('keeps what a broken document has', () => {
    // A closing tag that matches nothing, a tag closed by its parent, and a document cut short.
    const root = parseXml('<a><b>one</x><c>two</b><d>three</d></a><e><f>four');
    expect(descendants(root, 'c')[0]!.text).toBe('two');
    expect(at(root, 'a', 'd')?.text).toBe('three');
    expect(at(root, 'e', 'f')?.text).toBe('four');
    expect(parseXml('').children).toEqual([]);
    expect(parseXml('no markup at all').text).toBe('no markup at all');
  });

  it('decodes UTF-16 with a byte order mark and refuses absurd nesting', () => {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<a t="값">글</a>', 'utf16le')]);
    const a = child(parseXml(new Uint8Array(utf16)), 'a')!;
    expect([a.attrs.t, a.text]).toEqual(['값', '글']);
    expect(() => parseXml('<a>'.repeat(5000))).toThrow(/깊/);
  });
});

// ---------------------------------------------------------------------------
// A presentation built in memory
// ---------------------------------------------------------------------------

const NS =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

const rels = (...items: Array<[id: string, kind: string, target: string]>) =>
  `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, kind, target]) => `<Relationship Id="${id}" Type="${REL}/${kind}" Target="${target}"/>`).join('')}</Relationships>`;
const xfrm = (x: number, y: number, tag = 'a:xfrm') =>
  `<${tag}><a:off x="${x}" y="${y}"/><a:ext cx="3000000" cy="600000"/></${tag}>`;
const para = (text: string, pPr = '') => `<a:p>${pPr}<a:r><a:rPr lang="ko-KR"/><a:t>${text}</a:t></a:r></a:p>`;
const shape = (o: { ph?: string; at?: [number, number]; body: string; lstStyle?: string }) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="2" name="shape"/><p:cNvSpPr/><p:nvPr>${o.ph ?? ''}</p:nvPr></p:nvSpPr><p:spPr>${o.at ? xfrm(...o.at) : ''}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle>${o.lstStyle ?? ''}</a:lstStyle>${o.body}</p:txBody></p:sp>`;
const picture = (id: string, descr: string, y: number) =>
  `<p:pic><p:nvPicPr><p:cNvPr id="9" name="Picture 8" descr="${descr}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(500000, y)}</p:spPr></p:pic>`;
const frame = (y: number, uri: string, graphic: string) =>
  `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="5" name="frame"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${xfrm(500000, y, 'p:xfrm')}<a:graphic><a:graphicData uri="${uri}">${graphic}</a:graphicData></a:graphic></p:graphicFrame>`;
const tree = (shapes: string) =>
  `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes}</p:spTree></p:cSld>`;
const cell = (text: string, attrs = '') =>
  `<a:tc${attrs}><a:txBody><a:bodyPr/><a:lstStyle/>${text ? para(text) : '<a:p/>'}</a:txBody><a:tcPr/></a:tc>`;

/** A real picture, big enough to be kept as a figure. */
function png(colour: string): Uint8Array {
  const canvas = createCanvas(96, 160);
  const g = canvas.getContext('2d');
  g.fillStyle = colour;
  g.fillRect(0, 0, 96, 160);
  g.fillStyle = '#000';
  g.fillRect(10, 10, 40, 100);
  return new Uint8Array(canvas.toBuffer('image/png'));
}

// Shown first, although its file is numbered second.
const firstSlide = `${XML}<p:sld ${NS}>${tree(
  [
    shape({
      ph: '<p:ph type="sldNum" idx="12"/>',
      body: '<a:p><a:fld id="{1}" type="slidenum"><a:t>1</a:t></a:fld></a:p>',
    }),
    shape({ ph: '<p:ph type="ftr" idx="11"/>', body: para('대외비 아님') }),
    // A page number drawn in a plain text box.
    shape({
      at: [8000000, 6400000],
      body: '<a:p><a:r><a:t>- </a:t></a:r><a:fld id="{2}" type="slidenum"><a:t>1</a:t></a:fld><a:r><a:t> -</a:t></a:r></a:p>',
    }),
    shape({ at: [6000000, 4000000], body: para('오른쪽 아래 글상자') }),
    shape({ at: [500000, 4050000], body: para('왼쪽 아래 글상자') }),
    // No position of its own: the layout puts it under the title.
    shape({
      ph: '<p:ph idx="1"/>',
      body:
        para('첫째 항목') +
        para('둘째 수준', '<a:pPr lvl="1"/>') +
        para('글머리 없는 문단', '<a:pPr><a:buNone/></a:pPr>') +
        '<a:p><a:r><a:t>줄바꿈</a:t></a:r><a:br/><a:r><a:t>다음 줄 R&amp;D</a:t></a:r></a:p>' +
        '<a:p><a:r><a:t>기준일: </a:t></a:r><a:fld id="{3}" type="datetime1"><a:t>2026. 12. 7.</a:t></a:fld></a:p>' +
        '<a:p><a:endParaRPr lang="ko-KR"/></a:p>',
    }),
    shape({ ph: '<p:ph type="body" idx="13"/>', body: para('개요 문단') }),
    shape({ ph: '<p:ph type="title"/>', body: para('분기 실적') + para('보고') }),
    picture('rId3', '조직도 사진', 5000000),
    `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="20" name="group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="500000" y="3000000"/><a:ext cx="4000000" cy="500000"/><a:chOff x="0" y="0"/><a:chExt cx="8000000" cy="1000000"/></a:xfrm></p:grpSpPr>${shape({ at: [4000000, 0], body: para('묶음 오른쪽') })}${shape({ at: [0, 0], body: para('묶음 왼쪽') })}</p:grpSp>`,
    shape({ at: [500000, 3600000], body: para('세') + para('로') + para('글') }),
  ].join(''),
)}</p:sld>`;

const table = `<a:tbl><a:tblPr/><a:tblGrid><a:gridCol w="1"/><a:gridCol w="1"/><a:gridCol w="1"/></a:tblGrid>
  <a:tr h="1">${cell('구분', ' rowSpan="2"')}${cell('인원', ' gridSpan="2"')}${cell('', ' hMerge="1"')}</a:tr>
  <a:tr h="1">${cell('', ' vMerge="1"')}${cell('남')}${cell('여')}</a:tr>
  <a:tr h="1">${cell('본부|지원')}${cell('12')}${cell('8')}</a:tr></a:tbl>`;

// Shown second, hidden, and without a title.
const secondSlide = `${XML}<p:sld ${NS} show="0">${tree(
  [
    frame(
      5000000,
      'http://schemas.openxmlformats.org/drawingml/2006/diagram',
      '<dgm:relIds xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" r:dm="rId4" r:lo="rId9" r:qs="rId9" r:cs="rId9"/>',
    ),
    frame(
      3000000,
      'http://schemas.openxmlformats.org/drawingml/2006/chart',
      '<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId3"/>',
    ),
    frame(1000000, 'http://schemas.openxmlformats.org/drawingml/2006/table', table),
    picture('rId2', '그림 3', 6000000),
    `<mc:AlternateContent><mc:Choice Requires="p14"><p:contentPart r:id="rId9"/></mc:Choice><mc:Fallback>${shape({ at: [500000, 6500000], body: para('대체 글상자') })}</mc:Fallback></mc:AlternateContent>`,
    picture('rId5', '', 6600000),
  ].join(''),
)}</p:sld>`;

const numbers = (format: string, values: number[]) =>
  `<c:numRef><c:f>Sheet1!$B$2:$B$4</c:f><c:numCache><c:formatCode>${format}</c:formatCode><c:ptCount val="${values.length}"/>${values.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join('')}</c:numCache></c:numRef>`;
const strings = (values: string[]) =>
  `<c:strRef><c:f>Sheet1!$A$1</c:f><c:strCache><c:ptCount val="${values.length}"/>${values.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join('')}</c:strCache></c:strRef>`;
const series = (name: string, format: string, values: number[]) =>
  `<c:ser><c:idx val="0"/><c:order val="0"/><c:tx>${strings([name])}</c:tx><c:cat>${strings(['1분기', '2분기', '3분기'])}</c:cat><c:val>${numbers(format, values)}</c:val></c:ser>`;
const chart = `${XML}<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>분기별 </a:t></a:r><a:r><a:t>매출</a:t></a:r></a:p></c:rich></c:tx></c:title>
  <c:plotArea><c:layout/>
    <c:barChart><c:barDir val="col"/>${series('매출(억원)', '#,##0', [1234.0000000001, 987, 12345.6])}</c:barChart>
    <c:lineChart>${series('성장률', '0.0%', [0.153, -0.2, 0.0449])}</c:lineChart>
    <c:catAx><c:axId val="1"/></c:catAx></c:plotArea></c:chart></c:chartSpace>`;

const point = (id: string, text: string, type = '') =>
  `<dgm:pt modelId="${id}"${type ? ` type="${type}"` : ''}><dgm:prSet/><dgm:spPr/><dgm:t><a:bodyPr/><a:lstStyle/>${text ? para(text) : '<a:p/>'}</dgm:t></dgm:pt>`;
const link = (from: string, to: string, order: number, type = '') =>
  `<dgm:cxn modelId="c${from}${to}"${type ? ` type="${type}"` : ''} srcId="${from}" destId="${to}" srcOrd="${order}" destOrd="0"/>`;
// Points are listed in the order they were made, which is not the order they are shown in.
const diagram = `${XML}<dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <dgm:ptLst>${point('doc', '', 'doc')}${point('B', '실행')}${point('A1', '조사')}${point('A', '기획')}${point('t1', '', 'parTrans')}${point('p1', '그림자', 'pres')}</dgm:ptLst>
  <dgm:cxnLst>${link('doc', 'B', 1)}${link('A', 'A1', 0)}${link('doc', 'A', 0)}${link('A', 'p1', 0, 'presOf')}</dgm:cxnLst></dgm:dataModel>`;

const layout = `${XML}<p:sldLayout ${NS}>${tree(
  shape({ ph: '<p:ph type="title"/>', at: [500000, 300000], body: para('마스터 제목 스타일 편집') }) +
    shape({ ph: '<p:ph type="body" idx="1"/>', at: [500000, 1500000], body: para('마스터 텍스트 스타일 편집') }) +
    // A body placeholder whose first level is plain text, as in many templates.
    shape({
      ph: '<p:ph type="body" idx="13"/>',
      at: [500000, 2500000],
      lstStyle: '<a:lvl1pPr><a:buNone/></a:lvl1pPr>',
      body: para('마스터 텍스트'),
    }),
)}</p:sldLayout>`;

const notes = `${XML}<p:notes ${NS}>${tree(
  shape({ ph: '<p:ph type="sldImg"/>', body: '' }) +
    shape({
      ph: '<p:ph type="body" idx="1"/>',
      body: `${para('3분기 반등을 강조')}<a:p><a:endParaRPr/></a:p>${para('질문은 끝에 받기')}`,
    }) +
    shape({
      ph: '<p:ph type="sldNum" idx="10"/>',
      body: '<a:p><a:fld id="{4}" type="slidenum"><a:t>1</a:t></a:fld></a:p>',
    }) +
    // Decks converted from the old format keep the number in a box that is no longer a placeholder.
    shape({ body: '<a:p><a:fld id="{5}" type="slidenum"><a:t>1</a:t></a:fld></a:p>' }),
)}</p:notes>`;

const red = png('#c00');
const blue = png('#00c');
const tiny = new Uint8Array(createCanvas(16, 16).toBuffer('image/png'));

const deck = makeZip([
  [
    '[Content_Types].xml',
    `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>`,
  ],
  ['_rels/.rels', rels(['rId1', 'officeDocument', 'ppt/presentation.xml'])],
  [
    'ppt/presentation.xml',
    `${XML}<p:presentation ${NS}><p:sldMasterIdLst/><p:sldIdLst><p:sldId id="257" r:id="rId7"/><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/></p:presentation>`,
    { deflate: true },
  ],
  [
    'ppt/_rels/presentation.xml.rels',
    rels(['rId2', 'slide', 'slides/slide1.xml'], ['rId7', 'slide', 'slides/slide2.xml']),
  ],
  ['ppt/slides/slide1.xml', secondSlide, { deflate: true }],
  [
    'ppt/slides/_rels/slide1.xml.rels',
    rels(
      ['rId2', 'image', '../media/image2.png'],
      ['rId3', 'chart', '../charts/chart1.xml'],
      ['rId4', 'diagramData', '/ppt/diagrams/data1.xml'],
      ['rId5', 'image', '../media/image3.png'],
    ),
  ],
  ['ppt/slides/slide2.xml', firstSlide, { deflate: true }],
  [
    'ppt/slides/_rels/slide2.xml.rels',
    rels(
      ['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'],
      ['rId2', 'notesSlide', '../notesSlides/notesSlide1.xml'],
      ['rId3', 'image', '../media/image1.png'],
    ),
  ],
  ['ppt/slideLayouts/slideLayout1.xml', layout],
  ['ppt/notesSlides/notesSlide1.xml', notes],
  ['ppt/charts/chart1.xml', chart, { deflate: true }],
  ['ppt/diagrams/data1.xml', diagram],
  ['ppt/media/image1.png', red],
  ['ppt/media/image2.png', blue],
  ['ppt/media/image3.png', tiny],
]);

describe('pptx', () => {
  it('is recognised by its content, not its name', () => {
    expect(detectFormat(deck, '보고.pptx')).toBe('pptx');
    expect(detectFormat(deck, '잘못된 이름.docx')).toBe('pptx');
    expect(detectFormat(deck, 'noext')).toBe('pptx');
    // Other packages keep their old answers.
    const word = makeZip([
      ['[Content_Types].xml', '<Types/>'],
      ['word/document.xml', '<w:document/>'],
    ]);
    expect(detectFormat(word, 'a.docx')).toBe('docx');
    expect(detectFormat(word, 'a')).toBe('docx');
    expect(
      detectFormat(
        makeZip([
          ['mimetype', 'application/hwp+zip'],
          ['Contents/section0.xml', '<x/>'],
        ]),
        'a.hwpx',
      ),
    ).toBe('hwpx');
  });

  it('reads slides in the order of the show, each under its title', async () => {
    const parsed = await parsePptx(deck);
    expect(parsed.format).toBe('pptx');
    expect(parsed.pageCount).toBe(2);
    expect(parsed.titleHint).toBe('분기 실적 보고');
    expect(parsed.warnings).toEqual([]);
    expect(parsed.lines.filter((l) => l.heading).map((l) => [l.page, l.heading, l.text])).toEqual([
      [1, 2, '분기 실적 보고'],
      [2, 2, '슬라이드 2'],
    ]);
    expect(parsed.lines.every((l) => l.page === 1 || l.page === 2)).toBe(true);
  });

  it('reads a slide from the top down: bullets, groups, pictures, then notes', async () => {
    const parsed = await parsePptx(deck);
    const first = parsed.lines.filter((l) => l.page === 1);
    expect(first.map((l) => l.text)).toEqual([
      '분기 실적 보고',
      '- 첫째 항목',
      '◦ 둘째 수준',
      '글머리 없는 문단',
      '- 줄바꿈 다음 줄 R&D',
      '- 기준일: 2026. 12. 7.',
      '개요 문단',
      '묶음 왼쪽',
      '묶음 오른쪽',
      '세로글',
      '왼쪽 아래 글상자',
      '오른쪽 아래 글상자',
      '조직도 사진',
      '발표자 노트: 3분기 반등을 강조',
      '발표자 노트: 질문은 끝에 받기',
    ]);
    const figure = first.find((l) => l.figure)!;
    expect(figure.figure).toMatchObject({ mime: 'image/png', width: 96, height: 160, caption: '조직도 사진' });
    expect(parsed.media!.get(figure.figure!.hash)!.data).toEqual(red);
  });

  it('turns tables, charts and diagrams into text', async () => {
    const parsed = await parsePptx(deck);
    const second = parsed.lines.filter((l) => l.page === 2);
    expect(second.map((l) => `${l.table ? 'T' : l.figure ? 'F' : ' '} ${l.text}`)).toEqual([
      '  슬라이드 2',
      'T | 구분 | 인원 | 인원 |',
      'T | 구분 | 남 | 여 |',
      'T | 본부/지원 | 12 | 8 |',
      '  [차트] 분기별 매출',
      'T | 구분 | 매출(억원) | 성장률 |',
      'T | 1분기 | 1,234 | 15.3% |',
      'T | 2분기 | 987 | -20.0% |',
      'T | 3분기 | 12,346 | 4.5% |',
      '  - 기획',
      '  ◦ 조사',
      '  - 실행',
      // "그림 3" is a name PowerPoint made up, not a description.
      'F ',
      '  대체 글상자',
    ]);
    // The icon-sized picture is not a figure; the two real ones are stored once each.
    expect(parsed.media!.size).toBe(2);
  });

  it('goes through parseFile like every other format', async () => {
    const parsed = await parseFile(deck, detectFormat(deck, 'a.pptx'));
    expect(parsed.lines.filter((l) => l.figure)).toHaveLength(2);
    expect(parsed.lines.filter((l) => l.table)).toHaveLength(7);
  });

  it('survives a package with parts missing', async () => {
    const bare = makeZip([
      [
        '[Content_Types].xml',
        '<Types><Override ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>',
      ],
      [
        'ppt/presentation.xml',
        `<p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>`,
      ],
      [
        'ppt/_rels/presentation.xml.rels',
        rels(['rId1', 'slide', 'slides/slide1.xml'], ['rId2', 'slide', 'slides/gone.xml']),
      ],
      [
        'ppt/slides/slide1.xml',
        `<p:sld ${NS}>${tree(shape({ ph: '<p:ph type="ctrTitle"/>', body: para('표지') }) + shape({ ph: '<p:ph type="subTitle" idx="1"/>', body: para('부제') }) + picture('rId404', '', 0))}</p:sld>`,
      ],
    ]);
    const parsed = await parsePptx(bare);
    expect(parsed.pageCount).toBe(2);
    expect(parsed.lines.map((l) => l.text)).toEqual(['표지', '부제', '슬라이드 2']);
    expect(parsed.warnings).toEqual(['슬라이드 2의 내용을 읽지 못함']);
    await expect(parsePptx(makeZip([['hello.txt', 'hi']]))).rejects.toThrow(/본문/);
  });
});

describe('reading order', () => {
  const box = (x: number, y: number, h = 10) => ({ x, y, w: 10, h });
  it('reads rows from the top and each row from the left', () => {
    const items = [
      { id: 'right', box: box(60, 22) },
      { id: 'bottom', box: box(0, 80) },
      { id: 'left', box: box(0, 20) },
      { id: 'top', box: box(30, 0) },
    ];
    expect(inReadingOrder(items, 100).map((i) => i.id)).toEqual(['top', 'left', 'right', 'bottom']);
  });
  it('keeps a shape without a position behind the one before it', () => {
    const items = [
      { id: 'first' },
      { id: 'low', box: box(0, 50) },
      { id: 'after low' },
      { id: 'high', box: box(0, 10) },
    ];
    expect(inReadingOrder(items, 100).map((i) => i.id)).toEqual(['first', 'high', 'low', 'after low']);
  });
});

describe('alternative text', () => {
  it('is a caption only when a person wrote it', () => {
    for (const made of [
      'Picture 3',
      '그림 3',
      '화살표32',
      '내용 개체 틀 4',
      'image1.png',
      'C:\\Users\\a\\b.jpg',
      'EMB000010b81894',
      '072',
      '텍스트, 스크린샷이(가) 표시된 사진 자동 생성된 설명',
      '',
    ])
      expect(realDescription(made)).toBeUndefined();
    expect(realDescription(' 2024년  조직도 ')).toBe('2024년 조직도');
    expect(realDescription('돋보기')).toBe('돋보기');
  });

  it('keeps the name a deck prints over every slide once, on the first, and takes it for the title', async () => {
    const name = shape({ at: [500000, 200000], body: para('가람시 공유 킥보드 현황') });
    const said = ['운영 대수는 해마다 늘었다', '매출은 두 배가 되었다', '도크는 아직 적다', '정비 인력은 모자라다'];
    const slides = said.map(
      (t) => `${XML}<p:sld ${NS}>${tree(name + shape({ at: [500000, 2500000], body: para(t) }))}</p:sld>`,
    );
    const parsed = await parsePptx(
      makeZip([
        [
          '[Content_Types].xml',
          `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
        ],
        ['_rels/.rels', rels(['rId1', 'officeDocument', 'ppt/presentation.xml'])],
        [
          'ppt/presentation.xml',
          `${XML}<p:presentation ${NS}><p:sldMasterIdLst/><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`).join('')}</p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/></p:presentation>`,
        ],
        [
          'ppt/_rels/presentation.xml.rels',
          rels(...slides.map((_, i): [string, string, string] => [`rId${i + 1}`, 'slide', `slides/slide${i + 1}.xml`])),
        ],
        ...slides.map((xml, i): [string, string] => [`ppt/slides/slide${i + 1}.xml`, xml]),
      ]),
    );
    expect(parsed.titleHint).toBe('가람시 공유 킥보드 현황');
    // Once, on the first slide; a running header on the others.
    expect(parsed.lines.filter((l) => l.text === '가람시 공유 킥보드 현황').map((l) => l.page)).toEqual([1]);
    expect(parsed.stats?.furniture).toContain('가람시 공유 킥보드 현황');
    for (const [i, t] of said.entries()) expect(parsed.lines.some((l) => l.page === i + 1 && l.text === t)).toBe(true);
  });
});
