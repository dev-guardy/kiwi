/**
 * Drawings: a flow chart, a floor plan, an organisation chart, drawn in a program of its own.
 *
 * A flow chart is read by its arrows, and its text alone does not hold them: the boxes come out as a list, in the order
 * they were drawn. The file says which shapes a connector is glued to, so the steps are given as they are joined
 * ("Take the order → Check the kiln: [in stock]"), after the words of the shapes in the order they stand on the page.
 * Where there is a converter the page is drawn too, for the vision model to look at (parse/office.ts, withSlideLooks):
 * what lies in what, and arrows drawn by hand that touch nothing, only the picture tells.
 *
 * This file holds what any drawing comes to, and reads OpenDocument drawings (.odg), which LibreOffice also makes of
 * the old Visio files (.vsd). visio.ts reads the present ones.
 */
import { FigureSink } from './figures.ts';
import { withSlideLooks } from './office.ts';
import { type Box, inReadingOrder } from './pptx.ts';
import { rowLine, rowLines } from './table.ts';
import type { Line, ParsedFile } from './types.ts';
import { at, childrenOf, decodeBytes, descendants, parseXml, type XmlElement } from './xml.ts';
import { openZip } from './zip.ts';

/** Groups nest at most this deep in a drawing a person made. */
export const MAX_GROUPS = 24;
/** A page's name nobody gave. */
const UNNAMED =
  /^(?:page|페이지|슬라이드|slide|ページ|页|zeichenblatt|seite|página|pagina|strona|страница)\s*-?\s*\d+$/iu;

export interface Shape {
  id: string;
  /** What it says, a line for each paragraph. */
  text: string;
  /** From the page's top left, in any unit, one for the page. */
  box?: Box;
  /** The groups it lies in, the innermost first. */
  within: string[];
  picture?: { data: Uint8Array; caption?: string };
  /** The rows of a table that stands on the page as a shape. */
  rows?: string[][];
}

export interface Join {
  /** The shapes its two ends are glued to. */
  from: string;
  to: string;
  label?: string;
  /** Whether each end has an arrowhead; undefined when the file leaves it to a style. */
  heads?: { from?: boolean; to?: boolean };
}

export interface DrawnPage {
  name?: string;
  height: number;
  shapes: Shape[];
  joins: Join[];
}

const flat = (text: string) => text.replace(/\s+/g, ' ').trim();

/** The words a connector's end is at: the shape's own, those of what lies in it, or of the group it lies in. */
function nameOf(shapes: Map<string, Shape>, id: string): string | undefined {
  const one = shapes.get(id);
  if (!one) return undefined;
  if (one.text) return flat(one.text);
  const inside = [...shapes.values()].filter((s) => s.within.includes(id) && s.text);
  if (inside.length) return flat(inside.map((s) => s.text).join(' '));
  for (const g of one.within) {
    const around = shapes.get(g);
    if (around?.text) return flat(around.text);
  }
  return undefined;
}

/** What is joined to what, a line for each connector, in the order the shapes they lead from stand on the page. */
function joinLines(page: DrawnPage, ordered: Shape[]): string[] {
  const byId = new Map(page.shapes.map((s) => [s.id, s]));
  const place = new Map(ordered.map((s, i) => [s.id, i]));
  const lines = page.joins
    .map((j) => ({ ...j, at: place.get(j.from) ?? 0 }))
    .sort((a, b) => a.at - b.at)
    .flatMap(({ from, to, label, heads = {} }) => {
      const [a, b] = [nameOf(byId, from), nameOf(byId, to)];
      // An end at a shape that says nothing leaves the connector's own words, if it has any.
      if (!a || !b) return label ? [flat(label)] : [];
      const tail = label ? `: ${flat(label)}` : '';
      // An arrowhead at the beginning alone points back. One the file does not speak of is taken for the usual one, at the end.
      if (heads.from && heads.to !== false) return [`${a} ↔ ${b}${tail}`];
      if (heads.from) return [`${b} → ${a}${tail}`];
      if (heads.to === false) return [`${a} — ${b}${tail}`];
      return [`${a} → ${b}${tail}`];
    });
  return [...new Set(lines)];
}

/** What the pages of a drawing come to. `data` is the file as `ext`, for the converter to draw. */
export async function drawnFile(
  format: string,
  pages: DrawnPage[],
  data: Uint8Array,
  ext: string,
): Promise<ParsedFile> {
  const sink = new FigureSink();
  const lines: Line[] = [];
  const joined = new Map<number, Line[]>();
  for (const [i, drawn] of pages.entries()) {
    const page = i + 1;
    const name = flat(drawn.name ?? '');
    if (name && !UNNAMED.test(name)) lines.push({ text: name, page, heading: 1 });
    const ordered = inReadingOrder(drawn.shapes, drawn.height);
    for (const s of ordered) {
      for (const text of s.text.split('\n')) if (text) lines.push({ text, page, apart: true });
      if (s.rows) lines.push(...rowLines(s.rows.map(rowLine), page));
      const figure = s.picture && (await sink.add(s.picture.data, { page, caption: s.picture.caption }));
      if (figure) lines.push(figure);
    }
    joined.set(
      page,
      joinLines(drawn, ordered).map((text) => ({ text, page, apart: true })),
    );
  }
  const seen = await withSlideLooks(
    { format, pageCount: pages.length, lines, warnings: sink.warnings(), media: sink.media },
    data,
    ext,
  );
  // What is joined to what is the file's own word, and stays beside whatever a model makes of the picture.
  const out: Line[] = [];
  for (let page = 1; page <= pages.length; page++)
    out.push(...seen.lines.filter((l) => l.page === page), ...(joined.get(page) ?? []));
  return { ...seen, lines: out };
}

