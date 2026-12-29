/**
 * A table of contents, as what tells the parts of the text from everything that looks like one.
 *
 * A handbook heads its parts any way it likes: a number and a name in a drawn table, a line in large print, a chapter
 * named on a page of its own. Its examples are full of numbered lines that head nothing ("1. 행사 개요" in a sample
 * letter), and it quotes articles and prints the forms of rules. By the look of its lines a guide of 300 pages came to
 * a few parts named after its examples, and all that followed the first form printed in it stood under that form's
 * number. What the parts are, the book says itself, on its first pages: read there, each is looked for in the text, in
 * the order they are listed.
 *
 * It is used where it holds: most of what it lists stands in the text on a line of its own, in that order. Pure.
 */
import type { Line } from '../parse/types.ts';
import { ARTICLE } from './grammar.ts';

/** A part the contents list. */
export interface Listed {
  /** As listed, without its page: "1. 문서의 개요". */
  name: string;
  /** Its letters and figures, with its number and without. */
  whole: string;
  bare: string;
  /** Its number's: "제1장" is 1, "Ⅲ." is 3. */
  number?: string;
  /** How its number is written: what tells a chapter from a section of it. */
  style: string;
  /** How deep it lies, from 1. */
  level: number;
  /** The line that lists it. */
  line: number;
}

const letters = (t: string): string =>
  t
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase();

/** What stands over the contents, alone on its line or in its cell. */
const MARKER = /^[<〈［[「『【\s]*(?:목\s*차|차\s*례|contents|table\s+of\s+contents)[>〉］\]」』】\s]*$/i;
/** An entry: a name, what fills the line, and the page. */
const ENTRY =
  /^(\S.{0,118}?\S)(?:\s*[·.․‥…•ㆍ･_-]{2,}\s*|\s+)[-–]?\s*(\d{1,4}|\d{1,3}\s*[-–]\s*\d{1,3}|[ivxlc]{1,6})\s*[-–]?$/i;
/** An entry whose line is filled with dots: contents wherever it stands, whether a title is over it or not. */
const FILLED = /(?:[…‥]\s*){2,}|[·.․•ㆍ･_]{4,}/;
/** Such lines that are contents by themselves, and the lines from the first of them they stand in: chapters are named between. */
const FILLED_LEAST = 3;
const FILLED_IN = 5;
const LEADERS = /[·.․‥…•ㆍ･_\s-]+$/;
/** Lines between two entries that are none (a page's running head, a chapter named without its page), at the most. */
const BETWEEN = 4;
/** Lines over the first of them that may name its chapter. */
const ABOVE = 2;
/** Entries that make contents, and the share of them that has to be found in the text. */
const LEAST = 5;
const HOLDS = 0.6;
/** A part's name, with what its brackets add, at the most. */
const NAME_MOST = 160;
/** The contents stand in the first lines of a text. */
const WITHIN = 700;

const ROMAN = 'ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫ';
const LETTERS = '가나다라마바사아자차카타파하';
const LATIN: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100 };
const ofLatin = (t: string) =>
  [...t].reduce((n, c, i, all) => n + (LATIN[c]! < (LATIN[all[i + 1]!] ?? 0) ? -LATIN[c]! : LATIN[c]!), 0);

