import { words } from '../content/index.ts';
import { errorMessage, log } from '../util/log.ts';
import { raised } from '../util/raised.ts';
import { CellStandIns, picturesIn, withoutPictures } from './cell-pictures.ts';
import { equationText } from './equation.ts';
import { FigureSink } from './figures.ts';
import { type Look, lookOf, markPrinted, type Print, printOf } from './print.ts';
import { readPrivate } from './private-use.ts';
import { putBack } from './put-back.ts';
import { loadRhwp, type Rhwp } from './rhwp.ts';
import {
  apartAtBoxes,
  apartAtHeads,
  expandCells,
  inCell,
  oneThingEach,
  rowLine,
  rowLines,
  type TableCell,
  tableRows,
  titleInRow,
} from './table.ts';
import { damagedFile, type Line, type ParsedFile, ParseFailure } from './types.ts';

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

/** A cell of an exported table. A table set in it is folded into its text, and kept as it is under that paragraph's place. */
interface Cell extends TableCell {
  tables?: Map<number, Cell[][]>;
  /** How each of its paragraphs is printed, by its place in the cell. */
  prints?: Map<number, Print>;
}

/** How letters are printed, by the style the engine's HTML gives them. */
function styledLook(tag: string): Look | undefined {
  const size = Number(/font-size:([\d.]+)pt/i.exec(tag)?.[1]);
  const family = /font-family:'([^']+)'/i.exec(tag)?.[1] ?? '';
  return size ? lookOf(family, size, /font-weight:bold/i.test(tag)) : undefined;
}

/**
 * The rows of cells of a table in the HTML the engine exports for it, with the paragraphs of each cell. A table inside
 * a cell is folded into that cell's text, and kept beside it for a cell that is only a box drawn round it.
 */
