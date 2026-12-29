/**
 * Word documents, read from the package's own parts.
 *
 * What a reader sees on the page is what is read, where it stands:
 *
 * - **Numbers Word gives by itself** ("제3조", "가.", "2.1") are counted as Word counts them (docx-numbers.ts); they are
 *   in no paragraph's text, and a clause is asked for by them.
 * - **Tables** keep their merged cells: a value stands under the head of its own column. A cell's paragraphs stay apart
 *   ("10" over "20" is not "1020"). A table inside a cell is read in its cell, or as a table where the outer one is
 *   only a box drawn round it.
 * - **Equations** are lines of text in their sentence (omml.ts); **charts** are the tables of their numbers (chart.ts),
 *   diagrams their words.
 * - **Notes** follow the paragraph that calls them, endnotes the text, as in a Hangul file; **comments** follow theirs.
 * - **Headers and footers**, each distinct paragraph once, ahead of the text (docx-parts.ts).
 *
 * - **Headings** by their styles; where a file has none, by how they are printed (print.ts).
 *
 * Left out: deleted text of a tracked change, hidden text, the codes of fields (what a field shows is kept).
 */
import { words } from '../content/index.ts';
import { raised } from '../util/raised.ts';
import { CellStandIns } from './cell-pictures.ts';
import { chartLines, chartPart, cleanText } from './chart.ts';
import { type Mark, Numbers } from './docx-numbers.ts';
import { furnitureOf, plainDocx, wordNames } from './docx-parts.ts';
import { FigureSink } from './figures.ts';
import { mathText } from './omml.ts';
import { relationships } from './package.ts';
import { bulletLine, diagramLines, realDescription } from './pptx.ts';
import { type Look, lookOf, markPrinted, type Print, printOf } from './print.ts';
import { symbolText } from './symbols.ts';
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
import type { Line, ParsedFile } from './types.ts';
import { child, childrenOf, descendants, parseXml, type XmlElement } from './xml.ts';
import { openZip, type Zip } from './zip.ts';

const DOCUMENT = 'word/document.xml';
/** A heading known only by its outline level is as short as a heading; a longer paragraph is text someone marked. */
const OUTLINED = 120;
/** Of the words a comment stands beside, as many are given with it. */
const COMMENTED = 40;

interface Picture {
  picture: Uint8Array;
  caption?: string;
}
interface TableBlock {
  rows: Array<Array<{ blocks: Block[]; rowSpan: number; colSpan: number }>>;
}
type Block = Line | Picture | TableBlock;
const isPicture = (b: Block): b is Picture => 'picture' in b;
const isTable = (b: Block): b is TableBlock => 'rows' in b;

interface Style {
  name: string;
  based?: string;
  outline?: number;
  num?: string;
  level?: number;
  look?: Partial<RunLook>;
}

/** How a run is printed, as its properties give it. */
interface RunLook {
  size: number;
  font: string;
  bold: boolean;
}
/** The size Word prints in where nothing says one. */
const WORD_SIZE = 10;

const val = (el: XmlElement | undefined, name: string): string | undefined => child(el, name)?.attrs['w:val'];
/** A property that is there and not switched off. */
const on = (el: XmlElement | undefined, name: string): boolean => {
  const p = child(el, name);
  return !!p && !/^(?:0|false|off)$/.test(p.attrs['w:val'] ?? '');
};
const whole = (v: string | undefined): number | undefined =>
  v !== undefined && /^\d+$/.test(v) ? Number(v) : undefined;

/** What run properties say of how a run is printed. */
function lookIn(rpr: XmlElement | undefined): Partial<RunLook> {
  const half = whole(val(rpr, 'w:sz'));
  const fonts = child(rpr, 'w:rFonts')?.attrs;
  const font = fonts?.['w:eastAsia'] ?? fonts?.['w:ascii'] ?? fonts?.['w:hAnsi'];
  return {
    ...(half ? { size: half / 2 } : {}),
    ...(font ? { font } : {}),
    ...(child(rpr, 'w:b') ? { bold: on(rpr, 'w:b') } : {}),
  };
}

/** The document of a package: the part its own relationships name. */
function mainPart(zip: Zip): string {
  for (const r of relationships(zip, '').values()) if (r.type.endsWith('/officeDocument')) return r.target;
  return DOCUMENT;
}

