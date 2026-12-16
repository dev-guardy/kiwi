/**
 * What a slide's layout says about its words, beyond the order they are read in (pptx.ts).
 *
 * A slide is a canvas. Most decks made in government and business offices type the title into a
 * plain text box, not into the title placeholder, so the file does not say which words name the
 * slide; it shows it, by size and place. The same canvas repeats the deck's own name and a section
 * number at the same spot on every slide, which say nothing about any one of them; it writes a
 * chart's name in a box under the chart, and the totals of a stacked bar in boxes over it.
 *
 * These are read here from where each shape sits and how large its text is printed, the way a
 * person reads a slide, and never from what the words are.
 */
import type { Box } from './pptx.ts';

/** A shape of one slide as far as this module needs it, in slide coordinates. */
export interface Placed<Id = unknown> {
  id: Id;
  kind: 'text' | 'chart' | 'table' | 'other';
  box?: Box;
  /** Text shapes: the paragraphs, joined by a space. */
  text: string;
  paragraphs: number;
  /** Text shapes: the largest print size in points, as the file sets it or inherits it. */
  size?: number;
  /** A placeholder's type, when the shape is one. */
  placeholder?: string;
  /** Charts: whether the chart names itself. */
  titled?: boolean;
  /** Charts and tables: the figures they hold, as written ("1,234", "15.3%"). */
  figures?: string[];
  /** Charts: the names of their series and categories, which a legend repeats. */
  names?: string[];
}

export interface Dims {
  w: number;
  h: number;
}

