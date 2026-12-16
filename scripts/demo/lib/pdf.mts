/**
 * PDF files written directly: text in the standard Helvetica faces, tables drawn with ruling
 * lines (which is how a PDF reader can tell a table at all), a running footer with page
 * numbers, and pages that are nothing but a scanned picture.
 *
 * Pages are decided by the source (`<!-- page -->`), not by this layout: a page that does not
 * fit is an error, so the page numbers the expectations name are the page numbers in the file.
 * Only text in the Windows-1252 range can be written this way; Korean goes into pictures.
 */
import type { Block } from './blocks.mts';

const PAGE = { width: 595.28, height: 841.89, left: 62, right: 62, top: 72, bottom: 78 };
const TEXT_WIDTH = PAGE.width - PAGE.left - PAGE.right;

// Advance widths of Helvetica and Helvetica-Bold (Adobe's font metrics), in 1/1000 em, for ASCII 32–126.
const REGULAR = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833,
  722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556,
  556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334,
  260, 334, 584,
];
const BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833,
  722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611,
  556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389,
  280, 389, 584,
];
/** The characters beyond ASCII the sources use: their Windows-1252 code and their widths (regular, bold). */
const EXTRA: Record<string, [number, number, number]> = {
  '·': [0xb7, 278, 278],
  '°': [0xb0, 400, 400],
  '–': [0x96, 556, 556],
  '—': [0x97, 1000, 1000],
  '‘': [0x91, 222, 278],
  '’': [0x92, 222, 278],
  '“': [0x93, 333, 500],
  '”': [0x94, 333, 500],
  '•': [0x95, 350, 350],
  '×': [0xd7, 584, 584],
};

type Face = 'F1' | 'F2';

function widthOf(text: string, face: Face, size: number): number {
  let w = 0;
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (code >= 32 && code <= 126) w += (face === 'F2' ? BOLD : REGULAR)[code - 32]!;
    else if (EXTRA[ch]) w += EXTRA[ch]![face === 'F2' ? 2 : 1];
    else
      throw new Error(
        `"${ch}" cannot be written in a PDF of this builder (Helvetica, Windows-1252): ${text.slice(0, 60)}`,
      );
  }
  return (w * size) / 1000;
}

/** A PDF string literal in Windows-1252, with the characters that need it escaped. */
function literal(text: string): string {
  let out = '(';
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    const byte = code >= 32 && code <= 126 ? code : EXTRA[ch]?.[0];
    if (byte === undefined) throw new Error(`"${ch}" cannot be written in a PDF of this builder`);
    if (ch === '(' || ch === ')' || ch === '\\') out += `\\${ch}`;
    else if (byte > 126) out += `\\${byte.toString(8).padStart(3, '0')}`;
    else out += ch;
  }
  return `${out})`;
}

function wrap(text: string, face: Face, size: number, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && widthOf(next, face, size) > width) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

const n = (x: number) => (Math.round(x * 100) / 100).toString();

interface Image {
  jpeg: Uint8Array;
  width: number;
  height: number;
}

const GUTTER = 22;

/**
 * One page being laid out: its content stream and where the next line goes. Text runs in the
 * page's full width, or, after `columns(n)`, in n columns that fill top to bottom, left to
 * right, as a two-column paper does: the reading order a parser has to recover.
 */
class Page {
  ops: string[] = [];
  y = PAGE.height - PAGE.top;
  left = PAGE.left;
  width = TEXT_WIDTH;
  private cols = 1;
  private col = 0;
  private frameTop = this.y;
  constructor(readonly number: number) {}

  columns(count: number): void {
    this.cols = count;
    this.col = 0;
    this.frameTop = this.y;
    this.width = (TEXT_WIDTH - GUTTER * (count - 1)) / count;
    this.left = PAGE.left;
  }
  /** Move to the top of the next column; false on the last one. */
  nextColumn(): boolean {
    if (this.col + 1 >= this.cols) return false;
    this.col++;
    this.left = PAGE.left + this.col * (this.width + GUTTER);
    this.y = this.frameTop;
    return true;
  }

