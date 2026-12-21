import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { words } from '../content/index.ts';
import { log } from '../util/log.ts';
import { CellStandIns, withoutPictures } from './cell-pictures.ts';
import { equationText } from './equation.ts';
import { FigureSink } from './figures.ts';
import { expandCells, oneThingEach, rowLine, type TableCell } from './table.ts';
import { type Line, type ParsedFile, ParseFailure } from './types.ts';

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
    // Control characters, and the mark HWP 3.0 leaves where an object stands in a paragraph.
    .replace(/[\u0000-\u0008\u000b-\u001f\ufffc]/g, '')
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

/** The engine's plain text export (Hancom's own "text file"), one paragraph or cell to a line. */
function textExport(raw: string): string[] {
  let text: string;
  try {
    text = JSON.parse(raw) as string;
  } catch {
    text = raw;
  }
  return text
    .split(/\r\n|\n|\r/)
    .map(clean)
    .filter(Boolean);
}

const lettersOf = (t: string) => t.normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '');
const trigramsOf = (t: string): string[] => {
  const l = [...lettersOf(t)];
  const out: string[] = [];
  for (let i = 0; i + 3 <= l.length; i++) out.push(l[i]! + l[i + 1]! + l[i + 2]!);
  return out;
};
/** How far ahead of the last place found a line of the export is looked for in the reading. */
const LOOK_AHEAD = 400;

/**
 * Put back into `lines` the lines of the text export the reading lacks: those most of whose letters the reading does
 * not have anywhere. Each goes after the line of the reading that holds the last line of the export before it, so the
 * file's order is kept; a line the reading has elsewhere is not added twice. Returns how many were put back.
 */
export function putBack(lines: Line[], exported: readonly string[]): number {
  if (!exported.length) return 0;
  const have = new Set(lines.flatMap((l) => trigramsOf(l.text)));
  const keys = lines.map((l) => lettersOf(l.text));
  let place = -1;
  const after = new Map<number, string[]>();
  for (const e of exported) {
    const k = lettersOf(e);
    if (k.length < 2) continue;
    const grams = trigramsOf(e);
    const held = grams.length
      ? grams.filter((g) => have.has(g)).length / grams.length
      : keys.some((x) => x.includes(k))
        ? 1
        : 0;
    if (held >= 0.8) {
      for (let i = Math.max(0, place); i < Math.min(keys.length, Math.max(0, place) + LOOK_AHEAD); i++)
        if (keys[i]!.includes(k)) {
          place = i;
          break;
        }
      continue;
    }
    after.set(place, [...(after.get(place) ?? []), e]);
    for (const g of grams) have.add(g);
  }
  let added = 0;
  for (const [at, texts] of [...after].sort((a, b) => b[0] - a[0])) {
    const page = lines[Math.max(0, at)]?.page;
    lines.splice(at + 1, 0, ...texts.map((text) => ({ text, apart: true, ...(page ? { page } : {}) })));
    added += texts.length;
  }
  return added;
}

/** Objects looked for in a paragraph whose objects are not counted (one inside a text box), and the most read in one. */
const MAX_CONTROLS = 6;
const MAX_PARAGRAPH_CONTROLS = 400;
/** How deep text boxes are followed into boxes, how many boxes a group is read for, and paragraphs a box is read for. */
const MAX_DEPTH = 4;
const MAX_BOXES = 200;
const MAX_BOX_PARAGRAPHS = 2000;

/** A step from a paragraph down into what is anchored in it (the engine's cell and text box path). */
interface Step {
  controlIndex: number;
  cellIndex?: number;
  cellParaIndex?: number;
}

/**
 * Reads HWP 5.x and HWPX in document order. A paragraph is one line; a table is
 * one line per row with its cells kept apart. A table used only as a frame (one
 * column) is read as ordinary paragraphs.
 */
