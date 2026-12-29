/**
 * A Word document read as it stands on its page (parse/docx.ts): the numbers Word counts by itself, the columns of
 * tables with merged cells, equations, notes, comments, text boxes. Every file here is made in the test.
 */
import { describe, expect, it } from 'vitest';
import { parseDocx } from '../src/parse/docx.ts';
import { Numbers, numberIn } from '../src/parse/docx-numbers.ts';
import { mathText } from '../src/parse/omml.ts';
import { symbolFont, symbolText, wingdingsText } from '../src/parse/symbols.ts';
import { child, parseXml } from '../src/parse/xml.ts';
import { storedZip } from '../src/parse/zip.ts';

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const NS = `xmlns:w="${W}" xmlns:r="${REL}" xmlns:m="${M}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"`;
const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';

/** A document with this body, and its parts: each is named by its kind ("styles", "footnotes"). */
function word(body: string, parts: Record<string, string> = {}, ns = NS): Uint8Array {
  const enc = (s: string) => new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?>${s}`);
  const names = Object.keys(parts);
  return storedZip([
    ['[Content_Types].xml', enc('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')],
    [
      '_rels/.rels',
      enc(
        `<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
      ),
    ],
    [
      'word/_rels/document.xml.rels',
      enc(
        `<Relationships xmlns="${RELS}">${names.map((n, i) => `<Relationship Id="rP${i}" Type="${REL}/${n}" Target="${n}.xml"/>`).join('')}</Relationships>`,
      ),
    ],
    ['word/document.xml', enc(`<w:document ${ns}><w:body>${body}</w:body></w:document>`)],
    ...names.map((n) => [`word/${n}.xml`, enc(`<w:${n} ${NS}>${parts[n]}</w:${n}>`)] as const),
  ]);
}
const run = (t: string, props = '') =>
  `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (t: string, props = '') =>
  `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${t.startsWith('<') ? t : run(t)}</w:p>`;
const cell = (body: string, props = '') =>
  `<w:tc><w:tcPr>${props}</w:tcPr>${body.startsWith('<') ? body : p(body)}</w:tc>`;
const span = (n: number) => `<w:gridSpan w:val="${n}"/>`;
const row = (...cells: string[]) => `<w:tr>${cells.join('')}</w:tr>`;
const table = (...rows: string[]) => `<w:tbl><w:tblPr/><w:tblGrid/>${rows.join('')}</w:tbl>`;
const texts = async (data: Uint8Array) => (await parseDocx(data)).lines.map((l) => l.text);
const numbered = (num: number, level = 0) => `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${num}"/></w:numPr>`;

