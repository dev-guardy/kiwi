/**
 * What a Word document holds that mammoth, which reads its text (parse/text.ts), passes over.
 *
 * - **Charts.** A chart is drawn from the numbers the file keeps with it (parse/chart.ts); mammoth reads pictures and
 *   leaves charts out, with every figure on them. Each chart is marked where it stands, by a run of letters no
 *   document writes, in a copy of the document mammoth is given instead; the reading puts the chart's table there.
 * - **Headers and footers.** A Word file says which of its text is a header or a footer, so it is not guessed, as a
 *   PDF's running lines are. What they say (the body that issued the document, its number, its classification, its
 *   title) is often said nowhere else: each distinct paragraph of them is kept once, ahead of the text. A page number
 *   is a field and has no text of its own to keep.
 * - **A document too deep for mammoth.** A table nested inside table cells hundreds of times over overflows mammoth's
 *   recursion. Its paragraphs are then read one after another, without their structure.
 */
import { chartLines, cleanText } from './chart.ts';
import { relationships } from './package.ts';
import type { Line } from './types.ts';
import { decodeEntities, parseXml } from './xml.ts';
import { openZip, storedZip, type Zip } from './zip.ts';

const DOCUMENT = 'word/document.xml';
/** A chart's place in the text mammoth is given: private-use letters around its number. */
export const CHART_MARK = /chart(\d+)/g;
const mark = (n: number) => `chart${n}`;

export interface DocxParts {
  /** The document mammoth reads: with each chart in it marked where it stands, or the file itself. */
  input: Uint8Array;
  /** The lines of each marked chart, by its number. */
  charts: Line[][];
  /** The distinct paragraphs of the headers and footers, in the order of the sections that use them. */
  furniture: string[];
}

const utf8 = (b: Uint8Array | undefined) => (b ? Buffer.from(b).toString('utf8') : '');

/** The text of each paragraph of a part of a Word document, by its runs; read without building the tree. */
export function paragraphsOf(xml: string): string[] {
  const out: string[] = [];
  for (const p of xml.split(/<\/w:p>/)) {
    const text = [...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]!).join('');
    const clean = cleanText(decodeEntities(text));
    if (clean) out.push(clean);
  }
  return out;
}

export function docxParts(data: Uint8Array): DocxParts {
  let zip: Zip;
  try {
    zip = openZip(data);
  } catch {
    // Not a package this reader opens: mammoth says what is wrong with it.
    return { input: data, charts: [], furniture: [] };
  }
  const document = utf8(zip.read(DOCUMENT));
  const rels = relationships(zip, DOCUMENT);
  const charts: Line[][] = [];

  // Every chart drawn in the text, in the order it is met: a drawing whose graphic is a chart.
  const marked = document.replace(/<w:drawing>[\s\S]*?<\/w:drawing>/g, (drawing) => {
    const id = /<c:chart\b[^>]*\br:id="([^"]+)"/.exec(drawing)?.[1];
    const part = id ? rels.get(id) : undefined;
    if (!part?.type.endsWith('/chart')) return drawing;
    const bytes = zip.read(part.target);
    if (!bytes) return drawing;
    let lines: Line[];
    try {
      lines = chartLines(parseXml(bytes));
    } catch {
      return drawing;
    }
    if (!lines.length) return drawing;
    charts.push(lines);
    return `<w:t xml:space="preserve">${mark(charts.length - 1)}</w:t>`;
  });

  // Headers and footers, as the sections name them: their own paragraphs, each once.
  const furniture: string[] = [];
  const seen = new Set<string>();
  for (const ref of document.matchAll(/<w:(?:headerReference|footerReference)\b[^>]*\br:id="([^"]+)"/g)) {
    const part = rels.get(ref[1]!);
    if (!part) continue;
    for (const raw of utf8(zip.read(part.target)).split(/<\/w:p>/)) {
      // A field shows what it last computed (a page number, a page count): that is not text the header holds, and
      // what is typed around it ("Page … of …") says nothing without it.
      const field = /<w:fldSimple\b|<w:fldChar\b/.test(raw);
      const [p] = paragraphsOf(
        raw
          .replace(/<w:fldSimple\b[^>]*\/>|<w:fldSimple\b[\s\S]*?<\/w:fldSimple>/g, '')
          .replace(
            /<w:fldChar\b[^>]*w:fldCharType="separate"[\s\S]*?<w:fldChar\b[^>]*w:fldCharType="end"[^>]*\/>/g,
            '',
          ),
      );
      if (!p) continue;
      const key = p.replace(/\d+/g, '#');
      if (seen.has(key) || !/\p{L}.*\p{L}/u.test(p) || (field && p.split(/\s+/).length <= 2)) continue;
      seen.add(key);
      furniture.push(p);
    }
  }

  if (!charts.length) return { input: data, charts, furniture };
  const entries = zip.names().flatMap((name): Array<readonly [string, Uint8Array]> => {
    if (name === DOCUMENT) return [[name, new Uint8Array(Buffer.from(marked, 'utf8'))] as const];
    const bytes = zip.read(name);
    return bytes ? [[name, bytes] as const] : [];
  });
  return { input: storedZip(entries), charts, furniture };
}

/**
 * The document's paragraphs in order, each text box's paragraphs after the paragraph it is anchored in: what mammoth's
 * reading is checked against for the boxes it passes over (a shape in a group, an ellipse with text), so that those
 * are put back where they stand (put-back.ts). Empty for a document without text boxes.
 */
export function boxesInOrder(data: Uint8Array): string[] {
  let xml: string;
  try {
    xml = utf8(openZip(data).read(DOCUMENT));
  } catch {
    return [];
  }
  if (!xml.includes('<w:txbxContent')) return [];
  const boxes: string[] = [];
  // A box drawn for older readers too says it twice: once in the choice, again in the fallback.
  const marked = xml
    .replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, '')
    .replace(/<w:txbxContent>([\s\S]*?)<\/w:txbxContent>/g, (_m, inner: string) => {
      boxes.push(inner);
      return `<w:t>\uE002${boxes.length - 1}\uE003</w:t>`;
    });
  const out: string[] = [];
  for (const p of marked.split(/<\/w:p>/)) {
    const [own = ''] = paragraphsOf(`${p}</w:p>`);
    const inside = [...own.matchAll(/\uE002(\d+)\uE003/g)].map((m) => Number(m[1]));
    const text = own.replace(/\uE002\d+\uE003/g, ' ').trim();
    if (text) out.push(text);
    for (const n of inside) out.push(...paragraphsOf(boxes[n] ?? ''));
  }
  return out;
}

/** The paragraphs of the document's text, in order, as lines: what is read when mammoth cannot read it. */
export function plainDocx(data: Uint8Array): Line[] {
  const zip = openZip(data);
  return paragraphsOf(utf8(zip.read(DOCUMENT))).map((text) => ({ text }));
}
