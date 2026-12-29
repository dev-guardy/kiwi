/**
 * PowerPoint presentations (.pptx).
 *
 * A slide is a canvas, not a text flow: the file lists its shapes in the order they
 * were drawn, which is rarely the order they are read. So each slide is read as a
 * person would read it: the title first, then the shapes from the top down and from
 * left to right, each giving what it holds: paragraphs, table rows, the numbers
 * behind a chart, the boxes of a diagram, a picture. Speaker notes come last.
 *
 * One slide is one unit downstream. Its title line is a heading so the segmenter
 * cuts there, and every line carries the slide number as its page.
 */
import { posix } from 'node:path';
import { words } from '../content/index.ts';
import { raised } from '../util/raised.ts';
import { type ChartContext, chartLines, chartPart, chartRef, chartSeries, chartTitle, cleanText } from './chart.ts';
import {
  asName,
  chartCaptions,
  chartLabels,
  chartLegends,
  chartsOfTables,
  deckFurniture,
  type Placed,
  sameName,
  slideTitle,
  spotKey,
} from './deck.ts';
import { type Branch, type Drawn, drawnTrees, type Link, type Point } from './drawn-tree.ts';
import { FigureSink } from './figures.ts';
import { expandCells, rowLine, rowLines, type TableCell, tablesOf } from './table.ts';
import type { Line, ParsedFile, ParseStats } from './types.ts';
import { at, child, childrenOf, descendants, parseXml, type XmlElement } from './xml.ts';
import { openZip, type Zip } from './zip.ts';

// ---------------------------------------------------------------------------
// Reading order, shared with the legacy .ppt reader
// ---------------------------------------------------------------------------

/** Where a shape sits on the slide, in any unit as long as it is the same for the whole slide. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Put the shapes of one slide, or of one group, in the order a reader takes them:
 * rows from the top down, and left to right inside a row.
 *
 * Shapes meant to sit side by side are seldom aligned to the unit, so tops that
 * differ by less than a fraction of a shape's height count as one row. A shape
 * without a position (a placeholder that takes its place from a layout that is
 * missing) stays behind the shape that precedes it in the file.
 */
export function inReadingOrder<T extends { box?: Box }>(items: T[], pageHeight: number): T[] {
  let last: Box = { x: 0, y: 0, w: 0, h: 0 };
  const placed = items.map((item, index) => {
    last = item.box ?? last;
    return { item, index, box: last };
  });
  placed.sort((a, b) => a.box.y - b.box.y || a.index - b.index);
  const height = pageHeight || Math.max(1, ...placed.map((p) => p.box.y + p.box.h));
  const out: T[] = [];
  for (let i = 0; i < placed.length; ) {
    const first = placed[i]!;
    const reach = Math.min(Math.max(first.box.h / 2, height * 0.01), height * 0.05);
    let j = i + 1;
    while (j < placed.length && placed[j]!.box.y < first.box.y + reach) j++;
    const row = placed.slice(i, j).sort((a, b) => a.box.x - b.box.x || a.box.y - b.box.y || a.index - b.index);
    for (const p of row) out.push(p.item);
    i = j;
  }
  return out;
}

/** Maps a box in a group's own coordinates to slide coordinates. */
export type Transform = (box: Box) => Box;

/**
 * A group has a place on its parent (`frame`) and a coordinate space of its own
 * (`inner`) that is stretched onto that place; a flipped group mirrors what is in it.
 */
export function groupTransform(
  frame: Box | undefined,
  inner: Box | undefined,
  flip: { h: boolean; v: boolean },
  outer: Transform,
): Transform {
  if (!frame || !inner) return outer;
  const sx = inner.w ? frame.w / inner.w : 1;
  const sy = inner.h ? frame.h / inner.h : 1;
  return (b) => {
    const w = b.w * sx;
    const h = b.h * sy;
    const dx = (b.x - inner.x) * sx;
    const dy = (b.y - inner.y) * sy;
    return outer({
      x: frame.x + (flip.h ? frame.w - dx - w : dx),
      y: frame.y + (flip.v ? frame.h - dy - h : dy),
      w,
      h,
    });
  };
}

/** Whether a text has a letter or a digit in it. "- -", what is left of a page number written "- 12 -", has not. */
export const saysSomething = (text: string) => /[\p{L}\p{N}]/u.test(text);

/**
 * A paragraph of a list, its level told by its mark, as PowerPoint draws them: "-", then "◦", "▪", "·".
 * Indentation would not survive: a passage's text is kept with its spaces closed up.
 */
const LIST_MARKS = ['-', '◦', '▪', '·'] as const;
export const bulletLine = (text: string, level: number) =>
  `${LIST_MARKS[Math.min(level, LIST_MARKS.length - 1)]} ${text}`;

/**
 * Whether alternative text says something about the picture. Office programs fill
 * the field in by themselves: with the shape's name ("그림 3", "화살표32"), the name
 * of the inserted file or of a pasted object ("EMB000010b81894"), or a machine's
 * guess ("텍스트이(가) 표시된 사진"). None of those is a caption.
 */
