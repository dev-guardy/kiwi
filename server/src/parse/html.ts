/**
 * HTML: pages saved from the web or exported by office programs, and the HTML that
 * mail bodies and EPUB chapters are written in.
 *
 * What is kept is the text a reader came for: headings, paragraphs, lists, tables
 * (merged cells expanded as elsewhere), and pictures that are inside the file (data:
 * addresses, or parts of the same mail or book). Scripts, styles, forms and the page's
 * navigation are dropped. Nothing is ever fetched: a picture or a frame that lives
 * elsewhere is counted and left out.
 *
 * The reader is tolerant the way browsers are: unclosed paragraphs and cells close
 * themselves, stray end tags are ignored. Its cost is linear in the size of the file,
 * with the depth and the number of elements capped.
 */

import { config } from '../config.ts';
import { words } from '../content/index.ts';
import { raised } from '../util/raised.ts';
import { CellStandIns } from './cell-pictures.ts';
import { decodeText, looksBinary } from './encoding.ts';
import { FigureSink } from './figures.ts';
import { oneThingEach, rowLine, rowLines, type TableCell, tablesOf } from './table.ts';
import { type Line, type ParsedFile, type ParseStats, UnsupportedFormat } from './types.ts';

export interface HtmlNode {
  name: string;
  attrs: Record<string, string>;
  children: Array<HtmlNode | string>;
}

const VOID = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
  'keygen',
  'command',
  'basefont',
  'frame',
]);
/** Elements whose content is not markup. */
const RAW = new Set([
  'script',
  'style',
  'textarea',
  'title',
  'xmp',
  'plaintext',
  'noscript',
  'iframe',
  'noembed',
  'noframes',
]);
/** Starting one of these closes an open paragraph. */
const CLOSES_P = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'details',
  'div',
  'dl',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'main',
  'menu',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'ul',
]);
/** Never content: code, styling, controls, embedded programs. */
const SKIP = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'head',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'svg',
  'math',
  'canvas',
  'button',
  'select',
  'option',
  'input',
  'textarea',
  'video',
  'audio',
  'map',
  'dialog',
  'nav',
  'noembed',
  'noframes',
]);
/** The furniture of a site around its content, dropped when the page does not mark its main content. */
const CHROME_TAGS = new Set(['header', 'footer', 'aside']);
const CHROME_ROLES = new Set(['navigation', 'banner', 'contentinfo', 'search', 'complementary', 'menu', 'menubar']);
const CHROME_NAMES =
  /^(?:gnb|lnb|snb|tnb|nav|navi|navbar|navigation|menu|topmenu|submenu|sidemenu|breadcrumbs?|location|skip|skipnav|skip-nav|skip_nav|header|footer|sidebar|side|banner|quick|quickmenu|util|utility|sitemap|copyright|cookie|cookies)$/i;
/** What a page says of itself is not for its print or not for the eye: ways to edit it, boxes of links, words for a screen reader. */
const ASIDE_NAMES =
  /^(?:no-?print|print-?hid(?:e|den)|hidden-print|d-print-none|printfooter|mw-editsection|mw-indicators|wb-langlinks-edit|catlinks|navbox|sr-only|visually-?hidden|screen-reader-text)$/i;
const ASIDE_ROLES = new Set(['navigation', 'search', 'menu', 'menubar']);
const BLOCK = new Set([
  'p',
  'div',
  'section',
  'article',
  'main',
  'header',
  'footer',
  'aside',
  'blockquote',
  'address',
  'figure',
  'figcaption',
  'dt',
  'dd',
  'center',
  'details',
  'summary',
  'caption',
  'fieldset',
  'legend',
  'body',
  'html',
  'form',
  'hgroup',
  'tr',
  'td',
  'th',
  'tbody',
  'thead',
  'tfoot',
  'dl',
]);

