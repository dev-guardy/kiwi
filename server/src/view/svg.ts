/**
 * A page of an HWP file as the engine draws it (rhwp's SVG), made fit to be set into a reader's page: safe,
 * small, and alone among the other pages on the screen. Pure: the drawing in, the page out.
 *
 * Safe. The drawing comes from an uploaded file and goes into the reader's page as markup, so only what draws
 * is kept: shapes, text, gradients and clips, pictures held in the drawing itself, references inside it.
 * Scripts, foreign content, style sheets, animation, links, event handlers and anything that reaches outside the
 * drawing are dropped. (The reader's page sanitises it again as it puts it in: web/src/components/HwpViewer.tsx.)
 *
 * Small. The engine writes every letter as an element of its own, each carrying the whole list of fonts to try:
 * a printed page comes out at a quarter of a megabyte to a megabyte. Here letters set in a row in the same face
 * become one text element with a position for each; a list of fonts becomes a class, the list sent once beside
 * the page; dots and rules drawn one by one become one path each; numbers keep two decimals (a hundredth of a
 * CSS pixel). A page comes out at a tenth of its size or less, drawing the same.
 *
 * Alone. Every id is given the page's own prefix, and every reference inside the page follows it, so two
 * pages' clips never answer for each other.
 */

/** A page made fit for the reader: its drawing, and the fonts each of its classes stands for, in order of choice. */
export interface CleanPage {
  svg: string;
  fonts: Record<string, string[]>;
}

/** Elements that draw, or that hold what draws. */
const KEEP = new Set([
  'svg',
  'g',
  'defs',
  'symbol',
  'use',
  'clipPath',
  'mask',
  'pattern',
  'marker',
  'linearGradient',
  'radialGradient',
  'stop',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'path',
  'text',
  'tspan',
  'textPath',
  'image',
  'filter',
  'feBlend',
  'feColorMatrix',
  'feComponentTransfer',
  'feComposite',
  'feConvolveMatrix',
  'feDiffuseLighting',
  'feDisplacementMap',
  'feDistantLight',
  'feDropShadow',
  'feFlood',
  'feFuncA',
  'feFuncB',
  'feFuncG',
  'feFuncR',
  'feGaussianBlur',
  'feImage',
  'feMerge',
  'feMergeNode',
  'feMorphology',
  'feOffset',
  'fePointLight',
  'feSpecularLighting',
  'feSpotLight',
  'feTile',
  'feTurbulence',
]);
/** Elements whose children are kept without them: a link keeps its text, not its address. */
const UNWRAP = new Set(['a', 'switch']);
/** Elements that may show a picture, and only one held in the drawing itself. */
const PICTURE = new Set(['image', 'feImage']);
const PICTURE_DATA = /^data:image\/(?:png|jpe?g|gif|webp|bmp|svg\+xml)[;,]/i;
/** Attributes never kept, whatever element they are on. */
const NEVER = new Set([
  'cursor',
  'xml:base',
  'xlink:actuate',
  'xlink:show',
  'xlink:role',
  'xlink:arcrole',
  'xlink:title',
]);
/** Attributes whose numbers are geometry in CSS pixels: two decimals are a hundredth of a pixel. */
const PIXELS = new Set([
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'fx',
  'fy',
  'dx',
  'dy',
  'width',
  'height',
  'textLength',
  'stroke-width',
  'stroke-dasharray',
  'stroke-dashoffset',
  'font-size',
  'letter-spacing',
  'word-spacing',
  'points',
  'viewBox',
]);
/** Attributes holding a transform: scale and rotation need more than two decimals. */
const TRANSFORMS = new Set(['transform', 'gradientTransform', 'patternTransform']);

type Attr = [name: string, value: string];
/**
 * Where a picture held in the drawing is to be fetched from instead, given its type and its bytes in base64; null to
 * keep it in the drawing. (A page's pictures are most of its weight, and the same picture recurs from page to page.)
 */
export type Picture = (mime: string, base64: string) => string | null;