export async function parseDocx(data: Uint8Array): Promise<ParsedFile> {
  const zip = openZip(data);
  const main = mainPart(zip);
  const bytes = zip.read(main);
  if (!bytes) throw new Error(words.parse.docxNoText);
  const source = wordNames(bytes);
  const furniture = furnitureOf(zip, main, source).map((text): Line => ({ text, part: true, apart: true }));
  let read: { blocks: Block[]; title?: string };
  const prints = new Map<Line, Print>();
  try {
    read = new Reader(zip, main, prints).document(parseXml(source));
  } catch {
    // Nested deeper than a tree of it is built: the paragraphs are read in order, without their structure.
    return { format: 'docx', lines: [...furniture, ...plainDocx(source)], warnings: [], stats: { textOnly: true } };
  }
  const sink = new FigureSink();
  const lines = [...furniture, ...(await settled(read.blocks, sink, prints))];
  // Many a file marks no heading and prints them: they are found by their print, as in a PDF.
  if (!lines.some((l) => l.heading)) markPrinted(lines, prints);
  return {
    format: 'docx',
    lines,
    titleHint: read.title ?? lines.find((l) => l.heading === 1)?.text,
    warnings: sink.warnings(),
    media: sink.media,
  };
}

// ───────────────────────── From blocks to lines ─────────────────────────

async function settled(blocks: Block[], sink: FigureSink, prints: Map<Line, Print>): Promise<Line[]> {
  const out: Line[] = [];
  for (const b of blocks) {
    if (isTable(b)) out.push(...(await tableLines(b, sink, prints)));
    else if (isPicture(b)) {
      const line = await sink.add(b.picture, b.caption ? { caption: b.caption } : {});
      if (line) out.push(line);
    } else out.push(b);
  }
  return out;
}

/** What a cell holds as paragraphs: its text, its pictures standing in it, a table in it written out in one line. */
function parasOf(blocks: Block[], standIns: CellStandIns): string[] {
  return blocks.flatMap((b): string[] => {
    if (isPicture(b)) return [standIns.add(b.picture)];
    if (!isTable(b)) return [b.text];
    return [inCell(gridOf(b, standIns))];
  });
}

const gridOf = (t: TableBlock, standIns: CellStandIns): TableCell[][] =>
  t.rows.map((row) =>
    row.map(({ blocks, rowSpan, colSpan }) => ({
      paras: parasOf(
        blocks.filter((b) => isPicture(b) || isTable(b) || !b.apart),
        standIns,
      ),
      rowSpan,
      colSpan,
    })),
  );

/** What the file says a picture somewhere in these blocks shows. */
function captionOf(blocks: Block[], data: Uint8Array): string | undefined {
  for (const b of blocks) {
    if (isPicture(b) && b.picture === data) return b.caption;
    const inside = isTable(b)
      ? captionOf(
          b.rows.flat().flatMap((c) => c.blocks),
          data,
        )
      : undefined;
    if (inside) return inside;
  }
  return undefined;
}

async function tableLines(whole: TableBlock, sink: FigureSink, prints: Map<Line, Print>): Promise<Line[]> {
  const out: Line[] = [];
  for (const part of apartAtBoxes(whole.rows, (c) => c.blocks.some(isTable)))
    for (const rows of apartAtHeads(part, (c) => wordsIn(c.blocks)))
      out.push(...(await linesOf({ rows }, sink, prints)));
  return out;
}

/** The words of a cell that holds nothing but paragraphs. */
const wordsIn = (blocks: Block[]): string =>
  blocks.map((b) => (isPicture(b) || isTable(b) || b.apart ? '' : b.text)).join(' ');