/** Only figures, signs and separators: what is printed over a chart as a value. */
const FIGURES_ONLY = /^[\s\d.,%+\-−–()~/:]+$/;
const hasDigit = /\d/;
/** A number, a Roman numeral or one character alone: the number of a section, not its name. */
const MARKER = /^(?:[\d.,\s()-]+|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫ]+\.?|[IVX]{1,4}\.?|\p{L}\.?|[A-Z]\d{0,2})$/u;
/** Marks a layout puts in front of a name ("▶ 개요", "■ 추진 배경"): decoration. Brackets are part of the name ("「민원24」로"). */
const LEAD = /^[\s▶▷►▸▪▫■□◆◇◈●○◎◉★☆※•·∎\-–—=_*]+/u;
const TRAIL = /[\s■□▪▫◆◇◈●○◎◉◀◁◄◂★☆※•·∎\-–—=_*:：]+$/u;
/** What explains a table or a chart, and is no name: units, notes, sources. */
const NOTE =
  /^(?:\(?\s*단위|\(?\s*unit\b|[*※†]|주\s*\d*\s*[:：)]|자료\s*[:：]|출처\s*[:：]|source\s*[:：]|note\s*[:：])/iu;

const letters = (s: string) => (s.match(/\p{L}/gu) ?? []).length;
const squash = (s: string) => s.replace(/\s+/g, '');

/**
 * Where a shape is, coarsely: its place on a grid of fiftieths of the slide, so that the same box
 * nudged by a few points on another slide is the same place.
 */
const placeKey = (b: Box, d: Dims) => `${Math.round((b.x / d.w) * 50)},${Math.round((b.y / d.h) * 50)}`;
/** A text shape's place and its words: the same box on two slides has the same key. */
export const spotKey = (p: Placed<unknown>, d: Dims) =>
  p.kind === 'text' && p.box && p.text ? `${placeKey(p.box, d)}|${squash(p.text)}` : '';
/** The words of a shape with digits as "#": "1" and "2" in the section-number box are the same furniture. */
const furnitureText = (s: string) => squash(s).replace(/\d+/g, '#');

/**
 * Text that stands at the same place on most slides of a deck, with the same words (any number
 * read as the same): the deck's name across the top, a section number in its box, an organisation
 * in a corner. Like the running header of a printed page, it is taken out of every slide's text.
 * A deck of fewer than three slides has none.
 */
export function deckFurniture<Id>(slides: Array<Array<Placed<Id>>>, d: Dims): { ids: Set<Id>; texts: string[] } {
  const ids = new Set<Id>();
  const texts: string[] = [];
  if (slides.length < 3) return { ids, texts };
  const key = (p: Placed<Id>) =>
    p.kind === 'text' && p.box && p.text ? `${placeKey(p.box, d)}|${furnitureText(p.text)}` : undefined;
  const count = new Map<string, number>();
  for (const slide of slides) {
    const seen = new Set<string>();
    for (const p of slide) {
      const k = key(p);
      if (k && !seen.has(k)) {
        seen.add(k);
        count.set(k, (count.get(k) ?? 0) + 1);
      }
    }
  }
  const threshold = Math.max(3, Math.ceil(slides.length * 0.6));
  const shown = new Set<string>();
  for (const slide of slides)
    for (const p of slide) {
      const k = key(p);
      if (!k || (count.get(k) ?? 0) < threshold) continue;
      ids.add(p.id);
      const t = p.text.replace(/\d+/g, '#').trim();
      if (!shown.has(t) && texts.length < 20) {
        shown.add(t);
        texts.push(t);
      }
    }
  return { ids, texts };
}

/** Hangul set letter by letter for show: "목 차", "금 융". */
const SPACED = /^[가-힣](?: [가-힣]){1,5}$/;

/**
 * The words of a shape as a name: without the marks in front of it and behind it, and a name set
 * letter by letter ("목 차") closed up ("목차").
 */
export const asName = (text: string) => {
  const n = text.replace(LEAD, '').replace(TRAIL, '').replace(/\s+/g, ' ').trim();
  return SPACED.test(n) ? n.replace(/ /g, '') : n;
};

/** Two pieces of a name typed in two boxes: "운영사" + "를 위한" is one word; other pieces are two. */
const glue = (a: string, b: string) =>
  /^(?:은|는|이|가|을|를|의|에|와|과|도|로|으로|에서|에게)(?=\s|$)/.test(b) ? `${a}${b}` : `${a} ${b}`;

/** Points to the slide's units: one point is 12,700 EMU. */
const EMU_PER_POINT = 12_700;

/**
 * The words that name a slide that has no title of its own, and the shapes they come from.
 *
 * Read as a person reads it: the largest short text in the band across the top of the slide (its
 * upper quarter); on a slide with nothing there, as a section's divider is laid out, the largest in
 * its upper three fifths. A text is short when it is at most three lines and sixty characters; it is
 * a name when it has at least two letters, is not a number or a numeral alone, nor a unit, a note or
 * a source, and is printed at least as large as most of the slide's text. A name set in two boxes
 * side by side ("가람시의 믿음직한" "이동 수단이 되겠습니다.") or over lines of its own boxes in the same
 * size is put together. A slide where nothing qualifies has no name, and keeps its number.
 *
 * Two layouts are read past. A section's name set at the same place on the slides next to this one
 * (`repeated`) heads the section, not the slide: the largest text of the band that is this slide's
 * own names it, if there is one printed at least three fifths as large. Three or more texts in the
 * same size that do not make one name (a table of contents) are a list: the name is looked for
 * among the rest.
 */
export function slideTitle<Id>(
  items: Array<Placed<Id>>,
  d: Dims,
  skip: Set<Id>,
  repeated: (p: Placed<Id>) => boolean = () => false,
): { text: string; ids: Id[] } | undefined {
  const texts = items.filter((p) => p.kind === 'text' && !skip.has(p.id) && p.text);
  if (!texts.length) return undefined;
  // The size most of the slide's words are printed in, by characters.
  const bySize = texts
    .filter((p) => p.size)
    .flatMap((p) => Array.from({ length: Math.min(400, p.text.length) }, () => p.size!));
  bySize.sort((a, b) => a - b);
  const usual = bySize.length ? bySize[Math.floor(bySize.length / 2)]! : 0;
  const sizeOf = (p: Placed<Id>) => p.size ?? usual;
  const name = (p: Placed<Id>) => asName(p.text);
  const candidates = texts.filter((p) => {
    const n = name(p);
    return (
      !!p.box &&
      p.paragraphs <= 3 &&
      n.length >= 2 &&
      n.length <= 60 &&
      letters(n) >= 2 &&
      !MARKER.test(n) &&
      !NOTE.test(n) &&
      !FIGURES_ONLY.test(n) &&
      sizeOf(p) >= usual * 0.95
    );
  });
  return nameOf(candidates, d, sizeOf, repeated);
}

function nameOf<Id>(
  candidates: Array<Placed<Id>>,
  d: Dims,
  sizeOf: (p: Placed<Id>) => number,
  repeated: (p: Placed<Id>) => boolean,
): { text: string; ids: Id[] } | undefined {
  const name = (p: Placed<Id>) => asName(p.text);
  const centre = (p: Placed<Id>) => p.box!.y + p.box!.h / 2;
  const top = candidates.filter((p) => centre(p) <= d.h * 0.25);
  const pool = top.length ? top : candidates.filter((p) => centre(p) <= d.h * 0.6);
  if (!pool.length) return undefined;
  const ranked = [...pool].sort((a, b) => sizeOf(b) - sizeOf(a) || a.box!.y - b.box!.y || a.box!.x - b.box!.x);
  let best = ranked[0]!;
  if (repeated(best)) best = ranked.find((p) => !repeated(p) && sizeOf(p) >= sizeOf(best) * 0.6) ?? best;
  const size = sizeOf(best);
  const line = size * EMU_PER_POINT;
  const others = candidates.filter((p) => p !== best && squash(name(p)) !== squash(name(best)));
  // Beside it on the same line, printed in about its size.
  const span = (p: Placed<Id>) => [p.box!.y, p.box!.y + Math.max(p.box!.h, line)] as const;
  const [y0, y1] = span(best);
  const beside = others.filter((p) => {
    const [a, b] = span(p);
    const overlap = Math.min(b, y1) - Math.max(a, y0);
    return sizeOf(p) >= size * 0.5 && overlap >= Math.min(b - a, y1 - y0) * 0.5;
  });
  // Four or more in a row are a row of items ("STEP 1" … "STEP 5"), not one name set in pieces.
  if (beside.length >= 3) {
    const rest = candidates.filter((p) => p !== best && !beside.includes(p));
    return (rest.length ? nameOf(rest, d, sizeOf, repeated) : undefined) ?? undefined;
  }
  let row = [best, ...beside].sort((a, b) => a.box!.x - b.box!.x);
  // Under it, in its own size: the next line of the same name.
  const left = Math.min(...row.map((p) => p.box!.x));
  const right = Math.max(...row.map((p) => p.box!.x + p.box!.w));
  const below: Array<Placed<Id>> = [];
  let bottom = Math.max(...row.map((p) => p.box!.y));
  for (const p of others.filter((q) => !beside.includes(q)).sort((a, b) => a.box!.y - b.box!.y)) {
    if (p.box!.y <= bottom || below.length >= 2) continue;
    const sameSize = Math.abs(sizeOf(p) - size) <= size * 0.15;
    const near = p.box!.y - bottom <= line * 1.8;
    const under = p.box!.x < right && p.box!.x + p.box!.w > left;
    if (!(sameSize && near && under)) break;
    below.push(p);
    bottom = p.box!.y;
  }
  const join = (ps: Array<Placed<Id>>) => ps.map(name).reduce((a, b) => (a ? glue(a, b) : b), '');
  let text = join(row);
  if (below.length && `${text} ${join(below)}`.length <= 80) {
    text = `${text} ${join(below)}`;
    row = [...row, ...below];
  }
  if (text.length > 80) {
    // Many texts in this size that make no one name: a list. Its items name nothing; something else may.
    const alike = candidates.filter((p) => Math.abs(sizeOf(p) - size) <= size * 0.05);
    if (alike.length >= 3) {
      const rest = candidates.filter((p) => !alike.includes(p));
      const other = rest.length ? nameOf(rest, d, sizeOf, repeated) : undefined;
      if (other) return other;
    }
    text = name(best);
    row = [best];
  }
  return { text, ids: row.map((p) => p.id) };
}

/** Whether a text shape is the same words as a name: a second copy of the slide's title (a tab and a box). */
export const sameName = (text: string, title: string) => squash(asName(text)) === squash(title);

/** Wholly in brackets, "(육상)": an aside written by a part of a chart, not a name. */
const ASIDE = /^[(（[［][^)）\]］]*[)）\]］]$/;
/** Whether a text is one of a chart's own series or categories, as a legend writes them. */
const namedIn = (chart: Placed<unknown>, text: string) => {
  const k = squash(asName(text)).toLowerCase();
  return !!k && (chart.names ?? []).some((n) => squash(n).toLowerCase() === k);
};