describe('the numbers Word gives by itself', () => {
  const level = (n: number, format: string, text: string, more = '') =>
    `<w:lvl w:ilvl="${n}"><w:start w:val="1"/><w:numFmt w:val="${format}"/>${more}<w:lvlText w:val="${text}"/></w:lvl>`;
  const numbering = [
    `<w:abstractNum w:abstractNumId="0">${level(0, 'decimal', '제%1조')}${level(1, 'decimalEnclosedCircle', '%2')}${level(2, 'ganada', '%3.')}</w:abstractNum>`,
    `<w:abstractNum w:abstractNumId="1">${level(0, 'bullet', '')}${level(1, 'bullet', 'o')}</w:abstractNum>`,
    `<w:abstractNum w:abstractNumId="2">${level(0, 'upperRoman', '%1.', '<w:pStyle w:val="Chapter"/>')}${level(1, 'decimal', '%1-%2', '<w:isLgl/>')}</w:abstractNum>`,
    '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>',
    '<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>',
    '<w:num w:numId="3"><w:abstractNumId w:val="2"/></w:num>',
    '<w:num w:numId="4"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="7"/></w:lvlOverride></w:num>',
  ].join('');

  it('stand before their paragraphs, each level counted and begun again as Word does', async () => {
    const body = [
      p('(목적) 별빛도서관의 운영을 정한다.', numbered(1)),
      p('(대출) 다음과 같다.', numbered(1)),
      p('회원은 다섯 권까지 빌린다.', numbered(1, 1)),
      p('회원증을 낸다.', numbered(1, 2)),
      p('기한은 두 주로 한다.', numbered(1, 2)),
      p('연체하면 빌릴 수 없다.', numbered(1, 1)),
      p('다시 묻는다.', numbered(1, 2)),
      p('(휴관) 월요일에 쉰다.', numbered(1)),
      p('(특칙) 따로 정한다.', numbered(4)),
      p('(부칙) 뒤에 둔다.', numbered(4)),
    ].join('');
    expect(await texts(word(body, { numbering }))).toEqual([
      '제1조 (목적) 별빛도서관의 운영을 정한다.',
      '제2조 (대출) 다음과 같다.',
      '① 회원은 다섯 권까지 빌린다.',
      '가. 회원증을 낸다.',
      '나. 기한은 두 주로 한다.',
      '② 연체하면 빌릴 수 없다.',
      '가. 다시 묻는다.',
      '제3조 (휴관) 월요일에 쉰다.',
      '제7조 (특칙) 따로 정한다.',
      '제8조 (부칙) 뒤에 둔다.',
    ]);
  });

  it('are taken from the style where the paragraph says nothing of them, and given to no paragraph that switches them off', async () => {
    const styles =
      '<w:style w:type="paragraph" w:styleId="Chapter"><w:name w:val="heading 1"/><w:pPr><w:numPr><w:numId w:val="3"/></w:numPr></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Sub"><w:name w:val="장 제목"/><w:basedOn w:val="Chapter"/></w:style>';
    const body = [
      p('총칙', '<w:pStyle w:val="Chapter"/>'),
      p('운영', '<w:pStyle w:val="Sub"/>'),
      p('대출', numbered(3, 1)),
      p('차례 없음', `<w:pStyle w:val="Chapter"/>${numbered(0)}`),
    ].join('');
    const { lines, titleHint } = await parseDocx(word(body, { numbering, styles }));
    expect(lines).toEqual([
      { text: 'I. 총칙', heading: 1 },
      { text: 'II. 운영', heading: 1 },
      { text: '2-1 대출' },
      { text: '차례 없음', heading: 1 },
    ]);
    expect(titleHint).toBe('I. 총칙');
  });

  it('are marks where the list is a bulleted one', async () => {
    const [first, second] = await texts(word(p('준비물', numbered(2)) + p('연필', numbered(2, 1)), { numbering }));
    expect(first).toBe('- 준비물');
    expect(second).toMatch(/^\S 연필$/);
  });

  it('are written as each way of counting writes them', () => {
    expect(
      ['ganada', 'chosung', 'koreanCounting', 'koreanLegal', 'upperRoman', 'lowerLetter'].map((f) => numberIn(f, 4)),
    ).toEqual(['라', 'ㄹ', '사', '넷', 'IV', 'd']);
    expect([numberIn('koreanCounting', 24), numberIn('ideographDigital', 11), numberIn('koreanLegal', 21)]).toEqual([
      '이십사',
      '十一',
      '스물하나',
    ]);
    expect([
      numberIn('decimalEnclosedCircle', 21),
      numberIn('decimalEnclosedCircle', 51),
      numberIn('decimalZero', 3),
    ]).toEqual(['㉑', '(51)', '03']);
    expect([numberIn('lowerLetter', 27), numberIn('none', 3), numberIn('something new', 3)]).toEqual(['aa', '', '3']);
    // A list told to begin at two thousand million has no letters for it.
    expect(numberIn('lowerLetter', 2_000_000_000)).toBe('2000000000');
  });

  it('pass over a paragraph struck out whole while its changes are tracked', async () => {
    const struck = `<w:p><w:pPr>${numbered(1)}<w:rPr><w:del w:id="1"/></w:rPr></w:pPr><w:del w:id="2"><w:r><w:delText>(폐지) 두지 않는다.</w:delText></w:r></w:del></w:p>`;
    const body = p('(목적) 운영을 정한다.', numbered(1)) + struck + p('(휴관) 월요일에 쉰다.', numbered(1));
    expect(await texts(word(body, { numbering }))).toEqual([
      '제1조 (목적) 운영을 정한다.',
      '제2조 (휴관) 월요일에 쉰다.',
    ]);
  });

  it('are none in a file without rules for them', () => {
    expect(new Numbers(undefined).next({ num: '1', level: 0 })).toBeUndefined();
  });
});