async function linesOf(t: TableBlock, sink: FigureSink, prints: Map<Line, Print>): Promise<Line[]> {
  const title = titleInRow(t.rows, (c) => wordsIn(c.blocks));
  const all = t.rows.flat().flatMap((c) => c.blocks);
  if (title && !all.some((b) => isPicture(b) || isTable(b) || b.apart)) {
    const line: Line = { text: title.text };
    const name = title.name.blocks.find((b): b is Line => !isPicture(b) && !isTable(b) && !!b.text.trim());
    prints.set(line, { size: 0, font: '', share: 1, ...(name && prints.get(name)), boxed: true });
    return [line];
  }
  const standIns = new CellStandIns();
  const cells = gridOf(t, standIns);
  const grid = expandCells(cells);
  // A table with nothing side by side in it is a box drawn round what it holds: read as it stands, tables in it too.
  if ((grid[0]?.length ?? 0) <= 1 || oneThingEach(grid))
    return settled(
      t.rows.flatMap((row) => row.flatMap((c) => c.blocks)),
      sink,
      prints,
    );
  const keep = async (data: Uint8Array) => (await sink.add(data, { cell: true }))?.figure?.hash;
  const { rows, figures } = await standIns.settle(tableRows(cells).map(rowLine), keep);
  const out = rowLines(rows.filter((r) => /[^\s|]/.test(r)));
  // Pictures of rows that hold nothing else are figures, and what stands apart in a cell (a chart, a note called in
  // it, a comment) is no part of its row: they follow the table.
  for (const data of figures) {
    const caption = captionOf([t], data);
    const line = await sink.add(data, caption ? { caption } : {});
    if (line) out.push(line);
  }
  const apart = (blocks: Block[]): Line[] =>
    blocks.flatMap((b) =>
      isPicture(b) ? [] : isTable(b) ? b.rows.flatMap((r) => r.flatMap((c) => apart(c.blocks))) : b.apart ? [b] : [],
    );
  out.push(...apart([t]));
  return out;
}

// ───────────────────────── Reading the parts ─────────────────────────

/** A paragraph as it is read: its words with the breaks in them, and what is anchored in it. */
interface Told {
  text: string;
  anchored: Block[];
  /** Lines that follow the paragraph: notes it calls, comments on it. */
  notes: Line[];
  /** How a run is printed that says nothing of it, and what of the paragraph is printed how. */
  look?: RunLook;
  stretches?: Array<readonly [string, Look]>;
}

class Reader {
  private readonly rels: ReturnType<typeof relationships>;
  private readonly styles = new Map<string, Style>();
  private readonly numbers: Numbers;
  private readonly notes = { foot: new Map<string, XmlElement>(), end: new Map<string, XmlElement>() };
  private readonly comments = new Map<string, string>();
  private readonly endnotes: Line[] = [];
  /** Notes met more than once are given once. */
  private readonly told = new Set<string>();
  /** The words each open comment has been put on so far. */
  private readonly commented = new Map<string, string>();
  private title: string | undefined;
  /** How the file prints what nothing is said of, and the style of a paragraph that names none. */
  private readonly usual: Partial<RunLook>;
  private plainStyle: string | undefined;

  constructor(
    private readonly zip: Zip,
    main: string,
    private readonly prints: Map<Line, Print>,
  ) {
    this.rels = relationships(zip, main);
    const styles = child(this.partOf('styles'), 'w:styles');
    this.usual = lookIn(child(child(child(styles, 'w:docDefaults'), 'w:rPrDefault'), 'w:rPr'));
    for (const s of childrenOf(styles, 'w:style')) {
      if (s.attrs['w:default'] === '1' && s.attrs['w:type'] === 'paragraph') this.plainStyle = s.attrs['w:styleId'];
      const ppr = child(s, 'w:pPr');
      const num = child(ppr, 'w:numPr');
      this.styles.set(s.attrs['w:styleId'] ?? '', {
        name: (val(s, 'w:name') ?? '').toLowerCase(),
        based: val(s, 'w:basedOn'),
        outline: whole(val(ppr, 'w:outlineLvl')),
        num: val(num, 'w:numId'),
        level: whole(val(num, 'w:ilvl')),
        look: lookIn(child(s, 'w:rPr')),
      });
    }
    this.numbers = new Numbers(child(this.partOf('numbering'), 'w:numbering'), (style) =>
      this.fromStyle(style, (s) => s.num),
    );
    const noted = (kind: 'footnotes' | 'endnotes', name: string, into: Map<string, XmlElement>) => {
      // The rule between text and notes, and the like, are kept as notes too.
      for (const n of childrenOf(child(this.partOf(kind), `w:${kind}`), name))
        if (!n.attrs['w:type'] || n.attrs['w:type'] === 'normal') into.set(n.attrs['w:id'] ?? '', n);
    };
    noted('footnotes', 'w:footnote', this.notes.foot);
    noted('endnotes', 'w:endnote', this.notes.end);
    for (const c of childrenOf(child(this.partOf('comments'), 'w:comments'), 'w:comment')) {
      const text = this.plain(c);
      if (text) this.comments.set(c.attrs['w:id'] ?? '', text);
    }
  }

