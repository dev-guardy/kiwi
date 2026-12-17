/**
 * Rulings round text with nothing side by side in them are a box, not a table (parse/table.ts, oneThingEach): a
 * banner whose emblem leaves its cell empty beside the title, a note in a frame. Their words are read as text, in
 * every format that can tell where cells are, and a table beside them stays a table.
 */
import { describe, expect, it } from 'vitest';
import { parseHtml } from '../src/parse/html.ts';
import { parseFile } from '../src/parse/index.ts';
import { boxedLines, oneThingEach } from '../src/parse/table.ts';
import { parseDocx } from '../src/parse/text.ts';
import { makeTextPdf, makeZip } from './helpers/formats.ts';

type Rule = [number, number, number, number];
/** The rulings of a grid: a line across at each y, one down at each x. */
const grid = (xs: number[], ys: number[]): Rule[] => [
  ...ys.map((y): Rule => [xs[0]!, y, xs[xs.length - 1]!, y]),
  ...xs.map((x): Rule => [x, ys[0]!, x, ys[ys.length - 1]!]),
];

describe('a box drawn round text', () => {
  it('is told by each row holding one thing at most', () => {
    expect(oneThingEach([['', 'Coastal Fleet Commanders']])).toBe(true);
    expect(oneThingEach([['Note: the list is as of May.'], ['']])).toBe(true);
    // A title merged across the columns repeats in each, and is still one thing.
    expect(
      oneThingEach([
        ['Coastal Fleet', 'Coastal Fleet'],
        ['', ''],
      ]),
    ).toBe(true);
    expect(
      oneThingEach([
        ['Fleet', 'Commander'],
        ['First', 'Kim'],
      ]),
    ).toBe(false);
    expect(
      boxedLines([
        ['', 'Coastal Fleet Commanders'],
        ['', ''],
        ['A note', '〃'],
      ]),
    ).toEqual(['Coastal Fleet Commanders', 'A note']);
  });

  it('is text in a PDF, its words in their order, and the table under it a table', async () => {
    const text = [
      { x: 70, y: 772, text: 'Coastal Fleet Commanders' },
      { x: 64, y: 706, text: 'Post' },
      { x: 204, y: 706, text: 'Name' },
      { x: 64, y: 686, text: 'First Fleet' },
      { x: 204, y: 686, text: 'Kim' },
      { x: 64, y: 666, text: 'Second Fleet' },
      { x: 204, y: 666, text: 'Lee' },
    ];
    // The banner: a cell for its emblem, empty, beside the one with its title.
    const banner = grid([30, 60, 400], [760, 790]);
    const table = grid([60, 200, 300], [720, 700, 680, 660]);
    const parsed = await parseFile(makeTextPdf([text], { rules: [[...banner, ...table]] }), 'pdf');
    const lines = parsed.lines.map((l) => l.text.trim());
    expect(lines).toContain('Coastal Fleet Commanders');
    expect(lines.some((l) => l.startsWith('|') && l.includes('Coastal'))).toBe(false);
    expect(parsed.lines.filter((l) => l.table).map((l) => l.text)).toEqual([
      '| Post | Name |',
      '| First Fleet | Kim |',
      '| Second Fleet | Lee |',
    ]);
  });

  it('is text in a web page, and a table with things side by side is not', async () => {
    const html = `<html><body><h1>Commands</h1>
      <table><tr><td></td><td>Coastal Fleet Commanders</td></tr><tr><td colspan="2">As of May.</td></tr></table>
      <table><tr><th>Post</th><th>Name</th></tr><tr><td>First Fleet</td><td>Kim</td></tr></table>
      <table><tr><td>Reserve</td></tr><tr><td>Training</td></tr></table>
    </body></html>`;
    const parsed = await parseHtml(new TextEncoder().encode(html));
    const lines = parsed.lines.map((l) => l.text.trim());
    // Each cell's words a line of their own, in one column as in two.
    expect(lines).toEqual(expect.arrayContaining(['Coastal Fleet Commanders', 'As of May.', 'Reserve', 'Training']));
    expect(parsed.lines.filter((l) => l.table).map((l) => l.text)).toEqual([
      '| Post | Name |',
      '| First Fleet | Kim |',
    ]);
  });

  it('is text in a Word file, its paragraphs as they are', async () => {
    const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const p = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
    const cell = (...paras: string[]) => `<w:tc>${paras.length ? paras.map(p).join('') : '<w:p/>'}</w:tc>`;
    const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W}"><w:body>
<w:tbl><w:tr>${cell()}${cell('Coastal Fleet Commanders', 'As of May.')}</w:tr></w:tbl>
<w:tbl><w:tr>${cell('Post')}${cell('Name')}</w:tr><w:tr>${cell('First Fleet')}${cell('Kim')}</w:tr></w:tbl>
</w:body></w:document>`;
    const docx = makeZip([
      {
        name: '[Content_Types].xml',
        data: `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
      },
      {
        name: '_rels/.rels',
        data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
      },
      { name: 'word/document.xml', data: document },
    ]);
    const parsed = await parseDocx(docx);
    expect(parsed.lines.filter((l) => !l.table).map((l) => l.text)).toEqual(['Coastal Fleet Commanders', 'As of May.']);
    expect(parsed.lines.filter((l) => l.table).map((l) => l.text)).toEqual([
      '| Post | Name |',
      '| First Fleet | Kim |',
    ]);
  });
});