/** The words of a paragraph stand in spans, links and signs of their own among it: they are unwrapped, so that they keep their order. */
const unwrapped = (xml: string): string =>
  xml
    .replace(/<text:s\b[^>]*\/>|<text:tab\b[^>]*\/>/g, ' ')
    .replace(/<text:line-break\s*\/>/g, '\n')
    .replace(/<\/?text:(?:span|a)\b[^>]*>/g, '');

/** A length as OpenDocument writes it ("2.858cm", "1.1in"), in centimetres. */
const CM: Record<string, number> = { cm: 1, mm: 0.1, in: 2.54, pt: 2.54 / 72, pc: 2.54 / 6, px: 2.54 / 96 };
const cm = (v: string | undefined): number | undefined => {
  const m = /^(-?[\d.]+)(cm|mm|in|pt|pc|px)$/.exec(v ?? '');
  return m ? Number(m[1]) * CM[m[2]!]! : undefined;
};

const paragraphs = (el: XmlElement): string =>
  [...childrenOf(el, 'text:p'), ...childrenOf(el, 'text:h'), ...descendants(at(el, 'text:list'), 'text:p')]
    .flatMap((p) => p.text.split('\n'))
    .map(flat)
    .filter(Boolean)
    .join('\n');

function odgBox(el: XmlElement): Box | undefined {
  const a = el.attrs;
  const [x1, y1, x2, y2] = [a['svg:x1'], a['svg:y1'], a['svg:x2'], a['svg:y2']].map(cm);
  if (x1 !== undefined && y1 !== undefined && x2 !== undefined && y2 !== undefined)
    return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
  // A shape that is turned has its place in what turns it: "rotate (0.32) translate (2.82cm 4.41cm)".
  const moved = /translate\s*\(\s*(\S+?)[\s,]+(\S+?)\s*\)/.exec(a['draw:transform'] ?? '');
  const [x, y] = moved ? [cm(moved[1]), cm(moved[2])] : [cm(a['svg:x']), cm(a['svg:y'])];
  if (x === undefined || y === undefined) return undefined;
  return { x, y, w: cm(a['svg:width']) ?? 0, h: cm(a['svg:height']) ?? 0 };
}

/** An OpenDocument drawing. `as` is the format it was before LibreOffice made one of it. */
export async function parseOdg(data: Uint8Array, as = 'odg'): Promise<ParsedFile> {
  const zip = openZip(data);
  const read = (name: string) => {
    const part = zip.read(name);
    return part ? parseXml(unwrapped(decodeBytes(part))) : undefined;
  };
  const content = at(read('content.xml'), 'office:document-content');
  const styles = at(read('styles.xml'), 'office:document-styles');
  /** Whether a style, or the one it comes from, puts a mark at an end of a line. */
  const byName = new Map(
    [content, styles].flatMap((doc) => descendants(doc, 'style:style')).map((s) => [s.attrs['style:name'] ?? '', s]),
  );
  const head = (name: string | undefined, end: 'start' | 'end'): boolean => {
    for (
      let s = byName.get(name ?? ''), i = 0;
      s && i < MAX_GROUPS;
      s = byName.get(s.attrs['style:parent-style-name'] ?? ''), i++
    ) {
      const mark = at(s, 'style:graphic-properties')?.attrs[`draw:marker-${end}`];
      if (mark !== undefined) return mark !== '';
    }
    return false;
  };
  const pages = descendants(at(content, 'office:body', 'office:drawing'), 'draw:page').map((p): DrawnPage => {
    const shapes: Shape[] = [];
    const joins: Join[] = [];
    const walk = (el: XmlElement, within: string[]) => {
      if (within.length > MAX_GROUPS) return;
      for (const s of el.children) {
        if (!s.name.startsWith('draw:')) continue;
        const id = s.attrs['draw:id'] ?? s.attrs['xml:id'] ?? `at${shapes.length}`;
        const box = odgBox(s);
        if (s.name === 'draw:connector' && s.attrs['draw:start-shape'] && s.attrs['draw:end-shape']) {
          const style = s.attrs['draw:style-name'];
          joins.push({
            from: s.attrs['draw:start-shape'],
            to: s.attrs['draw:end-shape'],
            label: paragraphs(s),
            heads: { from: head(style, 'start'), to: head(style, 'end') },
          });
          continue;
        }
        const image = at(s, 'draw:image')?.attrs['xlink:href'];
        const picture = image && !/^[a-z]+:/i.test(image) ? zip.read(image.replace(/^\.\//, '')) : undefined;
        const caption = at(s, 'svg:title')?.text || at(s, 'svg:desc')?.text;
        const table = at(s, 'table:table');
        shapes.push({
          id,
          text: [paragraphs(s), ...childrenOf(s, 'draw:text-box').map(paragraphs)].filter(Boolean).join('\n'),
          within,
          ...(box ? { box } : {}),
          ...(picture ? { picture: { data: picture, ...(caption ? { caption } : {}) } } : {}),
          ...(table
            ? {
                rows: descendants(table, 'table:table-row').map((r) =>
                  childrenOf(r, 'table:table-cell').map((c) => paragraphs(c).replace(/\n/g, ' ')),
                ),
              }
            : {}),
        });
        if (s.name === 'draw:g') walk(s, [id, ...within]);
      }
    };
    walk(p, []);
    return { name: p.attrs['draw:name'], height: 0, shapes, joins };
  });
  return drawnFile(as, pages, data, 'odg');
}
