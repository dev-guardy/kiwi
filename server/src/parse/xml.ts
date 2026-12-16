/**
 * A small XML reader for the parts of office packages.
 *
 * It reads what office writers produce, not everything XML allows: elements,
 * attributes and text, with names kept as written ("a:t", "p:sp"), because every
 * writer of these formats uses the same prefixes and the prefix is what tells
 * a table cell's text body from a shape's. It is tolerant on purpose: a part
 * that is cut short or closes the wrong tag still gives up the text it has.
 *
 * Document type declarations are skipped and no entity is ever defined from the
 * file, so the expansion attacks that XML is known for have nothing to work with.
 */
import { words } from '../content/index.ts';

export interface XmlElement {
  /** Name as written, with its prefix. */
  name: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  /** Character data directly inside this element, in order, without that of its children. */
  text: string;
}

/** Deeper than any office part goes; a file nested beyond this is built to exhaust the stack of whoever walks it. */
const MAX_DEPTH = 512;

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e: string) => {
    if (e[0] !== '#') return NAMED[e] ?? m;
    const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });
}

/** Bytes to text: a byte order mark wins, then the encoding the declaration names, then UTF-8. */
export function decodeBytes(data: Uint8Array): string {
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le').decode(data);
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder('utf-16be').decode(data);
  const declared = /^<\?xml[^>]*encoding\s*=\s*["']([\w.-]+)["']/.exec(
    Buffer.from(data.subarray(0, 200)).toString('latin1'),
  )?.[1];
  if (declared && !/^utf-?8$/i.test(declared)) {
    try {
      return new TextDecoder(declared).decode(data);
    } catch {
      /* an encoding this runtime does not know: UTF-8 is the best guess left */
    }
  }
  return new TextDecoder('utf-8').decode(data);
}

const ATTRIBUTE = /([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/**
 * Read a document into a tree. The result is a nameless root whose children are
 * the top-level elements: usually one, but a broken file may have none or several.
 */
export function parseXml(input: Uint8Array | string): XmlElement {
  const s = typeof input === 'string' ? input : decodeBytes(input);
  const root: XmlElement = { name: '', attrs: {}, children: [], text: '' };
  const stack: XmlElement[] = [root];
  let i = 0;
  while (i < s.length) {
    const top = stack[stack.length - 1]!;
    const lt = s.indexOf('<', i);
    if (lt < 0) {
      top.text += decodeEntities(s.slice(i));
      break;
    }
    if (lt > i) top.text += decodeEntities(s.slice(i, lt));
    if (s.startsWith('<!--', lt)) {
      const end = s.indexOf('-->', lt + 4);
      i = end < 0 ? s.length : end + 3;
    } else if (s.startsWith('<![CDATA[', lt)) {
      const end = s.indexOf(']]>', lt + 9);
      top.text += s.slice(lt + 9, end < 0 ? s.length : end);
      i = end < 0 ? s.length : end + 3;
    } else if (s.startsWith('<?', lt)) {
      const end = s.indexOf('?>', lt + 2);
      i = end < 0 ? s.length : end + 2;
    } else if (s.startsWith('<!', lt)) {
      // A document type declaration, possibly with an internal subset in brackets. Nothing in it is used.
      const bracket = s.indexOf('[', lt);
      const gt = s.indexOf('>', lt);
      const close = bracket >= 0 && bracket < gt ? s.indexOf(']', bracket) : -1;
      const end = bracket >= 0 && bracket < gt ? (close < 0 ? -1 : s.indexOf('>', close)) : gt;
      i = end < 0 ? s.length : end + 1;
    } else {
      // A quoted attribute value may hold '>', so the end of the tag is the first '>' outside quotes.
      let gt = lt + 1;
      for (let quote = ''; gt < s.length; gt++) {
        const ch = s[gt]!;
        if (quote) {
          if (ch === quote) quote = '';
        } else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '>') break;
      }
      const body = s.slice(lt + 1, Math.min(gt, s.length));
      i = gt + 1;
      if (body[0] === '/') {
        // Close the nearest open element of that name; a closing tag that matches nothing is ignored.
        const name = body.slice(1).trim();
        for (let d = stack.length - 1; d > 0; d--) {
          if (stack[d]!.name === name) {
            stack.length = d;
            break;
          }
        }
        continue;
      }
      const selfClosing = body.endsWith('/');
      const inner = selfClosing ? body.slice(0, -1) : body;
      const nameEnd = inner.search(/\s/);
      const name = nameEnd < 0 ? inner : inner.slice(0, nameEnd);
      if (!name) continue;
      const el: XmlElement = { name, attrs: {}, children: [], text: '' };
      if (nameEnd >= 0)
        for (const m of inner.slice(nameEnd).matchAll(ATTRIBUTE)) el.attrs[m[1]!] = decodeEntities(m[2] ?? m[3] ?? '');
      top.children.push(el);
      if (!selfClosing) {
        if (stack.length >= MAX_DEPTH) throw new Error(words.parse.xmlTooDeep);
        stack.push(el);
      }
    }
  }
  return root;
}

/** First direct child with this name. */
export const child = (el: XmlElement | undefined, name: string): XmlElement | undefined =>
  el?.children.find((c) => c.name === name);

/** Direct children with this name. */
export const childrenOf = (el: XmlElement | undefined, name: string): XmlElement[] =>
  el?.children.filter((c) => c.name === name) ?? [];

/** Follow a path of child names from an element: `at(sp, 'p:nvSpPr', 'p:nvPr', 'p:ph')`. */
export function at(el: XmlElement | undefined, ...path: string[]): XmlElement | undefined {
  let cur = el;
  for (const name of path) cur = child(cur, name);
  return cur;
}

/** Every element with this name below `el`, in document order. */
export function descendants(el: XmlElement | undefined, name: string, out: XmlElement[] = []): XmlElement[] {
  for (const c of el?.children ?? []) {
    if (c.name === name) out.push(c);
    descendants(c, name, out);
  }
  return out;
}