/** Elements nest at most this deep; deeper ones are read as part of the last one kept. */
const MAX_DEPTH = 256;

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  shy: '',
  zwnj: '',
  zwj: '',
  middot: '·',
  bull: '•',
  hellip: '…',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  sbquo: '‚',
  ldquo: '“',
  rdquo: '”',
  bdquo: '„',
  laquo: '«',
  raquo: '»',
  lsaquo: '‹',
  rsaquo: '›',
  prime: '′',
  Prime: '″',
  copy: '©',
  reg: '®',
  trade: '™',
  times: '×',
  divide: '÷',
  deg: '°',
  plusmn: '±',
  micro: 'µ',
  para: '¶',
  sect: '§',
  euro: '€',
  pound: '£',
  yen: '¥',
  cent: '¢',
  curren: '¤',
  larr: '←',
  rarr: '→',
  uarr: '↑',
  darr: '↓',
  harr: '↔',
  lArr: '⇐',
  rArr: '⇒',
  hArr: '⇔',
  le: '≤',
  ge: '≥',
  ne: '≠',
  asymp: '≈',
  minus: '−',
  sup1: '¹',
  sup2: '²',
  sup3: '³',
  frac12: '½',
  frac14: '¼',
  frac34: '¾',
  iexcl: '¡',
  iquest: '¿',
  ordf: 'ª',
  ordm: 'º',
  not: '¬',
  macr: '¯',
  acute: '´',
  cedil: '¸',
  uml: '¨',
  brvbar: '¦',
  loz: '◊',
  spades: '♠',
  clubs: '♣',
  hearts: '♥',
  diams: '♦',
  dagger: '†',
  Dagger: '‡',
  permil: '‰',
  infin: '∞',
  sum: '∑',
  radic: '√',
  there4: '∴',
  star: '☆',
  check: '✓',
  cross: '✗',
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  pi: 'π',
  sigma: 'σ',
  omega: 'ω',
  mu: 'μ',
  auml: 'ä',
  ouml: 'ö',
  uuml: 'ü',
  Auml: 'Ä',
  Ouml: 'Ö',
  Uuml: 'Ü',
  szlig: 'ß',
  eacute: 'é',
  egrave: 'è',
  ecirc: 'ê',
  aacute: 'á',
  agrave: 'à',
  oacute: 'ó',
  uacute: 'ú',
  ntilde: 'ñ',
  ccedil: 'ç',
};
/** Numeric references to C1 control codes mean the Windows-1252 characters, as browsers read them. */
const CP1252: Record<number, number> = {
  128: 0x20ac,
  130: 0x201a,
  131: 0x192,
  132: 0x201e,
  133: 0x2026,
  134: 0x2020,
  135: 0x2021,
  136: 0x2c6,
  137: 0x2030,
  138: 0x160,
  139: 0x2039,
  140: 0x152,
  142: 0x17d,
  145: 0x2018,
  146: 0x2019,
  147: 0x201c,
  148: 0x201d,
  149: 0x2022,
  150: 0x2013,
  151: 0x2014,
  152: 0x2dc,
  153: 0x2122,
  154: 0x161,
  155: 0x203a,
  156: 0x153,
  158: 0x17e,
  159: 0x178,
};

export function decodeHtmlEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31});?/g, (m, e: string) => {
    if (e[0] !== '#') return NAMED[e] ?? m;
    let code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    code = CP1252[code] ?? code;
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
  });
}