  document(doc: XmlElement): { blocks: Block[]; title?: string } {
    // One body, but for files put together by programs that write several: each is read.
    const blocks = childrenOf(child(doc, 'w:document'), 'w:body').flatMap((body) => this.blocks(body));
    return { blocks: [...blocks, ...this.endnotes], ...(this.title ? { title: this.title } : {}) };
  }

  /** A part the document is tied to by its kind. One that cannot be read costs itself, not the document. */
  private partOf(kind: string): XmlElement | undefined {
    for (const r of this.rels.values()) if (r.type.endsWith(`/${kind}`)) return this.xml(r.target);
    return undefined;
  }
  private xml(part: string): XmlElement | undefined {
    try {
      const bytes = this.zip.read(part);
      return bytes ? parseXml(wordNames(bytes)) : undefined;
    } catch {
      return undefined;
    }
  }
  private chart(part: string): XmlElement | undefined {
    return chartPart(
      part,
      (p) => this.xml(p),
      (from, id) => relationships(this.zip, from).get(id)?.target,
    );
  }
  private bytes(id: string | undefined): Uint8Array | undefined {
    const rel = id ? this.rels.get(id) : undefined;
    try {
      return rel && this.zip.read(rel.target);
    } catch {
      return undefined;
    }
  }

  /** What a style says of something, or the style it is based on. */
  private fromStyle<T>(id: string | undefined, says: (s: Style) => T | undefined): T | undefined {
    for (let at = id, guard = 0; at !== undefined && guard < 20; guard++) {
      const s = this.styles.get(at);
      if (!s) return undefined;
      const v = says(s);
      if (v !== undefined) return v;
      at = s.based;
    }
    return undefined;
  }

  /** How a run of a style is printed. */
  private lookOf(style: string | undefined, otherwise: RunLook): RunLook {
    return {
      size: this.fromStyle(style, (s) => s.look?.size) ?? otherwise.size,
      font: this.fromStyle(style, (s) => s.look?.font) ?? otherwise.font,
      bold: this.fromStyle(style, (s) => s.look?.bold) ?? otherwise.bold,
    };
  }

  /** The text of a part's paragraphs, one after another: a comment's. */
  private plain(el: XmlElement): string {
    return this.blocks(el)
      .flatMap((b) => (isPicture(b) || isTable(b) ? [] : [b.text]))
      .join(' ')
      .trim();
  }

  private blocks(el: XmlElement | undefined): Block[] {
    const out: Block[] = [];
    for (const c of el?.children ?? []) {
      switch (c.name) {
        case 'w:p':
          out.push(...this.paragraph(c));
          break;
        case 'w:tbl':
          out.push(this.table(c));
          break;
        case 'w:sdt':
          out.push(...this.blocks(child(c, 'w:sdtContent')));
          break;
        case 'w:ins':
        case 'w:moveTo':
        case 'w:customXml':
        case 'w:smartTag':
          out.push(...this.blocks(c));
          break;
        case 'mc:AlternateContent':
          out.push(...this.either(c, (x) => this.blocks(x)));
          break;
        case 'm:oMathPara':
        case 'm:oMath': {
          const text = mathText(c);
          if (text) out.push({ text });
          break;
        }
      }
    }
    return out;
  }

  /** What is stored twice, for this Word and for older ones: the first that holds anything. */
  private either<T>(el: XmlElement, read: (x: XmlElement) => T[]): T[] {
    for (const c of [...childrenOf(el, 'mc:Choice'), ...childrenOf(el, 'mc:Fallback')]) {
      const got = read(c);
      if (got.length) return got;
    }
    return [];
  }