/** The number a heading opens with: how it is written, which it is, and what is left of the line. */
export function numbering(line: string): { style: string; number?: string; rest: string } {
  const t = line.trim();
  const as = (style: string, m: RegExpExecArray, number: string | number) => ({
    style,
    number: String(number),
    rest: t.slice(m[0].length).trim(),
  });
  let m = /^(?:제\s*)?(\d{1,3})\s*([편부장절관과])(?![가-힣])\s*[.:|]?/.exec(t);
  if (m) return as(m[2]!, m, Number(m[1]));
  m = /^(?:chapter|part|section|book|volume)\s+(?:(\d{1,3})|([IVXLC]{1,7}))(?![\p{L}\p{N}])\s*[.:]?/iu.exec(t);
  if (m) return as(m[0].slice(0, 4).toLowerCase(), m, m[1] ? Number(m[1]) : ofLatin(m[2]!.toUpperCase()));
  m = /^([ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫ])\s*[.)]?/.exec(t);
  if (m) return as('Ⅰ', m, ROMAN.indexOf(m[1]!) + 1);
  m = /^([IVXL]{1,6})(?:\s*[.)]\s*|\s+)(?=\S)/.exec(t);
  if (m) return as('Ⅰ', m, ofLatin(m[1]!));
  m = /^(\d{1,2}(?:[.-]\d{1,2}){1,4})\s*[.)]?(?=\s|[가-힣])/.exec(t);
  if (m) return as('1.'.repeat(m[1]!.split(/[.-]/).length), m, m[1]!.replace(/-/g, '.'));
  m = /^\(\s*(\d{1,2})\s*\)/.exec(t) ?? /^(\d{1,2})\s*\)/.exec(t);
  if (m) return as(m[0].startsWith('(') ? '(1)' : '1)', m, Number(m[1]));
  m = /^(\d{1,3})(?:\s*\.\s*|\s+)(?=\D)/.exec(t);
  if (m) return as('1.', m, Number(m[1]));
  m = /^([가나다라마바사아자차카타파하])\s*([.)])/.exec(t);
  if (m) return as(`가${m[2]}`, m, LETTERS.indexOf(m[1]!) + 1);
  m = /^([□■◆◇●○▪▶◎❍ㅇ·•-])\s*/.exec(t);
  if (m) return { style: m[1]!, rest: t.slice(m[0].length).trim() };
  return { style: '', rest: t };
}

/** What a line says, a row of a table read across: each cell once. */
const said = (l: Line): string =>
  l.table
    ? [
        ...new Set(
          l.text
            .split('|')
            .map((c) => c.trim())
            .filter(Boolean),
        ),
      ].join(' ')
    : l.text.trim();

/** A name without what it adds in brackets at its end, whether they are closed on the same line or not. */
const withoutAside = (t: string): string => t.replace(/\s*[(（][^()（）]*[)）]?\s*$/, '');

/** A page as a number that goes up: "3-12", the twelfth page of the third chapter, comes after "2-40". */
const pageOf = (t: string): number => {
  const [a, b] = t.split(/\s*[-–]\s*/).map(Number);
  if (b) return a! * 1000 + b;
  // A roman numeral is no number here: it says nothing of the order.
  return Number.isNaN(a) ? 0 : a!;
};
/** Pages between two entries, at the most: a line of the text that ends in a year is none. */
const PAGES_ON = 200;
/** Whether a page may be the next entry's: no earlier than the last one's, and not far beyond it. */
const goesOn = (last: number, page: number): boolean =>
  !page ||
  (page >= last &&
    (page - last <= PAGES_ON || (page >= 1000 && Math.floor(page / 1000) <= Math.floor(last / 1000) + 2)));

/** The contents of a text: what they list, and the lines they take up; nothing where it has none. */
export function contentsOf(lines: readonly Line[]): { listed: Listed[]; lines: Set<number> } | undefined {
  const at = new Set<number>();
  const found: Array<{ line: number; name: string }> = [];
  const filled = (i: number): boolean => {
    const l = lines[i];
    if (!l || l.figure || at.has(i)) return false;
    const t = said(l);
    return FILLED.test(t) && ENTRY.test(t);
  };
  const filledFrom = (i: number): number => Array.from({ length: FILLED_IN }, (_, k) => i + k).filter(filled).length;
  for (let i = 0; i < Math.min(lines.length, WITHIN); i++) {
    if (lines[i]!.figure || at.has(i)) continue;
    const marked = MARKER.test(said(lines[i]!));
    if (!marked && !(filled(i) && filledFrom(i) >= FILLED_LEAST)) continue;
    const run: Array<{ line: number; name: string }> = [];
    // Contents of several pages have their title over each.
    const again: number[] = [];
    // A chapter named without its page, over the sections that have theirs: listed as they are.
    let open: Array<{ line: number; name: string }> = [];
    let last = 0;
    let between = 0;
    // With no title over them, the chapter that the first of them is in is named right above.
    for (let k = marked ? i + 1 : Math.max(0, i - ABOVE); k < lines.length && between <= BETWEEN; k++) {
      const t = lines[k]!.figure ? '' : said(lines[k]!);
      if (!t || at.has(k)) continue;
      if (MARKER.test(t)) {
        again.push(k);
        between = 0;
        continue;
      }
      const m = ENTRY.exec(t);
      const page = m ? pageOf(m[2]!) : 0;
      const name = (m?.[1] ?? '').replace(LEADERS, '').trim();
      if (
        !m ||
        !(/\p{L}{2}|\p{L}\s\p{L}/u.test(name) || (/\p{L}/u.test(name) && numbering(name).number)) ||
        !goesOn(last, page)
      ) {
        between++;
        if (t.length <= 60 && numbering(t).number) open.push({ line: k, name: t });
        continue;
      }
      between = 0;
      if (page) last = page;
      run.push(...open, { line: k, name });
      open = [];
    }
    if (run.length < 2) continue;
    for (const k of marked ? [i, ...again] : again) at.add(k);
    for (const e of run) {
      at.add(e.line);
      found.push(e);
    }
  }
  if (found.length < LEAST) return undefined;
  // Each kind of number lies under the one it first came after, until that one is written again.
  const under: string[] = [];
  const listed = found.map(({ line, name }): Listed => {
    const { style, number, rest } = numbering(name);
    const known = under.indexOf(style);
    // What has no number ("머리말", "부록") is a part of the whole.
    if (!style) under.length = 0;
    else if (known >= 0) under.length = known + 1;
    else under.push(style);
    return {
      name: name.replace(/\s+/g, ' '),
      whole: letters(name),
      bare: letters(rest),
      ...(number ? { number } : {}),
      style,
      level: Math.max(1, under.length),
      line,
    };
  });
  return { listed, lines: at };
}