const ATTR = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/** Read markup into a tree, the way a browser recovers from what it does not expect. */
export function parseHtmlTree(html: string): { root: HtmlNode; skipped: number } {
  const root: HtmlNode = { name: '#root', attrs: {}, children: [] };
  const stack: HtmlNode[] = [root];
  let nodes = 0;
  let skipped = 0;
  const top = () => stack[stack.length - 1]!;
  const text = (s: string) => {
    if (!s) return;
    const t = decodeHtmlEntities(s);
    const kids = top().children;
    if (typeof kids[kids.length - 1] === 'string') kids[kids.length - 1] += t;
    else kids.push(t);
  };
  /** Close the nearest open element named in `names`, unless one named in `stop` is nearer. */
  const closeOpen = (names: string[], stop: string[]) => {
    for (let d = stack.length - 1; d > 0; d--) {
      const n = stack[d]!.name;
      if (names.includes(n)) {
        stack.length = d;
        return;
      }
      if (stop.includes(n)) return;
    }
  };
  const tagName = /<([a-zA-Z][\w:.-]*)/y;
  let i = 0;
  const n = html.length;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      text(html.slice(i));
      break;
    }
    if (lt > i) text(html.slice(i, lt));
    const next = html[lt + 1];
    if (html.startsWith('<!--', lt)) {
      const e = html.indexOf('-->', lt + 4);
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (next === '!' || next === '?') {
      const e = html.indexOf('>', lt);
      i = e < 0 ? n : e + 1;
      continue;
    }
    if (next === '/') {
      const e = html.indexOf('>', lt);
      const name = html
        .slice(lt + 2, e < 0 ? n : e)
        .trim()
        .split(/[\s/]/)[0]!
        .toLowerCase();
      i = e < 0 ? n : e + 1;
      if (name === 'br') top().children.push({ name: 'br', attrs: {}, children: [] });
      else if (name)
        closeOpen(
          [name],
          // The end of an item ends none of the list this one stands in: written once too often after a list within an
          // item, it closed the list around it, and the paragraphs after the third had no numbers.
          name === 'li'
            ? ['ul', 'ol', 'menu', 'table']
            : name === 'p' || name === 'td' || name === 'th' || name === 'tr'
              ? ['table']
              : [],
        );
      continue;
    }
    tagName.lastIndex = lt;
    const m = tagName.exec(html);
    if (!m) {
      text('<');
      i = lt + 1;
      continue;
    }
    // The end of the tag is the first '>' outside quotes.
    let gt = lt + m[0].length;
    for (let quote = ''; gt < n; gt++) {
      const ch = html[gt]!;
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
    }
    const name = m[1]!.toLowerCase();
    const body = html.slice(lt + m[0].length, Math.min(gt, n));
    i = gt + 1;
    const attrs: Record<string, string> = {};
    for (const a of body.matchAll(ATTR)) {
      const key = a[1]!.toLowerCase();
      if (!(key in attrs)) attrs[key] = decodeHtmlEntities(a[2] ?? a[3] ?? a[4] ?? '');
    }
    if (CLOSES_P.has(name) && top().name === 'p') stack.pop();
    if (name === 'li') closeOpen(['li'], ['ul', 'ol', 'menu', 'table']);
    else if (name === 'dt' || name === 'dd') closeOpen(['dt', 'dd'], ['dl', 'table']);
    else if (name === 'tr') closeOpen(['tr'], ['table', 'thead', 'tbody', 'tfoot']);
    else if (name === 'td' || name === 'th') closeOpen(['td', 'th'], ['tr', 'table']);
    else if (name === 'thead' || name === 'tbody' || name === 'tfoot')
      closeOpen(['thead', 'tbody', 'tfoot'], ['table']);
    else if (name === 'option') closeOpen(['option'], ['select']);
    if (++nodes > config.parse.htmlNodes) {
      skipped = n - lt;
      break;
    }
    const el: HtmlNode = { name, attrs, children: [] };
    top().children.push(el);
    const self = body.endsWith('/');
    if (RAW.has(name) && !self) {
      // As browsers end it: whatever else stands in the end tag ("</script language>") is passed over.
      const close = new RegExp(`</${name}(?=[\\s/>])`, 'gi');
      close.lastIndex = i;
      const c = close.exec(html);
      const past = c ? html.indexOf('>', c.index) + 1 : 0;
      const end = c && past ? c.index : n;
      // Only the title's text is wanted of these; the others are dropped when the tree is read.
      if (name === 'title' || name === 'textarea') el.children.push(decodeHtmlEntities(html.slice(i, end)));
      i = past || n;
      continue;
    }
    if (!VOID.has(name) && !self && stack.length < MAX_DEPTH) stack.push(el);
  }
  return { root, skipped };
}

/** A list being read: whether it is numbered, the number of its next item, and what it is numbered with. */
interface Counted {
  ordered: boolean;
  n: number;
  /** As the page says: "a", "A", "i", "I", or figures. */
  type?: string;
}
const ROMAN: Array<[number, string]> = [
  [100, 'c'],
  [90, 'xc'],
  [50, 'l'],
  [40, 'xl'],
  [10, 'x'],
  [9, 'ix'],
  [5, 'v'],
  [4, 'iv'],
  [1, 'i'],
];
/** The number of an item as its list writes it: "point (h)" of a rule is found by its letter, not as the eighth. */
export function countedAs(n: number, type = '1'): string {
  let said = '';
  if (/^a$/i.test(type))
    for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) said = String.fromCharCode(97 + ((k - 1) % 26)) + said;
  else if (/^i$/i.test(type) && n < 400) {
    let left = n;
    for (const [value, letters] of ROMAN) for (; left >= value; left -= value) said += letters;
  }
  if (!said) return String(n);
  return type === type.toUpperCase() ? said.toUpperCase() : said;
}