const TAG = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[^\s=/>"']+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*(\/?)>/y;
const ATTR = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g;
const ENTITY = /&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi;
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  return s.replace(ENTITY, (m, e: string) => {
    if (e[0] !== '#') return NAMED[e.toLowerCase()] ?? m;
    const code = e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}
const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

const NUMBER = /-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;
function fmt(n: number, places: number): string {
  const f = 10 ** places;
  const r = Math.round(n * f) / f;
  return Object.is(r, -0) || r === 0 ? '0' : String(r);
}
/** Every number in a value, rounded. */
export function roundNumbers(v: string, places: number): string {
  return v.replace(NUMBER, (m) => fmt(Number(m), places));
}

/** 32-bit FNV-1a, in hex: a short name for a string. */
export function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** A list of fonts as names: quotes taken off, anything but letters, digits and a few marks dropped from a name. */
export function fontNames(list: string): string[] {
  const out: string[] = [];
  for (const raw of list.split(',')) {
    const name = raw
      .trim()
      .replace(/^["']|["']$/g, '')
      .replace(/[^\p{L}\p{N} ._&+()-]/gu, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 64);
    if (name && !out.includes(name)) out.push(name);
    if (out.length >= 32) break;
  }
  return out;
}

/** References inside the drawing, given the page's prefix; null where a value reaches outside it. */
function localUrls(v: string, prefix: string): string | null {
  let outside = false;
  const out = v.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi, (_m, _q, ref: string) => {
    if (!/^#[\w.:-]+$/.test(ref)) {
      outside = true;
      return '';
    }
    return `url(#${prefix}${ref.slice(1)})`;
  });
  return outside || /url\(/i.test(out.replace(/url\(#[\w.:-]+\)/g, '')) ? null : out;
}

/** A style attribute kept only when it styles: no rules, no escapes, no addresses outside the drawing. */
function safeStyle(v: string, prefix: string): string | null {
  if (/[@\\<]|expression|javascript:|behavior|binding|image-set|src\s*\(/i.test(v)) return null;
  return /url\(/i.test(v) ? localUrls(v, prefix) : v;
}

interface Glyph {
  kind: 'glyph';
  /** At (x, y) given as attributes, or at translate(x, y) with a horizontal scale (the face's width ratio). */
  form: 'xy' | 'translate';
  x: number;
  y: number;
  scale: number | null;
  rest: Attr[];
  key: string;
  /** The letter as written (escaped), and whether it may join its neighbours. */
  content: string;
  joins: boolean;
}
interface Dot {
  kind: 'dot';
  cx: number;
  cy: number;
  r: number;
  rest: Attr[];
  key: string;
}
interface Rule {
  kind: 'rule';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  rest: Attr[];
  key: string;
}
/** Markup written as it is; a start tag stands as an item of its own (`start`), so a text element's letters can be told. */
type Item = { kind: 'raw'; s: string; start?: true } | Glyph | Dot | Rule;

const attrsOf = (raw: string): Attr[] => {
  const out: Attr[] = [];
  for (const m of raw.matchAll(ATTR)) out.push([m[1]!, m[2] ?? m[3] ?? '']);
  return out;
};
const keyOf = (attrs: Attr[]) => attrs.map(([n, v]) => `${n}=${v}`).join('\u0001');
const render = (attrs: Attr[]) => attrs.map(([n, v]) => ` ${n}="${v}"`).join('');
const num = (attrs: Attr[], name: string): number | undefined => {
  const v = attrs.find(([n]) => n === name)?.[1];
  if (v === undefined || !/^-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(v.trim())) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};
const without = (attrs: Attr[], names: string[]) => attrs.filter(([n]) => !names.includes(n));

/** Attributes kept for an element, made safe, local to the page, and short. */
function cleanAttrs(
  el: string,
  attrs: Attr[],
  prefix: string,
  fonts: Record<string, string[]>,
  picture?: Picture,
): Attr[] {
  const out: Attr[] = [];
  let family: string[] | null = null;
  let cls: string[] = [];
  for (const [name, raw] of attrs) {
    if (!/^[A-Za-z_][\w:.-]*$/.test(name)) continue;
    const lower = name.toLowerCase();
    if (lower.startsWith('on') || NEVER.has(lower)) continue;
    if (lower.startsWith('xmlns')) {
      if (el === 'svg' && name === 'xmlns') out.push([name, 'http://www.w3.org/2000/svg']);
      continue;
    }
    const value = decodeEntities(raw);
    if (lower === 'href' || lower === 'xlink:href') {
      const v = value.trim();
      if (/^#[\w.:-]+$/.test(v)) out.push(['href', `#${prefix}${v.slice(1)}`]);
      else if (PICTURE.has(el) && PICTURE_DATA.test(v)) {
        const data = v.replace(/\s+/g, '');
        const raster = /^data:image\/(png|jpe?g|gif|webp|bmp);base64,([A-Za-z0-9+/]+=*)$/i.exec(data);
        const away =
          raster && picture ? picture(`image/${raster[1]!.toLowerCase().replace('jpg', 'jpeg')}`, raster[2]!) : null;
        if (away) out.push(['href', escAttr(away)]);
        else if (!/["<>]/.test(data)) out.push(['href', escAttr(data)]);
      }
      continue;
    }
    if (lower === 'id') {
      if (/^[\w.:-]+$/.test(value)) out.push(['id', `${prefix}${value}`]);
      continue;
    }
    if (lower === 'style') {
      const safe = safeStyle(value, prefix);
      if (safe) out.push(['style', escAttr(safe)]);
      continue;
    }
    if (lower === 'font-family') {
      family = fontNames(value);
      continue;
    }
    if (lower === 'class') {
      cls = value.split(/\s+/).filter((c) => /^[\w-]+$/.test(c));
      continue;
    }
    let v = value;
    if (/url\(/i.test(v)) {
      const local = localUrls(v, prefix);
      if (local === null) continue;
      v = local;
    }
    if (/javascript:|data:/i.test(v)) continue;
    if (PIXELS.has(name)) v = roundNumbers(v, 2);
    else if (TRANSFORMS.has(name)) v = roundNumbers(v, 4);
    else if (name === 'd' && !/[aA]/.test(v)) v = roundNumbers(v, 2);
    out.push([name, escAttr(v)]);
  }
  if (family?.length) {
    const name = `hf${fnv(family.join(','))}`;
    fonts[name] = family;
    cls = [name, ...cls.filter((c) => c !== name)];
  }
  if (cls.length) out.unshift(['class', cls.join(' ')]);
  return out;
}

const TRANSLATE =
  /^\s*translate\(\s*(-?[\d.e+-]+)[\s,]+(-?[\d.e+-]+)\s*\)(?:\s*scale\(\s*(-?[\d.e+-]+)[\s,]+1(?:\.0*)?\s*\))?\s*$/i;

/** A text element holding one letter, as a glyph that may join the letters beside it; null when it is anything else. */
function glyphOf(attrs: Attr[], content: string): Glyph | null {
  const letter = decodeEntities(content);
  const one = [...letter].length === 1 && !/^[ \t\r\n]$/.test(letter);
  const fitted = attrs.some(([n]) => n === 'textLength' || n === 'lengthAdjust' || n === 'rotate');
  const transform = attrs.find(([n]) => n === 'transform')?.[1];
  if (transform !== undefined) {
    const m = TRANSLATE.exec(transform);
    if (!m || attrs.some(([n]) => n === 'x' || n === 'y' || n === 'dx' || n === 'dy')) return null;
    const x = Number(m[1]);
    const y = Number(m[2]);
    const scale = m[3] === undefined ? null : Number(m[3]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || (scale !== null && (!Number.isFinite(scale) || scale <= 0)))
      return null;
    const rest = without(attrs, ['transform']);
    return {
      kind: 'glyph',
      form: 'translate',
      x,
      y,
      scale,
      rest,
      key: `t\u0002${fmt(y, 2)}\u0002${scale ?? ''}\u0002${keyOf(rest)}`,
      content,
      joins: one && !fitted,
    };
  }
  const x = num(attrs, 'x');
  const y = num(attrs, 'y');
  if (x === undefined || y === undefined || attrs.some(([n]) => n === 'dx' || n === 'dy')) return null;
  const rest = without(attrs, ['x', 'y']);
  return {
    kind: 'glyph',
    form: 'xy',
    x,
    y,
    scale: null,
    rest,
    key: `xy\u0002${fmt(y, 2)}\u0002${keyOf(rest)}`,
    content,
    joins: one && !fitted,
  };
}

/** Glyphs side by side in the same face, written as one text element with a position for each letter. */
function glyphs(run: Glyph[]): string {
  const first = run[0]!;
  if (first.form === 'xy') {
    const xs = run.map((g) => fmt(g.x, 2)).join(' ');
    return `<text x="${xs}" y="${fmt(first.y, 2)}"${render(first.rest)}>${run.map((g) => g.content).join('')}</text>`;
  }
  const s = first.scale ?? 1;
  const at = `translate(${fmt(first.x, 2)},${fmt(first.y, 2)})${first.scale === null ? '' : ` scale(${fmt(s, 4)},1)`}`;
  const xs = run.length > 1 ? ` x="${run.map((g) => fmt((g.x - first.x) / s, 2)).join(' ')}"` : '';
  return `<text transform="${at}"${xs}${render(first.rest)}>${run.map((g) => g.content).join('')}</text>`;
}

/**
 * Dots of one size and colour, as one path: a row of evenly spaced dots (a leader between a heading and its page
 * number, a dotted rule) as a dashed line of round dots, any others as circles.
 */
function dots(run: Dot[]): string {
  if (run.length === 1) {
    const d = run[0]!;
    return `<circle cx="${fmt(d.cx, 2)}" cy="${fmt(d.cy, 2)}" r="${fmt(d.r, 2)}"${render(d.rest)}/>`;
  }
  const first = run[0]!;
  const r = fmt(first.r, 2);
  const two = fmt(first.r * 2, 2);
  // A leader is drawn with a stroke where the dots were filled: only plain filled dots can be.
  const paint = first.rest.every(([n]) => n === 'fill' || n === 'fill-opacity');
  const color = first.rest.find(([n]) => n === 'fill')?.[1] ?? '#000000';
  const opacity = first.rest.find(([n]) => n === 'fill-opacity')?.[1];
  const rows: string[] = [];
  const loose: Dot[] = [];
  let i = 0;
  while (i < run.length) {
    let j = i + 1;
    if (paint && i + 1 < run.length) {
      const step = run[i + 1]!.cx - run[i]!.cx;
      while (
        j < run.length &&
        Math.abs(run[j]!.cy - run[i]!.cy) < 0.01 &&
        Math.abs(run[j]!.cx - run[j - 1]!.cx - step) < 0.05
      )
        j++;
      if (j - i >= 3 && step > first.r * 2) {
        // A dash of no length with round ends is a dot; the line runs a hair past the last so it is drawn.
        const a = run[i]!;
        const b = run[j - 1]!;
        const avg = (b.cx - a.cx) / (j - i - 1);
        rows.push(`M${fmt(a.cx, 2)} ${fmt(a.cy, 2)}H${fmt(b.cx + 0.01, 2)}\u0000${fmt(avg, 3)}`);
        i = j;
        continue;
      }
      j = i + 1;
    }
    loose.push(run[i]!);
    i = j;
  }
  let out = '';
  // Rows of the same spacing share one path.
  const bySpacing = new Map<string, string[]>();
  for (const row of rows) {
    const [d, step] = row.split('\u0000') as [string, string];
    bySpacing.set(step, [...(bySpacing.get(step) ?? []), d]);
  }
  for (const [step, ds] of bySpacing)
    out += `<path d="${ds.join('')}" fill="none" stroke="${color}"${opacity ? ` stroke-opacity="${opacity}"` : ''} stroke-width="${two}" stroke-linecap="round" stroke-dasharray="0 ${step}"/>`;
  if (loose.length) {
    const d = loose.map(
      (c) => `M${fmt(c.cx - c.r, 2)} ${fmt(c.cy, 2)}a${r} ${r} 0 1 0 ${two} 0a${r} ${r} 0 1 0 -${two} 0`,
    );
    out += `<path d="${d.join('')}"${render(first.rest)}/>`;
  }
  return out;
}

/** Rules of one stroke, as one path of segments. */
function rules(run: Rule[]): string {
  if (run.length === 1) {
    const l = run[0]!;
    return `<line x1="${fmt(l.x1, 2)}" y1="${fmt(l.y1, 2)}" x2="${fmt(l.x2, 2)}" y2="${fmt(l.y2, 2)}"${render(l.rest)}/>`;
  }
  const d = run.map((l) => `M${fmt(l.x1, 2)} ${fmt(l.y1, 2)}L${fmt(l.x2, 2)} ${fmt(l.y2, 2)}`).join('');
  return `<path d="${d}" fill="none"${render(without(run[0]!.rest, ['fill']))}/>`;
}

/** The drawing's items written out, neighbours that can be one element made one. */
function write(items: Item[]): string {
  let out = '';
  let i = 0;
  while (i < items.length) {
    const it = items[i]!;
    if (it.kind === 'raw') {
      out += it.s;
      i++;
      continue;
    }
    let j = i + 1;
    if (it.kind === 'glyph') {
      if (it.joins) while (j < items.length && sameGlyph(it, items[j]!)) j++;
      out += glyphs(items.slice(i, j) as Glyph[]);
    } else if (it.kind === 'dot') {
      while (j < items.length && items[j]!.kind === 'dot' && (items[j] as Dot).key === it.key) j++;
      out += dots(items.slice(i, j) as Dot[]);
    } else {
      while (j < items.length && items[j]!.kind === 'rule' && (items[j] as Rule).key === it.key) j++;
      out += rules(items.slice(i, j) as Rule[]);
    }
    i = j;
  }
  return out;
}
const sameGlyph = (a: Glyph, b: Item) => b.kind === 'glyph' && b.joins && b.key === a.key;

const MERGE_DOTS = new Set(['cx', 'cy', 'r']);
const MERGE_RULES = new Set(['x1', 'y1', 'x2', 'y2']);

/**
 * The engine's drawing of a page, made safe, local and small (see above). `prefix` is the page's own, for its ids:
 * letters, digits and hyphens. `picture` takes the pictures out of the drawing, where they are to be fetched apart.
 */
export function cleanPageSvg(svg: string, prefix: string, picture?: Picture): CleanPage {
  const fonts: Record<string, string[]> = {};
  const items: Item[] = [];
  /** Elements open, as written: kept (with where their items start), unwrapped, or dropped with all they hold. */
  const open: { name: string; how: 'keep' | 'unwrap'; at: number }[] = [];
  let dropped = 0;
  let inText = 0;
  let i = 0;
  const raw = (s: string) => {
    const last = items[items.length - 1];
    if (last?.kind === 'raw' && !last.start) last.s += s;
    else items.push({ kind: 'raw', s });
  };
  while (i < svg.length) {
    const lt = svg.indexOf('<', i);
    const text = svg.slice(i, lt < 0 ? svg.length : lt);
    // Text is the letters of a text element; between elements it is the engine's line breaks.
    if (text && !dropped && inText) raw(text.replace(/&(?!(?:#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);)/gi, '&amp;'));
    if (lt < 0) break;
    if (svg.startsWith('<!--', lt)) {
      const end = svg.indexOf('-->', lt + 4);
      i = end < 0 ? svg.length : end + 3;
      continue;
    }
    if (svg.startsWith('<![CDATA[', lt)) {
      const end = svg.indexOf(']]>', lt + 9);
      i = end < 0 ? svg.length : end + 3;
      continue;
    }
    if (svg.startsWith('<?', lt) || svg.startsWith('<!', lt)) {
      const end = svg.indexOf('>', lt + 2);
      i = end < 0 ? svg.length : end + 1;
      continue;
    }
    TAG.lastIndex = lt;
    const m = TAG.exec(svg);
    if (!m) {
      // A '<' that opens nothing: the engine escapes its text, so it is not the engine's; it is left out.
      i = lt + 1;
      continue;
    }
    i = TAG.lastIndex;
    const [, closing, name = '', rawAttrs = '', selfClosing] = m;
    if (closing) {
      if (dropped) {
        dropped--;
        continue;
      }
      // Well-formed input closes what is open last; anything else closes nothing.
      const top = open[open.length - 1];
      if (!top || top.name !== name) continue;
      open.pop();
      if (top.how === 'unwrap') continue;
      if (name === 'text' || name === 'tspan' || name === 'textPath') inText--;
      // A text element holding one run of letters: a glyph, to be joined with its neighbours.
      const start = items[top.at];
      const body = items[top.at + 1];
      if (
        name === 'text' &&
        start?.kind === 'raw' &&
        start.s.startsWith('<text') &&
        items.length === top.at + 2 &&
        body?.kind === 'raw' &&
        !body.s.includes('<')
      ) {
        const g = glyphOf(attrsOf(start.s.slice(5, -1)), body.s);
        if (g) {
          items.splice(top.at, 2, g);
          continue;
        }
      }
      raw(`</${name}>`);
      continue;
    }
    if (dropped) {
      if (!selfClosing) dropped++;
      continue;
    }
    if (UNWRAP.has(name)) {
      if (!selfClosing) open.push({ name, how: 'unwrap', at: items.length });
      continue;
    }
    if (!KEEP.has(name)) {
      if (!selfClosing) dropped = 1;
      continue;
    }
    let attrs = cleanAttrs(name, attrsOf(rawAttrs), prefix, fonts, picture);
    if (name === 'svg' && open.length === 0) {
      // The outer frame: its size is the reader's to set; its drawing keeps its own coordinates.
      attrs = attrs.filter(([n]) => n !== 'width' && n !== 'height' && n !== 'x' && n !== 'y');
      if (!attrs.some(([n]) => n === 'xmlns')) attrs.unshift(['xmlns', 'http://www.w3.org/2000/svg']);
    }
    if (selfClosing) {
      const plain = !attrs.some(([n]) => n === 'id' || n === 'class' || n.startsWith('marker'));
      if (name === 'circle' && plain) {
        const [cx, cy, r] = [num(attrs, 'cx'), num(attrs, 'cy'), num(attrs, 'r')];
        if (cx !== undefined && cy !== undefined && r !== undefined && r > 0) {
          const rest = attrs.filter(([n]) => !MERGE_DOTS.has(n));
          items.push({ kind: 'dot', cx, cy, r, rest, key: `${r}\u0002${keyOf(rest)}` });
          continue;
        }
      }
      if (name === 'line' && plain) {
        const [x1, y1, x2, y2] = [num(attrs, 'x1'), num(attrs, 'y1'), num(attrs, 'x2'), num(attrs, 'y2')];
        if (x1 !== undefined && y1 !== undefined && x2 !== undefined && y2 !== undefined) {
          const rest = attrs.filter(([n]) => !MERGE_RULES.has(n));
          items.push({ kind: 'rule', x1, y1, x2, y2, rest, key: keyOf(rest) });
          continue;
        }
      }
      raw(`<${name}${render(attrs)}/>`);
      continue;
    }
    open.push({ name, how: 'keep', at: items.length });
    if (name === 'text' || name === 'tspan' || name === 'textPath') inText++;
    items.push({ kind: 'raw', s: `<${name}${render(attrs)}>`, start: true });
  }
  // Whatever the input left open is closed, so the page is whole.
  for (let k = open.length - 1; k >= 0; k--) if (open[k]!.how === 'keep') raw(`</${open[k]!.name}>`);
  return { svg: write(items), fonts };
}
