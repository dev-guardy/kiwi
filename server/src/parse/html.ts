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
import { CellStandIns } from './cell-pictures.ts';
import { decodeText, looksBinary } from './encoding.ts';
import { FigureSink } from './figures.ts';
import { expandCells, oneThingEach, rowLine, type TableCell } from './table.ts';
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
          name === 'p' || name === 'li' || name === 'td' || name === 'th' || name === 'tr' ? ['table'] : [],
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
      const close = new RegExp(`</${name}\\s*>`, 'gi');
      close.lastIndex = i;
      const c = close.exec(html);
      const end = c ? c.index : n;
      // Only the title's text is wanted of these; the others are dropped when the tree is read.
      if (name === 'title' || name === 'textarea') el.children.push(decodeHtmlEntities(html.slice(i, end)));
      i = c ? c.index + c[0].length : n;
      continue;
    }
    if (!VOID.has(name) && !self && stack.length < MAX_DEPTH) stack.push(el);
  }
  return { root, skipped };
}

const textOfNode = (node: HtmlNode | string): string =>
  typeof node === 'string'
    ? node
    : SKIP.has(node.name)
      ? ' '
      : node.children
          .map(textOfNode)
          .join(
            node.name === 'br' || BLOCK.has(node.name) || /^h[1-6]$/.test(node.name) || node.name === 'li' ? ' ' : '',
          ) + (BLOCK.has(node.name) || node.name === 'br' ? ' ' : '');
const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();

function* elementsOf(node: HtmlNode): Generator<HtmlNode> {
  for (const c of node.children) {
    if (typeof c === 'string') continue;
    yield c;
    yield* elementsOf(c);
  }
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

export interface HtmlOptions {
  /** The bytes of a picture that is part of the same file (a mail's inline image, a book's image), by its address. */
  resolve?: (src: string) => Uint8Array | undefined;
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
  const all = [...elementsOf(root)];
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
  const flush = () => {
    const t = collapse(buf);
    buf = '';
    if (t && !/^(?:-|\d+\))$/.test(t)) lines.push({ text: t });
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

  const table = (el: HtmlNode, walk: (n: HtmlNode, pre: boolean, list?: { ordered: boolean; n: number }) => void) => {
    const rows: HtmlNode[] = [];
    let caption: string | undefined;
    const collect = (n: HtmlNode) => {
      for (const c of n.children) {
        if (typeof c === 'string') continue;
        if (c.name === 'tr') rows.push(c);
        else if (c.name === 'thead' || c.name === 'tbody' || c.name === 'tfoot') collect(c);
        else if (c.name === 'caption') caption = collapse(textOfNode(c));
      }
    };
    collect(el);
    const cellsOf = (tr: HtmlNode) =>
      tr.children.filter(
        (c): c is HtmlNode => typeof c !== 'string' && (c.name === 'td' || c.name === 'th') && !hidden(c),
      );
    const width = Math.max(0, ...rows.map((tr) => cellsOf(tr).length));
    const nested = rows.some((tr) =>
      cellsOf(tr).some((td) => [...elementsOf(td)].some((x) => x.name === 'table' || /^h[1-6]$/.test(x.name))),
    );
    // What a cell holds, for telling a box drawn round text from a table: its words, else a picture of its own.
    const holds = (td: HtmlNode, i: number) =>
      collapse(textOfNode(td)) || ([...elementsOf(td)].some((x) => x.name === 'img' && !hidden(x)) ? `\u0000${i}` : '');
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
          ? [...elementsOf(td)].flatMap((x) => {
              if (x.name !== 'img' || hidden(x)) return [];
              const data = bytesOf(x);
              inCells.add(x);
              return data ? [standIns.add(data)] : [];
            })
          : [];
        return {
          paras: [[...own, collapse(textOfNode(td))].filter(Boolean).join(' ')],
          rowSpan: Math.max(1, Math.min(Number(td.attrs.rowspan) || 1, rows.length - r)),
          colSpan: Math.max(1, Math.min(Number(td.attrs.colspan) || 1, 50)),
        };
      });
    });
    for (const row of expandCells(grid)) if (row.some(Boolean)) lines.push({ text: rowLine(row), table: true });
    // Pictures in rows of nothing else follow the table, as figures.
    for (const tr of rows)
      for (const td of cellsOf(tr))
        for (const x of elementsOf(td)) if (x.name === 'img' && !hidden(x) && !inCells.has(x)) picture(x);
  };

  const walk = (node: HtmlNode, pre: boolean, list?: { ordered: boolean; n: number }): void => {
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
      if (!marked && c !== start && chrome(c)) continue;
      const h = /^h([1-6])$/.exec(c.name);
      if (h) {
        flush();
        const t = collapse(textOfNode(c));
        if (t) lines.push({ text: t, heading: Number(h[1]) });
        for (const x of elementsOf(c)) if (x.name === 'img') picture(x);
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
        case 'table':
          flush();
          table(c, walk);
          break;
        case 'pre':
          flush();
          walk(c, true);
          flush();
          break;
        case 'ul':
        case 'ol':
        case 'menu':
          flush();
          walk(c, pre, { ordered: c.name === 'ol', n: Math.max(1, Number(c.attrs.start) || 1) });
          flush();
          break;
        case 'li':
          flush();
          buf = list ? (list.ordered ? `${list.n++}) ` : '- ') : '';
          walk(c, pre);
          flush();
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
  return (
    /<meta[^>]+charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(head)?.[1] ??
    /^<\?xml[^>]*encoding\s*=\s*["']([\w.-]+)["']/.exec(head)?.[1]
  );
}

export async function parseHtml(data: Uint8Array): Promise<ParsedFile> {
  if (looksBinary(data)) throw new UnsupportedFormat('notText', words.parse.notText);
  const r = await htmlLines(decodeText(data, declaredCharset(data)));
  const stats: ParseStats = {};
  const warnings: string[] = [];
  if (r.linked) {
    stats.remoteSkipped = r.linked;
    warnings.push(words.parse.picturesLinked(r.linked));
  }
  if (r.skipped) stats.bytesSkipped = r.skipped;
  warnings.push(...r.sink.warnings());
  return { format: 'html', lines: r.lines, titleHint: r.titleHint, warnings, media: r.sink.media, stats };
}