/** What is set high, in a line of text: figures as they are printed, and a lone letter, which marks a note, apart from the word it follows ("doses e"). */
const setHigh = (text: string): string => (/^\s*[a-z]\s*$/i.test(text) ? ` ${text.trim()}` : raised(text));
/** Whether a page sets this high: by its element, or by the class or style it gives any other. */
const isHigh = (node: HtmlNode): boolean =>
  node.name === 'sup' ||
  (node.name === 'span' &&
    (/(?:^|\s)sup(?:erscript)?(?:\s|$)/i.test(node.attrs.class ?? '') ||
      /vertical-align\s*:\s*super/i.test(node.attrs.style ?? '')));
/** The words under a node; `line` stands where the page begins a new one. */
const textOfNode = (node: HtmlNode | string, line = ' '): string => {
  if (typeof node === 'string') return line === ' ' ? node : node.replace(/\n/g, ' ');
  if (SKIP.has(node.name) || beside(node)) return ' ';
  const inside = node.children.map((c) => textOfNode(c, line));
  if (isHigh(node)) return setHigh(inside.join(''));
  const breaks = BLOCK.has(node.name) || node.name === 'br' || /^h[1-6]$/.test(node.name) || node.name === 'li';
  return `${breaks ? line : ''}${inside.join('')}${breaks ? line : ''}`;
};
/** A number that ends what one element of a heading says, and a name that opens the next. */
const NUMBER_ENDS = /\d[A-Z]{0,2}$|[.)\]]$|\s[IVXLC]+$/;
const NAME_FOLLOWS = /^\p{Lu}[\p{L}.]/u;
const NUMBER_ENDS_KO = /제\s?\d+(?:편|장|절|관|조)(?:의\s?\d+)?$/;
/**
 * The words of a heading. Pages set its number and its name in elements of their own and leave the space between them to
 * the style, so that read on they stand as one word ("Rule 6Late returns").
 */
const headingText = (heading: HtmlNode): string => {
  let said = '';
  let edge: 'none' | 'left' | 'entered' = 'none';
  const read = (node: HtmlNode | string): void => {
    if (typeof node === 'string') {
      if (!node) return;
      const apart =
        (edge !== 'none' && NUMBER_ENDS.test(said) && NAME_FOLLOWS.test(node)) ||
        (edge === 'entered' && NUMBER_ENDS_KO.test(said) && /^\p{L}/u.test(node));
      said += apart ? ` ${node}` : node;
      edge = 'none';
    } else if (SKIP.has(node.name) || beside(node) || isHigh(node)) {
      said += textOfNode(node);
      edge = 'none';
    } else if (node.name === 'span' || node.name === 'a') {
      // A link says what it leads to in the middle of a phrase; only a span is given to a part of its own.
      if (node.name === 'span') edge = 'entered';
      node.children.forEach(read);
      edge = 'left';
    } else {
      const breaks = BLOCK.has(node.name) || node.name === 'br' ? ' ' : '';
      said += breaks;
      node.children.forEach(read);
      said += breaks;
    }
  };
  heading.children.forEach(read);
  return said;
};
/** The lines of a cell, its own pictures at the head of the first. */
const parasOf = ([...pictures]: string[], lines: string[]): string[] =>
  pictures.length ? [[...pictures, ...lines.slice(0, 1)].join(' '), ...lines.slice(1)] : lines;
const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The elements under one, in the order they are written. Pages are nested thousands deep, and no call waits on another. */
function elementsOf(node: HtmlNode): HtmlNode[] {
  const out: HtmlNode[] = [];
  const next = [node];
  for (let n = next.pop(); n; n = next.pop()) {
    if (n !== node) out.push(n);
    for (let i = n.children.length - 1; i >= 0; i--) {
      const c = n.children[i]!;
      if (typeof c !== 'string') next.push(c);
    }
  }
  return out;
}

/** What pages call the part they show code in, and how they number its lines. */
const CODE_NAMES = /^(?:highlight|sourceCode|programlisting|listingblock|literal-block|prettyprint|code(?:-?block)?)$/i;
const LINE_NUMBERS = /^(?:line-?(?:no|nos|number|numbers)|linenodiv|gutter|gl)$/i;
const named = (el: HtmlNode, names: RegExp) => (el.attrs.class ?? '').split(/\s+/).some((c) => names.test(c));