export function exportedCells(html: string, read: (para: string) => string = (t) => t): Cell[][] {
  interface Table {
    rows: Cell[][];
  }
  const stack: Table[] = [];
  let done: Table | undefined;
  let text = '';
  let look: Look | undefined;
  let stretches: Array<[string, Look | undefined]> = [];
  const cellOf = (t: Table | undefined) => t?.rows[t.rows.length - 1]?.[t.rows[t.rows.length - 1]!.length - 1];
  const flush = () => {
    const c = cellOf(stack[stack.length - 1]);
    const t = clean(decode(text));
    if (c && t) {
      const print = printOf(stretches);
      if (print) {
        c.prints ??= new Map();
        c.prints.set(c.paras.length, print);
      }
      c.paras.push(read(t));
    }
    text = '';
    stretches = [];
  };
  for (const m of html.matchAll(/<(\/?)(table|tr|td|th|p|br)\b([^>]*)>|<[^>]*>|([^<]+)/gi)) {
    if (m[4] !== undefined) {
      text += m[4];
      stretches.push([m[4], look]);
      continue;
    }
    const tag = m[2]?.toLowerCase();
    if (!tag) {
      if (/^<span\b/i.test(m[0])) look = styledLook(m[0]);
      continue;
    }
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
        if (parent) {
          parent.tables ??= new Map();
          parent.tables.set(parent.paras.length, t.rows);
          parent.paras.push(inCell(t.rows));
        } else done = t;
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
  return done?.rows ?? [];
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

/** Objects looked for in a paragraph whose objects are not counted (one inside a text box), and the most read in one. */
const MAX_CONTROLS = 6;
const MAX_PARAGRAPH_CONTROLS = 400;
/** How deep text boxes are followed into boxes, how many boxes a group is read for, and paragraphs a box is read for. */
const MAX_DEPTH = 4;
const MAX_BOXES = 200;
const MAX_BOX_PARAGRAPHS = 2000;

/** Words without their spacing. */
const squeezed = (t: string) => t.replace(/\s+/g, '');

/** The box the engine keeps an object's caption in, beside its cells: numbered apart from them. */
const CAPTION_BOX = 65_534;
/** A caption this long at most is an object's name and is read above it; a longer one is a note, and is read under it. */
const CAPTION_NAME = 80;

/** A row of a table, as this reader writes one; and something said, not a page number or a rule. */
const ROW = /^\| /;
const TWO_LETTERS = /\p{L}.*\p{L}/u;

/** What documents name their tables and pictures by, with nothing of a number after it: "표 ", "<그림 >", "[Table ]". */
const NAMED_UNNUMBERED =
  /^([<〈[［(（【]?\s*(?:표|그림|사진|도표|차트|서식|Table|Figure|Fig\.|Chart))\s*([^\s\p{L}\p{N}].*|\p{L}.*)$/iu;
const BLANK_LEFT = /^(\S.{0,20}?)\s{2,}(\S.*)$/;

/** Whether a caption leaves the place of its number blank. */
const countsItsNumber = (raw: string): boolean => {
  const text = raw.replace(/\u00a0/g, ' ').trim();
  return NAMED_UNNUMBERED.test(text) || BLANK_LEFT.test(text);
};

/**
 * A caption with its number as printed. The engine gives the words and leaves the place of a number it counts itself
 * blank ("표   자료형"); the page it prints has it ("표 1 자료형"). `printed` are the lines of the pages it may stand on.
 */
export function captionNumbered(raw: string, printed: readonly string[], used: Set<number> = new Set()): string {
  const text = raw.replace(/\u00a0/g, ' ').trim();
  const hole = NAMED_UNNUMBERED.exec(text) ?? BLANK_LEFT.exec(text);
  if (!hole) return clean(raw);
  const loose = (t: string) =>
    [...t.replace(/\s+/g, '')].map((c) => c.replace(/[\\^$.*+?()[\]{}|/]/, '\\$&')).join('\\s*');
  // A long caption wraps on the page: its opening is enough to know its line by.
  const opening = [...hole[2]!.replace(/\s+/g, '')].slice(0, 10).join('');
  const line = new RegExp(
    `${loose(hole[1]!)}\\s*([0-9A-Za-zⅠ-ⅿ가나다라마바사아자차카타파하][0-9.\\-]{0,5})\\s*${loose(opening)}`,
    'u',
  );
  for (const [i, shown] of printed.entries()) {
    if (used.has(i)) continue;
    const number = line.exec(shown)?.[1];
    if (!number) continue;
    used.add(i);
    // "표 1 자료형", but "그림 2. 구조" and "<그림 3> 구조": a mark follows its number at once.
    return clean(`${hole[1]!.trimEnd()} ${number}${/^\p{L}/u.test(hole[2]!) ? ' ' : ''}${hole[2]}`);
  }
  return clean(raw);
}

/**
 * The number or the mark the engine sets before a paragraph by its style: "1.", "가.", "1)", "(2)", "제3조", "①", "-".
 */
const PARAGRAPH_MARK =
  /^(?:[(（]?(?:\d{1,3}(?:[.-]\d{1,3}){0,4}|[가나다라마바사아자차카타파하](?=[)）.])|[A-Za-z]|[ivxIVXⅠ-ⅿ]{1,5})[)）.]?|제\d{1,3}[편장절관조항]|[①-⑳㉑-㉟㉠-㉻ⓐ-ⓩ]|[•◦○●◎□■▪▫◆◇▶▷▸※*∙·–—-])$/u;
/** Whether a paragraph's style sets it at the right margin. */
const atRight = (style: () => string): boolean => {
  try {
    return (JSON.parse(style()) as { alignment?: string }).alignment === 'right';
  } catch {
    return false;
  }
};
/** The paragraph styles that set one (the engine's `headType`). */
const MARKED_STYLES = /"headType":"(?:Outline|Number|Bullet)"/;
/** A paragraph that opens with a number typed by hand: its style's, printed before it by some engines, would be a second. */
const NUMBERED_BY_HAND =
  /^[(（]?(?:\d{1,3}(?:\.\d{1,3})*|[가나다라마바사아자차카타파하]|[Ⅰ-ⅿ]{1,5})[)）.]\s?|^제\s?\d{1,3}\s?[편장절관조]|^[①-⑳]/u;
/** How much of a paragraph its first line is known by on the page, in letters. */
const MARK_OPENING = 8;

/** A paragraph with the number or the mark its style sets before it, read from the lines of the page it is printed on. */
export function withMark(text: string, printed: readonly string[], used: Set<number> = new Set()): string {
  const opening = [...squeezed(text)].slice(0, MARK_OPENING).join('');
  if (!opening || NUMBERED_BY_HAND.test(text)) return text;
  for (const [i, line] of printed.entries()) {
    if (used.has(i)) continue;
    const shown = squeezed(line);
    const at = shown.indexOf(opening);
    if (at < 1 || at > 12 || !PARAGRAPH_MARK.test(shown.slice(0, at))) continue;
    used.add(i);
    return `${shown.slice(0, at)} ${text}`;
  }
  return text;
}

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
    throw damagedFile(errorMessage(e));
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
    /** The lines a page prints, read from the page as drawn: asked for only where a caption counts its own number. */
    const drawn = new Map<number, string[]>();
    const printedOn = (page: number): string[] => {
      let lines = drawn.get(page);
      if (!lines) {
        lines = [];
        try {
          for (const m of doc.renderPageHtml(page - 1).matchAll(/<div class="text-line"[^>]*>([\s\S]*?)<\/div>/g))
            lines.push(clean(decode(m[1]!.replace(/<[^>]+>/g, ''))));
        } catch {
          /* no such page */
        }
        drawn.set(page, lines);
      }
      return lines;
    };
    /** Printed lines whose number a caption has taken already, by the page they were looked for from. */
    const taken = new Map<number | undefined, Set<number>>();
    const numbersUsedOn = (page: number | undefined): Set<number> => {
      const used = taken.get(page) ?? new Set<number>();
      taken.set(page, used);
      return used;
    };
    /** Words whose number the engine counts, with it: an object may be moved whole to the page after its paragraph. */
    const numbered = (raw: string, page: number | undefined): string =>
      page && countsItsNumber(raw)
        ? captionNumbered(raw, [...printedOn(page), ...printedOn(page + 1)], numbersUsedOn(page))
        : clean(raw);
    /** A paragraph under the number its style counts, where `style` says it has one. */
    const underItsMark = (text: string, page: number | undefined, style: () => string): string => {
      if (!page || !text) return text;
      try {
        if (!MARKED_STYLES.test(style())) return text;
      } catch {
        return text;
      }
      return withMark(text, printedOn(page), numbersUsedOn(page));
    };
    /** Captions as the engine writes them, without their numbers: its text export gives those of pictures again. */
    const captionsRaw = new Set<string>();
    /** The caption of an object anchored in a paragraph, where it has one. */
    const captionOf = (s: number, p: number, path: Step[], c: number, page: number | undefined): string | undefined => {
      const box = (i: number) =>
        JSON.stringify([...path, { controlIndex: c, cellIndex: CAPTION_BOX, cellParaIndex: i }]);
      const texts: string[] = [];
      try {
        const count = Math.min(doc.getCellParagraphCountByPath(s, p, box(0)), MAX_BOX_PARAGRAPHS);
        for (let i = 0; i < count; i++) {
          const raw = doc.getTextInCellByPath(s, p, box(i), 0, doc.getCellParagraphLengthByPath(s, p, box(i)));
          if (!clean(raw)) continue;
          captionsRaw.add(squeezed(raw));
          // An object may be moved whole to the page after the paragraph it hangs from.
          texts.push(numbered(raw, page));
        }
      } catch {
        /* no caption */
      }
      return texts.length ? texts.join(' ') : undefined;
    };
    /** Whether the file defines numbers or marks for its paragraphs at all: without any, its cells are not looked through for them. */
    const counted = (() => {
      try {
        return (
          (JSON.parse(doc.getNumberingList()) as unknown[]).length +
            (JSON.parse(doc.getBulletList()) as unknown[]).length >
          0
        );
      } catch {
        return false;
      }
    })();
    let textOnly = false;
    /** Footnotes waiting for the end of the paragraph that calls them; endnotes, for the end of the document. */
    const notes: Line[] = [];
    const endnotes: Line[] = [];
    /**
     * A paragraph's text with its figures set high as they are printed ("10⁴", "㎾h²", the mark of a note), and how it is
     * printed. The engine says where the print changes and by what shape; each shape is looked at once.
     */
    const shapes = new Map<number, { high: boolean; look: Look }>();
    const asPrinted = (
      text: string,
      runs: (count: number) => string,
      shapeAt: (offset: number) => string,
    ): { text: string; print?: Print } => {
      if (!text.trim()) return { text };
      try {
        // The engine counts characters, and one beyond the first plane is two of a string's.
        const chars = [...text];
        let out = '';
        const stretches: Array<[string, Look]> = [];
        for (const r of JSON.parse(runs(chars.length)) as Array<{
          startOffset: number;
          endOffset: number;
          charShapeId: number;
        }>) {
          let shape = shapes.get(r.charShapeId);
          if (!shape) {
            const said = JSON.parse(shapeAt(r.startOffset)) as {
              superscript?: boolean;
              fontSize?: number;
              fontFamily?: string;
              bold?: boolean;
            };
            shape = {
              high: !!said.superscript,
              look: lookOf(said.fontFamily ?? '', (said.fontSize ?? 0) / 100, !!said.bold),
            };
            shapes.set(r.charShapeId, shape);
          }
          const said = chars.slice(r.startOffset, r.endOffset).join('');
          out += shape.high ? raised(said) : said;
          stretches.push([said, shape.look]);
        }
        return { text: out.length === text.length ? out : text, print: printOf(stretches) };
      } catch {
        return { text };
      }
    };
    /** How each line of the text is printed, for its headings to be found by. */
    const prints = new Map<Line, Print>();
    /**
     * Where the running heads and feet hang: the engine says which controls they are, so they are not guessed. They are
     * read as a Word file's are (docx-parts.ts): what they say once, without the page number and the logo beside it.
     */
    const heads = new Set<string>();
    /** While one is read: its pictures are not the text's. */
    let running = false;
    const furniture = new Set<Line>();
    const headsSaid = new Set<string>();
    const keepPicture = async (data: Uint8Array, opts: Parameters<FigureSink['add']>[1]) =>
      running ? undefined : sink.add(data, opts);
    const readRunning = async (s: number, p: number, c: number): Promise<void> => {
      const from = lines.length;
      running = true;
      const to = (i: number) => [{ controlIndex: c, cellIndex: 0, cellParaIndex: i }];
      try {
        const count = Math.min(doc.getCellParagraphCountByPath(s, p, JSON.stringify(to(0))), MAX_BOX_PARAGRAPHS);
        for (let i = 0; i < count; i++) await readParagraph(s, p, to(i));
      } catch {
        /* nothing in it */
      }
      running = false;
      const said = lines.splice(from).filter((l) => !l.figure);
      const rows = said.filter((l) => ROW.test(l.text)).length;
      for (const line of said) {
        // What stands left, in the middle and right of one line is set in cells; a table of its own stays one.
        const bare = picturesIn(line.text).length ? withoutPictures(line.text) : line.text;
        const text =
          rows === 1 && ROW.test(bare)
            ? bare
                .split('|')
                .map((x) => x.trim())
                .filter((x) => TWO_LETTERS.test(x))
                .join(' ')
            : bare.trim();
        const key = squeezed(text).replace(/\d+/g, '#');
        if (!TWO_LETTERS.test(text) || headsSaid.has(key)) continue;
        headsSaid.add(key);
        const kept: Line = { ...line, text, apart: true };
        furniture.add(kept);
        lines.push(kept);
      }
    };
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
      let print: Print | undefined;
      /** A caption typed as a paragraph of its own, its number left to the engine. */
      let captioned = false;
      try {
        let text = path.length
          ? doc.getTextInCellByPath(s, p, at, 0, doc.getCellParagraphLengthByPath(s, p, at))
          : doc.getTextRange(s, p, 0, doc.getParagraphLength(s, p));
        const shown = asPrinted(
          text,
          (count) =>
            path.length ? doc.getCharShapeRunsInCellByPath(s, p, at, 0, count) : doc.getCharShapeRuns(s, p, 0, count),
          (o) => (path.length ? doc.getCellCharPropertiesAtByPath(s, p, at, o) : doc.getCharPropertiesAt(s, p, o)),
        );
        text = shown.text;
        print = shown.print;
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
        for (const [pos, formula] of found.sort((a, b) => b[0] - a[0])) {
          const chars = [...text];
          text = `${chars.slice(0, pos).join('')} ${formula} ${chars.slice(pos).join('')}`;
        }
        own = clean(text);
        captioned = NAMED_UNNUMBERED.test(own) && own.length <= CAPTION_NAME;
      } catch {
        /* a paragraph that holds only objects */
      }
      // The page a paragraph starts on, as the reader's viewer lays the file out (the same engine): a passage
      // cited from it opens there. A box's paragraphs go with the page of the paragraph it is anchored in.
      const page = pageOf(s, p);
      const where = { ...(page ? { page } : {}), ...(path.length ? { apart: true } : {}) };
      const style = () => (path.length ? doc.getCellParaPropertiesAtByPath(s, p, at) : doc.getParaPropertiesAt(s, p));
      if (captioned) {
        captionsRaw.add(squeezed(own));
        own = numbered(own, page);
      } else own = underItsMark(own, page, style);
      if (own) {
        const line: Line = { text: own, ...where };
        if (print) prints.set(line, atRight(style) ? { ...print, signed: true } : print);
        lines.push(line);
      }
      // Tables, text boxes and pictures anchored in this paragraph. Other objects (page settings, lines) are skipped.
      const controls = positions.length ? Math.min(positions.length, MAX_PARAGRAPH_CONTROLS) : MAX_CONTROLS;
      for (let c = 0; c < controls; c++) {
        if (equations.has(c)) continue;
        if (!path.length && heads.has(`${s} ${p} ${c}`)) {
          await readRunning(s, p, c);
          continue;
        }
        let html: string | undefined;
        try {
          if (path.length) doc.getTableDimensionsByPath(s, p, JSON.stringify([...path, { controlIndex: c }]));
          else doc.getTableDimensions(s, p, c);
          html = doc.exportControlHtml(s, p, at, c);
        } catch {
          /* not a table */
        }
        const caption = captionOf(s, p, path, c, page);
        // A caption names what it stands beside, above it or under it: a table is read under its name.
        const named = !!caption && caption.length <= CAPTION_NAME;
        const captionLine = (): Line => ({ text: caption!, apart: true, ...(page ? { page } : {}) });
        if (html !== undefined) {
          if (named) lines.push(captionLine());
          await readTable(html, page, markedCells(s, p, path, c, page));
          if (caption && !named) lines.push(captionLine());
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
          if (boxes) {
            if (caption) lines.push(captionLine());
            continue;
          }
        }
        // A picture answers with its bytes; anything else throws or gives nothing.
        try {
          const bytes = doc.getControlImageData(s, p, at, c);
          if (bytes?.length) {
            const line = await keepPicture(new Uint8Array(bytes), { page, ...(caption ? { caption } : {}) });
            if (line) lines.push(line);
            // A picture not kept (a vector drawing nothing here opens) leaves its caption, which says what it was.
            else if (caption) lines.push(captionLine());
            continue;
          }
        } catch {
          /* not a picture either */
        }
        if (caption) lines.push(captionLine());
      }
      // After the table they were in, so the rows stay together.
      lines.push(...pendingFigures.splice(0));
      if (!path.length) lines.push(...notes.splice(0));
    };
    /** The paragraphs of a table's cells that their styles number, each as the cell's text has it and under its number. */
    const markedCells = (s: number, p: number, path: Step[], c: number, page: number | undefined) => {
      const out = new Map<string, string[]>();
      for (let cell = 0; cell < MAX_BOXES * 10; cell++) {
        const to = (i: number) => JSON.stringify([...path, { controlIndex: c, cellIndex: cell, cellParaIndex: i }]);
        let count: number;
        try {
          count = doc.getCellParagraphCountByPath(s, p, to(0));
        } catch {
          break;
        }
        for (let i = 0; i < Math.min(count, MAX_BOX_PARAGRAPHS); i++) {
          try {
            const length = doc.getCellParagraphLengthByPath(s, p, to(i));
            const raw = length ? doc.getTextInCellByPath(s, p, to(i), 0, length) : '';
            const text = clean(raw);
            const high = asPrinted(
              raw,
              (count) => doc.getCharShapeRunsInCellByPath(s, p, to(i), 0, count),
              (o) => doc.getCellCharPropertiesAtByPath(s, p, to(i), o),
            ).text;
            const under =
              page && counted
                ? underItsMark(clean(high), page, () => doc.getCellParaPropertiesAtByPath(s, p, to(i)))
                : clean(high);
            if (under !== text) out.set(text, [...(out.get(text) ?? []), under]);
          } catch {
            /* a paragraph of objects */
          }
        }
      }
      return out;
    };
    const readTable = async (
      html: string,
      page: number | undefined,
      numberedParas: Map<string, string[]> = new Map(),
    ): Promise<void> => {
      // Pictures placed inside cells come out of the table as embedded images. Each stands in its cell first;
      // in a row with words it stays there (parse/cell-pictures.ts), and otherwise it follows the table.
      const standIns = new CellStandIns();
      const marked = html.replace(
        /<img\b[^>]*\bsrc="data:image\/[a-z0-9.+-]+;base64,([^"]+)"[^>]*>/gi,
        (_m, b64: string) => ` ${standIns.add(new Uint8Array(Buffer.from(b64, 'base64')))} `,
      );
      const keep = async (data: Uint8Array) => (await keepPicture(data, { page, cell: true }))?.figure?.hash;
      const after = async (figures: Uint8Array[]) => {
        for (const data of figures) {
          const line = await keepPicture(data, { page });
          if (line) pendingFigures.push(line);
        }
      };
      const write = async (all: Cell[][]): Promise<void> => {
        for (const part of apartAtBoxes(all, (c) => !!c.tables))
          for (const cells of apartAtHeads(part, (c) => c.paras.join(' '))) await writeOne(cells);
      };
      const writeOne = async (cells: Cell[][]): Promise<void> => {
        const title = titleInRow(cells, (c) => (c.tables ? '' : c.paras.join(' ')));
        if (title && !cells.flat().some((c) => c.tables)) {
          const line: Line = { text: title.text, ...(page ? { page } : {}) };
          prints.set(line, { size: 0, font: '', share: 1, ...title.name.prints?.get(0), boxed: true });
          lines.push(line);
          return;
        }
        const grid = expandCells(cells);
        if ((grid[0]?.length ?? 0) > 1 && !oneThingEach(grid)) {
          const settled = await standIns.settle(tableRows(cells).map(rowLine), keep);
          await after(settled.figures);
          lines.push(...rowLines(settled.rows, page || undefined));
          return;
        }
        // A box drawn round text is no table: its pictures are figures, and a table in it is a table.
        for (const cell of cells.flat())
          for (const [i, para] of cell.paras.entries()) {
            const inner = cell.tables?.get(i);
            if (inner) {
              await write(inner);
              continue;
            }
            await after(standIns.release(para));
            const text = withoutPictures(para).trim();
            if (!text) continue;
            const line: Line = page ? { text, page } : { text };
            const print = cell.prints?.get(i);
            if (print) prints.set(line, print);
            lines.push(line);
          }
      };
      await write(exportedCells(marked, (t) => numberedParas.get(t)?.shift() ?? t));
    };
    const sections = doc.getSectionCount();
    for (let s = 0; s < sections; s++) {
      // For both pages of a spread, for the even ones, for the odd ones.
      for (const isHead of [true, false])
        for (const pages of [0, 1, 2])
          try {
            const at = JSON.parse(doc.getHeaderFooter(s, isHead, pages)) as {
              exists?: boolean;
              paraIndex?: number;
              controlIndex?: number;
            };
            if (at.exists) heads.add(`${s} ${at.paraIndex} ${at.controlIndex}`);
          } catch {
            /* none */
          }
      const paragraphs = doc.getParagraphCount(s);
      for (let p = 0; p < paragraphs; p++) await readParagraph(s, p, []);
    }
    lines.push(...notes.splice(0), ...endnotes);
    // A running head that is the title of the document, or of the chapter it runs over, says nothing the text does not.
    if (furniture.size) {
      const own = new Set(lines.filter((l) => !furniture.has(l)).map((l) => squeezed(l.text)));
      for (const l of furniture) if (own.has(squeezed(l.text))) lines.splice(lines.indexOf(l), 1);
    }
    // What the engine's own text export holds that the reading above did not reach (a note at the foot of a page or
    // the end of the document, a box set in a table's cell), each put back where the export has it.
    if (lines.length) {
      let exported: string[] = [];
      try {
        exported = textExport(doc.getTextFileUnicode()).filter((t) => !captionsRaw.has(squeezed(t)));
      } catch {
        /* no export: what was read stands */
      }
      const added = putBack(lines, exported);
      if (added) log.debug('hwp: lines the reading missed were put back from the text export', { lines: added });
    }
    await readPrivate(lines, { old: true });
    markPrinted(lines, prints);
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