  private paragraph(p: XmlElement): Block[] {
    const ppr = child(p, 'w:pPr');
    const styleId = val(ppr, 'w:pStyle');
    const name = this.styles.get(styleId ?? '')?.name ?? '';
    const look = this.lookOf(styleId ?? this.plainStyle, { size: WORD_SIZE, font: '', bold: false, ...this.usual });
    const told: Told = { text: '', anchored: [], notes: [], look, stretches: [] };
    this.inline(p, told);
    // A paragraph struck out with its end, while changes are tracked, is not counted: nothing of it is left.
    const kept = child(ppr, 'w:rPr');
    const struck = !!(child(kept, 'w:del') ?? child(kept, 'w:moveFrom')) && !told.text.trim() && !told.anchored.length;
    const mark = struck ? undefined : this.markOf(ppr, styleId);
    const rows = told.text.split('\n').map(cleanText).filter(Boolean);
    const out: Block[] = [];
    if (rows.length) {
      const joined = rows.join(' ');
      const heading = this.headingOf(ppr, styleId, joined);
      const numbered = (text: string) =>
        !mark
          ? text
          : 'bullet' in mark
            ? bulletLine(text, mark.bullet)
            : `${mark.number}${mark.joined ? '' : ' '}${text}`;
      if (name === 'title') this.title ??= joined;
      if (heading) out.push({ text: numbered(joined), heading });
      // An entry of the contents Word makes: its page after leaders, as contents typed by hand have it.
      else if (/^(?:toc|목차) \d$/.test(name))
        out.push({
          text: numbered(
            told.text
              .replace(/\t\s*(\d{1,4})\s*$/, ' ······ $1')
              .replace(/\s+/g, ' ')
              .trim(),
          ),
        });
      else rows.forEach((text, i) => void out.push({ text: i === 0 ? numbered(text) : text }));
      const print = printOf(told.stretches ?? []);
      const signed = /^(?:right|end)$/.test(val(ppr, 'w:jc') ?? '');
      if (print)
        for (const b of out)
          if (!isPicture(b) && !isTable(b)) this.prints.set(b, { ...print, ...(signed ? { signed } : {}) });
    }
    out.push(...told.anchored, ...told.notes);
    return out;
  }

  private headingOf(ppr: XmlElement | undefined, styleId: string | undefined, text: string): number | undefined {
    const named =
      this.fromStyle(styleId, (s) => /^heading ([1-9])$/.exec(s.name)?.[1]) ??
      /^Heading([1-9])$/.exec(styleId ?? '')?.[1];
    if (named) return Math.min(6, Number(named));
    const outline = whole(val(ppr, 'w:outlineLvl')) ?? this.fromStyle(styleId, (s) => s.outline);
    return outline !== undefined && outline < 9 && text.length <= OUTLINED ? Math.min(6, outline + 1) : undefined;
  }

  /** The number or the bullet Word puts before a paragraph. Counted for an empty one too, as Word does. */
  private markOf(ppr: XmlElement | undefined, styleId: string | undefined): Mark | undefined {
    const own = child(ppr, 'w:numPr');
    const num = val(own, 'w:numId') ?? this.fromStyle(styleId, (s) => s.num);
    if (!num || num === '0') return undefined;
    const level =
      whole(val(own, 'w:ilvl')) ??
      (styleId ? this.numbers.levelFor(num, styleId) : undefined) ??
      this.fromStyle(styleId, (s) => s.level) ??
      0;
    return this.numbers.next({ num, level });
  }

  // ── Inside a paragraph ──

  private inline(el: XmlElement, told: Told): void {
    for (const c of el.children) {
      switch (c.name) {
        case 'w:r':
          if (!on(child(c, 'w:rPr'), 'w:vanish')) this.run(c, told);
          break;
        case 'w:hyperlink':
        case 'w:ins':
        case 'w:moveTo':
        case 'w:smartTag':
        case 'w:customXml':
        case 'w:fldSimple':
        case 'w:dir':
        case 'w:bdo':
          this.inline(c, told);
          break;
        case 'w:sdt': {
          const content = child(c, 'w:sdtContent');
          if (content) this.inline(content, told);
          break;
        }
        case 'm:oMath':
        case 'm:oMathPara':
          this.say(told, ` ${mathText(c)} `);
          break;
        case 'w:commentRangeStart':
          this.commented.set(c.attrs['w:id'] ?? '', '');
          break;
        case 'mc:AlternateContent':
          this.either(c, (x) => this.inside(told, (part) => this.inline(x, part)));
          break;
      }
    }
  }

