/**
 * A Hangul (HWPX) document, written with @rhwp/core, the same library the server reads HWP
 * and HWPX with. Each source line becomes a paragraph; consecutive lines that start with "|"
 * become one table. Starting from the library's bundled blank template keeps the paragraph
 * and character styles the format requires.
 */

import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const entry = createRequire(join(root, 'server/package.json')).resolve('@rhwp/core');

interface Rhwp {
  default(init: { module_or_path: Uint8Array }): Promise<unknown>;
  HwpDocument: { createEmpty(): HwpDocument };
}
interface HwpDocument {
  createBlankDocument(): string;
  getParagraphCount(section: number): number;
  getParagraphLength(section: number, para: number): number;
  splitParagraph(section: number, para: number, offset: number): string;
  insertText(section: number, para: number, offset: number, text: string): string;
  createTable(section: number, para: number, offset: number, rows: number, cols: number): string;
  insertTextInCell(
    section: number,
    para: number,
    control: number,
    cell: number,
    cellPara: number,
    offset: number,
    text: string,
  ): string;
  exportHwpx(): Uint8Array;
}

let ready: Promise<Rhwp> | undefined;
const load = () =>
  (ready ??= (async () => {
    const mod = (await import(entry)) as Rhwp;
    await mod.default({ module_or_path: await readFile(entry.replace(/rhwp\.js$/, 'rhwp_bg.wasm')) });
    return mod;
  })());

const cellsOf = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim());

export async function hwpx(source: string): Promise<Uint8Array> {
  const { HwpDocument } = await load();
  const doc = HwpDocument.createEmpty();
  doc.createBlankDocument();
  const lines = source
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim());
  let para = 0;
  // The blank template starts with one empty paragraph, and a new table leaves an empty one
  // after itself; the next line is written into that paragraph instead of splitting a new one.
  let empty = true;
  const nextParagraph = () => {
    if (empty) return;
    doc.splitParagraph(0, para, doc.getParagraphLength(0, para));
    para++;
  };
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]!.startsWith('|')) {
      nextParagraph();
      doc.insertText(0, para, 0, lines[i]!);
      empty = false;
      continue;
    }
    const rows: string[][] = [];
    while (i < lines.length && lines[i]!.startsWith('|')) rows.push(cellsOf(lines[i++]!));
    i--;
    const cols = Math.max(...rows.map((r) => r.length));
    nextParagraph();
    const made = JSON.parse(doc.createTable(0, para, 0, rows.length, cols)) as {
      ok: boolean;
      paraIdx: number;
      controlIdx: number;
    };
    if (!made.ok) throw new Error(`hwpx: could not create a ${rows.length}x${cols} table`);
    for (const [r, row] of rows.entries()) {
      for (const [c, text] of row.entries()) {
        if (text) doc.insertTextInCell(0, made.paraIdx, made.controlIdx, r * cols + c, 0, 0, text);
      }
    }
    para = doc.getParagraphCount(0) - 1;
    empty = doc.getParagraphLength(0, para) === 0;
  }
  return doc.exportHwpx();
}