/**
 * Short texts that name a chart that does not name itself. The box is centred on the chart, in the
 * lower half of its frame or just under it (where a pie's name stands), or at its top or just over it;
 * it is a few words, not a figure, not an aside in brackets and not one of the chart's own series (a
 * legend). Each chart gets the nearest to its edge; a box names one chart only.
 */
export function chartCaptions<Id>(items: Array<Placed<Id>>, skip: Set<Id>): Map<Id, { text: string; id: Id }> {
  const out = new Map<Id, { text: string; id: Id }>();
  const taken = new Set<Id>();
  // A pie's name may stand over its total, in two lines: "전체" "(24,816)".
  const texts = items.filter((p) => p.kind === 'text' && p.box && !skip.has(p.id) && p.paragraphs <= 2);
  for (const chart of items.filter((p) => p.kind === 'chart' && p.box && !p.titled)) {
    const c = chart.box!;
    let best: { p: Placed<Id>; gap: number } | undefined;
    for (const p of texts) {
      if (taken.has(p.id)) continue;
      const n = asName(p.text);
      if (
        n.length < 2 ||
        n.length > 30 ||
        letters(n) < 2 ||
        NOTE.test(n) ||
        MARKER.test(n) ||
        ASIDE.test(n) ||
        namedIn(chart, n)
      )
        continue;
      const b = p.box!;
      const mid = b.x + b.w / 2;
      if (Math.abs(mid - (c.x + c.w / 2)) > c.w * 0.15) continue;
      const cy = b.y + b.h / 2;
      const bottom = c.y + c.h;
      const gap =
        cy >= c.y + c.h / 2 && cy <= bottom + c.h / 6
          ? Math.abs(bottom - cy)
          : cy >= c.y - c.h / 6 && cy <= c.y + c.h * 0.2
            ? Math.abs(cy - c.y)
            : Infinity;
      if (!Number.isFinite(gap)) continue;
      if (!best || gap < best.gap) best = { p, gap };
    }
    if (best) {
      taken.add(best.p.id);
      out.set(chart.id, { text: asName(best.p.text), id: best.p.id });
    }
  }
  return out;
}