export function realDescription(descr: string | undefined): string | undefined {
  const t = cleanText(descr ?? '');
  if (!saysSomething(t.replace(/\d/g, ''))) return undefined;
  // A kind of shape, with or without its running number.
  if (
    /^(picture|image|img|graphic|photo|object|shape|screenshot|그림|이미지|사진|그래픽|개체|도형|스크린샷|화면 캡처)$/i.test(
      t,
    ) ||
    /^\p{L}+(?: \p{L}+){0,3}\s*[-_#]?\s*\d+$/u.test(t)
  )
    return undefined;
  // A file, a path, or one unbroken token with digits in it, which is an identifier and not a word.
  if (
    /\.(png|jpe?g|jfif|gif|bmp|tiff?|emf|wmf|svg|webp|heic|ico|pdf|pptx?)$/i.test(t) ||
    /^[a-z]:\\|^https?:\/\/|^file:/i.test(t) ||
    /^(?=\S*\d)[\w.()-]+$/.test(t)
  )
    return undefined;
  if (/자동 생성된 설명|description (?:automatically )?generated|AI[- ]generated content|AI가 생성한 콘텐츠/i.test(t))
    return undefined;
  return t;
}

// ---------------------------------------------------------------------------
// The package: parts and the relationships between them
// ---------------------------------------------------------------------------

interface Rel {
  /** Last segment of the relationship type: "slide", "image", "chart", "notesSlide". Strict and transitional files differ only before it. */
  kind: string;
  /** Part name the relationship resolves to. */
  target: string;
  external: boolean;
}

interface Package {
  bytes(part: string): Uint8Array | undefined;
  xml(part: string): XmlElement | undefined;
  /** Relationships of a part, by id. */
  rels(part: string): Map<string, Rel>;
}

function openPackage(zip: Zip, warnings: string[]): Package {
  const failed = new Set<string>();
  // One part that cannot be read costs that part, not the presentation.
  const guarded = <T>(part: string, read: () => T | undefined): T | undefined => {
    try {
      return read();
    } catch (e) {
      if (!failed.has(part)) warnings.push(`${part}: ${e instanceof Error ? e.message : String(e)}`);
      failed.add(part);
      return undefined;
    }
  };
  const bytes = (part: string) => guarded(part, () => zip.read(part));
  const xml = (part: string) =>
    guarded(part, () => {
      const data = zip.read(part);
      return data && parseXml(data);
    });
  const rels = (part: string) => {
    const out = new Map<string, Rel>();
    const dir = posix.dirname(part);
    const doc = xml(posix.join(dir, '_rels', `${posix.basename(part)}.rels`));
    for (const r of childrenOf(child(doc, 'Relationships'), 'Relationship')) {
      const id = r.attrs.Id;
      const raw = r.attrs.Target;
      if (!id || !raw) continue;
      const external = r.attrs.TargetMode === 'External';
      let path = raw;
      try {
        path = decodeURIComponent(raw);
      } catch {
        /* a stray percent sign: the name is literal */
      }
      const target = external ? raw : path.startsWith('/') ? path.slice(1) : posix.normalize(posix.join(dir, path));
      out.set(id, { kind: (r.attrs.Type ?? '').split('/').pop() ?? '', target, external });
    }
    return out;
  };
  return { bytes, xml, rels };
}

/** True when the bytes are a ZIP package holding a presentation, whatever the file is called. */
export function isPptx(data: Uint8Array): boolean {
  try {
    const zip = openZip(data);
    const types = zip.read('[Content_Types].xml');
    // The content types name the main part's kind; that also covers shows (.ppsx), templates and macro-enabled files.
    if (types && Buffer.from(types).toString('latin1').includes('presentationml.')) return true;
    return zip.names().some((n) => n.toLowerCase() === 'ppt/presentation.xml');
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

interface Paragraph {
  text: string;
  level: number;
  /** What the paragraph itself says about having a bullet; undefined when it leaves that to its style. */
  bullet?: boolean;
}

/** Whether a paragraph's properties, or a list level's, turn the bullet on or off. */
function bulletOf(pPr: XmlElement | undefined): boolean | undefined {
  for (const c of pPr?.children ?? []) {
    if (c.name === 'a:buNone') return false;
    if (c.name === 'a:buChar' || c.name === 'a:buAutoNum' || c.name === 'a:buBlip') return true;
  }
  return undefined;
}

/** Bullet settings of the nine list levels of a style ("a:lvl1pPr" … "a:lvl9pPr"). */
const levelBullets = (style: XmlElement | undefined): Array<boolean | undefined> =>
  Array.from({ length: 9 }, (_, i) => bulletOf(child(style, `a:lvl${i + 1}pPr`)));

/**
 * A label that runs down the side of a box is typed one character to a paragraph.
 * Read as lines it is four lines of one syllable each; it is one word. Digits and
 * Latin letters stacked that way are left alone: "1", "2", "3" down a column are
 * three values, and "A", "B", "C" three labels.
 */
export function joinStacked<T extends { text: string }>(paras: T[]): T[] {
  if (paras.length < 2 || !paras.every((p) => /^[\p{Script=Hangul}\p{Script=Han}]$/u.test(p.text))) return paras;
  return [{ ...paras[0]!, text: paras.map((p) => p.text).join('') }];
}

/** The non-empty paragraphs of a text body. A line break inside a paragraph is a space; a field shows the text it last had. */
function paragraphs(body: XmlElement | undefined): Paragraph[] {
  const out: Paragraph[] = [];
  for (const p of childrenOf(body, 'a:p')) {
    let text = '';
    let besidesNumber = '';
    let numbered = false;
    for (const c of p.children) {
      if (c.name === 'a:br') text += ' ';
      if (c.name !== 'a:r' && c.name !== 'a:fld') continue;
      const said = child(c, 'a:t')?.text ?? '';
      // Set above the line by a share of its size: a power, or the mark of a note.
      const t = Number(child(c, 'a:rPr')?.attrs.baseline ?? 0) > 0 ? raised(said) : said;
      text += t;
      if (c.name === 'a:fld' && c.attrs.type === 'slidenum') numbered = true;
      else besidesNumber += t;
    }
    text = cleanText(text);
    // Decks without a slide-number placeholder draw the number in a text box; it is furniture all the same.
    if (!text || (numbered && !saysSomething(besidesNumber))) continue;
    const pPr = child(p, 'a:pPr');
    const level = Math.max(0, Math.min(8, Number(pPr?.attrs.lvl ?? 0) || 0));
    out.push({ text, level, bullet: bulletOf(pPr) });
  }
  return joinStacked(out);
}

// ---------------------------------------------------------------------------
// Layouts and masters: only where placeholders sit and whether their text is a list
// ---------------------------------------------------------------------------

interface Placeholder {
  type: string;
  idx?: string;
}

interface TemplatePlaceholder extends Placeholder {
  box?: Box;
  bullets: Array<boolean | undefined>;
  /** The print size of its first level, in points, where it sets one. */
  size?: number;
}

/** A layout or a master. Their own text is furniture and is never read. */
interface Template {
  placeholders: TemplatePlaceholder[];
  /** Master only: the style every body placeholder starts from. */
  bodyBullets: Array<boolean | undefined>;
  /** Master only: the print size, in points, of titles, of body placeholders and of every other text. */
  sizes: { title?: number; body?: number; other?: number };
  master?: Template;
}

/** The placeholder a shape is, if it is one. A placeholder without a type is a content placeholder. */
function placeholderOf(el: XmlElement): Placeholder | undefined {
  const nv = child(
    el,
    el.name === 'p:pic' ? 'p:nvPicPr' : el.name === 'p:graphicFrame' ? 'p:nvGraphicFramePr' : 'p:nvSpPr',
  );
  const ph = at(nv, 'p:nvPr', 'p:ph');
  return ph ? { type: ph.attrs.type ?? 'obj', idx: ph.attrs.idx } : undefined;
}

const isTitle = (ph: Placeholder | undefined) => ph?.type === 'title' || ph?.type === 'ctrTitle';
/** Date, footer and slide number repeat on every slide and say nothing about it. */
const isFurniture = (ph: Placeholder | undefined) =>
  ph?.type === 'dt' || ph?.type === 'ftr' || ph?.type === 'sldNum' || ph?.type === 'hdr' || ph?.type === 'sldImg';

function boxOf(xfrm: XmlElement | undefined, offName = 'a:off', extName = 'a:ext'): Box | undefined {
  const off = child(xfrm, offName);
  const ext = child(xfrm, extName);
  if (!off) return undefined;
  const n = (v: string | undefined) => Number(v) || 0;
  return { x: n(off.attrs.x), y: n(off.attrs.y), w: n(ext?.attrs.cx), h: n(ext?.attrs.cy) };
}

/** A size as the file writes it, in hundredths of a point. */
const points = (v: string | undefined) => (v && Number(v) > 0 ? Number(v) / 100 : undefined);
/** The print size a list style gives its first level. */
const styleSize = (style: XmlElement | undefined) => points(at(style, 'a:lvl1pPr', 'a:defRPr')?.attrs.sz);

function readTemplate(doc: XmlElement | undefined, rootName: string, master?: Template): Template {
  const root = child(doc, rootName);
  const placeholders: TemplatePlaceholder[] = [];
  for (const sp of descendants(at(root, 'p:cSld', 'p:spTree'), 'p:sp')) {
    const ph = placeholderOf(sp);
    if (ph)
      placeholders.push({
        ...ph,
        box: boxOf(at(sp, 'p:spPr', 'a:xfrm')),
        bullets: levelBullets(at(sp, 'p:txBody', 'a:lstStyle')),
        size: styleSize(at(sp, 'p:txBody', 'a:lstStyle')),
      });
  }
  const styles = child(root, 'p:txStyles');
  const sizes = {
    title: styleSize(child(styles, 'p:titleStyle')),
    body: styleSize(child(styles, 'p:bodyStyle')),
    other: styleSize(child(styles, 'p:otherStyle')),
  };
  return { placeholders, bodyBullets: levelBullets(child(styles, 'p:bodyStyle')), sizes, master };
}

/**
 * What a slide's placeholder takes from its layout and from the master behind it,
 * nearest first. A layout is matched by index, the master by kind: the master has
 * one title and one body, and every layout placeholder descends from one of them.
 */
function inherited(ph: Placeholder, layout: Template | undefined): TemplatePlaceholder[] {
  const chain: TemplatePlaceholder[] = [];
  const own =
    layout?.placeholders.find((p) => (ph.idx !== undefined ? p.idx === ph.idx : p.type === ph.type)) ??
    layout?.placeholders.find((p) => p.type === ph.type);
  if (own) chain.push(own);
  const type = own?.type ?? ph.type;
  const family = isTitle({ type }) ? 'title' : isFurniture({ type }) ? type : 'body';
  const base = layout?.master?.placeholders.find((p) => (p.type === 'ctrTitle' ? 'title' : p.type) === family);
  if (base) chain.push(base);
  return chain;
}

// ---------------------------------------------------------------------------
// Tables, charts, diagrams
// ---------------------------------------------------------------------------

const on = (v: string | undefined) => v === '1' || v === 'true';
const span = (v: string | undefined) => Math.max(1, Math.min(500, Number(v) || 1));

/**
 * A table as one line per row. A merged cell is written once in the file, with the
 * cells it covers left in place as empty stand-ins marked hMerge or vMerge; those
 * are dropped and the span of the first cell fills their places. A table of one
 * column is a frame around text and is read as paragraphs.
 */
function tableLines(tbl: XmlElement, page: number): Line[] {
  const rows: TableCell[][] = childrenOf(tbl, 'a:tr').map((tr) =>
    childrenOf(tr, 'a:tc')
      .filter((tc) => !on(tc.attrs.hMerge) && !on(tc.attrs.vMerge))
      .map((tc) => ({
        paras: paragraphs(child(tc, 'a:txBody')).map((p) => p.text),
        rowSpan: span(tc.attrs.rowSpan),
        colSpan: span(tc.attrs.gridSpan),
      })),
  );
  const grid = expandCells(rows);
  if ((grid[0]?.length ?? 0) <= 1) return rows.flat().flatMap((cell) => cell.paras.map((text) => ({ text, page })));
  return tablesOf(rows).flatMap((table) => rowLines(table.map(rowLine), page));
}

/**
 * The text of a SmartArt diagram. Its data part lists the boxes in the order they
 * were made; the order and the nesting a reader sees are in the connections
 * ("this point is the n-th child of that one"), so the tree is rebuilt from those.
 */
export function diagramLines(doc: XmlElement | undefined, page?: number): Line[] {
  const model = child(doc, 'dgm:dataModel');
  const points = childrenOf(child(model, 'dgm:ptLst'), 'dgm:pt');
  const byId = new Map(points.map((p) => [p.attrs.modelId ?? '', p]));
  const kids = new Map<string, Array<{ order: number; id: string }>>();
  for (const c of childrenOf(child(model, 'dgm:cxnLst'), 'dgm:cxn')) {
    // Other kinds of connection tie a point to the shapes that draw it.
    if ((c.attrs.type ?? 'parOf') !== 'parOf' || !c.attrs.srcId || !c.attrs.destId) continue;
    const list = kids.get(c.attrs.srcId) ?? [];
    list.push({ order: Number(c.attrs.srcOrd) || 0, id: c.attrs.destId });
    kids.set(c.attrs.srcId, list);
  }
  const lines: Line[] = [];
  const seen = new Set<string>();
  // Only points a person typed into: the rest are the document itself, transitions and drawing shapes.
  const typed = (p: XmlElement) => p.attrs.type === undefined || p.attrs.type === 'node' || p.attrs.type === 'asst';
  const walk = (id: string, depth: number) => {
    if (seen.has(id) || depth > 32) return;
    seen.add(id);
    const p = byId.get(id);
    let next = depth;
    if (p && typed(p)) {
      for (const para of paragraphs(child(p, 'dgm:t')))
        lines.push({ text: bulletLine(para.text, depth + para.level), page });
      next = depth + 1;
    }
    for (const k of (kids.get(id) ?? []).sort((a, b) => a.order - b.order)) walk(k.id, next);
  };
  for (const p of points) if (p.attrs.type === 'doc') walk(p.attrs.modelId ?? '', 0);
  // A point no connection leads to still holds words someone typed.
  for (const p of points) if (typed(p)) walk(p.attrs.modelId ?? '', 0);
  return lines;
}

// ---------------------------------------------------------------------------
// Slides
// ---------------------------------------------------------------------------

const SHAPES = new Set(['p:sp', 'p:pic', 'p:graphicFrame', 'p:grpSp']);

/**
 * The shapes directly inside a shape tree or a group. A shape that needs a newer
 * PowerPoint is stored twice, as the real thing and as a fallback for older
 * readers; the real thing is taken when it is something this reader knows.
 */
function shapesIn(container: XmlElement | undefined): XmlElement[] {
  const out: XmlElement[] = [];
  for (const c of container?.children ?? []) {
    if (SHAPES.has(c.name)) out.push(c);
    else if (c.name === 'mc:AlternateContent') {
      const chosen = shapesIn(child(c, 'mc:Choice'));
      out.push(...(chosen.length ? chosen : shapesIn(child(c, 'mc:Fallback'))));
    }
  }
  return out;
}

/** Every shape of a tree, groups opened, in file order. */
const allShapes = (container: XmlElement | undefined): XmlElement[] =>
  shapesIn(container).flatMap((el) => (el.name === 'p:grpSp' ? allShapes(el) : [el]));

/** The group that holds a shape, as far as placing the shape goes. */
const xfrmTransform = (xfrm: XmlElement | undefined, outer: Transform): Transform =>
  groupTransform(
    boxOf(xfrm),
    boxOf(xfrm, 'a:chOff', 'a:chExt'),
    { h: on(xfrm?.attrs.flipH), v: on(xfrm?.attrs.flipV) },
    outer,
  );

interface SlideContext {
  pkg: Package;
  sink: FigureSink;
  lines: Line[];
  page: number;
  rels: Map<string, Rel>;
  layout?: Template;
  pageHeight: number;
  /** Shapes not read where they stand: the slide's title, the deck's furniture, a chart's name and the figures typed over it (deck.ts). */
  skip: Set<XmlElement>;
  /** What the slide says about each chart besides the chart. */
  around: Map<XmlElement, ChartContext>;
  /** Chart parts, read once. */
  charts: Map<string, XmlElement | undefined>;
  /** Pictures that are links to files outside the package. */
  linked: { count: number };
  /** Charts drawn of boxes and lines, by the box at their top; the other boxes are read with it. */
  trees: Map<XmlElement, Array<Branch<XmlElement>>>;
}

async function addPicture(
  blipFill: XmlElement | undefined,
  names: XmlElement | undefined,
  ctx: SlideContext,
): Promise<void> {
  const blip = child(blipFill, 'a:blip');
  const rel = ctx.rels.get(blip?.attrs['r:embed'] ?? '');
  if (!rel || rel.external) {
    if (blip?.attrs['r:link'] || rel?.external) ctx.linked.count++;
    return;
  }
  const data = ctx.pkg.bytes(rel.target);
  if (!data) return;
  const line = await ctx.sink.add(data, { page: ctx.page, caption: realDescription(names?.attrs.descr) });
  if (line) ctx.lines.push(line);
}

/** The paragraphs of a shape as lines; those that are list items get their bullet. */
function textLines(sp: XmlElement, ctx: SlideContext): Line[] {
  const body = child(sp, 'p:txBody');
  const ph = placeholderOf(sp);
  const own = levelBullets(child(body, 'a:lstStyle'));
  const chain = ph ? inherited(ph, ctx.layout) : [];
  const type = chain[0]?.type ?? ph?.type;
  return paragraphs(body).map((p) => {
    // Nearest wins: the paragraph, the shape, the layout's placeholder, the master's, the master's body style.
    const styled = p.bullet ?? own[p.level] ?? chain.map((t) => t.bullets[p.level]).find((b) => b !== undefined);
    // Left unsaid, a body placeholder is a list and anything else (a title, a drawn text box) is plain text.
    const bullet =
      styled ??
      (!!ph && !isTitle({ type: type! }) && (ctx.layout?.master?.bodyBullets[p.level] ?? type !== 'subTitle'));
    return { text: bullet ? bulletLine(p.text, p.level) : p.text, page: ctx.page };
  });
}

/**
 * The comments people left on a slide, each with the answers to it. PowerPoint has written them in two ways: a list of
 * plain texts, and since 2021 threads, whose texts have paragraphs. Who wrote one is not part of what it says.
 */
function commentsIn(doc: XmlElement | undefined): string[] {
  const local = (el: XmlElement) => el.name.slice(el.name.indexOf(':') + 1);
  const said = (el: XmlElement): string => {
    const body = el.children.find((c) => local(c) === 'txBody');
    const paras = body
      ? childrenOf(body, 'a:p').map((p) =>
          descendants(p, 'a:t')
            .map((t) => t.text)
            .join(''),
        )
      : el.children.filter((c) => local(c) === 'text').map((t) => t.text);
    return cleanText(paras.join(' '));
  };
  const list = doc?.children.find((c) => local(c) === 'cmLst');
  return (list?.children ?? [])
    .filter((c) => local(c) === 'cm')
    .map((c) => {
      const replies = c.children.filter((r) => local(r) === 'replyLst').flatMap((r) => r.children);
      return [c, ...replies].map(said).filter(Boolean).join(' / ');
    })
    .filter(Boolean)
    .map((text) => words.parse.comment(text, ''));
}

/** The chart part a frame shows, read once for the slide's layout and for its text. */
function chartOf(frame: XmlElement, ctx: Pick<SlideContext, 'pkg' | 'rels' | 'charts'>): XmlElement | undefined {
  const rel = ctx.rels.get(chartRef(at(frame, 'a:graphic', 'a:graphicData')) ?? '');
  if (!rel || rel.external) return undefined;
  if (!ctx.charts.has(rel.target)) {
    const chart = chartPart(rel.target, ctx.pkg.xml, (from, id) => ctx.pkg.rels(from).get(id)?.target);
    ctx.charts.set(rel.target, chart);
  }
  return ctx.charts.get(rel.target);
}

async function readFrame(frame: XmlElement, ctx: SlideContext): Promise<void> {
  const data = at(frame, 'a:graphic', 'a:graphicData');
  const part = (id: string | undefined) => {
    const rel = ctx.rels.get(id ?? '');
    return rel && !rel.external ? ctx.pkg.xml(rel.target) : undefined;
  };
  const tbl = child(data, 'a:tbl');
  const chart = chartRef(data);
  const diagram = child(data, 'dgm:relIds');
  if (tbl) ctx.lines.push(...tableLines(tbl, ctx.page));
  else if (chart) ctx.lines.push(...chartLines(chartOf(frame, ctx), ctx.page, ctx.around.get(frame)));
  else if (diagram) ctx.lines.push(...diagramLines(part(diagram.attrs['r:dm']), ctx.page));
  else {
    // An embedded object (a worksheet, an equation) shows a picture of itself; that picture is all there is to read.
    const pic = descendants(data, 'p:pic')[0];
    if (pic) await addPicture(child(pic, 'p:blipFill'), at(pic, 'p:nvPicPr', 'p:cNvPr'), ctx);
  }
}

/** Read the shapes of a tree or group, in reading order. A group is read as a whole, at its place among its siblings. */
async function readShapes(container: XmlElement | undefined, transform: Transform, ctx: SlideContext): Promise<void> {
  const items = shapesIn(container).map((el) => {
    const ph = placeholderOf(el);
    const xfrm =
      el.name === 'p:graphicFrame'
        ? child(el, 'p:xfrm')
        : at(el, el.name === 'p:grpSp' ? 'p:grpSpPr' : 'p:spPr', 'a:xfrm');
    const own = boxOf(xfrm);
    // A placeholder left where its layout put it has no position of its own.
    const box = own ? transform(own) : ph ? inherited(ph, ctx.layout).find((t) => t.box)?.box : undefined;
    return { el, ph, xfrm, box };
  });
  for (const { el, ph, xfrm } of inReadingOrder(items, ctx.pageHeight)) {
    if (ctx.skip.has(el) || isFurniture(ph)) continue;
    if (el.name === 'p:grpSp') await readShapes(el, xfrmTransform(xfrm, transform), ctx);
    else if (el.name === 'p:pic') await addPicture(child(el, 'p:blipFill'), at(el, 'p:nvPicPr', 'p:cNvPr'), ctx);
    else if (el.name === 'p:graphicFrame') await readFrame(el, ctx);
    else {
      // A shape filled with a stretched picture is a picture with a frame; a tiled fill is a texture.
      const fill = at(el, 'p:spPr', 'a:blipFill');
      if (fill && !child(fill, 'a:tile')) await addPicture(fill, at(el, 'p:nvSpPr', 'p:cNvPr'), ctx);
      const tree = ctx.trees.get(el);
      if (tree) ctx.lines.push(...tree.map((b) => ({ text: bulletLine(boxText(b.id), b.depth), page: ctx.page })));
      else ctx.lines.push(...textLines(el, ctx));
    }
  }
}

/** What a box of a drawn chart says, in one line: a unit, and the one who heads it. */
const boxText = (sp: XmlElement) =>
  paragraphs(child(sp, 'p:txBody'))
    .map((p) => p.text)
    .join(' · ');

const LINE_SHAPE = /^(?:line|straightConnector|bentConnector|curvedConnector)/;
/** The lines drawn between the shapes of a tree, groups opened: connectors, and plain lines used as such. */
function linksIn(
  container: XmlElement | undefined,
  transform: Transform,
): Array<{ ids: [string?, string?]; ends: [Point, Point]; straight: boolean }> {
  return (container?.children ?? []).flatMap((el) => {
    if (el.name === 'p:grpSp') return linksIn(el, xfrmTransform(at(el, 'p:grpSpPr', 'a:xfrm'), transform));
    const kind = at(el, 'p:spPr', 'a:prstGeom')?.attrs.prst ?? '';
    if (el.name !== 'p:cxnSp' && !(el.name === 'p:sp' && LINE_SHAPE.test(kind))) return [];
    const xfrm = at(el, 'p:spPr', 'a:xfrm');
    const own = boxOf(xfrm);
    if (!own) return [];
    const b = transform(own);
    const [left, right] = on(xfrm?.attrs.flipH) ? [b.x + b.w, b.x] : [b.x, b.x + b.w];
    const [top, bottom] = on(xfrm?.attrs.flipV) ? [b.y + b.h, b.y] : [b.y, b.y + b.h];
    const glue = at(el, 'p:nvCxnSpPr', 'p:cNvCxnSpPr');
    return [
      {
        ids: [child(glue, 'a:stCxn')?.attrs.id, child(glue, 'a:endCxn')?.attrs.id],
        ends: [
          [left, top],
          [right, bottom],
        ],
        straight: !/bent|curved/.test(kind),
      },
    ];
  });
}

function treesOn(
  tree: XmlElement | undefined,
  placed: Array<Placed<XmlElement>>,
  skip: Set<XmlElement>,
  height: number,
): Array<Array<Branch<XmlElement>>> {
  const drawn = linksIn(tree, (box) => box);
  if (!drawn.length) return [];
  const boxes: Array<Drawn<XmlElement>> = placed.flatMap((p) =>
    p.kind === 'text' && p.box && p.text.trim() && !skip.has(p.id) ? [{ id: p.id, box: p.box }] : [],
  );
  const byId = new Map(boxes.map((b) => [at(b.id, 'p:nvSpPr', 'p:cNvPr')?.attrs.id, b.id]));
  const links = drawn.map(({ ids, ends, straight }): Link<XmlElement> => {
    const [from, to] = ids.map((id) => (id === undefined ? undefined : byId.get(id)));
    return { ends, straight, ...(from ? { from } : {}), ...(to ? { to } : {}) };
  });
  return drawnTrees(boxes, links, height);
}

const shapeText = (sp: XmlElement) =>
  paragraphs(child(sp, 'p:txBody'))
    .map((p) => p.text)
    .join(' ');

/**
 * How large a shape's text is printed, in points: the largest size set on its runs, else what its
 * own list style, its placeholder's layout and master, or the master's style for other text give.
 * A text box that shrinks its text to fit says by how much.
 */
function textSize(sp: XmlElement, layout: Template | undefined): number | undefined {
  const body = child(sp, 'p:txBody');
  let largest = 0;
  for (const p of childrenOf(body, 'a:p'))
    for (const r of p.children) {
      if ((r.name !== 'a:r' && r.name !== 'a:fld') || !(child(r, 'a:t')?.text ?? '').trim()) continue;
      largest = Math.max(largest, points(child(r, 'a:rPr')?.attrs.sz) ?? 0);
    }
  const ph = placeholderOf(sp);
  const chain = ph ? inherited(ph, layout) : [];
  const sizes = layout?.master?.sizes;
  const titled = isTitle({ type: chain[0]?.type ?? ph?.type ?? '' });
  const base =
    largest ||
    styleSize(child(body, 'a:lstStyle')) ||
    chain.map((c) => c.size).find((s) => s) ||
    (ph ? (titled ? sizes?.title : sizes?.body) : sizes?.other);
  const scale = Number(at(body, 'a:bodyPr', 'a:normAutofit')?.attrs.fontScale) || 100_000;
  return base ? Math.round(base * (scale / 100_000) * 10) / 10 : undefined;
}

/** The figures of a table's cells and of a chart's series, as written. */
const tableFigures = (tbl: XmlElement) =>
  descendants(tbl, 'a:tc').map((tc) =>
    paragraphs(child(tc, 'a:txBody'))
      .map((p) => p.text)
      .join(' '),
  );
const chartFigures = (doc: XmlElement | undefined) => chartSeries(doc).flatMap((s) => s.values);
/** The names a chart's legend and axis carry: its series and its categories. */
const chartNames = (doc: XmlElement | undefined) => [
  ...new Set(
    chartSeries(doc)
      .flatMap((s) => [s.name, ...s.categories])
      .filter(Boolean),
  ),
];

/**
 * Every shape of a slide, groups opened, where it sits on the slide: what deck.ts reads the
 * slide's layout from. Furniture placeholders (date, footer, number) are left out.
 */
function placedShapes(
  container: XmlElement | undefined,
  transform: Transform,
  ctx: Pick<SlideContext, 'pkg' | 'rels' | 'layout' | 'charts'>,
  out: Array<Placed<XmlElement>> = [],
): Array<Placed<XmlElement>> {
  for (const el of shapesIn(container)) {
    const ph = placeholderOf(el);
    const xfrm =
      el.name === 'p:graphicFrame'
        ? child(el, 'p:xfrm')
        : at(el, el.name === 'p:grpSp' ? 'p:grpSpPr' : 'p:spPr', 'a:xfrm');
    if (el.name === 'p:grpSp') {
      placedShapes(el, xfrmTransform(xfrm, transform), ctx, out);
      continue;
    }
    if (isFurniture(ph)) continue;
    const own = boxOf(xfrm);
    const box = own ? transform(own) : ph ? inherited(ph, ctx.layout).find((t) => t.box)?.box : undefined;
    const none = { text: '', paragraphs: 0 };
    if (el.name === 'p:sp') {
      const paras = paragraphs(child(el, 'p:txBody'));
      out.push({
        id: el,
        kind: 'text',
        box,
        text: paras.map((p) => p.text).join(' '),
        paragraphs: paras.length,
        size: textSize(el, ctx.layout),
        placeholder: ph?.type,
      });
    } else if (el.name === 'p:graphicFrame') {
      const data = at(el, 'a:graphic', 'a:graphicData');
      const tbl = child(data, 'a:tbl');
      if (chartRef(data)) {
        const doc = chartOf(el, ctx);
        out.push({
          id: el,
          kind: 'chart',
          box,
          ...none,
          titled: !!chartTitle(doc),
          figures: chartFigures(doc),
          names: chartNames(doc),
        });
      } else if (tbl) out.push({ id: el, kind: 'table', box, ...none, figures: tableFigures(tbl) });
      else out.push({ id: el, kind: 'other', box, ...none });
    } else out.push({ id: el, kind: 'other', box, ...none });
  }
  return out;
}

export async function parsePptx(data: Uint8Array): Promise<ParsedFile> {
  const warnings: string[] = [];
  const pkg = openPackage(openZip(data), warnings);
  const sink = new FigureSink();
  const lines: Line[] = [];

  // The package says where its main part is; the usual name is only where it usually is.
  const main =
    [...pkg.rels('').values()].find((r) => r.kind === 'officeDocument' && !r.external)?.target ??
    'ppt/presentation.xml';
  const presentation = child(pkg.xml(main), 'p:presentation');
  if (!presentation) throw new Error(words.parse.pptNoBody);
  const mainRels = pkg.rels(main);
  // The order of the show is the order of this list. Slide file names only record the order of creation.
  const slideParts = childrenOf(child(presentation, 'p:sldIdLst'), 'p:sldId')
    .map((s) => mainRels.get(s.attrs['r:id'] ?? ''))
    .filter((r): r is Rel => !!r && !r.external)
    .map((r) => r.target);
  const pageHeight = Number(child(presentation, 'p:sldSz')?.attrs.cy) || 0;

  const templates = new Map<string, Template | undefined>();
  const template = (part: string | undefined, root: string): Template | undefined => {
    if (!part) return undefined;
    if (!templates.has(part)) {
      const masterPart =
        root === 'p:sldLayout' ? [...pkg.rels(part).values()].find((r) => r.kind === 'slideMaster')?.target : undefined;
      templates.set(part, readTemplate(pkg.xml(part), root, template(masterPart, 'p:sldMaster')));
    }
    return templates.get(part);
  };

  const linked = { count: 0 };
  const charts = new Map<string, XmlElement | undefined>();
  // Every slide laid out first: what repeats at the same place across the deck is known before any slide is read.
  const slides = slideParts.map((part) => {
    const slide = child(pkg.xml(part), 'p:sld');
    const rels = pkg.rels(part);
    const tree = at(slide, 'p:cSld', 'p:spTree');
    const layout = template(
      [...rels.values()].find((r) => r.kind === 'slideLayout' && !r.external)?.target,
      'p:sldLayout',
    );
    return { tree, rels, layout, placed: placedShapes(tree, (box) => box, { pkg, rels, layout, charts }) };
  });
  const dims = { w: Number(child(presentation, 'p:sldSz')?.attrs.cx) || 9_144_000, h: pageHeight || 6_858_000 };
  // A title placeholder names its slide whatever it says, even when every slide says the same.
  const furniture = deckFurniture(
    slides.map((s) => s.placed.filter((p) => !isTitle(p.placeholder ? { type: p.placeholder } : undefined))),
    dims,
  );
  // Where each slide's texts stand: a section's name at the same place on the next slide heads the section, not the slide.
  const spots = slides.map((s) => new Set(s.placed.map((p) => spotKey(p, dims)).filter(Boolean)));
  let titleHint: string | undefined;
  for (const [i, { tree, rels, layout, placed }] of slides.entries()) {
    const page = i + 1;
    if (!tree) warnings.push(words.parse.slideUnreadable(page));

    const skip = new Set<XmlElement>(placed.filter((p) => furniture.ids.has(p.id)).map((p) => p.id));
    const title = allShapes(tree).find((el) => el.name === 'p:sp' && isTitle(placeholderOf(el)) && shapeText(el));
    let heading = title ? shapeText(title) : undefined;
    if (title) skip.add(title);
    else {
      // Most decks type the title into a plain box: it is the slide's largest short text across the top (deck.ts).
      const beside = (p: Placed<XmlElement>) =>
        !!spots[i - 1]?.has(spotKey(p, dims)) || !!spots[i + 1]?.has(spotKey(p, dims));
      const inferred = slideTitle(placed, dims, skip, beside);
      if (inferred) {
        heading = inferred.text;
        for (const id of inferred.ids) skip.add(id);
      }
    }
    // The same words again elsewhere on the slide (a tab and a box both saying "매출액") are the title once more.
    if (heading)
      for (const p of placed)
        if (p.kind === 'text' && p.paragraphs <= 2 && !skip.has(p.id) && sameName(p.text, heading)) skip.add(p.id);
    const deck = page === 1 && !title ? deckName(placed, furniture.ids, dims) : undefined;
    if (page === 1)
      titleHint = title
        ? heading
        : (deck ?? (placed.some((p) => p.kind === 'chart' || p.kind === 'table') ? undefined : heading));
    lines.push({ text: heading ?? words.deck.slide(page), heading: 2, page });
    // The deck's name, under the first slide's title: in the text once, as its cover would have it.
    if (deck && !sameName(deck, heading ?? '')) lines.push({ text: deck, page });

    const around = new Map<XmlElement, ChartContext>();
    for (const [id, c] of chartCaptions(placed, skip)) {
      around.set(id, { caption: c.text });
      skip.add(c.id);
    }
    for (const id of chartLegends(placed, skip)) skip.add(id);
    for (const [id, l] of chartLabels(placed, skip)) {
      around.set(id, { ...around.get(id), labels: l });
      for (const x of l.ids) skip.add(x);
    }
    const trees = new Map<XmlElement, Array<Branch<XmlElement>>>();
    for (const t of treesOn(tree, placed, skip, dims.h)) {
      trees.set(t[0]!.id, t);
      for (const b of t.slice(1)) skip.add(b.id);
    }
    for (const id of chartsOfTables(placed)) around.set(id, { ...around.get(id), drawsTable: true });
    await readShapes(tree, (box) => box, {
      pkg,
      sink,
      lines,
      page,
      rels,
      layout,
      pageHeight,
      skip,
      around,
      charts,
      linked,
      trees,
    });

    const notesPart = [...rels.values()].find((r) => r.kind === 'notesSlide' && !r.external)?.target;
    const notes = notesPart ? at(pkg.xml(notesPart), 'p:notes', 'p:cSld', 'p:spTree') : undefined;
    // The notes page also holds a miniature of the slide and its number; only what the speaker wrote is kept.
    for (const sp of allShapes(notes)) {
      if (sp.name !== 'p:sp' || isFurniture(placeholderOf(sp))) continue;
      for (const p of paragraphs(child(sp, 'p:txBody'))) lines.push({ text: `${words.deck.notes} ${p.text}`, page });
    }
    for (const rel of rels.values())
      if (rel.kind === 'comments' && !rel.external)
        for (const text of commentsIn(pkg.xml(rel.target))) lines.push({ text, page, apart: true });
  }

  if (linked.count) warnings.push(words.parse.picturesLinked(linked.count));
  warnings.push(...sink.warnings());
  if (!slideParts.length) warnings.push(words.parse.pptNoSlides);
  // What repeats on every slide leaves the text but not the record, as a printed page's running header does.
  const stats: ParseStats = furniture.ids.size
    ? { furnitureRemoved: furniture.ids.size, furniture: furniture.texts }
    : {};
  return {
    format: 'pptx',
    pageCount: slideParts.length,
    lines,
    titleHint,
    warnings,
    media: sink.media,
    ...(furniture.ids.size ? { stats } : {}),
  };
}

/**
 * The deck's own name, where it is set at the top of every slide instead of on a cover: of what
 * every slide repeats, the words printed largest in the first slide's upper quarter (the topmost of
 * equals). Taken out of the other slides as their running header, it stays once on the first, so that
 * the deck's name is in its text, and is handed on as a guess at the title.
 */
function deckName(placed: Array<Placed<XmlElement>>, furniture: Set<XmlElement>, d: { h: number }): string | undefined {
  const size = (p: Placed<XmlElement>) => p.size ?? 0;
  const named = placed.filter(
    (p) =>
      p.kind === 'text' &&
      furniture.has(p.id) &&
      p.box &&
      p.box.y + p.box.h / 2 <= d.h * 0.25 &&
      (asName(p.text).match(/\p{L}/gu) ?? []).length >= 2,
  );
  const best = named.sort((a, b) => size(b) - size(a) || a.box!.y - b.box!.y)[0];
  return best ? asName(best.text) : undefined;
}
