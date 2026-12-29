/**
 * A text without any marks of its own: a book, a memo, the plain body of a mail, an old standard typed in columns.
 *
 * All it has to say how it is built is how it is laid out: where its lines end, what is left empty between them, how far
 * they are set in. Read line by line, a paragraph broken at the seventieth letter was seven lines, no heading was known
 * for one, and a table was words with gaps. So its lines are told by its own measure: a line ended where the first word
 * of the next would not have fitted goes on in it, and what is set apart from the paragraphs around it, underlined, or
 * set out further than they are, is their heading.
 */
import { ARTICLE, opensItem } from '../segment/grammar.ts';
import { joinWrapped } from '../util/wrapped.ts';
import { chatLines, STAMPED } from './chat.ts';
import { decodeText, splitLines } from './encoding.ts';
import { rowLine } from './table.ts';
import type { Line, ParsedFile } from './types.ts';

interface Row {
  text: string;
  /** Columns it is set in by, and where it ends; a CJK letter takes two. */
  indent: number;
  end: number;
  /** Empty lines above it. */
  gap: number;
  /** The sheet it is printed on, where the text has page breaks. */
  sheet: number;
}

const TAB = 8;
/** Lines that go on in the next, at the least, and their share of those that could, for a text to be broken at a measure. */
const WRAPPED_LEAST = 4;
const WRAPPED_SHARE = 0.55;
/** A measure lines are broken at: narrower is a column of names, wider no line was broken for. */
const MEASURE = [30, 140] as const;
/** The measure is where all but the odd line end, of so many before and after. */
const MEASURE_AT = 0.97;
const AROUND = 25;
/** A line that was broken takes up this share of the measure; one that its writer broke by hand, before a word that would have fitted, this. */
const BROKEN_WIDTH = 0.5;
const BY_HAND = 0.75;
/** Of the lines that go on, this share was broken at the measure itself. */
const AT_MEASURE = 0.4;
/** Of the lines that go on, no more than this share end with a sentence. */
const ENDS_DONE = 0.5;
/** A text broken between words leaves room for a letter and more at the end of this share of its lines; one broken anywhere fills them. */
const ROOM_LEFT = 0.25;
/** Sheets with one line at their head or foot, for it to be the sheet's: this many, and this share of them. */
const SHEETS_LEAST = 3;
const SHEETS_SHARE = 0.5;
/** The lines at the edge of a sheet that may be printed over every one. */
const EDGE = 2;
/** A heading takes this many lines and letters at the most. */
const HEAD_LINES = 3;
const HEAD_CHARS = 100;
/** More headings than this for each block of text: a list, a form, a poem. */
const CROWDED = 0.45;
/** A heading is set out this much further than the text under it. */
const SET_OUT = 2;
/** Rows of a table set in columns, at the least, and the share of them that fill two cells or more. */
const ROWS_LEAST = 3;
const ROWS_FILLED = 0.8;
/** Rows a box of marks has at the least. */
const BOX_ROWS = 3;

const wide = (s: string): number =>
  [...s].reduce(
    (n, c) => n + (/[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uff60]/.test(c) ? 2 : 1),
    0,
  );