  text(s: string, x: number, baseline: number, face: Face, size: number): void {
    this.ops.push(`BT /${face} ${n(size)} Tf ${n(x)} ${n(baseline)} Td ${literal(s)} Tj ET`);
  }
  line(x1: number, y1: number, x2: number, y2: number): void {
    this.ops.push(`0.6 w ${n(x1)} ${n(y1)} m ${n(x2)} ${n(y2)} l S`);
  }
  /** Room for `height` more points of content: here, or at the top of the next column, or an error naming what did not fit. */
  need(height: number, what: string): void {
    if (this.y - height >= PAGE.bottom) return;
    if (this.nextColumn() && this.y - height >= PAGE.bottom) return;
    throw new Error(`page ${this.number} overflows at "${what.slice(0, 60)}"; move a page break in the source`);
  }
}

function paragraph(
  page: Page,
  text: string,
  face: Face,
  size: number,
  leading: number,
  before: number,
  after: number,
): void {
  // A numbered item keeps its text aligned after the number on the lines that follow.
  const item = /^(\d{1,2}\.|\[[a-z0-9]+\])\s+/.exec(text);
  const indent = item ? widthOf(`${item[1]} `, face, size) : 0;
  const lines = wrap(text, face, size, page.width - indent);
  // A heading stays with the first lines under it; body text may run on into the next column.
  page.need(before + (face === 'F2' ? lines.length + 2 : 1) * leading, text);
  page.y -= before;
  lines.forEach((l, i) => {
    if (page.y - leading < PAGE.bottom) page.need(leading, text);
    page.text(l, page.left + (i > 0 ? indent : 0), page.y - size, face, size);
    page.y -= leading;
  });
  page.y -= after;
}

function table(page: Page, rows: string[][]): void {
  const size = 9.5;
  const leading = 12.5;
  const pad = 4.5;
  const cols = Math.max(...rows.map((r) => r.length));
  // Each column as wide as its longest cell would like, scaled down together when the table is too wide.
  const natural = Array.from({ length: cols }, (_, c) =>
    Math.max(36, ...rows.map((r, i) => widthOf(r[c] ?? '', i === 0 ? 'F2' : 'F1', size) + 2 * pad)),
  );
  const total = natural.reduce((a, b) => a + b, 0);
  const widths = total > page.width ? natural.map((w) => (w * page.width) / total) : natural;
  const tableWidth = widths.reduce((a, b) => a + b, 0);
  const wrapped = rows.map((r, i) => widths.map((w, c) => wrap(r[c] ?? '', i === 0 ? 'F2' : 'F1', size, w - 2 * pad)));
  const heights = wrapped.map((cells) => Math.max(...cells.map((c) => c.length)) * leading + 2 * pad);
  page.need(heights.reduce((a, b) => a + b, 0) + 14, rows[0]!.join(' | '));
  page.y -= 4;
  const top = page.y;
  let y = top;
  wrapped.forEach((cells, i) => {
    let x = page.left;
    cells.forEach((lines, c) => {
      for (const [k, l] of lines.entries())
        page.text(l, x + pad, y - pad - size - k * leading + 1.5, i === 0 ? 'F2' : 'F1', size);
      x += widths[c]!;
    });
    page.line(page.left, y, page.left + tableWidth, y);
    y -= heights[i]!;
  });
  page.line(page.left, y, page.left + tableWidth, y);
  let x = page.left;
  for (const w of [0, ...widths]) {
    x += w;
    page.line(x, top, x, y);
  }
  page.y = y - 10;
}

