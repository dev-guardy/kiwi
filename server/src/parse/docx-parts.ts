/**
 * Parts of a Word document read without building their trees: its headers and footers, and the plain paragraphs of a
 * document nested too deep for one (parse/docx.ts reads all the rest).
 *
 * A Word file says which of its text is a header or a footer, so it is not guessed, as a PDF's running lines are. What
 * they say (the body that issued the document, its number, its classification, its title) is often said nowhere else:
 * each distinct paragraph of them is kept once, ahead of the text. A page number is a field and has no text of its own
 * to keep.
 */
import { cleanText } from './chart.ts';
import { relationships } from './package.ts';
import type { Line } from './types.ts';
import { decodeBytes, decodeEntities } from './xml.ts';
import type { Zip } from './zip.ts';

/** The names Office writes its elements under. A file made by another program may bind them to names of its own. */
const NAMESPACES: Record<string, string> = {
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main': 'w',
  'http://purl.oclc.org/ooxml/wordprocessingml/main': 'w',
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships': 'r',
  'http://purl.oclc.org/ooxml/officeDocument/relationships': 'r',
  'http://schemas.openxmlformats.org/officeDocument/2006/math': 'm',
  'http://purl.oclc.org/ooxml/officeDocument/math': 'm',
  'http://schemas.openxmlformats.org/drawingml/2006/main': 'a',
  'http://purl.oclc.org/ooxml/drawingml/main': 'a',
  'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing': 'wp',
  'http://schemas.openxmlformats.org/markup-compatibility/2006': 'mc',
  'urn:schemas-microsoft-com:vml': 'v',
};

/** A part's XML with its elements under the names Office gives them ("ns0:p" is "w:p"). */
export function wordNames(bytes: Uint8Array): string {
  let xml = decodeBytes(bytes);
  let root = '';
  for (const [tag] of xml.matchAll(/<\w[^<>]*>/g))
    if (tag.includes('xmlns')) {
      root = tag;
      break;
    }
  for (const [, prefix, uri] of root.matchAll(/\bxmlns:([\w.-]+)\s*=\s*["']([^"']+)["']/g)) {
    const name = NAMESPACES[uri!];
    if (name && name !== prefix) xml = xml.replace(new RegExp(`(<\\/?|\\s)${prefix}:(?=[\\w.-]+)`, 'g'), `$1${name}:`);
  }
  return xml;
}

/** The text of each paragraph of a part of a Word document, by its runs. */
function paragraphsOf(xml: string): string[] {
  const out: string[] = [];
  for (const p of xml.split(/<\/w:p>/)) {
    const text = [...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:(?:tab|br|cr)\b[^>]*\/>/g)]
      .map((m) => m[1] ?? ' ')
      .join('');
    const clean = cleanText(decodeEntities(text));
    if (clean) out.push(clean);
  }
  return out;
}

/**
 * What a piece of a header says. A field shows what it last computed (a page number, a page count): that is not text the
 * header holds, and what is typed around it ("Page … of …") says nothing without it.
 */
function pieceOf(raw: string): string {
  const [said = ''] = paragraphsOf(
    raw
      .replace(/<w:fldSimple\b[^>]*\/>|<w:fldSimple\b[\s\S]*?<\/w:fldSimple>/g, '')
      .replace(/<w:fldChar\b[^>]*w:fldCharType="separate"[\s\S]*?<w:fldChar\b[^>]*w:fldCharType="end"[^>]*\/>/g, ''),
  );
  return /<w:fldSimple\b|<w:fldChar\b/.test(raw) && said.split(/\s+/).length <= 2 ? '' : said;
}

/** The distinct paragraphs of the headers and footers, in the order of the sections that use them. */
export function furnitureOf(zip: Zip, main: string, document: string): string[] {
  const rels = relationships(zip, main);
  const furniture: string[] = [];
  const seen = new Set<string>();
  for (const ref of document.matchAll(/<w:(?:headerReference|footerReference)\b[^>]*\br:id="([^"]+)"/g)) {
    const part = rels.get(ref[1]!);
    if (!part) continue;
    const bytes = zip.read(part.target);
    for (const paragraph of (bytes ? wordNames(bytes) : '').split(/<\/w:p>/)) {
      // What stands left, in the middle and right of one line, with tabs between them.
      const pieces = paragraph.replace(/<w:tabs>[\s\S]*?<\/w:tabs>/g, '').split(/<w:p?tab\b[^>]*\/>/);
      const said = pieces.map(pieceOf).filter(Boolean).join(' ');
      const key = said.replace(/\d+/g, '#');
      if (seen.has(key) || !/\p{L}.*\p{L}/u.test(said)) continue;
      seen.add(key);
      furniture.push(said);
    }
  }
  return furniture;
}

/** The paragraphs of the document's text, in order, as lines: what is read when no tree of it can be built. */
export const plainDocx = (document: string): Line[] => paragraphsOf(document).map((text) => ({ text }));