/** A line of the text that may be the heading a part was listed by. */
interface Place {
  /** The first and the last line of it. */
  from: number;
  to: number;
  entry: number;
}

/** Whether a line says no more than the name of a part, and which it may be. */
function placesOf(lines: readonly Line[], listed: Listed[], skip: Set<number>): Place[] {
  const by = new Map<string, number[]>();
  const add = (key: string, k: number) => {
    if (key.length >= 2) by.set(key, [...(by.get(key) ?? []), k]);
  };
  for (const [k, e] of listed.entries())
    for (const key of new Set([e.whole, e.bare, letters(withoutAside(e.name))])) add(key, k);
  const out: Place[] = [];
  const alone = (i: number) => !lines[i]!.table || (!lines[i - 1]?.table && !lines[i + 1]?.table) || onlyRow(lines, i);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (skip.has(i) || l.figure || !l.text.trim() || !alone(i)) continue;
    const one = said(l);
    const next = lines[i + 1];
    // A long name set over two lines is one.
    const two =
      next && !skip.has(i + 1) && !l.table && !next.table && !next.figure && next.page === l.page
        ? `${one} ${next.text.trim()}`
        : undefined;
    for (const [text, to] of [
      [one, i],
      [two, i + 1],
    ] as const) {
      if (!text || text.length > NAME_MOST) continue;
      const own = numbering(text);
      // "나. 기능 요구사항(System Function Requirement)" is listed without what its brackets add.
      const main = letters(withoutAside(text));
      const keys = [letters(text), letters(own.rest), ...(own.number ? [main] : [])];
      const key = keys[0]!;
      let taken = false;
      for (const entry of new Set(keys.flatMap((k) => by.get(k) ?? []))) {
        const e = listed[entry]!;
        // Named alike under another number ("2. 개요" for "1. 개요") it is another part.
        if (key !== e.whole && own.number && e.number && own.number !== e.number) continue;
        if (key !== e.whole && main === e.whole && own.style !== e.style) continue;
        // "개요" alone, of a part that has a number, is said of anything.
        if (key !== e.whole && !own.number && e.number && e.bare.length < 4 && !l.table && (l.scale ?? 1) < 1.1)
          continue;
        out.push({ from: i, to, entry });
        taken = true;
      }
      if (taken) break;
    }
  }
  return out;
}

const onlyRow = (lines: readonly Line[], i: number): boolean =>
  (!lines[i - 1]?.table || !!lines[i]!.begins) && (!lines[i + 1]?.table || !!lines[i + 1]!.begins);

/** An entry of a list of names and their pages: numbered, and ending in a page. */
const lists = (t: string): boolean => {
  const m = ENTRY.exec(t.trim());
  return !!m && pageOf(m[2]!) > 0 && !!numbering(m[1]!).number;
};

/** Letters of text that show a heading heads something. */
const SAYS = 15;
/** Lines looked at for it. */
const LOOK = 12;