  /** What an alternative adds to its paragraph, so that the first that adds anything is the one read. */
  private inside(told: Told, read: (part: Told) => void): unknown[] {
    const part: Told = { text: '', anchored: [], notes: [], look: told.look, stretches: [] };
    read(part);
    this.say(told, part.text);
    told.stretches?.push(...(part.stretches ?? []));
    told.anchored.push(...part.anchored);
    told.notes.push(...part.notes);
    return [...(part.text.trim() ? [part.text] : []), ...part.anchored, ...part.notes];
  }

  private say(told: Told, text: string): void {
    told.text += text;
    for (const [id, on] of this.commented) if (on.length <= COMMENTED) this.commented.set(id, on + text);
  }

  private run(r: XmlElement, told: Told): void {
    const own = child(r, 'w:rPr');
    const look = told.look && { ...this.lookOf(val(own, 'w:rStyle'), told.look), ...lookIn(own) };
    const fonts = child(child(r, 'w:rPr'), 'w:rFonts');
    const font = fonts?.attrs['w:ascii'] ?? fonts?.attrs['w:hAnsi'];
    const high = child(child(r, 'w:rPr'), 'w:vertAlign')?.attrs['w:val'] === 'superscript';
    for (const c of r.children) {
      switch (c.name) {
        case 'w:t':
          this.say(told, high ? raised(c.text) : symbolText(c.text, font));
          if (look) told.stretches?.push([c.text, lookOf(look.font, look.size, look.bold)]);
          break;
        case 'w:tab':
        case 'w:ptab':
          this.say(told, '\t');
          break;
        case 'w:br':
        case 'w:cr':
          this.say(told, '\n');
          break;
        case 'w:noBreakHyphen':
          this.say(told, '-');
          break;
        case 'w:sym': {
          const code = Number.parseInt(c.attrs['w:char'] ?? '', 16);
          if (code) this.say(told, symbolText(String.fromCodePoint(code), c.attrs['w:font']));
          break;
        }
        case 'w:ruby': {
          // A reading set small over a word: after it, in brackets.
          const part = (name: string) => {
            const t: Told = { text: '', anchored: [], notes: [] };
            const el = child(c, name);
            if (el) this.inline(el, t);
            return t.text;
          };
          const [base, reading] = [part('w:rubyBase'), part('w:rt')];
          this.say(told, reading && reading !== base ? `${base}(${reading})` : base);
          break;
        }
        case 'w:footnoteReference':
        case 'w:endnoteReference':
          this.note(c.name === 'w:endnoteReference' ? 'end' : 'foot', c.attrs['w:id'] ?? '', told);
          break;
        case 'w:commentReference':
          this.comment(c.attrs['w:id'] ?? '', told);
          break;
        case 'w:drawing':
        case 'w:pict':
        case 'w:object':
          told.anchored.push(...this.drawing(c));
          break;
        case 'mc:AlternateContent':
          this.either(c, (x) => this.inside(told, (part) => this.run(x, part)));
          break;
      }
    }
  }

  private note(kind: 'foot' | 'end', id: string, told: Told): void {
    const el = this.notes[kind].get(id);
    if (!el || this.told.has(`${kind}:${id}`)) return;
    this.told.add(`${kind}:${id}`);
    const lines = this.blocks(el).flatMap((b): Line[] =>
      isPicture(b) || isTable(b) || !b.text ? [] : [{ text: b.text, apart: true }],
    );
    (kind === 'end' ? this.endnotes : told.notes).push(...lines);
  }

  private comment(id: string, told: Told): void {
    const text = this.comments.get(id);
    const about = cleanText(this.commented.get(id) ?? '');
    this.commented.delete(id);
    if (!text || this.told.has(`comment:${id}`)) return;
    this.told.add(`comment:${id}`);
    told.notes.push({ text: words.parse.comment(text, about.length <= COMMENTED ? about : ''), apart: true });
  }

