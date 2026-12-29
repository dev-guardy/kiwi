/**
 * Tables a PDF prints without rulings, read from where their figures stand.
 *
 * A financial statement, a table of forecasts or a price history is often set with no line between its columns: the
 * figures of one column end at one place under its head. Read as lines of text ("매출액 11.0 12.1 11.9 11.8 10.2") the
 * figures lose the years they are of, and no page may state them (parse/quality.ts, table_flattened). Of the number
 * lines of 83 PDFs, one in six was read so. Lines of figures that stand under each other, a label before them and a
 * head over them, are put back into rows here, with what stands in no column left in the text.
 */

import { HEAD_ROWS } from '../util/table.ts';
import { advance, type PdfCell, type PdfTable, type TextRun } from './pdf-table.ts';
import { isNumberWord } from './quality.ts';

/** A word, or words set together, and the parts of the page's runs it is made of. */
interface Token {
  text: string;
  left: number;
  right: number;
  y: number;
  h: number;
  parts: Part[];
}
/** Characters `from` to `to` of a run, as a run of their own. */
interface Part extends TextRun {
  of: TextRun;
  from: number;
  to: number;
  /** A space is written after it, however little room it takes. */
  spaced: boolean;
}
interface Column {
  left: number;
  right: number;
}
/** Figures side by side on one line, with no word between them. */
interface Strip {
  line: Token[];
  figures: Token[];
}
interface Block {
  columns: Column[];
  strips: Strip[];
  /** Figures on its lines that are no part of it: the scale of a chart beside it. */
  apart?: Token[];
}
interface Span {
  left: number;
  right: number;
}

