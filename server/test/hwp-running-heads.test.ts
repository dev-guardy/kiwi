/** The running heads and feet of an HWP file (parse/hwp.ts): said once, and not where they only repeat the text. */
import { describe, expect, it } from 'vitest';
import { parseHwp } from '../src/parse/hwp.ts';
import { loadRhwp } from '../src/parse/rhwp.ts';

/** A file of these paragraphs with a head and a foot on every page, or on the odd ones and the even ones apart. */
async function withHeads(paragraphs: string[], heads: Array<[head: boolean, pages: 0 | 1 | 2, text: string]>) {
  const { HwpDocument } = await loadRhwp();
  const doc = HwpDocument.createEmpty();
  try {
    for (const [i, text] of paragraphs.entries()) {
      doc.insertText(0, i, 0, text);
      if (i < paragraphs.length - 1) doc.splitParagraph(0, i, text.length);
    }
    for (const [head, pages, text] of heads) {
      doc.createHeaderFooter(0, head, pages);
      doc.insertTextInHeaderFooter(0, head, pages, 0, 0, text);
    }
    return (await parseHwp(new Uint8Array(doc.exportHwp()), 'hwp')).lines.map((l) => l.text);
  } finally {
    doc.free();
  }
}

describe('the running heads of an HWP file', () => {
  const text = ['등대 관리 지침', '등대는 해가 지면 켠다.', '등대는 해가 뜨면 끈다.'];

  it('are read once, as what is said there and nowhere else', async () => {
    const lines = await withHeads(text, [
      [true, 1, '가람항만 내부용'],
      [true, 2, '가람항만 내부용'],
      [false, 0, '문서번호 GH-12'],
    ]);
    expect(lines.filter((l) => l === '가람항만 내부용')).toHaveLength(1);
    expect(lines.filter((l) => l === '문서번호 GH-12')).toHaveLength(1);
    expect(lines.filter((l) => text.includes(l))).toEqual(text);
  });

  it('are left out where they repeat the title or hold a page number alone', async () => {
    expect(
      await withHeads(text, [
        [true, 0, '등대 관리 지침'],
        [false, 0, '- / -'],
      ]),
    ).toEqual(text);
  });
});