describe('a table of a Word document', () => {
  it('keeps each value under its column where cells are merged across and down', async () => {
    const t = table(
      row(cell('구분', '<w:vMerge w:val="restart"/>'), cell('2025년', span(2)), cell('2026년', span(2))),
      row(cell('', '<w:vMerge/>'), cell('상반기'), cell('하반기'), cell('상반기'), cell('하반기')),
      row(cell('대출'), cell('10'), cell('20'), cell('30'), cell('40')),
    );
    expect(await texts(word(t))).toEqual([
      '| 구분 | 2025년 | 2025년 | 2026년 | 2026년 |',
      '| 구분 | 상반기 | 하반기 | 상반기 | 하반기 |',
      '| 대출 | 10 | 20 | 30 | 40 |',
    ]);
  });

  it('begins a row where it begins, and ends a merge that nothing goes on with', async () => {
    const t = table(
      row(cell('1층', '<w:vMerge w:val="restart"/>'), cell('열람실'), cell('80석')),
      row(cell('', '<w:vMerge/>'), cell('서고'), cell('없음')),
      `<w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr>${cell('합계')}${cell('80석')}</w:tr>`,
      row(cell('', '<w:vMerge/>'), cell('강당'), cell('120석')),
    );
    expect(await texts(word(t))).toEqual([
      '| 1층 | 열람실 | 80석 |',
      '| 1층 | 서고 | 없음 |',
      '|  | 합계 | 80석 |',
      '|  | 강당 | 120석 |',
    ]);
  });

  it('keeps the paragraphs of a cell apart, and the lines of one', async () => {
    const t = table(
      row(cell('요일'), cell('시간')),
      row(cell(p('월') + p('화')), cell(p('<w:r><w:t>아침</w:t><w:br/><w:t>저녁</w:t></w:r>'))),
    );
    expect((await texts(word(t)))[1]).toBe('| 월 화 | 아침 저녁 |');
  });

  it('makes a row of each line where a label and its figures are set two to a cell', async () => {
    const t = table(
      row(cell('요일'), cell('오전'), cell('오후')),
      row(cell(p('월') + p('화')), cell(p('10') + p('20')), cell(p('30') + p('40'))),
    );
    expect((await texts(word(t))).slice(1)).toEqual(['| 월 | 10 | 30 |', '| 화 | 20 | 40 |']);
  });

  it('is read as a table inside a box drawn round it, and in one line inside a cell of a table', async () => {
    const inner = table(row(cell('이름'), cell('자리')), row(cell('가람'), cell('3번')));
    expect(await texts(word(table(row(cell(p('자리 배치') + inner + p(''))))))).toEqual([
      '자리 배치',
      '| 이름 | 자리 |',
      '| 가람 | 3번 |',
    ]);
    expect(await texts(word(table(row(cell('반'), cell('자리')), row(cell('1반'), cell(inner + p(''))))))).toEqual([
      '| 반 | 자리 |',
      '| 1반 | 이름 / 자리 ; 가람 / 3번 |',
    ]);
  });
});