/**
 * Boxes beside a chart that repeat its series' names: a legend drawn by hand. The names are in the
 * chart's own reading; read where they stand they are a row of words with nothing to say.
 */
export function chartLegends<Id>(items: Array<Placed<Id>>, skip: Set<Id>): Set<Id> {
  const out = new Set<Id>();
  const charts = items.filter((p) => p.kind === 'chart' && p.box && p.names?.length);
  for (const p of items) {
    if (p.kind !== 'text' || !p.box || skip.has(p.id) || p.paragraphs !== 1) continue;
    const cx = p.box.x + p.box.w / 2;
    const cy = p.box.y + p.box.h / 2;
    const near = charts.find((c) => {
      const b = c.box!;
      return (
        cx >= b.x - b.w * 0.05 &&
        cx <= b.x + b.w * 1.05 &&
        cy >= b.y - b.h * 0.15 &&
        cy <= b.y + b.h * 1.15 &&
        namedIn(c, p.text)
      );
    });
    if (near) out.add(p.id);
  }
  return out;
}

/**
 * What is written on a chart in boxes of its own: figures (the totals over a stacked bar, a value set
 * by hand) and short words (an aside pointing at a bar). Read where they stand they are a column of
 * scraps in no order; they belong to the chart, from left to right, as its categories run, figures
 * apart from words.
 */
