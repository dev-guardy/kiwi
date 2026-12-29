/**
 * Figures set high in a 한글 document (parse/hwp.ts), in its text and in the cells of its tables. The document is made
 * by the same engine that reads it.
 */
import { describe, expect, it } from 'vitest';
import { parseFile } from '../src/parse/index.ts';
import { loadRhwp } from '../src/parse/rhwp.ts';

describe('figures set high in a 한글 document', () => {
  it('are read as such, in the text and in a cell', async () => {
    const { HwpDocument } = await loadRhwp();
    const doc = HwpDocument.createEmpty();
    let data: Uint8Array;
    try {
      doc.createBlankDocument();
      const said = '유리는 104장이고 넓이는 12 m2이다.';
      doc.insertText(0, 0, 0, said);
      const high = JSON.stringify({ superscript: true });
      doc.applyCharFormat(0, 0, 6, 7, high);
      doc.applyCharFormat(0, 0, 19, 20, high);
      doc.splitParagraph(0, 0, said.length);
      doc.createTable(0, 1, 0, 2, 2);
      ['구분', '밝기', '큰 등', '35.21'].forEach((text, cell) => {
        doc.insertTextInCell(0, 1, 0, cell, 0, 0, text);
      });
      doc.applyCharFormatInCell(0, 1, 0, 3, 0, 4, 5, high);
      data = doc.exportHwp();
    } finally {
      doc.free();
    }
    const { lines } = await parseFile(data, 'hwp');
    const text = lines.map((l) => l.text);
    expect(text).toContain('유리는 10⁴장이고 넓이는 12 m²이다.');
    expect(text).toContain('| 큰 등 | 35.2¹ |');
  });
});
