/**
 * Pictures in table cells across formats (parse/cell-pictures.ts): an HTML table's and a Word table's stay in
 * their cells as tokens where the row has words, and are figures after the table where it has none.
 */
import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { CellStandIns, cellPicture, PICTURE, picturesIn } from '../src/parse/cell-pictures.ts';
import { parseHtml } from '../src/parse/html.ts';
import { parseDocx } from '../src/parse/text.ts';
import { makeZip } from './helpers/formats.ts';

/** A small portrait-shaped picture with something on it, in a colour of its own. */
function portrait(colour: string, w = 40, h = 52): Uint8Array {
  const canvas = createCanvas(w, h);
  const g = canvas.getContext('2d');
  g.fillStyle = colour;
  g.fillRect(0, 0, w, h);
  g.fillStyle = '#000';
  g.fillRect(8, 8, w / 2, h / 2);
  return new Uint8Array(canvas.toBuffer('image/png'));
}
const dataUrl = (png: Uint8Array) => `data:image/png;base64,${Buffer.from(png).toString('base64')}`;

describe('stand-ins for pictures met in cells', () => {
  it('become their pictures’ tokens in rows with words, and figures after the table in rows of pictures alone', async () => {
    const s = new CellStandIns();
    const a = s.add(portrait('#c33'));
    const b = s.add(portrait('#3c3'));
    const c = s.add(portrait('#33c'));
    const kept: string[] = [];
    const out = await s.settle(['| 직책 | 사진 |', `| 의장 | ${a} |`, `| ${b} | ${c} |`], async (data) => {
      kept.push(String(data.length));
      return 'f'.repeat(64);
    });
    expect(out.rows).toEqual(['| 직책 | 사진 |', `| 의장 | ${cellPicture('f'.repeat(64))} |`, '| | |']);
    expect(out.figures).toHaveLength(2);
    expect(kept).toHaveLength(1);
  });
});

describe('an HTML table with a photograph in each row', () => {
  it('keeps each photograph in its cell, once where cells are merged, and a row of pictures alone as figures', async () => {
    const html = `<html><body><h1>명단</h1><table>
      <tr><th>직책</th><th>사진</th><th>이름</th></tr>
      <tr><td>의장</td><td rowspan="2"><img src="${dataUrl(portrait('#c33'))}" alt="사진"></td><td>갑</td></tr>
      <tr><td>겸 본부장</td><td>갑</td></tr>
      <tr><td>총장</td><td><img src="${dataUrl(portrait('#3c3'))}"></td><td>을</td></tr>
      <tr><td><img src="${dataUrl(portrait('#33c', 120, 120))}"></td><td></td><td></td></tr>
    </table></body></html>`;
    const parsed = await parseHtml(new TextEncoder().encode(html));
    const rows = parsed.lines.filter((l) => l.table).map((l) => l.text);
    expect(rows).toHaveLength(4);
    expect(rows[1]).toMatch(/^\| 의장 \| \{\{그림:[0-9a-f]{16}\}\} \| 갑 \|$/);
    // Merged down a row: the words repeat, the picture does not.
    expect(rows[2]).toBe('| 겸 본부장 |  | 갑 |');
    expect(rows[3]).toMatch(/^\| 총장 \| \{\{그림:[0-9a-f]{16}\}\} \| 을 \|$/);
    // Every token names a picture the file keeps, and the row of a picture alone gave a figure instead.
    const named = rows.flatMap(picturesIn);
    const kept = [...(parsed.media ?? new Map()).keys()].map((h) => h.slice(0, 16));
    for (const n of named) expect(kept).toContain(n);
    expect(parsed.lines.filter((l) => l.figure)).toHaveLength(1);
    expect(parsed.lines.some((l) => /\{\{그림:/.test(l.text) && !l.table)).toBe(false);
  });
});

describe('a Word table with a photograph in a cell', () => {
  it('keeps it in its cell, its row written as a table row', async () => {
    const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const picture = `<w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="381000" cy="495300"/><wp:docPr id="1" name="Picture 1"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="0" name="p.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImg"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`;
    const cell = (inner: string) => `<w:tc><w:p>${inner}</w:p></w:tc>`;
    const run = (t: string) => `<w:r><w:t>${t}</w:t></w:r>`;
    const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>
<w:tbl>
<w:tr>${cell(run('직책'))}${cell(run('사진'))}${cell(run('이름'))}</w:tr>
<w:tr>${cell(run('의장'))}${cell(`<w:r>${picture}</w:r>`)}${cell(run('갑'))}</w:tr>
</w:tbl>
</w:body></w:document>`;
    const docx = makeZip([
      {
        name: '[Content_Types].xml',
        data: `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
      },
      {
        name: '_rels/.rels',
        data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
      },
      {
        name: 'word/_rels/document.xml.rels',
        data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/p.png"/></Relationships>`,
      },
      { name: 'word/document.xml', data: document },
      { name: 'word/media/p.png', data: portrait('#c33') },
    ]);
    const parsed = await parseDocx(docx);
    const rows = parsed.lines.filter((l) => l.table).map((l) => l.text);
    expect(rows[0]).toBe('| 직책 | 사진 | 이름 |');
    expect(rows[1]).toMatch(/^\| 의장 \| \{\{그림:[0-9a-f]{16}\}\} \| 갑 \|$/);
    expect(parsed.lines.filter((l) => l.figure)).toHaveLength(0);
    const [digits] = picturesIn(rows[1]!);
    expect([...(parsed.media ?? new Map()).keys()].some((h) => h.startsWith(digits!))).toBe(true);
    expect(rows.join('\n').match(PICTURE)).toHaveLength(1);
  });
});
