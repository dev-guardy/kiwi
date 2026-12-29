/**
 * A chart in an Office file (a slide's, a Word document's, a workbook's) as the table of numbers it draws.
 *
 * A chart part keeps, beside the reference to its workbook, the values the chart was last drawn from: its series'
 * names, their categories and values, and the number formats they are shown in. Read from there, a chart is the
 * numbers on it, exactly, which a picture of it read by a vision model is not: those are what people ask about.
 *
 * Two kinds of part hold a chart: the one every Office writes ("c:chartSpace"), and the one the kinds added in 2016
 * are written in ("cx:chartSpace": waterfall, tree map, sunburst, histogram, box plot, funnel, map).
 */
import { words } from '../content/index.ts';
import { rowLine } from './table.ts';
import type { Line } from './types.ts';
import { at, child, childrenOf, descendants, type XmlElement } from './xml.ts';

/** Text as it is stored: no control characters, one space where the slide had a break or a run of blanks. */
export const cleanText = (s: string) =>
  s
    .replace(/_x000[bBdD]_/g, ' ')
    .replace(/[\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * A number as the chart shows it. The file keeps the raw value and a spreadsheet
 * number format; "0.153" under "0.0%" is drawn as 15.3%, and that is what a person
 * who saw the slide will search for. Only the plain shapes of a format are
 * followed; anything else gives the value itself, without the noise of binary fractions.
 */
function formatNumber(raw: string, code = 'General'): string {
  const value = Number(raw);
  if (!raw.trim() || !Number.isFinite(value)) return cleanText(raw);
  const section = (code.split(';')[0] ?? '').replace(/"[^"]*"|\\.|\[[^\]]*\]|[_*]./g, '').trim();
  const plain = /^([#0?,]*[#0?])(?:\.([#0?]+))?\s*(%?)$/.exec(section);
  if (plain) {
    const decimals = plain[2] ?? '';
    const text = (plain[3] ? value * 100 : value).toLocaleString('en-US', {
      minimumFractionDigits: decimals.replace(/[^0]/g, '').length,
      maximumFractionDigits: decimals.length,
      useGrouping: plain[1]!.includes(','),
    });
    return text + plain[3];
  }
  if (/[ymd]/i.test(section) && !/[#0hs]/i.test(section) && value >= 1 && value < 2_958_466) {
    // A date axis: the value counts days from the spreadsheet's day zero, 30 December 1899.
    const iso = new Date(Date.UTC(1899, 11, 30) + Math.round(value) * 86_400_000).toISOString();
    return /d/i.test(section) ? iso.slice(0, 10) : /m/i.test(section) ? iso.slice(0, 7) : iso.slice(0, 4);
  }
  return String(Number(value.toPrecision(12)));
}

/**
 * The values a chart keeps beside the reference to its workbook: what the
 * spreadsheet held when the chart was last drawn. Category labels on several
 * levels (a year above its quarters) are joined, outer level first; an outer
 * label is written once and stands for the points up to the next one.
 */
function cachedPoints(ref: XmlElement | undefined): string[] {
  const out: string[] = [];
  const multi = at(ref, 'c:multiLvlStrRef', 'c:multiLvlStrCache');
  if (multi) {
    for (const lvl of childrenOf(multi, 'c:lvl')) {
      const count = Number(child(multi, 'c:ptCount')?.attrs.val) || 0;
      const labels: string[] = [];
      for (const pt of childrenOf(lvl, 'c:pt'))
        labels[Number(pt.attrs.idx) || 0] = cleanText(child(pt, 'c:v')?.text ?? '');
      let current = '';
      for (let i = 0; i < Math.max(count, labels.length); i++) {
        current = labels[i] ?? current;
        // Levels are stored innermost first.
        out[i] = out[i] ? `${current} ${out[i]}`.trim() : current;
      }
    }
    return out;
  }
  const cache =
    at(ref, 'c:strRef', 'c:strCache') ??
    at(ref, 'c:numRef', 'c:numCache') ??
    child(ref, 'c:strLit') ??
    child(ref, 'c:numLit');
  const numeric = cache?.name === 'c:numCache' || cache?.name === 'c:numLit';
  const format = child(cache, 'c:formatCode')?.text;
  for (const pt of childrenOf(cache, 'c:pt')) {
    const v = child(pt, 'c:v')?.text ?? '';
    const i = Number(pt.attrs.idx) || 0;
    if (i < 100_000) out[i] = numeric ? formatNumber(v, pt.attrs.formatCode ?? format) : cleanText(v);
  }
  return out;
}

/** Text typed into a chart (its title), or taken from a cell. */
function chartText(tx: XmlElement | undefined): string {
  const rich = child(tx, 'c:rich') ?? child(tx, 'cx:rich');
  if (rich)
    return cleanText(
      childrenOf(rich, 'a:p')
        .map((p) =>
          descendants(p, 'a:t')
            .map((t) => t.text)
            .join(''),
        )
        .join(' '),
    );
  const typed = child(tx, 'c:v') ?? at(tx, 'cx:txData', 'cx:v');
  return cleanText(typed?.text ?? cachedPoints(tx).join(' '));
}

/**
 * What is written on a series' points besides their values: labels typed by hand ("▲ 12%", "목표 달성"), and
 * labels taken from cells of their own. A label that is a field ("[VALUE]") says what the values say already.
 */
function pointLabels(ser: XmlElement): string[] {
  const out: string[] = [];
  for (const pt of descendants(ser, 'c15:dlblRangeCache').flatMap((cache) => childrenOf(cache, 'c:pt')))
    out[Number(pt.attrs.idx) || 0] = cleanText(child(pt, 'c:v')?.text ?? '');
  for (const label of childrenOf(child(ser, 'c:dLbls'), 'c:dLbl')) {
    const text = chartText(child(label, 'c:tx')).replace(/\[[\p{Lu} ]+\]/gu, ' ');
    const i = Number(child(label, 'c:idx')?.attrs.val) || 0;
    if (/[\p{L}\p{N}]/u.test(text)) out[i] = cleanText(text);
  }
  return out;
}

interface Series {
  name: string;
  categories: string[];
  values: string[];
  labels: string[];
}

/** The series of a chart of the kinds added in 2016: each names the data it draws, held apart from it by number. */
function newerSeries(space: XmlElement): Series[] {
  const levels = (dim: XmlElement | undefined) => {
    const out: string[] = [];
    // Innermost first, as in the older kind; every point says its own label on every level.
    for (const lvl of childrenOf(dim, 'cx:lvl'))
      for (const pt of childrenOf(lvl, 'cx:pt')) {
        const i = Number(pt.attrs.idx) || 0;
        if (i >= 100_000) continue;
        const said = dim?.name === 'cx:numDim' ? formatNumber(pt.text, lvl.attrs.formatCode) : cleanText(pt.text);
        out[i] = [said, out[i] ?? ''].filter(Boolean).join(' ');
      }
    return Array.from(out, (t) => t ?? '');
  };
  const data = new Map(childrenOf(child(space, 'cx:chartData'), 'cx:data').map((d) => [d.attrs.id ?? '', d]));
  return descendants(at(space, 'cx:chart', 'cx:plotArea'), 'cx:series').flatMap((ser, i) => {
    const drawn = data.get(child(ser, 'cx:dataId')?.attrs.val ?? '');
    // The line of a Pareto chart is worked out from the columns under it, and has no data of its own.
    if (!drawn) return [];
    const name = chartText(child(ser, 'cx:tx')) || words.deck.series(i + 1);
    return [
      { name, categories: levels(child(drawn, 'cx:strDim')), values: levels(child(drawn, 'cx:numDim')), labels: [] },
    ];
  });
}

/**
 * A chart as a table of the numbers it draws: a line naming it, a header row with
 * the series, a row for each category. A chart is a picture of numbers, and the
 * numbers are what gets asked about. Series that do not share their categories
 * (the points of a scatter chart) each get rows of their own.
 */
export function chartSeries(doc: XmlElement | undefined): Series[] {
  const newer = child(doc, 'cx:chartSpace');
  if (newer) return newerSeries(newer);
  const chart = at(doc, 'c:chartSpace', 'c:chart');
  return (child(chart, 'c:plotArea')?.children ?? [])
    .flatMap((group) => childrenOf(group, 'c:ser'))
    .map((ser, i) => ({
      name: chartText(child(ser, 'c:tx')) || words.deck.series(i + 1),
      categories: cachedPoints(child(ser, 'c:cat') ?? child(ser, 'c:xVal')),
      values: cachedPoints(child(ser, 'c:val') ?? child(ser, 'c:yVal')),
      labels: pointLabels(ser),
    }));
}

/** The words a chart names itself by, if any. */
export const chartTitle = (doc: XmlElement | undefined) =>
  chartText(
    at(doc, 'c:chartSpace', 'c:chart', 'c:title', 'c:tx') ?? at(doc, 'cx:chartSpace', 'cx:chart', 'cx:title', 'cx:tx'),
  );

/** What a chart's axes are named: the one its categories stand along, and those its values are read on, which is where their unit is written. */
function axisNames(doc: XmlElement | undefined): { across: string; values: string[] } {
  const axes = (
    at(doc, 'c:chartSpace', 'c:chart', 'c:plotArea') ?? at(doc, 'cx:chartSpace', 'cx:chart', 'cx:plotArea')
  )?.children.filter((c) => /^(?:c:(?:cat|date|ser|val)Ax|cx:axis)$/.test(c.name));
  let across = '';
  const values: string[] = [];
  // Points placed by two numbers have two axes of values: the one along the foot is where their first number is read.
  const placed = !axes?.some((a) => /^c:(?:cat|date)Ax$/.test(a.name));
  for (const a of axes ?? []) {
    const title = child(a, 'c:title') ?? child(a, 'cx:title');
    const name = chartText(child(title, 'c:tx') ?? child(title, 'cx:tx'));
    if (!name) continue;
    const foot =
      a.name === 'c:valAx'
        ? placed && /^[bt]$/.test(child(a, 'c:axPos')?.attrs.val ?? '')
        : a.name === 'cx:axis'
          ? !!child(a, 'cx:catScaling')
          : a.name !== 'c:serAx';
    if (foot && !across) across = name;
    else if (!values.includes(name)) values.push(name);
  }
  return { across, values };
}

/** The part that holds the chart a drawing shows, of either kind. */
export const chartRef = (el: XmlElement | undefined): string | undefined =>
  (child(el, 'c:chart') ?? child(el, 'cx:chart'))?.attrs['r:id'];

/**
 * A chart part, with what is drawn over it: boxes typed inside the chart (its unit, a note on one of its bars) are kept
 * in a part of their own, which is read into the element that names it.
 */
export function chartPart(
  part: string,
  read: (part: string) => XmlElement | undefined,
  targetOf: (part: string, id: string) => string | undefined,
): XmlElement | undefined {
  const doc = read(part);
  const over = at(doc, 'c:chartSpace', 'c:userShapes');
  const target = over && targetOf(part, over.attrs['r:id'] ?? '');
  const drawn = target ? read(target) : undefined;
  if (over && drawn) over.children.push(...drawn.children);
  return doc;
}

/** What is typed in the boxes drawn over a chart. */
const drawnOver = (doc: XmlElement | undefined): string[] =>
  descendants(at(doc, 'c:chartSpace', 'c:userShapes'), 'cdr:txBody')
    .map((box) =>
      descendants(box, 'a:p')
        .map((p) =>
          descendants(p, 'a:t')
            .map((t) => t.text)
            .join(''),
        )
        .join(' '),
    )
    .map(cleanText)
    .filter(Boolean);

/**
 * What the slide says about a chart besides the chart itself (deck.ts): the box that names it, the
 * figures typed over it, and whether it draws a table that is on the slide too.
 */
export interface ChartContext {
  caption?: string;
  labels?: { figures: string[]; words: string[] };
  drawsTable?: boolean;
}

/** A point's value, and what is written on it where that says more. */
function labelled(s: Series, i: number): string {
  const [value, label] = [s.values[i] ?? '', s.labels[i] ?? ''];
  if (!label || label === value) return value;
  return value ? `${value} (${label})` : label;
}

export function chartLines(doc: XmlElement | undefined, page?: number, around: ChartContext = {}): Line[] {
  const series = chartSeries(doc);
  const title = chartTitle(doc) || around.caption || '';
  if (!title && !series.some((s) => s.values.length || s.categories.length)) return [];
  // The table beside it says these numbers already; the chart is named, and not read twice.
  if (around.drawsTable) return [{ text: words.deck.chartOfTable(title), page }];
  const axes = axisNames(doc);
  const lines: Line[] = [{ text: words.deck.chart(title).trim(), page }];
  if (axes.values.length) lines.push({ text: words.deck.chartAxis(axes.values), page });
  for (let i = 0; i < series.length; ) {
    const first = series[i]!;
    let j = i + 1;
    while (j < series.length && series[j]!.categories.join('\u0001') === first.categories.join('\u0001')) j++;
    const together = series.slice(i, j);
    const rows = Math.max(first.categories.length, ...together.map((s) => s.values.length));
    i = j;
    // A chart kept without what it drew (its workbook was never opened) has names at the most.
    if (!rows) continue;
    lines.push({
      text: rowLine([axes.across || words.deck.category, ...together.map((s) => s.name)]),
      table: true,
      begins: true,
      page,
    });
    for (let r = 0; r < rows; r++)
      lines.push({
        text: rowLine([first.categories[r] || String(r + 1), ...together.map((s) => labelled(s, r))]),
        table: true,
        page,
      });
  }
  if (around.labels?.figures.length) lines.push({ text: words.deck.chartFigures(around.labels.figures), page });
  const typed = [...(around.labels?.words ?? []), ...drawnOver(doc)];
  if (typed.length) lines.push({ text: words.deck.chartWords(typed), page });
  return lines;
}