describe('a paragraph of a Word document', () => {
  it('keeps an equation in its sentence', async () => {
    const eq =
      '<m:oMath><m:r><m:t>v=</m:t></m:r><m:f><m:num><m:r><m:t>d</m:t></m:r></m:num><m:den><m:r><m:t>t</m:t></m:r></m:den></m:f></m:oMath>';
    expect(await texts(word(`<w:p>${run('속도는 ')}${eq}${run('로 구한다.')}</w:p>`))).toEqual([
      '속도는 v=d/t 로 구한다.',
    ]);
  });

  it('keeps lines broken by hand apart, and says a break of one line for a new one', async () => {
    expect(await texts(word(p('<w:r><w:t>장소: 강당</w:t><w:br/><w:t>시간: 10시</w:t></w:r>')))).toEqual([
      '장소: 강당',
      '시간: 10시',
    ]);
  });

  it('is read as the file stands: what was added is, what was deleted, moved away or hidden is not', async () => {
    const body = `<w:p>${run('정원은 ')}<w:del w:id="1"><w:r><w:delText>40명</w:delText></w:r></w:del><w:ins w:id="2">${run('60명')}</w:ins><w:moveFrom w:id="3">${run('(예정)')}</w:moveFrom>${run('이다.')}${run('숨은 글', '<w:vanish/>')}</w:p>`;
    expect(await texts(word(body))).toEqual(['정원은 60명이다.']);
  });

  it('shows what its fields and its content controls show, not their codes', async () => {
    const field = `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> REF 목표 </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run('제2장')}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
    const simple = `<w:fldSimple w:instr=" MERGEFIELD 이름 ">${run('가람')}</w:fldSimple>`;
    const control = `<w:sdt><w:sdtPr/><w:sdtContent>${run('두 명')}</w:sdtContent></w:sdt>`;
    expect(await texts(word(`<w:p>${field}${run(' 참고: ')}${simple}${run(' 등 ')}${control}</w:p>`))).toEqual([
      '제2장 참고: 가람 등 두 명',
    ]);
  });

  it('gives a reading set over a word after it, and a symbol as the character it is drawn as', async () => {
    const ruby = `<w:r><w:ruby><w:rubyPr/><w:rt>${run('별')}</w:rt><w:rubyBase>${run('星')}</w:rubyBase></w:ruby></w:r>`;
    const tick = '<w:r><w:sym w:font="Wingdings" w:char="F0FC"/></w:r>';
    expect(await texts(word(`<w:p>${ruby}${run('을 보다 ')}${tick}</w:p>`))).toEqual(['星(별)을 보다 ✓']);
  });

  it('is a heading by its style or its level, however the style is named', async () => {
    const styles =
      '<w:style w:styleId="a1"><w:name w:val="heading 2"/></w:style><w:style w:styleId="a2"><w:name w:val="Title"/></w:style><w:style w:styleId="a3"><w:name w:val="항목"/><w:pPr><w:outlineLvl w:val="2"/></w:pPr></w:style>';
    const { lines, titleHint } = await parseDocx(
      word(
        p('이용 안내', '<w:pStyle w:val="a2"/>') +
          p('대출', '<w:pStyle w:val="a1"/>') +
          p('기한', '<w:pStyle w:val="a3"/>') +
          p('가'.repeat(200), '<w:outlineLvl w:val="0"/>'),
        { styles },
      ),
    );
    expect(lines.map((l) => l.heading)).toEqual([undefined, 2, 3, undefined]);
    expect(titleHint).toBe('이용 안내');
  });
});

describe('what a Word document says beside its text', () => {
  const footnotes = `<w:footnote w:type="separator" w:id="-1">${p('---')}</w:footnote><w:footnote w:id="2">${p('휴관일은 뺀다.')}</w:footnote>`;

  it('is a note after the paragraph that calls it, an endnote after the text', async () => {
    const endnotes = `<w:endnote w:id="3">${p('2026년 기준')}</w:endnote>`;
    const body = `<w:p>${run('두 주 안에 돌려준다.')}<w:r><w:footnoteReference w:id="2"/></w:r><w:r><w:endnoteReference w:id="3"/></w:r></w:p>${p('늦으면 연락한다.')}`;
    expect((await parseDocx(word(body, { footnotes, endnotes }))).lines).toEqual([
      { text: '두 주 안에 돌려준다.' },
      { text: '휴관일은 뺀다.', apart: true },
      { text: '늦으면 연락한다.' },
      { text: '2026년 기준', apart: true },
    ]);
  });

  it('is a comment, with the words it was made on', async () => {
    const comments = `<w:comment w:id="0" w:author="x">${p('세 주로 늘릴지 정할 것')}</w:comment>`;
    const body = `<w:p>${run('기한은 ')}<w:commentRangeStart w:id="0"/>${run('두 주')}<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r>${run('로 한다.')}</w:p>`;
    const [text, comment] = (await parseDocx(word(body, { comments }))).lines;
    expect(text).toEqual({ text: '기한은 두 주로 한다.' });
    expect(comment).toMatchObject({ apart: true });
    expect(comment!.text).toContain('두 주');
    expect(comment!.text).toContain('세 주로 늘릴지 정할 것');
  });

  it('is a text box, once, whichever way of writing it a program knows', async () => {
    const box = `<w:txbxContent>${p('문의: 1층 안내대')}</w:txbxContent>`;
    const both = `<mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor><a:graphic><a:graphicData><wps:wsp><wps:txbx>${box}</wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape><v:textbox>${box}</v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent>`;
    expect((await parseDocx(word(`<w:p>${run('이용 안내')}<w:r>${both}</w:r></w:p>`))).lines).toEqual([
      { text: '이용 안내' },
      { text: '문의: 1층 안내대', apart: true },
    ]);
  });

  it('is read in time however deep one way of writing it holds another', async () => {
    let inner = run('깊은 안내');
    for (let i = 0; i < 40; i++)
      inner = `<mc:AlternateContent><mc:Choice Requires="wps">${inner}</mc:Choice></mc:AlternateContent>`;
    expect(await texts(word(`<w:p>${inner}</w:p>`))).toEqual(['깊은 안내']);
  }, 5000);

  it('called or drawn inside a cell of a table, comes after the table', async () => {
    const t = table(
      row(cell('구분'), cell('기한')),
      row(cell('책'), cell(`<w:p>${run('두 주')}<w:r><w:footnoteReference w:id="2"/></w:r></w:p>`)),
    );
    expect(await texts(word(t, { footnotes }))).toEqual(['| 구분 | 기한 |', '| 책 | 두 주 |', '휴관일은 뺀다.']);
  });
});

describe('a Word document made another way', () => {
  it('is read whatever names its elements were given', async () => {
    const body = '<x:p><x:r><x:t>가람시 안내</x:t></x:r></x:p>';
    const data = storedZip([
      [
        'word/document.xml',
        new TextEncoder().encode(`<x:document xmlns:x="${W}"><x:body>${body}</x:body></x:document>`),
      ],
    ]);
    expect(await texts(data)).toEqual(['가람시 안내']);
  });

  it('is read by its paragraphs when it is nested deeper than a tree of it is built', async () => {
    const deep = '<w:sdt><w:sdtContent>'.repeat(600) + p('깊은 곳의 글') + '</w:sdtContent></w:sdt>'.repeat(600);
    const read = await parseDocx(word(p('겉의 글') + deep));
    expect(read.lines.map((l) => l.text)).toEqual(['겉의 글', '깊은 곳의 글']);
    expect(read.stats).toEqual({ textOnly: true });
  });

  it('is refused when it holds no document', async () => {
    await expect(parseDocx(storedZip([['readme.txt', new Uint8Array([65])]]))).rejects.toThrow();
  });
});

describe('an equation of an Office file', () => {
  const math = (inner: string) => mathText(child(parseXml(`<m:oMath xmlns:m="${M}">${inner}</m:oMath>`), 'm:oMath')!);
  const r = (t: string) => `<m:r><m:t>${t}</m:t></m:r>`;

  it('is written as a formula is typed', () => {
    expect(math(`<m:sSup><m:e>${r('x')}</m:e><m:sup>${r('2')}</m:sup></m:sSup>${r('+1')}`)).toBe('x^2+1');
    expect(math(`<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${r('x+1')}</m:e></m:rad>`)).toBe(
      '√(x+1)',
    );
    expect(
      math(
        `<m:nary><m:naryPr><m:chr m:val="∑"/></m:naryPr><m:sub>${r('i=1')}</m:sub><m:sup>${r('n')}</m:sup><m:e>${r('i')}</m:e></m:nary>`,
      ),
    ).toBe('∑_(i=1)^n i');
    expect(math(`<m:f><m:num>${r('a+b')}</m:num><m:den>${r('2')}</m:den></m:f>`)).toBe('(a+b)/2');
    expect(
      math(
        `<m:m><m:mr><m:e>${r('1')}</m:e><m:e>${r('0')}</m:e></m:mr><m:mr><m:e>${r('0')}</m:e><m:e>${r('1')}</m:e></m:mr></m:m>`,
      ),
    ).toBe('[1 0; 0 1]');
    // Only the word processor of the other format writes a fraction with this word.
    expect(math(r('turn over rate = 3'))).toBe('turn over rate=3');
  });
});

describe('a mark of Wingdings in a PDF', () => {
  it('is read by its place in the font, where the map of the file takes it for a letter', () => {
    const read = (text: string) => wingdingsText(text, 'ABCDEF+Wingdings-Regular'.slice(7));
    expect(['ž', 'Ÿ', '\u0081', '‚', 'ƒ', '„', '…', 'ü', 'Ø', '\uf0a7'].map(read)).toEqual([
      '·',
      '•',
      '①',
      '②',
      '③',
      '④',
      '⑤',
      '✓',
      '➢',
      '▪',
    ]);
  });

  it('leaves the letters of other faces, words, and a bullet that is one', () => {
    expect(wingdingsText('ž', 'HCRBatang')).toBe('ž');
    expect(wingdingsText('등대 점검', 'Wingdings-Regular')).toBe('등대 점검');
    expect(wingdingsText('•', 'Wingdings-Regular')).toBe('•');
    expect(wingdingsText('α', 'SymbolMT')).toBe('α');
  });

  it('knows the names a file gives the font', () => {
    expect(
      ['Wingdings-Regular', 'Wingdings2', 'Wingdings 3', 'SymbolMT', 'Symbol,Bold', 'Wingdings-Bold'].map(symbolFont),
    ).toEqual(['Wingdings', 'Wingdings 2', 'Wingdings 3', 'Symbol', 'Symbol', 'Wingdings']);
    expect(symbolFont('SymbolaGothic')).toBeUndefined();
  });
});

describe('a mark of a symbol font', () => {
  it('is the character it is drawn as, and none where no table says which', () => {
    expect(symbolText('\uf0fc', 'Wingdings')).toBe('✓');
    expect(symbolText('\uf061', 'Symbol')).toBe('α');
    expect(symbolText('가\uf0fc나', '가람체')).toBe('가나');
    expect(symbolText('그대로', 'Wingdings')).toBe('그대로');
    expect(symbolText('\uf0e8', 'Wingdings')).toBe('→');
    expect(symbolText('l', 'Wingdings')).toBe('●');
  });
});