  /** What is drawn in a paragraph: pictures, charts, diagrams, and the text of boxes, which stands apart. */
  private drawing(el: XmlElement): Block[] {
    const out: Block[] = [];
    const caption = realDescription(descendants(el, 'wp:docPr')[0]?.attrs.descr);
    const seen = new Set<string>();
    const picture = (id: string | undefined, caption?: string) => {
      const data = this.bytes(id);
      if (!data || seen.has(id!)) return;
      seen.add(id!);
      out.push({ picture: data, ...(caption ? { caption } : {}) });
    };
    const lines = (made: () => Line[]) => {
      try {
        out.push(...made().map((l): Line => ({ ...l, apart: true })));
      } catch {
        // A part that does not parse is left out.
      }
    };
    const walk = (x: XmlElement): void => {
      for (const c of x.children) {
        switch (c.name) {
          case 'w:txbxContent':
            for (const b of this.blocks(c)) {
              if (!isPicture(b) && !isTable(b)) b.apart = true;
              out.push(b);
            }
            break;
          case 'a:blip':
            picture(c.attrs['r:embed'], caption);
            break;
          case 'v:imagedata':
            picture(c.attrs['r:id'], realDescription(c.attrs['o:title']));
            break;
          case 'c:chart':
          case 'cx:chart': {
            const rel = this.rels.get(c.attrs['r:id'] ?? '');
            if (rel) lines(() => chartLines(this.chart(rel.target)));
            break;
          }
          case 'dgm:relIds': {
            const rel = this.rels.get(c.attrs['r:dm'] ?? '');
            if (rel) lines(() => diagramLines(this.xml(rel.target)));
            break;
          }
          case 'mc:AlternateContent': {
            for (const part of [...childrenOf(c, 'mc:Choice'), ...childrenOf(c, 'mc:Fallback')]) {
              const before = out.length;
              walk(part);
              if (out.length > before) break;
            }
            break;
          }
          default:
            walk(c);
        }
      }
    };
    walk(el);
    return out;
  }

  // ── Tables ──

  private table(el: XmlElement): TableBlock {
    const rowsOf = (x: XmlElement): XmlElement[] =>
      x.children.flatMap((c) =>
        c.name === 'w:tr'
          ? child(child(c, 'w:trPr'), 'w:del')
            ? []
            : [c]
          : c.name === 'w:sdt'
            ? rowsOf(child(c, 'w:sdtContent') ?? c)
            : c.name === 'w:ins' || c.name === 'w:customXml'
              ? rowsOf(c)
              : [],
      );
    const cellsOf = (x: XmlElement): XmlElement[] =>
      x.children.flatMap((c) =>
        c.name === 'w:tc'
          ? [c]
          : c.name === 'w:sdt'
            ? cellsOf(child(c, 'w:sdtContent') ?? c)
            : c.name === 'w:customXml'
              ? cellsOf(c)
              : [],
      );
    const rows: TableBlock['rows'] = [];
    /** The cell that reaches down through each column, while cells of the rows below go on with it. */
    const open = new Map<number, { cell: TableBlock['rows'][number][number]; from: number; span: number }>();
    for (const tr of rowsOf(el)) {
      const row: TableBlock['rows'][number] = [];
      const reached = new Set<number>();
      let col = whole(val(child(tr, 'w:trPr'), 'w:gridBefore')) ?? 0;
      if (col) row.push({ blocks: [], rowSpan: 1, colSpan: Math.min(col, 200) });
      for (const tc of cellsOf(tr)) {
        const pr = child(tc, 'w:tcPr');
        const colSpan = Math.max(1, Math.min(200, whole(val(pr, 'w:gridSpan')) ?? 1));
        const merge = child(pr, 'w:vMerge');
        const above = open.get(col);
        if (merge && merge.attrs['w:val'] !== 'restart' && above?.span === colSpan) {
          above.cell.rowSpan++;
          reached.add(col);
        } else {
          const cell = { blocks: this.blocks(tc), rowSpan: 1, colSpan };
          row.push(cell);
          open.delete(col);
          if (merge) {
            open.set(col, { cell, from: rows.length, span: colSpan });
            reached.add(col);
          }
        }
        col += colSpan;
      }
      for (const c of open.keys()) if (!reached.has(c)) open.delete(c);
      rows.push(row);
    }
    return { rows };
  }
}