/**
 * Where each part stands. The pages between the parts of a book name them again: a divider lists what its chapter
 * holds, and a running head the chapter itself. A place is a part's own where text follows it before the next part of
 * its level is named; of several the first after the part before it.
 */
function placed(lines: readonly Line[], listed: Listed[], skip: Set<number>): Map<number, Place> {
  const places = placesOf(lines, listed, skip);
  const levelAt = new Map<number, number[]>();
  for (const p of places) levelAt.set(p.from, [...(levelAt.get(p.from) ?? []), listed[p.entry]!.level]);
  /** Whether what follows a place is its own: text, or a part under it, before one beside it or above it. */
  const heads = (p: Place): boolean => {
    for (let i = p.to + 1; i < Math.min(lines.length, p.to + 1 + LOOK); i++) {
      const levels = levelAt.get(i);
      if (levels) return Math.min(...levels) > listed[p.entry]!.level;
      const l = lines[i]!;
      // What goes on by listing names and their pages is a list: the questions of a chapter, before the chapter.
      if (!l.table && !l.figure && lists(l.text)) continue;
      if (l.figure || l.table || l.text.replace(/[^\p{L}]/gu, '').length >= SAYS) return true;
    }
    return false;
  };
  // The longest run of parts in the order they are listed, each at a place of its own.
  const good = places.filter(heads);
  const best: Array<{ n: number; before: number }> = [];
  for (const [i, p] of good.entries()) {
    let n = 1;
    let before = -1;
    for (let k = 0; k < i; k++) {
      const q = good[k]!;
      if (q.entry < p.entry && q.to < p.from && best[k]!.n + 1 > n) {
        n = best[k]!.n + 1;
        before = k;
      }
    }
    best.push({ n, before });
  }
  const out = new Map<number, Place>();
  let at = best.reduce((m, b, i) => (m === -1 || b.n > best[m]!.n ? i : m), -1);
  while (at !== -1) {
    out.set(good[at]!.entry, good[at]!);
    at = best[at]!.before;
  }
  return out;
}

export interface Outlined {
  /** The text without its contents, the lines that head the listed parts marked with how deep they lie. */
  lines: Line[];
  /** Those lines, in order. */
  heads: Line[];
  /** The ways the listed parts are numbered: a line numbered so and not listed heads nothing. */
  styles: Set<string>;
}

/**
 * A text by its own contents; nothing where it has none, where they list articles (a rule has a grammar of its own),
 * where the file marks its headings itself, or where what they list is not found in the text.
 */
export function byContents(lines: readonly Line[]): Outlined | undefined {
  const contents = contentsOf(lines);
  if (!contents) return undefined;
  const { listed } = contents;
  if (listed.filter((e) => ARTICLE.test(e.name)).length >= listed.length * 0.2) return undefined;
  const at = placed(lines, listed, contents.lines);
  if (at.size < LEAST || at.size < listed.length * HOLDS) return undefined;
  if ([...at.values()].filter((p) => lines[p.from]!.heading).length >= at.size * HOLDS) return undefined;
  const headAt = new Map([...at.values()].map((p) => [p.from, p]));
  const inHead = new Set([...at.values()].flatMap((p) => (p.to > p.from ? [p.to] : [])));
  // What the contents alone say stays: a part that the text has nowhere.
  const text = letters(
    lines
      .filter((l, i) => !contents.lines.has(i) && !l.figure)
      .map((l) => l.text)
      .join('\n'),
  );
  const only = new Set(listed.filter((e, k) => !at.has(k) && !text.includes(e.bare)).map((e) => e.line));
  const heads: Line[] = [];
  const out = lines.flatMap((l, i): Line[] => {
    if (inHead.has(i) || (contents.lines.has(i) && !only.has(i))) return [];
    const p = headAt.get(i);
    if (!p) return [l];
    const e = listed[p.entry]!;
    // A drawn heading is a line like any other: its number and its name.
    const { table: _t, begins: _b, ...line } = l;
    const head: Line = { ...line, text: l.table || p.to > p.from ? e.name : l.text.trim(), heading: e.level };
    heads.push(head);
    return [head];
  });
  return { lines: out, heads, styles: new Set(listed.map((e) => e.style).filter(Boolean)) };
}