export async function parseHwp(data: Uint8Array, format: 'hwp' | 'hwpx'): Promise<ParsedFile> {
  const mod = await loadRhwp();
  const warnings: string[] = [];
  let doc: InstanceType<Rhwp['HwpDocument']>;
  try {
    doc = new mod.HwpDocument(new Uint8Array(data));
  } catch (e) {
    // The engine refuses a file that needs a password, naming the call that would take one.
    if (/with_password/.test(String(e))) throw new ParseFailure('encrypted', 'password', words.parse.hwpEncrypted);
    throw e;
  }
  try {
    let info: { pageCount?: number; encrypted?: boolean } = {};
    try {
      info = JSON.parse(doc.getDocumentInfo()) as typeof info;
    } catch {
      /* no information: the reading says what there is */
    }
    if (info.encrypted) throw new ParseFailure('encrypted', 'password', words.parse.hwpEncrypted);
    const pageCount = info.pageCount;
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
    /** Footnotes waiting for the end of the paragraph that calls them; endnotes, for the end of the document. */
    const notes: Line[] = [];
    const endnotes: Line[] = [];
    /**
     * One paragraph and what is anchored in it: a paragraph of the body (`path` empty), or one inside a text box, a
     * group of text boxes or a box inside a box, addressed as the engine addresses them (a control, the box's number
     * in its group, the paragraph's number in the box). A text box stands apart from the text around it.
     */
    const readParagraph = async (s: number, p: number, path: Step[]): Promise<void> => {
      const at = JSON.stringify(path);
      // Where each object of a body paragraph stands in its text: how many there are, and where an equation goes.
      let positions: number[] = [];
      if (!path.length)
        try {
          positions = JSON.parse(doc.getControlTextPositions(s, p)) as number[];
        } catch {
          /* none known */
        }
      const equations = new Set<number>();
      let own = '';
      try {
        let text = path.length
          ? doc.getTextInCellByPath(s, p, at, 0, doc.getCellParagraphLengthByPath(s, p, at))
          : doc.getTextRange(s, p, 0, doc.getParagraphLength(s, p));
        // Equations are read where they stand, as a formula is typed in running text (equation.ts).
        const found: Array<[number, string]> = [];
        for (const [c, pos] of positions.entries()) {
          try {
            const script = (JSON.parse(doc.getEquationProperties(s, p, c, -1, -1)) as { script?: string }).script;
            const formula = script ? equationText(script) : '';
            equations.add(c);
            if (formula) found.push([pos, formula]);
          } catch {
            /* not an equation */
          }
        }
        for (const [pos, formula] of found.sort((a, b) => b[0] - a[0]))
          text = `${text.slice(0, pos)} ${formula} ${text.slice(pos)}`;
        own = clean(text);
      } catch {
        /* a paragraph that holds only objects */
      }
      // The page a paragraph starts on, as the reader's viewer lays the file out (the same engine): a passage
      // cited from it opens there. A box's paragraphs go with the page of the paragraph it is anchored in.
      const page = pageOf(s, p);
      const where = { ...(page ? { page } : {}), ...(path.length ? { apart: true } : {}) };
      if (own) lines.push({ text: own, ...where });
      // Tables, text boxes and pictures anchored in this paragraph. Other objects (page settings, lines) are skipped.
      const controls = positions.length ? Math.min(positions.length, MAX_PARAGRAPH_CONTROLS) : MAX_CONTROLS;
      for (let c = 0; c < controls; c++) {
        if (equations.has(c)) continue;
        let html: string | undefined;
        try {
          if (path.length) doc.getTableDimensionsByPath(s, p, JSON.stringify([...path, { controlIndex: c }]));
          else doc.getTableDimensions(s, p, c);
          html = doc.exportControlHtml(s, p, at, c);
        } catch {
          /* not a table */
        }
        if (html !== undefined) {
          await readTable(html, page);
          continue;
        }
        // A footnote is read after the paragraph that calls it, an endnote where the file prints it, at the end.
        let note: { ok?: boolean; texts?: string[] } | undefined;
        try {
          note = JSON.parse(path.length ? doc.getFootnoteInfoByPath(s, p, at, c) : doc.getFootnoteInfo(s, p, c));
        } catch {
          /* not a note */
        }
        if (note?.ok && Array.isArray(note.texts)) {
          let endnote = false;
          let printed = page;
          try {
            const info = JSON.parse(doc.getNoteEditInfo(s, p, c)) as { kind?: string; pageNum?: number };
            endnote = !path.length && info.kind === 'endnote';
            // An endnote is printed at the end, on a page of its own: a passage cited from it opens there.
            if (endnote && typeof info.pageNum === 'number') printed = info.pageNum + 1;
          } catch {
            /* a footnote, then */
          }
          const texts = note.texts
            .map(clean)
            .filter(Boolean)
            .map((text) => ({ text, apart: true, ...(printed ? { page: printed } : {}) }));
          if (endnote) endnotes.push(...texts);
          else notes.push(...texts);
          continue;
        }
        // A text box, or a group of them: each box's paragraphs in turn, as deep as boxes go in boxes.
        if (path.length < MAX_DEPTH) {
          let boxes = 0;
          for (let box = 0; box < MAX_BOXES; box++) {
            let count: number;
            try {
              count = doc.getCellParagraphCountByPath(
                s,
                p,
                JSON.stringify([...path, { controlIndex: c, cellIndex: box, cellParaIndex: 0 }]),
              );
            } catch {
              break;
            }
            boxes++;
            for (let i = 0; i < Math.min(count, MAX_BOX_PARAGRAPHS); i++)
              await readParagraph(s, p, [...path, { controlIndex: c, cellIndex: box, cellParaIndex: i }]);
          }
          if (boxes) continue;
        }
        // A picture answers with its bytes; anything else throws or gives nothing.
        try {
          const bytes = doc.getControlImageData(s, p, at, c);
          if (bytes?.length) {
            const line = await sink.add(new Uint8Array(bytes), { page });
            if (line) lines.push(line);
          }
        } catch {
          /* not a picture either */
        }
      }
      // After the table they were in, so the rows stay together.
      lines.push(...pendingFigures.splice(0));
      if (!path.length) lines.push(...notes.splice(0));
    };
    const readTable = async (html: string, page: number | undefined): Promise<void> => {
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
        return;
      }
      const settled = await standIns.settle(grid.filter((row) => row.some((x) => x)).map(rowLine), keep);
      await after(settled.figures);
      for (const row of settled.rows) lines.push({ text: row, table: true, ...(page ? { page } : {}) });
    };
    const sections = doc.getSectionCount();
    for (let s = 0; s < sections; s++) {
      const paragraphs = doc.getParagraphCount(s);
      for (let p = 0; p < paragraphs; p++) await readParagraph(s, p, []);
    }
    lines.push(...notes.splice(0), ...endnotes);
    // What the engine's own text export holds that the reading above did not reach (a note at the foot of a page or
    // the end of the document, a box set in a table's cell), each put back where the export has it.
    if (lines.length) {
      let exported: string[] = [];
      try {
        exported = textExport(doc.getTextFileUnicode());
      } catch {
        /* no export: what was read stands */
      }
      const added = putBack(lines, exported);
      if (added) log.debug('hwp: lines the reading missed were put back from the text export', { lines: added });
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