export function chartLabels<Id>(
  items: Array<Placed<Id>>,
  skip: Set<Id>,
): Map<Id, { figures: string[]; words: string[]; ids: Id[] }> {
  const out = new Map<Id, { figures: string[]; words: string[]; ids: Id[] }>();
  const charts = items.filter((p) => p.kind === 'chart' && p.box);
  const short = (p: Placed<Id>) => p.paragraphs <= 2 && p.text.replace(/\s+/g, '').length <= 24;
  // A unit or a note in the chart's frame is read as its own line, as it is under a table.
  const labels = items.filter(
    (p) => p.kind === 'text' && p.box && !skip.has(p.id) && p.text && short(p) && !NOTE.test(asName(p.text)),
  );
  const found = new Map<Id, Array<Placed<Id>>>();
  for (const l of labels) {
    const cx = l.box!.x + l.box!.w / 2;
    const cy = l.box!.y + l.box!.h / 2;
    const figure = hasDigit.test(l.text) && FIGURES_ONLY.test(l.text);
    // Figures may stand just outside the plot (over the tallest bar); words only inside it.
    const chart = charts.find((c) => {
      const b = c.box!;
      const padX = figure ? b.w * 0.03 : 0;
      const padY = figure ? b.h * 0.05 : 0;
      return cx >= b.x - padX && cx <= b.x + b.w + padX && cy >= b.y - padY && cy <= b.y + b.h + padY;
    });
    if (!chart) continue;
    const list = found.get(chart.id) ?? [];
    list.push(l);
    found.set(chart.id, list);
  }
  for (const [id, list] of found) {
    const figures = list.filter((p) => hasDigit.test(p.text) && FIGURES_ONLY.test(p.text));
    list.sort((a, b) => a.box!.x - b.box!.x || a.box!.y - b.box!.y);
    const text = (p: Placed<Id>) => p.text.replace(/\s+/g, ' ').trim();
    out.set(id, {
      figures: list.filter((p) => figures.includes(p)).map(text),
      words: list.filter((p) => !figures.includes(p)).map(text),
      ids: list.map((p) => p.id),
    });
  }
  return out;
}

/** A figure as compared: "1,234" and "1234" are one number; a dash or an empty cell is none. */
const figureKey = (s: string) => {
  const t = s.replace(/[\s,]/g, '');
  return /^[-+−]?\d+(?:\.\d+)?%?$/.test(t) ? t.replace('−', '-') : undefined;
};

/**
 * Charts that draw a table on the same slide: every figure of the chart is one of the table's.
 * Read as text they would say the same numbers twice; the table says them.
 */
export function chartsOfTables<Id>(items: Array<Placed<Id>>): Set<Id> {
  const out = new Set<Id>();
  const tables = items.filter((p) => p.kind === 'table' && p.figures?.length);
  if (!tables.length) return out;
  const pool = new Map<string, number>();
  for (const t of tables)
    for (const f of t.figures!) {
      const k = figureKey(f);
      if (k) pool.set(k, (pool.get(k) ?? 0) + 1);
    }
  for (const c of items.filter((p) => p.kind === 'chart' && p.figures?.length)) {
    const keys = c.figures!.map(figureKey).filter((k): k is string => !!k);
    if (keys.length < 3) continue;
    const need = new Map<string, number>();
    for (const k of keys) need.set(k, (need.get(k) ?? 0) + 1);
    if ([...need].every(([k, n]) => (pool.get(k) ?? 0) >= n)) out.add(c.id);
  }
  return out;
}