const letters = (s: string): number => s.match(/\p{L}/gu)?.length ?? 0;
const SENTENCE_END = /[.!?:;,。]["'”’)\]]*$/;
/** A line that ends so ended on purpose, however wide it is; one that ends in a comma did not. */
const SENTENCE_DONE = /[.!?:。]["'”’)\]]*$/;
const RULE = /^([=\-~^*_+#─━═"])(?:\s?\1){2,}$/;
const GAP = /\S(?: {3,}|\t+)\S/;
/** A part named by its number, its name on the same line or on the next: "CHAPTER IV.", "Part 2", "제3장". */
const NUMBERED_PART =
  /^(?:(chapter|part|book|act|volume|section|article)\s+(?:\d{1,3}|[IVXLC]{1,7}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b|제\s*\d{1,3}\s*([편부장절])|第\s*[〇一二三四五六七八九十百\d]{1,6}\s*([編编篇部卷巻章節节回話话]))\s*[.:]?/i;
/** Which of those holds which. */
const PARTS = [
  'volume',
  '巻',
  '卷',
  'book',
  '編',
  '编',
  '篇',
  '편',
  'part',
  '部',
  '부',
  'act',
  'article',
  'chapter',
  '章',
  '장',
  '回',
  '話',
  '话',
  'section',
  '節',
  '节',
  '절',
];
/** A name of a part is this long at the most, for its full stop to be its own ("Section 1 -- Definitions."). */
const PART_NAMED = 70;
/** In a block of text this share of its lines goes on in the next: then the short one among them does. */
const GOES_ON = 0.6;
const DECIMAL = /^(\d{1,2}(?:\.\d{1,2}){0,4})\.?\s+\S/;
const PAGE_FOOT = /(?:\[\s*page\s+\d+\s*\]|^\s*-\s*\d{1,4}\s*-)\s*$/i;

function rowsOf(text: string): Row[] {
  const rows: Row[] = [];
  text.split('\f').forEach((sheet, n) => {
    let gap = rows.length ? 1 : 0;
    for (const raw of splitLines(sheet)) {
      let line = '';
      for (const c of raw.replace(/\s+$/, '')) line += c === '\t' ? ' '.repeat(TAB - (wide(line) % TAB)) : c;
      if (!line.trim()) {
        gap++;
        continue;
      }
      const said = line.trimStart();
      rows.push({ text: said, indent: line.length - said.length, end: wide(line), gap, sheet: n });
      gap = 0;
    }
  });
  return rows;
}

/** The rows without what is printed at the head and foot of every sheet: whose text it is, and the page. */
function withoutRunning(rows: Row[]): Row[] {
  const key = (r: Row) => r.text.replace(/\d+/g, '#').replace(/\s+/g, ' ');
  const sheets = new Map<number, Row[]>();
  for (const r of rows) (sheets.get(r.sheet) ?? sheets.set(r.sheet, []).get(r.sheet)!).push(r);
  const drop = new Set<Row>();
  if (sheets.size >= SHEETS_LEAST) {
    const times = new Map<string, number>();
    const edges = [...sheets.values()].map((own) => new Set([...own.slice(0, EDGE), ...own.slice(-EDGE)]));
    for (const own of edges) for (const k of new Set([...own].map(key))) times.set(k, (times.get(k) ?? 0) + 1);
    const least = Math.max(SHEETS_LEAST, sheets.size * SHEETS_SHARE);
    for (const own of edges) for (const r of own) if ((times.get(key(r)) ?? 0) >= least) drop.add(r);
  } else {
    // The breaks are gone, and the feet still say their pages; what stands under each of them is the next one's head.
    const feet = rows.flatMap((r, i) => (PAGE_FOOT.test(r.text) ? [i] : []));
    if (feet.length >= SHEETS_LEAST) {
      const heads = feet.flatMap((i) => (rows[i + 1] ? [key(rows[i + 1]!)] : []));
      for (const i of feet) {
        drop.add(rows[i]!);
        const next = rows[i + 1];
        if (next && heads.filter((k) => k === key(next)).length >= SHEETS_LEAST) drop.add(next);
      }
    }
  }
  if (!drop.size) return rows;
  const out: Row[] = [];
  let cut = false;
  for (const r of rows) {
    if (drop.has(r)) {
      cut = true;
      continue;
    }
    // A sentence goes on over the break of a page.
    const before = out.at(-1);
    const goesOn = cut && before && !SENTENCE_END.test(before.text) && /^[\p{Ll}가-힣]/u.test(r.text);
    out.push(cut ? { ...r, gap: goesOn ? 0 : Math.max(1, r.gap) } : r);
    cut = false;
  }
  return out;
}

/** What is set in a box of marks ("* 6. No warranty *") without them: rows one under another that all begin and end with the same. */
function unboxed(rows: Row[]): Row[] {
  const out: Row[] = [];
  for (let from = 0; from < rows.length; ) {
    const mark = /^([*#])(?:\s.*\s|\s*|\1*)\1$/.exec(rows[from]!.text)?.[1];
    let to = from + 1;
    while (mark && to < rows.length && rows[to]!.text.startsWith(mark) && rows[to]!.text.endsWith(mark)) to++;
    if (!mark || to - from < BOX_ROWS) {
      out.push(...rows.slice(from, to));
      from = to;
      continue;
    }
    let gap = rows[from]!.gap;
    for (const r of rows.slice(from, to)) {
      const inner = r.text.slice(1, -1);
      const said = inner.trim();
      if (!said || RULE.test(said)) {
        gap++;
        continue;
      }
      const indent = r.indent + 1 + (inner.length - inner.trimStart().length);
      out.push({ ...r, text: said, indent, end: indent + wide(said), gap });
      gap = 0;
    }
    if (rows[to]) rows[to] = { ...rows[to]!, gap: Math.max(1, rows[to]!.gap) };
    from = to;
  }
  return out;
}

/** The rows one under another with nothing between. */
function blocksOf(rows: Row[]): Row[][] {
  const blocks: Row[][] = [];
  for (const r of rows)
    if (r.gap || !blocks.length) blocks.push([r]);
    else blocks.at(-1)!.push(r);
  return blocks;
}

/** A table drawn with signs ("| a | b |" between "+---+"), or set in columns with room between them; undefined for text. */
function tableOf(block: Row[]): string[][] | undefined {
  const drawn = block.filter((r) => /^[|│┃].*[|│┃]$/.test(r.text));
  const rules = block.filter((r) => /^[+|├┌└┬┴┼┤┐┘─━═\-:= ]+$/.test(r.text) && /[-─━═=]{3}/.test(r.text));
  if (drawn.length >= 2 && drawn.length + rules.length >= block.length * 0.9)
    return drawn
      .filter((r) => !rules.includes(r))
      .map((r) =>
        r.text
          .slice(1, -1)
          .split(/[|│┃]/)
          .map((c) => c.trim()),
      );
  const rows = block.filter((r) => !RULE.test(r.text.replace(/\s+/g, '')));
  if (rows.length < ROWS_LEAST || rows.filter((r) => GAP.test(r.text)).length < rows.length * ROWS_FILLED)
    return undefined;
  // Where every row leaves room: the columns stand between.
  const cells = rows.map((r) => {
    const at: string[] = Array(r.indent).fill(' ');
    for (const c of r.text) {
      at.push(c);
      if (wide(c) === 2) at.push('');
    }
    return at;
  });
  const width = Math.max(...cells.map((c) => c.length));
  const free = Array.from({ length: width }, (_, x) => cells.every((c) => (c[x] ?? ' ') === ' '));
  const cuts: number[] = [];
  for (let x = 0; x < width; ) {
    if (!free[x]) {
      x++;
      continue;
    }
    let to = x;
    while (to < width && free[to]) to++;
    if (x > 0 && to < width && to - x >= 2) cuts.push(to);
    x = to;
  }
  if (!cuts.length) return undefined;
  const out = cells.map((c) =>
    [0, ...cuts].map((from, k) =>
      c
        .slice(from, cuts[k] ?? width)
        .join('')
        .replace(/\s+/g, ' ')
        .trim(),
    ),
  );
  return out.filter((r) => r.filter(Boolean).length >= 2).length >= out.length * ROWS_FILLED ? out : undefined;
}

interface Broken {
  /** The rows that go on in the next. */
  goesOn: Set<Row>;
  measure?: number;
  /** Between words only, as a program breaks lines that knows them; else anywhere, and a break may be inside a word. */
  between: boolean;
}

/** Whether a row opens an item, an entry with its time (a log), or an article of a rule after the end of a sentence ("제2조(직무) …"; not "제2조(직무)에 따라" in the middle of one). */
const opensAfter = (above: Row, r: Row): boolean =>
  opensItem(r.text) || STAMPED.test(r.text) || (ARTICLE.test(r.text) && SENTENCE_DONE.test(above.text));

/** Which rows go on in the next: the text is broken at a measure, and the next one's first word would not have fitted. */
function brokenAt(rows: Row[], text: ReadonlySet<Row>): Broken {
  const whole: Broken = { goesOn: new Set(), between: false };
  const own = rows.filter((r, i) => text.has(r) && (!r.gap || rows[i + 1]?.gap === 0));
  const ends = own.map((r) => r.end).sort((a, b) => a - b);
  const measure = ends[Math.min(ends.length - 1, Math.floor(ends.length * MEASURE_AT))] ?? 0;
  if (measure < MEASURE[0] || measure > MEASURE[1]) return whole;
  // What was put together of several is not all of one measure: a line is told by those around it.
  const near = new Map(
    own.map((r, k) => {
      const around = own.slice(Math.max(0, k - AROUND), k + AROUND + 1).map((x) => x.end);
      around.sort((a, b) => a - b);
      return [r, Math.max(MEASURE[0], around[Math.floor((around.length - 1) * MEASURE_AT)]!)] as const;
    }),
  );
  const at = (r: Row) => near.get(r) ?? measure;
  const goesOn = new Set<Row>();
  let could = 0;
  let strict = 0;
  for (const [i, r] of rows.entries()) {
    const next = rows[i + 1];
    if (!next || next.gap || !text.has(r) || !text.has(next) || RULE.test(next.text) || opensAfter(r, next)) continue;
    could++;
    const word = next.text.split(' ', 1)[0]!;
    const full = r.end + 1 + wide(word) > at(r) && r.end - r.indent >= at(r) * BROKEN_WIDTH;
    if (full) strict++;
    if (full || (r.end - r.indent >= at(r) * BY_HAND && !SENTENCE_DONE.test(r.text))) goesOn.add(r);
  }
  // A line its writer broke early stands in a paragraph all the same.
  for (let from = 0; from < rows.length; ) {
    let to = from + 1;
    while (to < rows.length && !rows[to]!.gap) to++;
    const lines = rows.slice(from, to - 1);
    if (lines.filter((r) => goesOn.has(r)).length >= Math.max(2, lines.length * GOES_ON))
      lines.forEach((r, k) => {
        const next = rows[from + k + 1]!;
        if (!text.has(r) || !text.has(next) || SENTENCE_DONE.test(r.text) || opensAfter(r, next)) return;
        if (r.end - r.indent < at(r) * BROKEN_WIDTH) return;
        if (!RULE.test(next.text) && !RULE.test(r.text)) goesOn.add(r);
      });
    from = to;
  }
  if (goesOn.size < Math.max(WRAPPED_LEAST, could * WRAPPED_SHARE) || strict < goesOn.size * AT_MEASURE) return whole;
  // Lines that mostly end where a sentence ends are paragraphs a line each, however alike in length: text broken at a
  // measure breaks in the middle of its sentences.
  if ([...goesOn].filter((r) => SENTENCE_DONE.test(r.text)).length > goesOn.size * ENDS_DONE) return whole;
  const room = [...goesOn].filter((r) => r.end < at(r) - 2).length;
  return { goesOn, measure, between: room >= goesOn.size * ROOM_LEFT };
}

interface Head {
  level: number;
  text: string;
  /** Rows of its block it takes: the text may begin right under it, where a rule is drawn between. */
  rows: number;
}

/** The headings of a text, by the block each is at the top of. */
function headsOf(
  blocks: Row[][],
  isText: (block: Row[]) => boolean,
  measure: number | undefined,
  ruledOnly: boolean,
): Map<number, Head> {
  const heads = new Map<number, Head>();
  // A rule's articles are its headings, and it has a grammar of its own (segment/segmenter.ts).
  if (blocks.flat().filter((r) => ARTICLE.test(r.text)).length >= 3) return heads;
  const marks: string[] = [];
  const said = (rows: Row[]) => rows.map((r) => r.text.replace(/\s+/g, ' ')).join(' ');
  const nameable = (t: string) =>
    letters(t) >= Math.max(2, t.replace(/\s/g, '').length * 0.5) &&
    t.length <= HEAD_CHARS &&
    !GAP.test(t) &&
    !RULE.test(t);
  /** "Section 1 -- Definitions." and no more: the name of a part, though a full stop ends it, or it takes two lines. */
  const namesPart = (block: Row[]) =>
    NUMBERED_PART.test(block[0]!.text) &&
    (block.length === 1
      ? block[0]!.text.length <= PART_NAMED
      : block.length === 2 && nameable(said(block)) && !SENTENCE_END.test(block[1]!.text));
  blocks.forEach((block, i) => {
    const [first, second] = block;
    if (!first || !second || !RULE.test(second.text) || !nameable(first.text)) return;
    if (second.end - second.indent < (first.end - first.indent) * 0.5 || Math.abs(first.indent - second.indent) > TAB)
      return;
    const mark = second.text[0]!;
    if (!marks.includes(mark)) marks.push(mark);
    heads.set(i, { level: marks.indexOf(mark) + 1, text: said([first]), rows: 2 });
  });
  if (heads.size || ruledOnly) return heads;
  const texts = blocks.filter(isText);
  if (texts.length < 3) return heads;
  const gaps = new Map<number, number>();
  for (const [first] of blocks.slice(1)) gaps.set(first!.gap, (gaps.get(first!.gap) ?? 0) + 1);
  const usual = [...gaps].sort((a, b) => b[1] - a[1])[0]![0];
  const parts = new Set<string>();
  const found = new Map<number, Head & { named?: string }>();
  blocks.forEach((block, i) => {
    const next = blocks[i + 1];
    const text = said(block);
    if ((isText(block) && !namesPart(block)) || !next || block.length > HEAD_LINES || !nameable(text)) return;
    const named = NUMBERED_PART.exec(text);
    const body = named ? text.slice(named[0].length) : text;
    if ((named ? /[;,:]$/ : SENTENCE_END).test(body.trim()) || (opensItem(text) && !DECIMAL.test(text) && !named))
      return;
    if (!namesPart(block) && block.some((r) => r.end - r.indent > (measure ?? HEAD_CHARS) * 0.9)) return;
    // The text it stands over, past the headings under it.
    const under = blocks.slice(i + 1, i + 4).find(isText);
    if (!under || (next !== under && blocks.slice(i + 1, blocks.indexOf(under)).some((b) => b.length > HEAD_LINES)))
      return;
    const outer = block[0]!.indent + SET_OUT <= Math.min(...under.map((r) => r.indent));
    const apart = block[0]!.gap > usual;
    const capitals = /^[^\p{Ll}]*$/u.test(text) && (text.match(/\p{Lu}/gu)?.length ?? 0) >= 4;
    if (!named && !outer && !apart && !capitals) return;
    const kind = (named?.[1] ?? named?.[2] ?? named?.[3])?.toLowerCase();
    if (kind) parts.add(kind);
    const depth = (DECIMAL.exec(text)?.[1] ?? '').split('.').length;
    found.set(i, { level: depth, text, rows: block.length, ...(kind ? { named: kind } : {}) });
  });
  if (found.size > texts.length * CROWDED + 2) for (const [i, h] of found) if (!h.named) found.delete(i);
  // "PART ONE" holds its chapters, and a chapter what is numbered under it.
  const order = PARTS.filter((k) => parts.has(k));
  for (const [i, h] of found) {
    const { named, ...head } = h;
    heads.set(i, { ...head, level: named ? order.indexOf(named) + 1 : order.length + h.level });
  }
  return heads;
}

/** Leaders typed with spaces between ("Introduction . . . . . 2") as leaders; the two spaces of a typist after a full stop as one. */
const typed = (t: string): string =>
  t
    .replace(/(?:[.·]\s){3,}[.·]?/g, (dots) => `${dots.replace(/\s/g, '')} `)
    .replace(/(?<=[.!?:;,”"')]) {2}(?=\S)/g, ' ')
    .trim();

/** The lines of a text by how it is laid out; `ruledOnly`: only what is underlined heads a part, as in a letter. */
export function plainLines(text: string, ruledOnly = false): Line[] {
  const rows = unboxed(withoutRunning(rowsOf(text)));
  const blocks = blocksOf(rows);
  const tables = new Map(
    blocks.flatMap((b) => {
      const table = tableOf(b);
      return table ? [[b, table] as const] : [];
    }),
  );
  const prose = new Set(
    blocks
      .filter((b) => !tables.has(b))
      .flat()
      .filter((r) => !GAP.test(r.text)),
  );
  const { goesOn, measure, between } = brokenAt(rows, prose);
  // What it writes where no line breaks it: whether a word cut at its hyphen has one of its own.
  const words = new Set(rows.flatMap((r) => r.text.split(/\s+/).slice(1, -1)));
  /** A block that says something: a sentence, or lines that go on in one another. */
  const isText = (b: Row[]) =>
    !tables.has(b) &&
    letters(b.map((r) => r.text).join('')) >= 15 &&
    (b.some((r) => goesOn.has(r)) ||
      SENTENCE_END.test(b.at(-1)!.text) ||
      b.at(-1)!.end - b.at(-1)!.indent > HEAD_CHARS);
  const heads = headsOf(blocks, isText, measure, ruledOnly);
  const out: Line[] = [];
  for (const [i, block] of blocks.entries()) {
    const table = tables.get(block);
    if (table) {
      for (const [k, r] of table.entries()) out.push({ text: rowLine(r), table: true, ...(k ? {} : { begins: true }) });
      continue;
    }
    const head = heads.get(i);
    if (head) out.push({ text: head.text, heading: head.level });
    let open = false;
    for (const r of block.slice(head?.rows ?? 0)) {
      if (RULE.test(r.text)) continue;
      const text = typed(r.text);
      const last = out.at(-1);
      if (open && last) {
        const cut = /\p{Script=Latin}-$/u.test(last.text) && /^\p{Ll}/u.test(text);
        last.text = joinWrapped(last.text, text, cut ? '' : ' ', (w) => words.has(w));
      } else out.push({ text, ...(goesOn.has(r) && !between ? { full: true } : {}) });
      open = between && goesOn.has(r);
    }
  }
  return out;
}

/** What stands before a line taken from the letter it answers: "> ", ">> ". */
const QUOTED = /^(?:>[ \t]?)+/;

/**
 * The plain body of a mail. What it takes from the letter it answers keeps its mark, once for each paragraph; and where
 * the mail says that it breaks its lines softly (`flowed`, RFC 3676), a line that ends in a space goes on in the next.
 */
export function letterLines(text: string, flowed: { delsp: boolean } | undefined): Line[] {
  const runs: Array<{ depth: number; rows: string[] }> = [];
  for (const raw of splitLines(text)) {
    const mark = QUOTED.exec(raw)?.[0] ?? '';
    const depth = mark.replace(/[^>]/g, '').length;
    const row = raw.slice(mark.length);
    const run = runs.at(-1);
    if (run?.depth === depth) {
      const last = run.rows.at(-1)!;
      // The two dashes over a signature end in a space of their own; and an empty line ends what goes on.
      if (flowed && / $/.test(last) && last !== '-- ' && row.trim())
        run.rows[run.rows.length - 1] = (flowed.delsp ? last.slice(0, -1) : last) + row.replace(/^ /, '');
      else run.rows.push(flowed ? row.replace(/^ (?=[ >]|From )/, '') : row);
    } else runs.push({ depth, rows: [row] });
  }
  return runs.flatMap((run) =>
    plainLines(run.rows.join('\n'), true).map((l) =>
      run.depth && !l.table ? { ...l, text: `${'>'.repeat(run.depth)} ${l.text}` } : l,
    ),
  );
}

export function parsePlain(data: Uint8Array): ParsedFile {
  const text = decodeText(data).replace(/^\uFEFF/, '');
  const said = chatLines(splitLines(text));
  if (said) return { format: 'txt', lines: said, untitled: true, warnings: [] };
  return { format: 'txt', lines: plainLines(text), warnings: [] };
}
