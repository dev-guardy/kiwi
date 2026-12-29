/**
 * What a worksheet holds besides its cells: what is drawn over it, and the notes on its cells.
 *
 * - **Charts** are tables of the numbers they draw, read from the values the chart keeps (parse/chart.ts).
 * - **Text boxes and shapes with text** say what the sheet is about, its units, where its figures come from.
 * - **Pictures** (a scanned form, a stamp, a diagram pasted in) are read as a document's pictures are.
 * - **Notes on cells** explain a figure where it stands. A note Excel writes for a threaded comment says only that an
 *   older Excel cannot show it; the thread itself is read in its place. The name of the note's author that Excel puts
 *   ahead of its text is taken off: it is who wrote the note, not what it says.
 *
 * All of it follows the sheet's rows, in the order it stands on the sheet: from the top, then from the left.
 */
import { chartLines, chartPart, chartRef, cleanText } from './chart.ts';
import { relationships } from './package.ts';
import type { Line } from './types.ts';
import { decodeEntities, descendants, parseXml, type XmlElement } from './xml.ts';
import type { Zip } from './zip.ts';

export interface SheetExtras {
  /** Lines to follow the sheet's rows: charts, text boxes and notes, in their order on the sheet. */
  lines: Line[];
  /** Pictures drawn over the sheet, in the same order, to be read as pictures. */
  pictures: Uint8Array[];
}

const local = (el: XmlElement) => el.name.slice(el.name.indexOf(':') + 1);
const kids = (el: XmlElement | undefined, name: string) => el?.children.filter((c) => local(c) === name) ?? [];
const textOf = (el: XmlElement | undefined) =>
  cleanText(
    descendants(el, 'a:p')
      .map((p) =>
        descendants(p, 'a:t')
          .map((t) => t.text)
          .join(''),
      )
      .join(' '),
  );

/**
 * The shapes, pictures and charts of an anchor, groups opened. What an older Excel cannot draw is kept in two versions,
 * the thing itself and what stands in for it ("this chart isn't available"): the first that can be read is taken.
 */
function drawnIn(el: XmlElement): XmlElement[] {
  return el.children.flatMap((c) => {
    const name = local(c);
    if (name === 'grpSp') return drawnIn(c);
    if (name !== 'AlternateContent') return ['sp', 'pic', 'graphicFrame'].includes(name) ? [c] : [];
    const versions = [...kids(c, 'Choice'), ...kids(c, 'Fallback')].map(drawnIn);
    return versions.find((v) => v.length) ?? [];
  });
}

/** A cell reference's place, for ordering: its row, then its column. */
function placeOf(ref: string): [number, number] {
  const m = /^([A-Z]+)(\d+)$/i.exec(ref);
  if (!m) return [0, 0];
  let col = 0;
  for (const ch of m[1]!.toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return [Number(m[2]), col];
}

export function sheetExtras(zip: Zip, sheetPath: string, limit = 200): SheetExtras {
  const rels = relationships(zip, sheetPath);
  const placed: Array<{ at: [number, number]; lines: Line[]; picture?: Uint8Array }> = [];

  for (const rel of rels.values()) {
    if (!rel.type.endsWith('/drawing')) continue;
    const bytes = zip.read(rel.target);
    if (!bytes) continue;
    const drawingRels = relationships(zip, rel.target);
    const root = parseXml(bytes).children.find((c) => local(c) === 'wsDr');
    for (const anchor of root?.children ?? []) {
      if (!/Anchor$/.test(local(anchor))) continue;
      const from = kids(anchor, 'from')[0];
      const at: [number, number] = [
        Number(kids(from, 'row')[0]?.text ?? 0) + 1,
        Number(kids(from, 'col')[0]?.text ?? 0) + 1,
      ];
      const items = drawnIn(anchor);
      for (const item of items) {
        if (placed.length >= limit) break;
        if (local(item) === 'sp') {
          const text = textOf(kids(item, 'txBody')[0]);
          if (text) placed.push({ at, lines: [{ text, apart: true }] });
        } else if (local(item) === 'pic') {
          const embed = descendants(item, 'a:blip')[0]?.attrs['r:embed'];
          const target = embed ? drawingRels.get(embed)?.target : undefined;
          const data = target ? zip.read(target) : undefined;
          if (data) placed.push({ at, lines: [], picture: data });
        } else {
          const target = drawingRels.get(chartRef(descendants(item, 'a:graphicData')[0]) ?? '')?.target;
          if (!target) continue;
          try {
            const read = (part: string) => {
              const data = zip.read(part);
              return data && parseXml(data);
            };
            const over = (from: string, id: string) => relationships(zip, from).get(id)?.target;
            const lines = chartLines(chartPart(target, read, over));
            if (lines.length) placed.push({ at, lines });
          } catch {
            // A chart part that does not parse is left out; the cells it was drawn from are read.
          }
        }
      }
    }
  }

  // Notes on cells: threaded comments where there are, else the notes themselves.
  const threaded = new Map<string, string[]>();
  for (const rel of rels.values()) {
    if (!rel.type.endsWith('/threadedComment')) continue;
    const bytes = zip.read(rel.target);
    if (!bytes) continue;
    for (const c of descendants(parseXml(bytes), 'threadedComment')) {
      const ref = c.attrs.ref ?? '';
      const text = cleanText(decodeEntities(kids(c, 'text')[0]?.text ?? ''));
      if (ref && text) threaded.set(ref, [...(threaded.get(ref) ?? []), text]);
    }
  }
  for (const [ref, texts] of threaded)
    placed.push({ at: placeOf(ref), lines: [{ text: `${ref}: ${texts.join(' / ')}`, apart: true }] });
  for (const rel of rels.values()) {
    if (!rel.type.endsWith('/comments')) continue;
    const bytes = zip.read(rel.target);
    if (!bytes) continue;
    const doc = parseXml(bytes);
    const authors = descendants(doc, 'author').map((a) => cleanText(a.text));
    for (const c of descendants(doc, 'comment')) {
      const ref = c.attrs.ref ?? '';
      if (!ref || threaded.has(ref) || placed.length >= limit) continue;
      let text = cleanText(
        descendants(c, 't')
          .map((t) => t.text)
          .join(''),
      );
      const author = authors[Number(c.attrs.authorId)] ?? '';
      if (author && text.startsWith(`${author}:`)) text = text.slice(author.length + 1).trim();
      if (text) placed.push({ at: placeOf(ref), lines: [{ text: `${ref}: ${text}`, apart: true }] });
    }
  }

  placed.sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1]);
  return {
    lines: placed.flatMap((p) => p.lines),
    pictures: placed.flatMap((p) => (p.picture ? [p.picture] : [])),
  };
}
