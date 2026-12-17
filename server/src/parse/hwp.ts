import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { words } from '../content/index.ts';
import { CellStandIns, withoutPictures } from './cell-pictures.ts';
import { FigureSink } from './figures.ts';
import { expandCells, oneThingEach, rowLine, type TableCell } from './table.ts';
import type { Line, ParsedFile } from './types.ts';

const require = createRequire(import.meta.url);

type Rhwp = typeof import('@rhwp/core');
let engine: Promise<Rhwp> | undefined;

/** The HWP engine is a WebAssembly module; load it once per process. */
export function loadRhwp(): Promise<Rhwp> {
  engine ??= (async () => {
    const entry = require.resolve('@rhwp/core');
    const mod = (await import('@rhwp/core')) as Rhwp;
    const wasm = await readFile(entry.replace(/rhwp\.js$/, 'rhwp_bg.wasm'));
    await mod.default({ module_or_path: wasm });
    return mod;
  })().catch((e) => {
    engine = undefined;
    throw e;
  });
  return engine;
}

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) =>
  s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });

const clean = (s: string) =>
  s
    .replace(/[\u0000-\u0008\u000b-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

type Cell = TableCell;

/**
 * Read the HTML that the engine exports for a table into a grid.
 *
 * Merged cells are expanded: a cell spanning three rows has its text repeated in
 * each of them. A reader, a search index and a language model all handle
 * "교통국 | 동부사업소 | 견인1팀" on every row far better than a value that appears
 * once and silently applies to the rows below it. A table inside a cell is
 * folded into that cell's text.
 */
export function tableGrid(html: string): { grid: string[][]; cells: Cell[] } {
  interface Table {
    rows: Cell[][];
  }
  const stack: Table[] = [];
  let done: Table | undefined;
  let text = '';
  const cellOf = (t: Table | undefined) => t?.rows[t.rows.length - 1]?.[t.rows[t.rows.length - 1]!.length - 1];
  const flush = () => {
    const c = cellOf(stack[stack.length - 1]);
    const t = clean(decode(text));
    if (c && t) c.paras.push(t);
    text = '';
  };
  const render = (t: Table) =>
    expandCells(t.rows)
      .map((r) => r.join(' | '))
      .join(' ; ');
  for (const m of html.matchAll(/<(\/?)(table|tr|td|th|p|br)\b([^>]*)>|<[^>]*>|([^<]+)/gi)) {
    if (m[4] !== undefined) {
      text += m[4];
      continue;
    }
    const tag = m[2]?.toLowerCase();
    if (!tag) continue;
    const closing = m[1] === '/';
    if (tag === 'br') text += ' ';
    else if (tag === 'p') flush();
    else if (tag === 'table') {
      flush();
      if (!closing) stack.push({ rows: [] });
      else {
        const t = stack.pop();
        if (!t) continue;
        const parent = cellOf(stack[stack.length - 1]);
        if (parent) parent.paras.push(render(t));
        else done = t;
      }
    } else if (tag === 'tr') {
      flush();
      if (!closing) stack[stack.length - 1]?.rows.push([]);
    } else {
      flush();
      if (!closing) {
        const span = (name: string) =>
          Math.max(1, Math.min(200, Number(new RegExp(`${name}="?(\\d+)`, 'i').exec(m[3] ?? '')?.[1] ?? 1)));
        const t = stack[stack.length - 1];
        t?.rows[t.rows.length - 1]?.push({ paras: [], rowSpan: span('rowspan'), colSpan: span('colspan') });
      }
    }
  }
  const rows = done?.rows ?? [];
  return { grid: expandCells(rows), cells: rows.flat() };
}

const MAX_CONTROLS = 6;

/**
 * Reads HWP 5.x and HWPX in document order. A paragraph is one line; a table is
 * one line per row with its cells kept apart. A table used only as a frame (one
 * column) is read as ordinary paragraphs.
 */
export async function parseHwp(data: Uint8Array, format: 'hwp' | 'hwpx'): Promise<ParsedFile> {
  const mod = await loadRhwp();
  const warnings: string[] = [];
  const doc = new mod.HwpDocument(new Uint8Array(data));
  try {
    let pageCount: number | undefined;
    try {
      const info = JSON.parse(doc.getDocumentInfo()) as { pageCount?: number; encrypted?: boolean };
      if (info.encrypted) throw new Error(words.parse.hwpEncrypted);
      pageCount = info.pageCount;
    } catch (e) {
      if (e instanceof Error && e.message === words.parse.hwpEncrypted) throw e;
    }
    const lines: Line[] = [];
    const sink = new FigureSink();
    const pendingFigures: Line[] = [];
    const pageOf = (s: number, p: number): number | undefined => {
      try {
        const r = JSON.parse(doc.getPageOfPosition(s, p)) as { page?: number; pageIndex?: number } | number;
        const n = typeof r === 'number' ? r : (r.page ?? r.pageIndex);
        return typeof n === 'number' ? n + 1 : undefined;
      } catch {
        return undefined;
      }
    };
    let textOnly = false;
    const sections = doc.getSectionCount();
    for (let s = 0; s < sections; s++) {
      const paragraphs = doc.getParagraphCount(s);
      for (let p = 0; p < paragraphs; p++) {
        let own = '';
        try {
          own = clean(doc.getTextRange(s, p, 0, doc.getParagraphLength(s, p)));
        } catch {
          /* a paragraph that holds only objects */
        }
        // The page a paragraph starts on, as the reader's viewer lays the file out (the same engine): a passage
        // cited from it opens there.
        const page = pageOf(s, p);
        if (own) lines.push(page ? { text: own, page } : { text: own });
        // Tables and pictures anchored in this paragraph. Other objects (page settings, drawn shapes) are skipped.
        for (let c = 0; c < MAX_CONTROLS; c++) {
          let html: string;
          try {
            doc.getTableDimensions(s, p, c);
            html = doc.exportControlHtml(s, p, '[]', c);
          } catch {
            // Not a table. A picture answers with its bytes; anything else throws or gives nothing.
            try {
              const bytes = doc.getControlImageData(s, p, '[]', c);
              if (bytes?.length) {
                const line = await sink.add(new Uint8Array(bytes), { page });
                if (line) lines.push(line);
              }
            } catch {
              /* not a picture either */
            }
            continue;
          }
          // Pictures placed inside cells come out of the table as embedded images. Each stands in its cell first;
          // in a row with words it stays there (parse/cell-pictures.ts), and otherwise it follows the table.
          const standIns = new CellStandIns();
          const marked = html.replace(
            /<img\b[^>]*\bsrc="data:image\/[a-z0-9.+-]+;base64,([^"]+)"[^>]*>/gi,
            (_m, b64: string) => ` ${standIns.add(new Uint8Array(Buffer.from(b64, 'base64')))} `,
          );
          const { grid, cells } = tableGrid(marked);
          const width = grid[0]?.length ?? 0;
          const keep = async (data: Uint8Array) => (await sink.add(data, { page, cell: true }))?.figure?.hash;
          const after = async (figures: Uint8Array[]) => {
            for (const data of figures) {
              const line = await sink.add(data, { page });
              if (line) pendingFigures.push(line);
            }
          };
          if (width <= 1 || oneThingEach(grid)) {
            // A box drawn round text is no table: its pictures are figures.
            const texts = cells.flatMap((cell) => cell.paras);
            await after(texts.flatMap((t) => standIns.release(t)));
            for (const t of texts.map((x) => withoutPictures(x).trim()).filter(Boolean))
              lines.push(page ? { text: t, page } : { text: t });
            continue;
          }
          const settled = await standIns.settle(grid.filter((row) => row.some((x) => x)).map(rowLine), keep);
          await after(settled.figures);
          for (const row of settled.rows) lines.push({ text: row, table: true, ...(page ? { page } : {}) });
        }
        // After the table they were in, so the rows stay together.
        lines.push(...pendingFigures.splice(0));
      }
    }
    if (lines.length === 0) {
      // Last resort: the plain text export of the engine, without table structure.
      const raw = doc.getTextFileUnicode();
      let text: string;
      try {
        text = JSON.parse(raw) as string;
      } catch {
        text = raw;
      }
      for (const part of text.split(/\r\n|\n|\r/)) {
        const t = clean(part);
        if (t) lines.push({ text: t });
      }
      if (lines.length) {
        warnings.push(words.parse.hwpTextOnly);
        textOnly = true;
      }
    }
    if (lines.length === 0) warnings.push(words.parse.hwpEmpty);
    warnings.push(...sink.warnings());
    return { format, pageCount, lines, warnings, media: sink.media, ...(textOnly ? { stats: { textOnly } } : {}) };
  } finally {
    doc.free();
  }
}