/** What a column of a table holds: a figure with its sign and its unit, a period, or the stroke for none. */
const PERIOD =
  /^(?:(?:19|20)\d{2}(?:[./-](?:0[1-9]|1[0-2]))?[AEFP]?|FY\d{2,4}[AEFP]?|(?:[1-4][QH])?['’]?\d{2}[AEFP]|[1-4][QH]['’]?\d{2}|['’]\d{2}(?:\.\d{1,2})?|(?:20)?\d{2}\.[01]?\d\.[0-3]?\d\.?)$/i;
const VALUE = /^(?:(?:[A-Z]{1,3})?[$£€¥₩])?[-+−–△▲▼(]*[$£€¥₩]?\d[\d,.]*(?:%p?|(?![년월일]\)?$)\p{L}{1,3})?\)?$/u;
const MONEY = /^[-+−–△▲▼(]*\d[\d,.]*[조억만] ?(?:원|달러|위안|엔|유로)\)?$/;
/** What is written where a figure would stand: none, not known yet, a profit turned into a loss. */
const NONE = /^(?:[-–—]|n\/?a|n\.?m\.?|tbd|미정|(?:흑자?|적자?)(?:전환?|지속?))$/i;
/** The end of a bracket opened before it, on the line above maybe: "Share of food (1/6 of | $6,000)". */
const CLOSES = /^[^(（]*[)）]$/;
const isFigure = (t: string) =>
  !CLOSES.test(t) && (isNumberWord(t) || [PERIOD, VALUE, MONEY, NONE].some((p) => p.test(t)));
const isValue = (t: { text: string }) => isFigure(t.text) && !PERIOD.test(t.text);

/** Letters of one word stand closer than this, in heights of the letters; the words of one phrase closer than that. */
const TOUCHING = 0.18;
const PHRASE = 0.65;
/** Lines of one table follow each other within this many heights. */
const NEXT_LINE = 4;
/** The name of a part of a table may stand between its lines, with room round it: no more than this. */
const SECTION = 14;
/** Of the figures of a line, those that must stand under the columns above for it to be of the same table. */
const UNDER = 0.6;
/** Of a table's rows, those that carry a label. */
const LABELLED = 0.7;
/** Of the places of a table, those with a figure in them. */
const FILLED = 0.5;
/** Words before the figures longer than this on most lines are the text beside a table, not its labels. */
const LABEL_LETTERS = 26;

const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0;
const middle = (s: Span) => (s.left + s.right) / 2;
const overlap = (a: Span, b: Span) => Math.min(a.right, b.right) - Math.max(a.left, b.left);

/** Thousands set apart by a space, not by a mark: "3 005.5", as in French, in the Nordic countries and in ISO 80000. */
const GROUPED = /^[-+−–(]?\d{1,3}(?:\s\d{3})+(?:[.,]\d+)?[%)]?$/;
/** A run whose spaces are no wider than those of a phrase: figures of two columns written as one run stand further apart. */
const isGrouped = ({ str, w, h }: TextRun) => GROUPED.test(str) && w <= str.length * h * 0.56;

/** The words of a run, each where it stands: a program writes "매출액 1,462 1,503" as one run now and then. */
function partsOf(run: TextRun, next?: TextRun): Part[] {
  const chars = [...run.str];
  const ends = /\s$/.test(run.str) || (!!next && /^\s/.test(next.str) && Math.abs(next.y - run.y) < run.h);
  if (!/\s/.test(run.str.trim()) || isGrouped(run)) {
    const str = run.str.trim();
    return str ? [{ ...run, str, of: run, from: 0, to: chars.length, spaced: ends }] : [];
  }
  const total = chars.reduce((n, c) => n + advance(c), 0) || 1;
  const out: Part[] = [];
  let x = run.x;
  let open: Part | undefined;
  chars.forEach((c, i) => {
    const w = (advance(c) / total) * run.w;
    if (/\s/.test(c)) {
      // "300,0 00" is one figure, its last digits set apart.
      const digits = /,(\d{1,2})$/.exec(open?.str ?? '')?.[1];
      const more = /^\s(\d{1,2})(?!\d)/.exec(chars.slice(i, i + 4).join(''))?.[1];
      if (!digits || !more || digits.length + more.length !== 3) open = undefined;
    } else {
      if (!open) {
        open = { ...run, str: '', x, w: 0, of: run, from: i, to: i, spaced: true };
        out.push(open);
      }
      open.str += c;
      open.w = x + w - open.x;
      open.to = i + 1;
    }
    x += w;
  });
  out.at(-1)!.spaced = ends;
  return out;
}

const joined = (parts: Part[]): Token => ({
  text: parts.reduce((t, p, i) => {
    const gap = i ? p.x - (parts[i - 1]!.x + parts[i - 1]!.w) : 0;
    return t + (i && (gap > p.h * TOUCHING || parts[i - 1]!.spaced) ? ' ' : '') + p.str;
  }, ''),
  left: parts[0]!.x,
  right: Math.max(...parts.map((p) => p.x + p.w)),
  y: parts[0]!.y,
  h: Math.max(...parts.map((p) => p.h)),
  parts,
});

/** Dots set one after another, which lead the eye from a label to its figures. */
const LEADERS = /^[.·․…‥]+$/;
const LED = /[.·․…‥]{3,}$/;
/** The sign of a currency, set by itself before a figure: "$ 5,428". */
const SIGN = /^(?:[A-Z]{1,3})?[$£€¥₩]$/;

/**
 * A line without the leaders between its label and its figures, and the sign of a currency with the figure it is of. An
 * annual report sets its statements so ("Railroad . . . . . $ 5,087 $ 5,946"): read as words, the dots made a label too
 * long for a table's and the signs stood between its figures. What is taken off stays a part of the word beside it, of
 * no width, so that it leaves the text with the row it is of.
 */
function withoutLeaders(line: Token[]): Token[] {
  const out: Token[] = [];
  const at = (p: Part, x: number, str: string): Part => ({ ...p, x, w: 0, str, spaced: false });
  for (let i = 0; i < line.length; i++) {
    let end = i;
    while (line[end] && LEADERS.test(line[end]!.text)) end++;
    const last = out.at(-1);
    if (last && line.slice(i, end).reduce((n, t) => n + t.text.length, 0) >= 3) {
      const parts = line.slice(i, end).flatMap((t) => t.parts.map((p) => at(p, last.right, '')));
      out[out.length - 1] = { ...last, parts: [...last.parts, ...parts] };
      i = end - 1;
      continue;
    }
    const [t, next] = [line[i]!, line[i + 1]];
    if (next && SIGN.test(t.text) && VALUE.test(next.text)) {
      const parts = [...t.parts.map((p) => at(p, next.left, p.str)), ...next.parts];
      out.push({ ...next, text: `${t.text}${next.text}`, parts });
      i++;
      continue;
    }
    // "Cash.........." is one word: its dots go, and the room they take.
    const dots = LED.exec(t.text)?.[0];
    const lastPart = t.parts.at(-1)!;
    if (dots && dots.length < t.text.length && LED.exec(lastPart.str)?.[0] === dots) {
      const str = lastPart.str.slice(0, -dots.length);
      const width = (x: string) => [...x].reduce((n, c) => n + advance(c), 0);
      const part = { ...lastPart, str, w: (lastPart.w * width(str)) / (width(lastPart.str) || 1) };
      out.push({
        ...t,
        text: t.text.slice(0, -dots.length),
        parts: [...t.parts.slice(0, -1), part],
        right: part.x + part.w,
      });
      continue;
    }
    out.push(t);
  }
  return out;
}

/** The words of the page by line. Two things over the same place are on two lines, however close those are set. */
function linesOf(runs: TextRun[]): Token[][] {
  const lines: Array<{ y: number; h: number; parts: Part[] }> = [];
  for (const p of runs.flatMap((r, i) => partsOf(r, runs[i + 1])).sort((a, b) => b.y - a.y || a.x - b.x)) {
    const line = lines.findLast((l) => l.y - p.y <= Math.max(1.5, Math.min(l.h, p.h) * 0.35));
    if (line && !line.parts.some((o) => Math.min(o.x + o.w, p.x + p.w) - Math.max(o.x, p.x) > p.h * 0.3))
      line.parts.push(p);
    else lines.push({ y: p.y, h: p.h, parts: [p] });
  }
  return lines.map(({ parts }) => {
    const words: Part[][] = [];
    for (const p of parts.sort((a, b) => a.x - b.x)) {
      const last = words.at(-1)?.at(-1);
      if (last && !last.spaced && p.x - (last.x + last.w) <= p.h * TOUCHING) words.at(-1)!.push(p);
      else words.push([p]);
    }
    return withoutLeaders(words.map(joined));
  });
}

/** Words of a line set close together as one; figures stay each its own, but for one inside a phrase ("총 35 개 기관"). */
function phrases(line: Token[]): Token[] {
  const out: Token[] = [];
  for (const t of line) {
    const last = out.at(-1);
    const both = !!last && isFigure(last.text) && isFigure(t.text);
    // "(단위: 원, 배, %)" is one, however wide its spaces.
    const open = !!last && /[(（][^)）]*$/.test(last.text);
    if (last && !both && t.left - last.right <= Math.max(last.h, t.h) * (open ? 2 : 1) * PHRASE)
      out[out.length - 1] = { ...joined([...last.parts, ...t.parts]), text: `${last.text} ${t.text}` };
    else out.push(t);
  }
  return out;
}

const stripsOf = (line: Token[]): Strip[] => {
  const out: Strip[] = [];
  let open: Strip | undefined;
  for (const t of phrases(line)) {
    if (!isFigure(t.text)) open = undefined;
    else if (open) open.figures.push(t);
    else {
      open = { line, figures: [t] };
      out.push(open);
    }
  }
  return out;
};

/** Lines of figures gathered into blocks: each under the last, its figures under the figures of those above. */
function blocksOf(lines: Token[][]): Block[] {
  const blocks: Block[] = [];
  for (const strip of lines.flatMap(stripsOf)) {
    const { figures } = strip;
    const { y, h } = figures[0]!;
    const fits = blocks.flatMap((b) => {
      const last = b.strips.at(-1)!.figures[0]!;
      // A line of periods under figures is the head of the next table.
      if (figures.every((f) => PERIOD.test(f.text)) && b.strips.some((s) => s.figures.some(isValue))) return [];
      const under = figures.map((f) => b.columns.filter((c) => overlap(c, f) > 0));
      if (under.some((c) => c.length > 1)) return [];
      const of = under.flat();
      if (new Set(of).size < of.length || of.length < Math.min(figures.length, b.columns.length) * UNDER) return [];
      if (!of.length || (figures.length === 1 && last.y - y > 2.5 * h)) return [];
      // Further down the page only as many figures under as many columns, with nothing but names of rows on the way.
      if (last.y - y > NEXT_LINE * Math.max(h, last.h)) {
        const [first, end] = [b.columns[0]!, b.columns.at(-1)!];
        const between = lines.filter((l) => l[0]!.y < last.y && l[0]!.y > y).flat();
        const same = of.length >= b.columns.length * UNDER && of.length === figures.length;
        if (!same || last.y - y > SECTION * h || between.some((t) => t.right > first.left && t.left < end.right))
          return [];
      }
      return [{ b, n: of.length }];
    });
    const best = fits.sort((p, q) => q.n - p.n)[0]?.b;
    if (!best) {
      if (figures.length > 1)
        blocks.push({ columns: figures.map(({ left, right }) => ({ left, right })), strips: [strip] });
      continue;
    }
    best.strips.push(strip);
    for (const f of figures) {
      const c = best.columns.find((c) => overlap(c, f) > 0);
      if (c) Object.assign(c, { left: Math.min(c.left, f.left), right: Math.max(c.right, f.right) });
      else best.columns.push({ left: f.left, right: f.right });
    }
    best.columns.sort((a, b) => a.left - b.left);
  }
  return blocks;
}

/** A block cut where labels stand between its columns: two tables side by side under one line of heads. */
function sidesOf(block: Block): Block[] {
  const rows = [...new Set(block.strips.map((s) => s.line))];
  const cuts = block.columns.slice(1).flatMap((c, i) => {
    const gap = { left: block.columns[i]!.right, right: c.left };
    const between = rows.filter((line) =>
      line.some((t) => !isFigure(t.text) && middle(t) > gap.left && middle(t) < gap.right),
    );
    return between.length > 1 && between.length >= rows.length * 0.4 ? [i + 1] : [];
  });
  if (!cuts.length) return [block];
  return [0, ...cuts].map((from, k) => {
    const columns = block.columns.slice(from, cuts[k] ?? block.columns.length);
    const mine = (f: Token) => columns.some((c) => overlap(c, f) > 0);
    return {
      columns,
      apart: block.apart,
      strips: block.strips.flatMap((s) => {
        const figures = s.figures.filter(mine);
        return figures.length ? [{ line: s.line, figures }] : [];
      }),
    };
  });
}

/** The column a word stands in: the one its middle is nearest to, of those not too far from it. */
function columnFor(t: Span, columns: Column[], reach: number): number {
  const at = columns
    .map((c, i) => ({ i, d: Math.abs(middle(c) - middle(t)), over: overlap(c, t) > 0 }))
    .filter((c) => c.over || c.d <= reach)
    .sort((a, b) => Number(b.over) - Number(a.over) || a.d - b.d)[0];
  return at?.i ?? -1;
}

interface Row {
  y: number;
  labels: Token[];
  cells: Token[][];
}
/** Where a table stands on the page: its columns, and the room its labels take before them. */
interface Frame extends Span {
  columns: Column[];
  /** The first columns, this many, hold words that name the rows with the label ("금융 | 현대캐피탈"). */
  naming: number;
  /** Columns from here on hold the words found after the figures. */
  noted: number;
  /** The figures that hold it together, by their parts. */
  own: Token[][];
  pitch: number;
  h: number;
  /** The words of a line that are in the table's room. */
  within: (line: Token[]) => Token[];
}

/** A label that is a unit ("(십억원)", "(%)") names no row: the line it opens is still the head. */
const UNIT = /^[(（[〈<].*[)）\]〉>]$/;
const LETTERED = /\p{L}/u;
const DATED = /\d{4}|\d{2}[-./]\d{2}[-./]\d{2}/;
/** What counts the columns: "1개월 3개월 12개월", "1M 3M", "10대 20대". */
const COUNTER = /^(\d{1,3})(\p{L}{1,3})$/u;
/** Lines a head is set in at the most, and how far apart, in heights of the letters. */
const HEAD_LINES = 5;
/** The lines of one name are set closer to the figures it stands beside than the next row is, in heights of the letters. */
const HALF = 0.95;
const HEAD_LINE = 3;
/** How far past the last column a line runs that is a sentence, not a name of it, in heights of the letters. */
const RUNS_ON = 8;

const cellsOf = (r: Row) => r.cells.filter((c) => c.length);
const textIn = (cell: Token[]) => cell.map((t) => t.text).join(' ');
const names = (r: Row) => r.labels.some((t) => LETTERED.test(t.text) && !UNIT.test(t.text));
const allPeriods = (r: Row) => cellsOf(r).length > 0 && cellsOf(r).every((c) => PERIOD.test(textIn(c)));

/** Whether a line of figures is itself the head: a count of one unit that the figures under it are not in. */
function countsColumns(row: Row, next: Row | undefined): boolean {
  const counts = cellsOf(row).map((c) => COUNTER.exec(textIn(c)));
  if (!counts.every((m) => !!m) || new Set(counts.map((m) => m[2])).size > 1) return false;
  return (
    counts.every((m, i) => i === 0 || Number(m[1]) > Number(counts[i - 1]![1])) &&
    !!next &&
    !cellsOf(next).some((c) => COUNTER.exec(textIn(c))?.[2] === counts[0]![2])
  );
}

/** Names of two columns stand as far apart as the columns do: closer than this, of that, they are words of one name. */
const NEARER = 0.7;

/** The words of a head that stand each over a column of its own, though they stand close ("전년동기 전분기"). */
function overOwn(phrase: Token, words: Token[], { columns, pitch }: Frame): Array<{ i: number; t: Token }> {
  const under = columns.filter((c) => overlap(c, phrase) > 0).length;
  // A line that begins over the labels and runs on over the columns is the table's title.
  if (words.length < 2 || under < 2 || phrase.left < columns[0]!.left - pitch * 0.5) return [];
  const at: Array<{ i: number; words: Token[] }> = [];
  for (const w of words) {
    const i = columnFor(w, columns, pitch * 0.6);
    const last = at.at(-1);
    if (last?.i === i) last.words.push(w);
    else at.push({ i, words: [w] });
  }
  const out = at.map(({ i, words }) => ({ i, t: joined(words.flatMap((w) => w.parts)) }));
  // "Annual Percentage Change" over two columns is one name: its parts stand closer together than the columns do.
  const one = out.slice(1).some(({ i, t }, k) => {
    const last = out[k]!;
    const [apart, off] = [t.left - last.t.right, middle(columns[i] ?? t) - middle(columns[last.i] ?? last.t)];
    return apart <= t.h * PHRASE && middle(t) - middle(last.t) < off * NEARER;
  });
  if (one) return [];
  const own = out.every(
    ({ i, t }) => i >= 0 && !UNIT.test(t.text) && Math.abs(middle(columns[i]!) - middle(t)) <= pitch * 0.3,
  );
  return own && out.length >= under && new Set(out.map((o) => o.i)).size === out.length ? out : [];
}

/** Columns of words after a block's figures: a note, a rating, a currency, one under another. */
function withWords(columns: Column[], own: Token[][], h: number): Column[] {
  const out = [...columns];
  for (let end = out.at(-1)!.right; ; end = out.at(-1)!.right) {
    const next = own.flatMap((line) => {
      const t = phrases(line.filter((t) => t.left >= end))[0];
      return t && t.left - end < 8 * h ? [t] : [];
    });
    const from = median(next.map((t) => t.left));
    const level = next.filter((t) => Math.abs(t.left - from) <= h);
    if (
      level.length < 2 ||
      level.length < own.length * UNDER ||
      median(level.map((t) => t.text.length)) > LABEL_LETTERS
    )
      return out;
    out.push({ left: Math.min(...level.map((t) => t.left)), right: Math.max(...level.map((t) => t.right)) });
  }
}

/** The columns among the words before the figures, past the first: "2026-04-07 | Buy | 280,000 | 1년" before two figures. */
function amongLabels(before: Token[][]): Column[] {
  const n = Math.max(0, ...before.map((b) => b.length).filter((n, _, all) => all.filter((m) => m >= n).length > 1));
  const full = before.filter((b) => b.length === n);
  if (n < 2 || full.length < 2 || full.length < before.length * 0.4) return [];
  const spans = full[0]!.map((_, k) => ({
    left: Math.min(...full.map((b) => b[k]!.left)),
    right: Math.max(...full.map((b) => b[k]!.right)),
  }));
  const apart = spans.every((s, k) => k === 0 || s.left > spans[k - 1]!.right);
  // On the other lines each word stands in one of them ("금융 | 현대캐피탈" over "현대카드").
  const fits = before.every((b) => b.every((t) => spans.filter((s) => overlap(s, t) > 0).length === 1));
  return apart && fits ? spans.slice(1) : [];
}

/** Columns the head names and no figure stands in, between those that have some: "변경 전" of the year not forecast before. */
function unfilled({ columns, strips }: Block, lines: Token[][]): Column[] {
  const top = Math.max(...strips.filter((s) => s.figures.some(isValue)).map((s) => s.line[0]!.y));
  const h = strips[0]!.figures[0]!.h;
  const [first, end] = [columns[0]!, columns.at(-1)!];
  const over = lines.findLast((l) => l[0]!.y > top);
  if (!over || over[0]!.y - top > HEAD_LINE * h) return [];
  const heads = phrases(over).filter((t) => t.right > first.left && t.left < end.right);
  const off = heads.filter((t) => columns.every((c) => overlap(c, t) <= 0));
  const apart = heads.every((t, i) => i === 0 || t.left - heads[i - 1]!.right > h * PHRASE);
  return apart && heads.length - off.length === columns.length ? off.map(({ left, right }) => ({ left, right })) : [];
}

const inColumn = ({ strips }: Block, c: Column) =>
  strips.flatMap((s) => {
    const f = s.figures.find((f) => overlap(f, c) > 0);
    return f ? [{ f, alone: s.figures.length === 1 }] : [];
  });

/** Whether figures are the marks of a chart's scale: steps of one size, one under another at one distance. */
function isScale(marks: Token[]): boolean {
  const value = (t: Token) => Number(t.text.replace(/[,%()]/g, '')) * (t.text.startsWith('(') ? -1 : 1);
  const steps = marks.slice(1).map((t, i) => ({ by: value(t) - value(marks[i]!), down: marks[i]!.y - t.y }));
  if (steps.length < 3) return false;
  const { by, down } = steps[0]!;
  return by !== 0 && steps.every((s) => Math.abs(s.by - by) <= Math.abs(by) * 0.01 && Math.abs(s.down - down) <= 1.5);
}

/** A block without what is no column of figures at its edges: a figure that stands beside it on one line, a scale, its rows' years. */
function trimmed(block: Block): Block {
  const { columns, strips } = block;
  const scales = columns.filter((c) => isScale(inColumn(block, c).map((m) => m.f)));
  // The scales on both sides of a chart are no table.
  if (scales.length === columns.length && strips.length > 5) return { columns, strips: [] };
  if (columns.length < 3) return block;
  // One that stands beside a table has marks on lines of their own.
  const beside = (c: Column) => {
    const marks = inColumn(block, c);
    return scales.includes(c) && marks.filter((m) => m.alone).length >= marks.length / 3;
  };
  const [first, near, end] = [columns[0]!, columns.at(-2)!, columns.at(-1)!];
  const pitch = median(columns.slice(1).map((c, i) => middle(c) - middle(columns[i]!)));
  const stray =
    columns.length > 3 &&
    strips.length > 2 &&
    middle(end) - middle(near) >= pitch * 1.3 &&
    inColumn(block, end).length < 2;
  const years = inColumn(block, first);
  const out = [...(stray || beside(end) ? [end] : []), ...(beside(first) ? [first] : [])];
  const off = [...out, ...(years.length > 1 && years.every(({ f }) => PERIOD.test(f.text)) ? [first] : [])];
  if (!off.length) return block;
  return trimmed({
    apart: [...(block.apart ?? []), ...out.flatMap((c) => inColumn(block, c).map((m) => m.f))],
    columns: columns.filter((c) => !off.includes(c)),
    strips: strips.flatMap(({ line, figures }) => {
      const kept = figures.filter((f) => off.every((c) => overlap(f, c) <= 0));
      return kept.length ? [{ line, figures: kept }] : [];
    }),
  });
}

function frameOf(block: Block, lines: Token[][], others: Span[], noted: boolean): Frame | undefined {
  if (block.columns.length < 2 || !block.strips.some((s) => s.figures.some(isValue))) return undefined;
  const h = median(block.strips.flatMap((s) => s.figures.map((f) => f.h)));
  const own = [...new Set(block.strips.map((s) => s.line))];
  const figured = [...block.columns, ...unfilled(block, lines)].sort((a, b) => a.left - b.left);
  const first = figured[0]!;
  const end = figured.at(-1)!;
  const beyond = Math.min(Number.POSITIVE_INFINITY, ...others.filter((o) => o.left >= end.right).map((o) => o.left));
  // How far to the left the table's labels start: the words just before the figures, not the text beside the table.
  const wall = Math.max(Number.NEGATIVE_INFINITY, ...others.filter((o) => o.right <= first.left).map((o) => o.right));
  const figures = new Set(block.strips.flatMap((s) => s.figures.flatMap((f) => f.parts)));
  const before = own.map((line) =>
    phrases(line.filter((t) => t.left > wall && !t.parts.some((p) => figures.has(p)))).filter(
      (t) => middle(t) < first.left,
    ),
  );
  const nearest = before.flatMap((b) => (b.length ? [b.at(-1)!] : []));
  if (median(nearest.map((t) => t.text.length)) > LABEL_LETTERS) return undefined;
  let left = nearest.length ? Math.min(...nearest.map((t) => t.left)) : first.left;
  for (;;) {
    const further = before.flatMap((b) => b.findLast((t) => t.right <= left) ?? []);
    if (further.length < 2 || median(further.map((t) => t.text.length)) > LABEL_LETTERS / 2) break;
    if (left - Math.max(...further.map((t) => t.right)) > 12 * h) break;
    left = Math.min(...further.map((t) => t.left));
  }
  const words = amongLabels(before.map((b) => b.filter((t) => t.left >= left)).filter((b) => b.length));
  // Beside another table, what stands between the two is the other's labels.
  const columns = [...words, ...(noted && !Number.isFinite(beyond) ? withWords(figured, own, h) : figured)];
  const pitch = median(columns.slice(1).map((c, i) => middle(c) - middle(columns[i]!)));
  const right = columns.at(-1)!.right;
  // The names of its parts are set a little further out than those of its rows.
  const inside = (t: Token) =>
    t.left >= left - 1.5 * h && t.left > wall && t.right <= right + pitch * 0.5 && t.right < beyond;
  const apart = new Set(block.apart?.flatMap((t) => t.parts));
  const within = (line: Token[]) => {
    // Words that begin past the last column and run on out of the table are the text beside it, its first ones too.
    const mine = line.filter((t) => !t.parts.some((p) => apart.has(p)));
    const beside = phrases(mine.filter((t) => t.left >= right)).filter((t) => !inside(t));
    return mine.filter((t) => inside(t) && !beside.some((b) => t.left >= b.left && t.right <= b.right));
  };
  return { columns, naming: words.length, noted: words.length + figured.length, own, left, right, pitch, h, within };
}

/** A line of the table as its label and what stands in each column; undefined where it runs across them. */
function rowOf(frame: Frame, line: Token[], head = false): Row | undefined {
  const { columns, pitch, h } = frame;
  const first = columns[0]!;
  const row: Row = { y: line[0]!.y, labels: [], cells: columns.map(() => []) };
  // The name of a part of the table may run on over its figures.
  const [only, ...more] = phrases(line);
  if (!head && only && !more.length && only.left < first.left && only.text.length <= LABEL_LETTERS * 1.5)
    return { ...row, labels: [only] };
  let words: Token[] = [];
  const settle = () => {
    if (!words.length) return true;
    const phrase = joined(words.flatMap((t) => t.parts));
    const each = head ? overOwn(phrase, words, frame) : [];
    // A name longer than the figures it is over ends where they end.
    const over = head && phrase.left < first.left && Math.abs(phrase.right - first.right) <= h * 0.5;
    const i = over ? 0 : middle(phrase) < first.left ? -1 : columnFor(phrase, columns, pitch * 0.6);
    words = [];
    if (each.length) for (const { i, t } of each) row.cells[i]!.push(t);
    else if (i < 0 && phrase.left < first.left && phrase.right <= first.right) row.labels.push(phrase);
    else if (i < 0 || (!over && phrase.left < first.left - 2 * h && phrase.right > first.right)) return false;
    else row.cells[i]!.push(phrase);
    return true;
  };
  const together = (t: Token) => Math.max(h, t.h) * PHRASE;
  const near = (o: Token | undefined, gap: number) => !!o && !isFigure(o.text) && gap <= together(o);
  for (const [k, t] of line.entries()) {
    const [last, next] = [line[k - 1], line[k + 1]];
    const phrased = head && (near(last, t.left - (last?.right ?? 0)) || near(next, (next?.left ?? 0) - t.right));
    const alone = isFigure(t.text) && !phrased && middle(t) >= first.left && columns.some((c) => overlap(c, t) > 0);
    const open = words.at(-1);
    if (open && (alone || t.left - open.right > together(t)) && !settle()) return undefined;
    if (alone) row.cells[columnFor(t, columns, 0)]!.push(t);
    else words.push(t);
  }
  return settle() ? row : undefined;
}

/** Whether a line over a head is the table's title and its unit: words over one column each that has its year already. */
function isTitle(line: Row, frame: Frame, under: Row[]): boolean {
  return spansIn(line, frame, under).some(
    (c) => c.tokens.length && c.from === c.to && under.some((r) => PERIOD.test(textIn(r.cells[c.from]!))),
  );
}

/** The lines over the figures that name their columns: as many as it takes to name most, and those over them in turn. */
function headOver(frame: Frame, lines: Token[][], top: number, begun: Row[]): Row[] {
  const { columns, within, h, right, pitch } = frame;
  const found: Row[] = [];
  let edge = top;
  for (const line of lines.toReversed()) {
    const y = line[0]!.y;
    if (y <= top) continue;
    if (y - edge > HEAD_LINE * h || found.length === HEAD_LINES) break;
    const mine = within(line);
    if (!mine.length) continue;
    // A sentence that runs on out of the table is the text over it.
    if (phrases(line).some((t) => t.left < right && t.right > right + Math.max(pitch, RUNS_ON * h))) break;
    const row = rowOf(frame, mine, true);
    if (!row || cellsOf(row).some((c) => c.every((t) => isValue(t) && !COUNTER.test(t.text)))) break;
    if (!cellsOf(row).length && row.labels.length !== 1) break;
    found.push(row);
    edge = y;
  }
  const named = (rows: Row[]) => columns.filter((_, i) => rows.some((r) => r.cells[i]!.length)).length;
  let n = begun.length ? 0 : 1;
  while (n <= found.length && named([...begun, ...found.slice(0, n)]) < Math.max(2, columns.length * UNDER)) n++;
  if (n > found.length) return [];
  // What stands over the names of the columns, the name of the first column at half height between two lines among it.
  for (;;) {
    const next = found.slice(n).findIndex((r) => cellsOf(r).length > 1);
    if (next < 0 || next > 1 || isTitle(found[n + next]!, frame, [...found.slice(0, n + next).reverse(), ...begun]))
      break;
    n += next + 1;
  }
  return [...found.slice(0, n).reverse(), ...begun];
}

/** Of a head and what stands under it, the lines that are its rows after all: "투자의견 | BUY | BUY" under names for all columns. */
function rowsUnder(head: Row[], columns: number, top: number): Row[] {
  const whole = head.findIndex((r) => cellsOf(r).length >= columns * UNDER);
  if (whole < 0) return [];
  const all = cellsOf(head[whole]!).length === columns;
  // A line that names a column those over it do not is of the head still ("비고", set at half height).
  const again = (r: Row, i: number) =>
    r.cells.every((c, k) => !c.length || head.slice(0, i).some((over) => over.cells[k]!.length));
  // So is one with a unit in it, or closer to the line over it than to what follows: a name set in two lines.
  const goesOn = (r: Row, i: number) =>
    cellsOf(r).some((c) => UNIT.test(textIn(c))) || head[i - 1]!.y - r.y < (r.y - (head[i + 1]?.y ?? top)) * 0.8;
  const from = head.findIndex(
    (r, i) => i > whole && !goesOn(r, i) && names(r) && cellsOf(r).length > 0 && again(r, i) && (all || !allPeriods(r)),
  );
  return from < 0 ? [] : head.splice(from);
}

/** Whether a line of words goes on in the row it stands beside: where that has none, or words at the same place. */
function isPart(line: Row, row: Row): boolean {
  const joins = (words: Token[], there: Token[]) =>
    !words.length || !there.length || words.every((t) => there.some((o) => !isFigure(o.text) && overlap(o, t) > 0));
  return joins(line.labels, row.labels) && line.cells.every((c, i) => joins(c, row.cells[i]!));
}

/** The lines of a table from its first figures to its last, or the place of one that runs across its columns. */
function bodyOf(
  frame: Frame,
  lines: Token[][],
  top: number,
  bottom: number,
): { body: Row[]; parts: Set<Token[]> } | { cut: number } {
  const { own, within, h } = frame;
  const body: Row[] = [];
  const parts = new Map<Token[], { row: Row; of: number }>();
  for (const line of lines) {
    const y = line[0]!.y;
    if (y > top + h * HALF || y < bottom - h * HALF) continue;
    const mine = within(line);
    if (!mine.length) continue;
    const row = rowOf(frame, mine);
    const figures = !!row && cellsOf(row).some((c) => c.some((t) => isFigure(t.text)));
    // A name or a note of two lines stands half a line over and under the figures it is of.
    const of = own.find((l) => {
      const away = Math.abs(l[0]!.y - y);
      // Two things over the same place are no parts of one line.
      return away > 0 && away <= h * HALF && (away > h * 0.35 || !mine.some((t) => l.some((o) => overlap(o, t) > 0)));
    });
    const whole = of && !own.includes(line) && !figures ? rowOf(frame, within(of)) : undefined;
    if (row && whole && isPart(row, whole)) parts.set(line, { row, of: whole.y });
    else if (y > top || y < bottom) continue;
    else if (!row) return { cut: y };
    // Words under one column alone, with no label, are no row of the table (a note printed over it).
    else if (row.labels.length || cellsOf(row).length > 1 || figures) body.push(row);
  }
  const down = (all: Token[]) => all.sort((a, b) => b.y - a.y || a.left - b.left);
  for (const { row, of } of parts.values()) {
    const whole = body.find((r) => r.y === of);
    if (!whole) continue;
    whole.labels = down([...whole.labels, ...row.labels]);
    whole.cells = whole.cells.map((c, i) => down([...c, ...row.cells[i]!]));
  }
  return { body, parts: new Set(parts.keys()) };
}

/** The table a block is, or where on the page a line that is no row of it cuts it, or undefined: nothing names its rows or its columns. */
function tableOf(
  block: Block,
  lines: Token[][],
  others: Span[],
  noted = true,
): { table: PdfTable; used: Part[] } | { cut: number } | undefined {
  const frame = frameOf(block, lines, others, noted);
  if (!frame) return undefined;
  const { columns, h, left, right } = frame;
  const at = (line: Token[]) => line[0]!.y;
  const valued = block.strips.filter((s) => s.figures.some(isValue)).map((s) => at(s.line));
  const top = Math.max(...valued);
  const bottom = Math.min(...valued);
  const read = bodyOf(frame, lines, top, bottom);
  if ('cut' in read) return read;
  const { body, parts } = read;
  const counted = body[0] && cellsOf(body[0]).length >= columns.length * UNDER && countsColumns(body[0], body[1]);
  const head = headOver(
    frame,
    lines.filter((l) => !parts.has(l)),
    top,
    counted ? [body.shift()!] : [],
  );
  body.unshift(...rowsUnder(head, columns.length, body[0]?.y ?? top));
  if (!head.length) return undefined;
  // A column of words nothing names is what stands beside the table.
  if (noted && columns.slice(frame.noted).some((_, i) => !head.some((r) => r.cells[frame.noted + i]!.length)))
    return tableOf(block, lines, others, false);
  const rows = body.filter((r) => cellsOf(r).length);
  // A year over several lines is written on the first of them: those that follow are as full as that one.
  const full = (r: Row | undefined) => !!r && cellsOf(r).length === columns.length;
  const labelled: Row[] = [];
  for (const [i, r] of rows.entries()) {
    const label = [...r.labels, ...r.cells.slice(0, frame.naming).flat()];
    const under = i > 0 && !label.length && full(r) && full(rows[i - 1]) && labelled.at(-1) === rows[i - 1];
    if (under || label.some((t) => LETTERED.test(t.text) || DATED.test(t.text))) labelled.push(r);
  }
  const filled = rows.reduce((n, r) => n + cellsOf(r).length, 0);
  if (rows.length < 2 || labelled.length < rows.length * LABELLED || filled < rows.length * columns.length * FILLED)
    return undefined;

  const used: Part[] = [];
  const cell = (tokens: Token[], span: Span, colSpan: number, y: number): PdfCell => {
    // What is set on the next line is the next word.
    const ends = (t: Token, k: number) => !!tokens[k + 1] && Math.abs(tokens[k + 1]!.y - t.y) > h * 0.35;
    const runs = tokens.flatMap((t, k) =>
      t.parts.map((p, n) => (p.spaced || (n === t.parts.length - 1 && ends(t, k)) ? { ...p, str: `${p.str} ` } : p)),
    );
    used.push(...tokens.flatMap((t) => t.parts));
    return { rowSpan: 1, colSpan, left: span.left, right: span.right, top: y + h, bottom: y - h * 0.3, runs };
  };
  const labels = { left, right: columns[0]!.left };
  const title = others.length ? titleOver(frame, lines, head[0]!.y) : [];
  const written = [
    ...(title.length ? [[cell(title, { left, right }, columns.length + 1, title[0]!.y)]] : []),
    ...headOf(head, frame).map((row, k) => [
      cell(k ? [] : head.flatMap((r) => r.labels), labels, 1, head[k]!.y),
      ...row.map(({ from, to, tokens }) =>
        cell(tokens, { left: columns[from]!.left, right: columns[to]!.right }, to - from + 1, head[k]!.y),
      ),
    ]),
    ...body.map((row) =>
      cellsOf(row).length
        ? [cell(row.labels, labels, 1, row.y), ...row.cells.map((c, i) => cell(c, columns[i]!, 1, row.y))]
        : [cell(row.labels, { left, right }, columns.length + 1, row.y)],
    ),
  ];
  const starts = title[0]?.y ?? head[0]!.y;
  return { table: { left, right, top: starts + h, bottom: bottom - h * 0.3, rows: written, unruled: true }, used };
}

/** The name over a table, where that of the table beside stands on the same line: read across, the two would be one line. */
function titleOver({ within, h }: Frame, lines: Token[][], head: number): Token[] {
  const over = lines.findLast((l) => l[0]!.y > head && within(l).length > 0);
  const title = over ? within(over) : [];
  if (!over || over[0]!.y - head > 3.5 * h || title.length === over.length) return [];
  const [ahead, behind] = [over[over.indexOf(title[0]!) - 1], over[over.indexOf(title.at(-1)!) + 1]];
  const apart =
    (!ahead || title[0]!.left - ahead.right > 1.5 * h) && (!behind || behind.left - title.at(-1)!.right > 1.5 * h);
  return apart && title.some((t) => LETTERED.test(t.text)) && title.filter((t) => isFigure(t.text)).length < 2
    ? title
    : [];
}

interface HeadCell {
  from: number;
  to: number;
  tokens: Token[];
}

/**
 * A head in as few rows as say it: the names over several columns in the first, what each of those columns is in the
 * next, and a name set in more than one line, or over its unit, in one cell. The tables of other files are written so,
 * and whoever reads a table's head by its rows (util/table.ts, headRows) stops at a row with no name over several.
 */
function headOf(head: Row[], frame: Frame): HeadCell[][] {
  const { columns } = frame;
  const left: HeadCell[][] = columns.map(() => []);
  head.forEach((row, k) => {
    for (const c of spansIn(row, frame, head.slice(k + 1)))
      if (c.tokens.length) for (let i = c.from; i <= c.to; i++) left[i]!.push(c);
  });
  const rows: HeadCell[][] = [];
  while (rows.length < HEAD_ROWS && left.some((names) => names.length)) {
    const row: HeadCell[] = [];
    for (let i = 0; i < columns.length; i++) {
      const wide = rows.length < HEAD_ROWS - 1 ? left[i]!.find((c) => c.to > c.from) : undefined;
      row.push(wide ? { ...wide, from: i } : { from: i, to: i, tokens: left[i]!.flatMap((c) => c.tokens) });
      if (!wide) left[i] = [];
      else for (; i <= wide.to; i++) left[i] = left[i]!.filter((c) => c !== wide);
      if (wide) i = wide.to;
    }
    rows.push(row);
  }
  return rows;
}

/** A name in a line of a head: the column it is put to, and the middle of its words. */
interface Named {
  i: number;
  x: number;
  period: boolean;
}

/** The columns under each name where the names under them begin again with each: "2026E 2027E" under "PER", under "PSR". */
function repeated(named: Named[], columns: Column[], under: Row[]): number[][] | undefined {
  const groups: Array<{ names: string; of: number[] }> = [];
  for (const i of columns.keys()) {
    const name = textIn(under.flatMap((r) => r.cells[i]!));
    const open = groups.at(-1);
    if (!name) continue;
    if (open && !`${open.names}|`.startsWith(`${name}|`) && open.of.at(-1) === i - 1) {
      open.names += `|${name}`;
      open.of.push(i);
    } else groups.push({ names: name, of: [i] });
  }
  const same = groups.filter((g) => g.of.length > 1);
  const over = same.map((g) => named.filter((n) => g.of.includes(n.i)));
  const one = same.length > 1 && new Set(same.map((g) => g.names)).size === 1 && over.every((n) => n.length === 1);
  if (!one) return undefined;
  return named.map((n) => same.find((g) => g.of.includes(n.i))?.of ?? [n.i]);
}

/** The columns each name of a line is over, where the lines under it name the parts: those its middle is the middle of. */
function groupsOf(named: Named[], { columns, h }: Frame, under: Row[]): Map<number, number> {
  const beside = (a: number, b: number) => a === b || under.some((r) => r.cells[a]!.length && r.cells[b]!.length);
  const dated = columns.map((_, i) => under.some((r) => r.cells[i]!.some((t) => PERIOD.test(t.text))));
  // A column is as wide as its figures and its own name.
  const wide = columns.map((c, i) => {
    const all = [c, ...under.flatMap((r) => r.cells[i]!)];
    return { left: Math.min(...all.map((t) => t.left)), right: Math.max(...all.map((t) => t.right)) };
  });
  const known = new Map<string, { off: number; spans: Array<[number, number]> }>();
  const best = (k: number, from: number): { off: number; spans: Array<[number, number]> } => {
    const name = named[k];
    if (!name) return { off: 0, spans: [] };
    const key = `${k}:${from}`;
    const before = known.get(key);
    if (before) return before;
    let found: { off: number; spans: Array<[number, number]> } | undefined;
    for (let a = name.i; a >= from; a--)
      for (let b = name.i; b < (named[k + 1]?.i ?? columns.length); b++) {
        // A year is not under a year: that of the next column is a name of its own.
        const whole = beside(a, name.i) && beside(b, name.i) && !(name.period && dated.slice(a, b + 1).some((d) => d));
        if (a !== b && !whole) continue;
        const off = Math.abs((wide[a]!.left + wide[b]!.right) / 2 - name.x) - (b - a) * h * 0.4;
        const rest = best(k + 1, b + 1);
        if (!found || off + rest.off < found.off) found = { off: off + rest.off, spans: [[a, b], ...rest.spans] };
      }
    const out = found ?? { off: 0, spans: [[name.i, name.i], ...best(k + 1, name.i + 1).spans] };
    known.set(key, out);
    return out;
  };
  const owner = new Map<number, number>();
  const again = repeated(named, wide, under);
  if (again) for (const [k, g] of again.entries()) for (const i of g) owner.set(i, named[k]!.i);
  if (again) return owner;
  for (const [k, [a, b]] of best(0, 0).spans.entries()) for (let i = a; i <= b; i++) owner.set(i, named[k]!.i);
  return owner;
}

/** The cells of a line of a head: what stands over several columns is said of each of them. */
function spansIn(row: Row, frame: Frame, under: Row[]): HeadCell[] {
  const { columns, naming, noted, pitch } = frame;
  // The names of columns of words stand at their left and say nothing of the columns beside.
  const named = row.cells.flatMap((c, i) =>
    c.length && i >= naming && i < noted
      ? [
          {
            i,
            x: middle({ left: Math.min(...c.map((t) => t.left)), right: Math.max(...c.map((t) => t.right)) }),
            period: PERIOD.test(textIn(c)),
          },
        ]
      : [],
  );
  const groups = groupsOf(named, frame, under);
  const owner = columns.map((c, i) => {
    if (row.cells[i]!.length) return i;
    const over = groups.get(i);
    if (over !== undefined) return over;
    const near = [...named].sort((a, b) => Math.abs(a.x - middle(c)) - Math.abs(b.x - middle(c)))[0];
    if (!near || i < naming || i >= noted || groups.size > named.length) return -1;
    // A word right over one column says nothing of the next; one that stands off it is over both.
    const off = near.x - middle(columns[near.i]!);
    const both = Math.abs(off) > pitch * 0.3 && Math.sign(off) === Math.sign(i - near.i);
    return both && Math.abs(near.x - middle(c)) <= pitch * 1.7 ? near.i : -1;
  });
  const out: HeadCell[] = [];
  owner.forEach((o, i) => {
    const last = out.at(-1);
    if (last && o >= 0 && owner[i - 1] === o) last.to = i;
    else out.push({ from: i, to: i, tokens: o >= 0 ? row.cells[o]! : [] });
  });
  return out;
}

/** The runs of the page without the parts that went into tables. A run none of which did is the run itself. */
function without(runs: TextRun[], used: Part[]): TextRun[] {
  const taken = new Map<TextRun, Array<[number, number]>>();
  for (const p of used) taken.set(p.of, [...(taken.get(p.of) ?? []), [p.from, p.to]]);
  return runs.flatMap((run) => {
    const spans = taken.get(run);
    if (!spans) return [run];
    const words = partsOf(run).filter((p) => !spans.some(([a, b]) => p.from >= a && p.to <= b));
    return words.map(({ of: _of, from: _from, to: _to, spaced: _spaced, ...rest }) => rest);
  });
}

/** The tables among a page's words, and the words that are in none. Pure. */
export function alignedTables(runs: TextRun[]): { tables: PdfTable[]; rest: TextRun[] } {
  const lines = linesOf(runs);
  const blocks = blocksOf(lines).map(trimmed).flatMap(sidesOf);
  const tables: PdfTable[] = [];
  const used: Part[] = [];
  const reach = ({ columns, strips }: Block) => {
    const ys = strips.map((s) => s.figures[0]!.y);
    return { left: columns[0]!.left, right: columns.at(-1)!.right, top: Math.max(...ys), bottom: Math.min(...ys) };
  };
  const read = (block: Block): void => {
    if (block.strips.length < 2) return;
    const own = reach(block);
    const beside = blocks
      .map(reach)
      .filter((o) => (o.left >= own.right || o.right <= own.left) && o.top >= own.bottom && o.bottom <= own.top);
    const found = tableOf(block, lines, beside);
    if (!found) return;
    if ('cut' in found) {
      for (const strips of [
        block.strips.filter((s) => s.line[0]!.y > found.cut),
        block.strips.filter((s) => s.line[0]!.y < found.cut),
      ])
        read({
          apart: block.apart,
          columns: block.columns.filter((c) => strips.some((s) => s.figures.some((f) => overlap(c, f) > 0))),
          strips,
        });
      return;
    }
    if (found.used.some((p) => used.includes(p))) return;
    tables.push(found.table);
    used.push(...found.used);
  };
  for (const b of blocks) read(b);
  return tables.length ? { tables, rest: without(runs, used) } : { tables, rest: runs };
}