/**
 * Whether lines set as typed are code: they stand in a <code>, or the page calls them so. Others are not: a standard, a
 * letter, a whole book are set as typed as well, and are text.
 */
const isCode = (pre: HtmlNode, around: HtmlNode) =>
  elementsOf(pre).some((x) => x.name === 'code' || x.name === 'samp') ||
  named(pre, CODE_NAMES) ||
  named(around, CODE_NAMES) ||
  /\bbrush:/i.test(pre.attrs.class ?? '');

/** The language a page says its code is in, by the classes of the elements around it. */
function languageOf(els: HtmlNode[]): string {
  const said = els
    .map((el) => el.attrs.class ?? '')
    .join(' ')
    .match(/(?:\blang(?:uage)?-|\bhighlight-(?:source-|text-)?|\bbrush:\s*)([\w+#-]+)/i)?.[1];
  return !said || /^(?:none|text|plain(?:text)?|default|auto)$/i.test(said) ? '' : said.toLowerCase();
}

/** Lines of code as they were written: between fences longer than any of its own, without what all of them are set in by. */
export function fenced(code: string, lang = ''): string {
  const lines = code
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b\ufeff]/g, '')
    .split(/\r\n|\n|\r/)
    .map((l) => l.trimEnd());
  while (lines.length && !lines[0]) lines.shift();
  while (lines.length && !lines.at(-1)) lines.pop();
  if (!lines.length) return '';
  const set = Math.min(...lines.filter(Boolean).map((l) => /^[ \t]*/.exec(l)![0].length));
  const mark = '`'.repeat(Math.max(3, ...[...code.matchAll(/`{3,}/g)].map((m) => m[0].length + 1)));
  return [`${mark}${lang}`, ...lines.map((l) => l.slice(set)), mark].join('\n');
}

/** Code set in a table of one row, the numbers of its lines in the cell before it: the element that holds the code. */
function numberedCode(table: HtmlNode): HtmlNode | undefined {
  const cells = elementsOf(table).filter((x) => x.name === 'td' || x.name === 'th');
  if (cells.length !== 2 || !/^[\d\s]+$/.test(textOfNode(cells[0]!))) return undefined;
  return elementsOf(cells[1]!).find((x) => x.name === 'pre');
}

/** What an element that shows code says, a line to a line. */
function codeIn(node: HtmlNode): string {
  let said = '';
  const read = (n: HtmlNode | string): void => {
    if (typeof n === 'string') said += n;
    else if (n.name === 'br') said += '\n';
    else if (!SKIP.has(n.name) && !hidden(n) && !named(n, LINE_NUMBERS)) {
      const own = (n.name === 'div' || n.name === 'li' || n.name === 'p') && n !== node;
      if (own && said && !said.endsWith('\n')) said += '\n';
      n.children.forEach(read);
      if (own && !said.endsWith('\n')) said += '\n';
    }
  };
  read(node);
  return said;
}

const hidden = (el: HtmlNode) =>
  'hidden' in el.attrs ||
  el.attrs['aria-hidden'] === 'true' ||
  /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(el.attrs.style ?? '');

const chrome = (el: HtmlNode) =>
  CHROME_TAGS.has(el.name) ||
  CHROME_ROLES.has((el.attrs.role ?? '').toLowerCase()) ||
  CHROME_NAMES.test(el.attrs.id ?? '') ||
  (el.attrs.class ?? '').split(/\s+/).some((c) => CHROME_NAMES.test(c));

/** What is no content wherever it stands, in the part a page marks as its content too. */
const beside = (el: HtmlNode) =>
  ASIDE_ROLES.has((el.attrs.role ?? '').toLowerCase()) ||
  (el.attrs.class ?? '').split(/\s+/).some((c) => ASIDE_NAMES.test(c)) ||
  ((el.name === 'ul' || el.name === 'ol') && leadsToOtherLanguages(el));

/** The same page in other languages: a list of links that each say which one they lead to. */
function leadsToOtherLanguages(list: HtmlNode): boolean {
  const items = list.children.filter((c): c is HtmlNode => typeof c !== 'string' && c.name === 'li');
  return items.length > 1 && items.every((li) => elementsOf(li).some((x) => x.name === 'a' && !!x.attrs.hreflang));
}

export interface HtmlOptions {
  /** The bytes of a picture that is part of the same file (a mail's inline image, a book's image), by its address. */
  resolve?: (src: string) => Uint8Array | undefined;
  /** What follows the number of an item of an ordered list. */
  ordinal?: '.' | ')';
}

export interface HtmlResult {
  lines: Line[];
  titleHint?: string;
  /** Pictures and frames that live outside the file and were not fetched. */
  linked: number;
  /** Characters at the end not read: the element limit was reached. */
  skipped: number;
  sink: FigureSink;
}

const GENERIC_ALT = /^(?:그림|사진|이미지|picture|image|img|photo|logo|icon|spacer|blank)\s*\d*$/i;

/** The lines of an HTML document. */
export async function htmlLines(html: string, opts: HtmlOptions = {}, sink = new FigureSink()): Promise<HtmlResult> {
  const { root, skipped } = parseHtmlTree(html);
  const all = elementsOf(root);
  const title = collapse(all.find((e) => e.name === 'title')?.children.join('') ?? '');
  const body = all.find((e) => e.name === 'body') ?? root;
  const main = all.find((e) => e.name === 'main' || e.attrs.role === 'main');
  const articles = all.filter((e) => e.name === 'article');
  const marked = main ?? (articles.length === 1 ? articles[0] : undefined);
  const start = marked ?? body;

  const lines: Line[] = [];
  const pictures: Array<{ data: Uint8Array; caption?: string }> = [];
  let linked = 0;
  let buf = '';
  /** How many lists the item now opening lies in, until its first line is out; and those open. */
  let item = 0;
  let lists = 0;
  /** Its number or its dash, until it has words to stand before: they may be in a paragraph of their own ("<li><p>"). */
  let mark = '';
  const flush = () => {
    const t = collapse(buf);
    buf = '';
    if (!t || /^(?:-|\d+[.)])$/.test(t)) return;
    lines.push({ text: mark + t, ...(item ? { nested: item - 1 } : {}) });
    item = 0;
    mark = '';
  };
  /** A picture's bytes, when they are in the file; one that lives elsewhere is counted and not fetched. */
  const bytesOf = (el: HtmlNode): Uint8Array | undefined => {
    const src = (el.attrs.src ?? '').trim();
    if (!src) return undefined;
    const inline = /^data:image\/[\w.+-]+;base64,/i.exec(src);
    const data = inline ? new Uint8Array(Buffer.from(src.slice(inline[0].length), 'base64')) : opts.resolve?.(src);
    if (!data) linked++;
    return data;
  };
  // Pictures standing in the cells of rows with words: their cells' own (parse/cell-pictures.ts).
  const standIns = new CellStandIns();
  const inCells = new Set<HtmlNode>();
  const picture = (el: HtmlNode) => {
    const data = bytesOf(el);
    if (!data) return;
    const alt = collapse(el.attrs.alt ?? el.attrs.title ?? '');
    pictures.push({
      data,
      caption: alt && !GENERIC_ALT.test(alt) && !/\.(?:png|jpe?g|gif|bmp|webp)$/i.test(alt) ? alt : undefined,
    });
    lines.push({ text: `\u0000figure:${pictures.length - 1}` });
  };

  const table = (el: HtmlNode, walk: (n: HtmlNode, pre: boolean, list?: Counted) => void) => {
    const all: HtmlNode[] = [];
    let caption: string | undefined;
    const collect = (n: HtmlNode) => {
      for (const c of n.children) {
        if (typeof c === 'string') continue;
        if (c.name === 'tr') all.push(c);
        else if (c.name === 'thead' || c.name === 'tbody' || c.name === 'tfoot') collect(c);
        else if (c.name === 'caption') caption = collapse(textOfNode(c));
      }
    };
    collect(el);
    const cellsOf = (tr: HtmlNode) =>
      tr.children.filter(
        (c): c is HtmlNode => typeof c !== 'string' && (c.name === 'td' || c.name === 'th') && !hidden(c),
      );
    const holdsMore = (tr: HtmlNode) =>
      cellsOf(tr).some((td) => elementsOf(td).some((x) => x.name === 'table' || /^h[1-6]$/.test(x.name)));
    // A box of facts with a map or a list of its own in one row is a table all the same; the rows of a page laid out
    // in cells mostly hold more.
    const more = all.filter(holdsMore).length;
    if (more && all.length - more > Math.max(2, more)) {
      if (caption) lines.push({ text: caption });
      caption = undefined;
      let run: HtmlNode[] = [];
      for (const tr of [...all, undefined]) {
        if (tr && !holdsMore(tr)) {
          run.push(tr);
          continue;
        }
        if (run.length) rowsOf(run, false);
        if (tr) rowsOf([tr], true);
        run = [];
      }
    } else rowsOf(all, more > 0);

    function rowsOf(rows: HtmlNode[], nested: boolean): void {
      const width = Math.max(0, ...rows.map((tr) => cellsOf(tr).length));
      // What a cell holds, for telling a box drawn round text from a table: its words, else a picture of its own.
      const holds = (td: HtmlNode, i: number) =>
        collapse(textOfNode(td)) || (elementsOf(td).some((x) => x.name === 'img' && !hidden(x)) ? `\u0000${i}` : '');
      // A table used to lay out a page, with one column, or with nothing side by side in it, is read as the blocks in its cells.
      if (
        nested ||
        width <= 1 ||
        rows.length * width > 200_000 ||
        oneThingEach(rows.map((tr) => cellsOf(tr).map(holds)))
      ) {
        // Each cell a block of its own: the words of two cells never run together.
        for (const tr of rows)
          for (const td of cellsOf(tr)) {
            walk(td, false);
            flush();
          }
        return;
      }
      if (caption) lines.push({ text: caption });
      const grid: TableCell[][] = rows.map((tr, r) => {
        const worded = cellsOf(tr).some((td) => collapse(textOfNode(td)));
        return cellsOf(tr).map((td) => {
          // In a row with words, a cell's pictures stand in it, before its words.
          const own = worded
            ? elementsOf(td).flatMap((x) => {
                if (x.name !== 'img' || hidden(x)) return [];
                const data = bytesOf(x);
                inCells.add(x);
                return data ? [standIns.add(data)] : [];
              })
            : [];
          return {
            paras: parasOf(own, textOfNode(td, '\n').split('\n').map(collapse).filter(Boolean)),
            rowSpan: Math.max(1, Math.min(Number(td.attrs.rowspan) || 1, rows.length - r)),
            colSpan: Math.max(1, Math.min(Number(td.attrs.colspan) || 1, 50)),
          };
        });
      });
      for (const table of tablesOf(grid)) lines.push(...rowLines(table.map(rowLine)));
      // Pictures in rows of nothing else follow the table, as figures.
      for (const tr of rows)
        for (const td of cellsOf(tr))
          for (const x of elementsOf(td)) if (x.name === 'img' && !hidden(x) && !inCells.has(x)) picture(x);
    }
  };

  const code = (pre: HtmlNode, around: HtmlNode): void => {
    const text = fenced(codeIn(pre), languageOf([around, pre, ...elementsOf(pre).filter((x) => x.name === 'code')]));
    if (text) lines.push({ text, code: true });
    item = 0;
  };

  const walk = (node: HtmlNode, pre: boolean, list?: Counted): void => {
    for (const c of node.children) {
      if (typeof c === 'string') {
        if (pre) {
          const parts = c.split(/\r\n|\n|\r/);
          parts.forEach((p, k) => {
            if (k > 0) flush();
            buf += p;
          });
        } else buf += c;
        continue;
      }
      if (SKIP.has(c.name) || hidden(c)) {
        if (c.name === 'iframe' || c.name === 'frame' || c.name === 'object' || c.name === 'embed') linked++;
        continue;
      }
      if (c !== start && (beside(c) || (!marked && chrome(c)))) continue;
      const h = /^h([1-6])$/.exec(c.name);
      if (h) {
        flush();
        const t = collapse(headingText(c));
        if (t) lines.push({ text: t, heading: Number(h[1]) });
        mark = '';
        for (const x of elementsOf(c)) if (x.name === 'img') picture(x);
        continue;
      }
      if (isHigh(c) && !elementsOf(c).some((x) => x.name === 'img')) {
        buf += setHigh(textOfNode(c));
        continue;
      }
      switch (c.name) {
        case 'br':
        case 'hr':
          flush();
          break;
        case 'img':
          flush();
          picture(c);
          break;
        case 'table': {
          flush();
          const listing = numberedCode(c);
          if (listing) code(listing, c);
          else table(c, walk);
          break;
        }
        case 'pre':
          flush();
          mark = '';
          if (isCode(c, node)) code(c, node);
          else walk(c, true);
          flush();
          break;
        case 'ul':
        case 'ol':
        case 'menu':
          flush();
          lists++;
          walk(c, pre, {
            ordered: c.name === 'ol',
            n: Math.max(1, Number(c.attrs.start) || 1),
            ...(c.attrs.type ? { type: c.attrs.type.trim() } : {}),
          });
          flush();
          lists--;
          break;
        case 'li':
          flush();
          if (list?.ordered && /^\d+$/.test(c.attrs.value ?? '')) list.n = Number(c.attrs.value);
          mark = list ? (list.ordered ? `${countedAs(list.n++, list.type)}${opts.ordinal ?? ')'} ` : '- ') : '';
          item = lists;
          walk(c, pre);
          flush();
          mark = '';
          break;
        default:
          if (BLOCK.has(c.name)) {
            flush();
            walk(c, pre);
            flush();
          } else walk(c, pre, list);
      }
    }
  };
  walk(start, false);
  flush();
  // Without the marked content there was nothing left: read the whole page after all.
  if (!lines.length && !marked && start !== root) {
    walk(root, false);
    flush();
  }

  const out: Line[] = [];
  const kept = new Map<number, Line | undefined>();
  for (const l of lines) {
    if (l.table) {
      const settled = await standIns.settle(
        [l.text],
        async (data) => (await sink.add(data, { cell: true }))?.figure?.hash,
      );
      out.push({ ...l, text: settled.rows[0]! });
      continue;
    }
    const f = /^\u0000figure:(\d+)$/.exec(l.text);
    if (!f) {
      out.push(l);
      continue;
    }
    const k = Number(f[1]);
    if (!kept.has(k)) kept.set(k, await sink.add(pictures[k]!.data, { caption: pictures[k]!.caption }));
    const line = kept.get(k);
    if (line) out.push(line);
  }
  const h1 = out.find((l) => l.heading === 1)?.text;
  return { lines: out, titleHint: h1 ?? (title || undefined), linked, skipped, sink };
}

/**
 * The encoding an HTML file declares in its head. Anywhere in it: a page whose head opens with a long script or style
 * says its encoding after them (a Russian page in windows-1251 declared it past its fifth kilobyte, and was read as
 * CP949). Its first 64 KB at most, up to where its body begins.
 */
export function declaredCharset(data: Uint8Array): string | undefined {
  const start = Buffer.from(data.subarray(0, 65536)).toString('latin1');
  const end = start.search(/<\/head\s*>|<body[\s>]/i);
  const head = end >= 0 ? start.slice(0, end) : start;
  const label =
    /<meta[^>]+charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(head)?.[1] ??
    /^<\?xml[^>]*encoding\s*=\s*["']([\w.-]+)["']/.exec(head)?.[1];
  // A declaration read a byte to a letter is not in UTF-16, whatever it says: a page Word wrote as "unicode", saved again.
  return label && /^(?:utf-?16|unicode|ucs-?2|iso-10646-ucs-2|csunicode)/i.test(label) ? undefined : label;
}

export async function parseHtml(data: Uint8Array): Promise<ParsedFile> {
  if (looksBinary(data)) throw new UnsupportedFormat('notText', words.parse.notText);
  const r = await htmlLines(decodeText(data, declaredCharset(data)));
  return { format: 'html', lines: r.lines, titleHint: r.titleHint, ...warningsOf(r) };
}

/** What is told of a page besides its lines: its pictures, and what of it was not read. */
export function warningsOf(r: HtmlResult): Pick<ParsedFile, 'warnings' | 'media' | 'stats'> {
  const stats: ParseStats = {};
  const warnings: string[] = [];
  if (r.linked) {
    stats.remoteSkipped = r.linked;
    warnings.push(words.parse.picturesLinked(r.linked));
  }
  if (r.skipped) stats.bytesSkipped = r.skipped;
  warnings.push(...r.sink.warnings());
  return { warnings, media: r.sink.media, stats };
}