/** Lay out the blocks of a document on pages. `footer` is printed at the foot of every page with its number. */
export function pdfFromBlocks(blocks: Block[], opts: { title: string; footer: string }): Uint8Array {
  const pages: Page[] = [new Page(1)];
  let page = pages[0]!;
  for (const b of blocks) {
    switch (b.kind) {
      case 'page':
        page = new Page(pages.length + 1);
        pages.push(page);
        break;
      case 'heading':
        if (b.level === 1) paragraph(page, b.text, 'F2', 19, 24, 0, 8);
        else if (b.level === 2) paragraph(page, b.text, 'F2', 13.5, 17, 10, 4);
        else paragraph(page, b.text, 'F2', 11, 14, 6, 3);
        break;
      case 'paragraph':
        // Notes under a table are set smaller, as footnotes are.
        if (/^\[[a-z]\]\s/.test(b.text)) paragraph(page, b.text, 'F1', 8.8, 11.5, 0, 4);
        else paragraph(page, b.text, 'F1', 10.5, 14.5, 0, 7);
        break;
      case 'table':
        table(page, b.rows);
        break;
      case 'columns':
        page.columns(b.count);
        break;
      case 'image':
        throw new Error('pictures are not laid out in text PDFs by this builder');
    }
  }
  for (const p of pages) {
    const label = `${opts.footer} · page ${p.number} of ${pages.length}`;
    p.text(label, (PAGE.width - widthOf(label, 'F1', 8)) / 2, 40, 'F1', 8);
  }
  return assemble(
    pages.map((p) => ({ content: p.ops.join('\n') })),
    opts.title,
  );
}

/** A PDF of pages that are each one scanned picture and have no text at all. */
export function scannedPdf(scans: Image[]): Uint8Array {
  return assemble(
    scans.map((image) => ({ content: `q ${n(PAGE.width)} 0 0 ${n(PAGE.height)} 0 0 cm /Im1 Do Q`, image })),
    undefined,
  );
}

function assemble(pages: Array<{ content: string; image?: Image }>, title: string | undefined): Uint8Array {
  const objects: Array<Uint8Array | string> = [];
  /** Adds an object and returns its number (objects are numbered from 1, in the order they are added). */
  const add = (body: Uint8Array | string) => objects.push(body);
  const stream = (dict: string, data: Uint8Array) =>
    Buffer.concat([
      Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`, 'latin1'),
      Buffer.from(data),
      Buffer.from('\nendstream', 'latin1'),
    ]);

  add('<< /Type /Catalog /Pages 2 0 R >>');
  add(''); // the page tree, filled in when the pages have numbers
  const regular = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const bold = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const info = add(`<< /Producer (KiWi demo corpus builder)${title ? ` /Title ${literal(title)}` : ''} >>`);
  const kids: number[] = [];
  for (const p of pages) {
    const contents = add(stream('', Buffer.from(p.content, 'latin1')));
    const image = p.image
      ? add(
          stream(
            `/Type /XObject /Subtype /Image /Width ${p.image.width} /Height ${p.image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`,
            p.image.jpeg,
          ),
        )
      : 0;
    const resources = `/Font << /F1 ${regular} 0 R /F2 ${bold} 0 R >>${image ? ` /XObject << /Im1 ${image} 0 R >>` : ''}`;
    kids.push(
      add(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(PAGE.width)} ${n(PAGE.height)}] /Resources << ${resources} >> /Contents ${contents} 0 R >>`,
      ),
    );
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;

  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let offset = parts[0]!.length;
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(offset);
    const chunk = Buffer.concat([
      Buffer.from(`${i + 1} 0 obj\n`, 'latin1'),
      typeof body === 'string' ? Buffer.from(body, 'latin1') : Buffer.from(body),
      Buffer.from('\nendobj\n', 'latin1'),
    ]);
    parts.push(chunk);
    offset += chunk.length;
  });
  const xref = [
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`,
    ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`),
  ].join('');
  parts.push(
    Buffer.from(
      `${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${info} 0 R >>\nstartxref\n${offset}\n%%EOF\n`,
      'latin1',
    ),
  );
  return new Uint8Array(Buffer.concat(parts));
}
