/**
 * What a chart of a PDF says, read from where its words stand.
 *
 * A chart is lines and boxes, and beside them words: the marks of its scales, the years under it, the value on top of
 * each bar. Read a line at a time they came out as "60 45 48.6 40 50 40.9 35 40 30 29.3 … 2022 2023 2024", and which
 * value was which year's was lost: a page of the wiki gave 2027's sales as 2026's. Their places say it. Under the bars
 * stands a row of words evenly apart, over each of them its value, and the higher the value the higher it stands, which
 * nothing but a chart does: so it is told from other words set in rows.
 *
 * What is left is said as it was: a chart with two values over a year that nothing tells apart, one whose values are not
 * printed, one lying on its side (whose words are read along with their values as they stand).
 */
import { words as say } from '../content/index.ts';
import { endOf, type Line, linesOf, pieces, textOf } from './pdf-runs.ts';
import type { TextRun } from './pdf-table.ts';
import { rowLine } from './table.ts';

interface Word {
  text: string;
  runs: TextRun[];
  x: number;
  y: number;
  h: number;
  left: number;
  right: number;
}

/** A value as it is printed on a chart: "48.6", "1,098", "(1.0)", "△3.2", "85%", "3.9x". */
const VALUE = /^\(?[-+–−△▲▼$₩]?\d[\d,]*(?:\.\d+)?\s?(?:%p?|x|배)?\)?$/;
/** A year, a quarter or a month in figures alone; the other words of an axis are not figures. */
const YEAR = /^['’]?(?:19|20)?\d{2}(?:[.\-/]\d{1,2})?[EFPAef]?$/;
const UNIT = /^\(.{1,14}\)$/;

const figureOf = (text: string): number => {
  const n = Number(text.replace(/[^\d.]/g, ''));
  return /^\(.*\)$|^[-–−△▼]/.test(text) ? -n : n;
};

/** So much of the space between two labels may one stand out of its place. */
const EVEN = 0.3;
/** Words on an axis at the least, and values over them: fewer are any words set beside each other. */
const LEAST = 3;
/** The share of the labels with a value over them. */
const FILLED = 0.6;
/** Of any two values, how often the greater stands higher. */
const HIGHER = 0.9;
/** As level as makes no difference: values written in one stretch are all at the height of the first. */
const LEVEL = 0.2;

const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]!;

/** A stretch of a run that holds several labels, and the run it is of. */
type Part = TextRun & { of?: TextRun };

/** Labels in one run, as a program that writes a whole axis at once leaves them: "3Q24 4Q24 1Q25", "17.9%18.2%", "1,0001,000". */
function partsOf(r: TextRun): Part[] {
  const text = r.str.trimEnd();
  const words = [...text.matchAll(/\S+/g)];
  const touching = /^(?:[-+]?\d+(?:\.\d+)?%){2,}$|^(?:\d{1,3}(?:,\d{3})+){2,}$/.test(text)
    ? [...text.matchAll(/[-+]?\d+(?:\.\d+)?%|\d{1,3}(?:,\d{3})+/g)]
    : [];
  const apart =
    (words.length > 1 && words.every((w) => VALUE.test(w[0]) && /[%.,]/.test(w[0]))) ||
    (words.length >= LEAST && words.every((w) => /\d/.test(w[0]) && w[0].length <= 7));
  const each = touching.length ? touching : apart ? words : [];
  const wide = r.w / text.length;
  return each.length < 2
    ? [r]
    : each.map((m) => ({ ...r, str: m[0], x: r.x + m.index * wide, w: m[0].length * wide, of: r }));
}

/** The words of each line, those of one label together. Two values that touch ("19.3%18.8%") are two all the same. */
const wordsOf = (l: Line): Word[] =>
  pieces(l.runs, l.h * 0.35)
    .flatMap((runs) => {
      const parts: TextRun[][] = [];
      for (const r of runs) {
        const last = parts.at(-1);
        const two = last && VALUE.test(textOf(last)) && VALUE.test(r.str.trim()) && !VALUE.test(textOf([...last, r]));
        if (last && !two) last.push(r);
        else parts.push([r]);
      }
      return parts;
    })
    .map((runs) => {
      const left = runs[0]!.x;
      const right = endOf(runs);
      return { text: textOf(runs), runs, x: (left + right) / 2, y: runs[0]!.y, h: l.h, left, right };
    });

/** Whether figures alone can be the labels of an axis: years, or numbers counting up by one. */
const counting = (row: Word[]): boolean =>
  row.every((w) => YEAR.test(w.text)) && row.every((w, i) => i === 0 || figureOf(w.text) >= figureOf(row[i - 1]!.text))
    ? true
    : row.every((w, i) => /^\d{1,2}$/.test(w.text) && (i === 0 || Number(w.text) === Number(row[i - 1]!.text) + 1));

/** The runs of a line's words that stand evenly apart: one for each chart, where two stand side by side. */
function evenly(row: Word[]): Word[][] {
  const out: Word[][] = [];
  let cur: Word[] = [];
  for (const w of row) {
    const gaps = cur.slice(1).map((c, i) => c.x - cur[i]!.x);
    const gap = cur.length ? w.x - cur.at(-1)!.x : 0;
    if (gaps.length && Math.abs(gap - median(gaps)) > median(gaps) * EVEN) {
      out.push(cur);
      cur = [];
    }
    cur.push(w);
  }
  out.push(cur);
  return out.filter(
    (r) => r.length >= LEAST && (r.filter((w) => !VALUE.test(w.text)).length > r.length / 2 || counting(r)),
  );
}

/** The marks of a scale: figures one under another, falling by one step and evenly apart. */
function scalesOf(all: Word[]): Word[][] {
  const at = (w: Word) => (/^[-–−]$/.test(w.text) ? 0 : figureOf(w.text));
  const columns: Word[][] = [];
  const figures = all.filter((w) => VALUE.test(w.text) || /^[-–−]$/.test(w.text));
  // Set to the right, to the left or to the middle: the edge the most of them share is theirs.
  for (const edge of ['right', 'left', 'x'] as const)
    for (const f of figures) {
      const column = figures.filter((o) => Math.abs(o[edge] - f[edge]) <= 2).sort((a, b) => b.y - a.y);
      if (column.length < LEAST) continue;
      const step = at(column[0]!) - at(column[1]!);
      const apart = column[0]!.y - column[1]!.y;
      const falls = column.every(
        (o, i) =>
          i === 0 ||
          (Math.abs(at(column[i - 1]!) - at(o) - step) <= step * 0.02 && Math.abs(column[i - 1]!.y - o.y - apart) <= 2),
      );
      if (step > 0 && falls) columns.push(column);
    }
  const out: Word[][] = [];
  const taken = new Set<Word>();
  for (const column of columns.sort((a, b) => b.length - a.length)) {
    if (column.some((w) => taken.has(w))) continue;
    for (const w of column) taken.add(w);
    out.push(column);
  }
  return out;
}

/** How a value and its height go together on a scale: the height it would stand at. */
const heightOn = (scale: Word[]) => {
  const top = scale[0]!;
  const foot = scale.at(-1)!;
  const [a, b] = [top, foot].map((w) => (/\d/.test(w.text) ? figureOf(w.text) : 0));
  return (v: number) => foot.y + ((v - b!) / (a! - b!)) * (top.y - foot.y);
};

/** Whether the greater of any two values stands higher, for nearly all of them, and they do not stand all in one row. */
function climbs(values: Word[]): boolean {
  let pairs = 0;
  let right = 0;
  const v = values.map((w) => figureOf(w.text));
  const span = Math.max(...v) - Math.min(...v);
  const level = values[0]!.h * LEVEL;
  if (span > 0 && Math.max(...values.map((w) => w.y)) - Math.min(...values.map((w) => w.y)) <= level) return false;
  for (let i = 0; i < values.length; i++)
    for (let j = 0; j < i; j++) {
      if (Math.abs(v[i]! - v[j]!) <= span * 0.05) continue;
      pairs++;
      if ((v[i]! > v[j]! ? 1 : -1) * (values[i]!.y - values[j]!.y) > -level) right++;
    }
  return right >= pairs * HIGHER;
}

/** How high the plot over an axis reaches: to the next axis above it. */
const footOver = (axis: Word[], axes: Word[][]): number =>
  Math.min(
    Number.POSITIVE_INFINITY,
    ...axes
      .filter(
        (o) => o !== axis && o[0]!.y > axis[0]!.y && o[0]!.left < axis.at(-1)!.right && axis[0]!.left < o.at(-1)!.right,
      )
      .map((o) => o[0]!.y),
  );

export interface ChartRead {
  /** Its values under their labels, as rows of a table. */
  rows: string[];
  /** The runs those rows say, and the marks of its scales. */
  said: Set<TextRun>;
}

/** The charts among the words drawn in a picture, each as a table; none where their places do not say what is whose. Pure. */
export function chartsIn(runs: TextRun[]): ChartRead {
  const out: ChartRead = { rows: [], said: new Set() };
  const parts = runs.flatMap(partsOf);
  const lines = linesOf(parts).map(wordsOf);
  const all = lines.flat();
  const scales = scalesOf(all);
  const marks = new Set(scales.flat());
  const axes = lines.flatMap((l) => evenly(l.filter((w) => !marks.has(w))));
  const labels = new Set(axes.flat());
  const used = new Set<Word>();
  // From the top of the picture down: the values over an axis stand under the axis of the chart above it.
  const plots = axes.flatMap((axis) => {
    const pitch = median(axis.slice(1).map((w, i) => w.x - axis[i]!.x));
    const ceiling = footOver(axis, axes);
    const from = axis[0]!.x - pitch / 2;
    const to = axis.at(-1)!.x + pitch / 2;
    const near = scales.filter((sc) => sc[0]!.y > axis[0]!.y && sc.at(-1)!.y < ceiling);
    // A bar that hangs below the line has its value under the label.
    const floor = Math.min(axis[0]!.y, ...near.map((sc) => sc.at(-1)!.y)) - axis[0]!.h;
    const values = all.filter(
      (w) =>
        VALUE.test(w.text) &&
        !marks.has(w) &&
        !labels.has(w) &&
        w.x > from &&
        w.x < to + pitch * 0.2 &&
        w.y < ceiling &&
        (w.y > axis[0]!.y + axis[0]!.h * 0.3 ||
          (figureOf(w.text) < 0 && w.y > floor && w.y < axis[0]!.y - axis[0]!.h * 0.3)),
    );
    const steps = stepsOf(axis, values, pitch);
    const at = steps?.map((w) => [w]) ?? overEach(axis, values, pitch);
    const filled = at.filter((v) => v.length > 0).length;
    return filled >= Math.max(LEAST, axis.length * FILLED) ? [{ axis, pitch, near, values, steps, at, from, to }] : [];
  });
  // The names in a legend may stand evenly apart too; what has values over it is an axis.
  const feet = plots.map((p) => p.axis);
  const under = new Set(plots.flatMap((p) => [...p.axis, ...(outerLabels(p.axis, axes, p.pitch) ?? [])]));
  for (const { axis, pitch, near, values, steps, at, from, to } of plots) {
    if (axis.some((w) => used.has(w))) continue;
    const series = steps ? [steps] : seriesOf(at, axis, pitch, near);
    const drawn = series?.map((line) => line.filter((w): w is Word => !!w)) ?? [];
    if (!series || (!steps && !drawn.every((line) => line.length >= LEAST && climbs(line)))) continue;
    const ceiling = footOver(axis, feet);
    const rest = all.filter((w) => !marks.has(w) && !under.has(w) && !values.includes(w) && w.y < ceiling);
    const names = namesOf(series, rest, near, { from, to });
    if (!names) continue;
    const outer = outerLabels(axis, axes, pitch);
    out.rows.push(
      rowLine(['', ...axis.map((c, i) => [outer?.[i]?.text, c.text].filter(Boolean).join(' '))]),
      ...series.map((line, k) => rowLine([names[k]!, ...line.map((w) => w?.text ?? '')])),
    );
    for (const w of [...axis, ...(outer ?? []), ...series.flat(), ...near.flat()]) if (w) used.add(w);
  }
  const shares = out.rows.length ? undefined : sharesIn(parts);
  if (shares) {
    out.rows.push(
      rowLine([
        '',
        ...shares.map((s) =>
          linesOf(s.name)
            .map((l) => textOf(l.runs))
            .join(' '),
        ),
      ]),
      rowLine([say.parse.chartValue, ...shares.map((s) => s.share.str.trim())]),
    );
  }
  // A run is said where all that it holds is.
  const told = new Set<TextRun>([
    ...[...used].flatMap((w) => w.runs),
    ...(shares ?? []).flatMap((s) => [...s.name, s.share]),
  ]);
  const left = new Set(parts.filter((r) => r.str.trim() && !told.has(r)).map((r) => r.of ?? r));
  for (const r of parts) if (!left.has(r.of ?? r)) out.said.add(r.of ?? r);
  if (!out.rows.length) out.said.clear();
  return out;
}

/** The values that stand over each label, each under the label nearest to it. */
function overEach(axis: Word[], values: Word[], pitch: number): Word[][] {
  // Set a little to one side of their bars, all of them alike, they go one by one in their order.
  const row = [...values].sort((a, b) => a.x - b.x);
  const off = row.map((v, i) => v.x - (axis[i]?.x ?? 0));
  if (
    row.length === axis.length &&
    off.every((d) => Math.abs(d) <= pitch * 0.7 && Math.abs(d - median(off)) <= pitch * 0.15)
  )
    return row.map((v) => [v]);
  return axis.map((c) =>
    values.filter(
      (v) => Math.abs(v.x - c.x) <= pitch / 2 && axis.every((o) => Math.abs(v.x - o.x) >= Math.abs(v.x - c.x)),
    ),
  );
}

/** The values of a chart that goes from one amount to another by steps ("4Q24 2,822, 환율 +710, 물량 -420 … 4Q25 1,695"): signed between two that are not. */
function stepsOf(axis: Word[], values: Word[], pitch: number): Word[] | undefined {
  if (axis.length < LEAST + 1) return undefined;
  const each = axis.map((c) => values.filter((v) => !/%/.test(v.text) && Math.abs(v.x - c.x) <= pitch * 0.2));
  if (each.some((v) => v.length !== 1)) return undefined;
  const row = each.map((v) => v[0]!);
  const signed = (w: Word) => /^[-+–−△▲▼(]/.test(w.text);
  return row.every((w, i) => signed(w) === (i > 0 && i < row.length - 1)) ? row : undefined;
}

/**
 * The parts of a whole and the share of each, where a chart was written one after another as a name and its share. They
 * stand around the circle in no line at all; that they add up to a hundred says that none is another's.
 */
function sharesIn(runs: Part[]): Array<{ name: Part[]; share: Part }> | undefined {
  const out: Array<{ name: Part[]; share: Part }> = [];
  let name: Part[] = [];
  for (const r of runs) {
    if (!r.str.trim()) continue;
    if (!/^\d+(?:\.\d+)?\s?%$/.test(r.str.trim())) {
      const last = name.at(-1);
      // What is written elsewhere on the picture is no part of the name.
      if (
        last &&
        (Math.abs(last.y - r.y) > r.h * 1.8 || Math.max(last.x, r.x) - Math.min(endOf([last]), endOf([r])) > r.h)
      )
        name = [];
      name.push(r);
      continue;
    }
    const last = name.at(-1);
    if (!last || Math.abs(last.y - r.y) > r.h * 1.8 || !/\p{L}/u.test(textOf(name))) return undefined;
    if (Math.max(last.x, r.x) - Math.min(endOf([last]), endOf([r])) > r.h * 2) return undefined;
    out.push({ name, share: r });
    name = [];
  }
  const sum = out.reduce((n, s) => n + figureOf(s.share.str), 0);
  return out.length >= LEAST && Math.abs(sum - 100) <= Math.max(1, out.length * 0.4) ? out : undefined;
}

/** The labels under those of an axis that each hold for several of them: the scenario under its two bars, the year under its quarters. */
function outerLabels(axis: Word[], axes: Word[][], pitch: number): Word[] | undefined {
  const last = axis.at(-1)!;
  for (const o of axes) {
    const below = axis[0]!.y - o[0]!.y;
    if (o === axis || below <= 0 || below > axis[0]!.h * 3 || axis.length % o.length !== 0) continue;
    const each = axis.length / o.length;
    if (each < 2 || o[0]!.x > last.x || o.at(-1)!.x < axis[0]!.x) continue;
    const middles = o.map((_, k) => (axis[k * each]!.x + axis[(k + 1) * each - 1]!.x) / 2);
    if (o.every((w, k) => Math.abs(w.x - middles[k]!) <= pitch * EVEN))
      return axis.map((_, i) => o[Math.floor(i / each)]!);
  }
  return undefined;
}

type Series = Array<Array<Word | undefined>>;

/** The values over each label, one series after another; undefined where nothing tells the series apart. */
function seriesOf(at: Word[][], axis: Word[], pitch: number, scales: Word[][]): Series | undefined {
  const by = (kinds: Array<(w: Word) => boolean>): Series | undefined => {
    const of = at.map((v) => kinds.map((is) => v.filter(is)));
    return of.every((v, i) => v.every((x) => x.length <= 1) && v.flat().length === at[i]!.length)
      ? kinds.map((_, k) => of.map((v) => v[k]![0]))
      : undefined;
  };
  // Shares on one line and amounts on another: told by the sign.
  const share = (w: Word) => /%/.test(w.text);
  const all = at.flat();
  if (all.some(share) && !all.every(share)) return by([(w) => !share(w), share]);
  const most = Math.max(...at.map((v) => v.length));
  if (most === 1) return [at.map((v) => v[0])];
  // Bars and a line, each on a scale of its own: told by the height each value stands at.
  if (scales.length === 2 && most === 2) {
    const [a, b] = scales.map(heightOn);
    const on = (height: (v: number) => number) => (w: Word) => {
      const off = w.y - height(figureOf(w.text));
      return off > -w.h * 2 && off < w.h * 2;
    };
    const [onA, onB] = [on(a!), on(b!)];
    const apart = by([(w) => onA(w) && !onB(w), (w) => onB(w) && !onA(w)]);
    if (apart) return apart;
  }
  // Bars side by side: the values of each label stand in one order, each as far from the label as its fellows.
  const full = at
    .map((v, i) => ({ c: axis[i]!, v: [...v].sort((x, y) => x.x - y.x) }))
    .filter((g) => g.v.length === most);
  if (most > 4 || full.length < LEAST - 1 || full.length < at.length / 2) return undefined;
  const off = Array.from({ length: most }, (_, k) => full.map((g) => g.v[k]!.x - g.c.x));
  const mean = off.map((o) => o.reduce((n, x) => n + x, 0) / o.length);
  const steady = off.every((o, k) => o.every((x) => Math.abs(x - mean[k]!) <= pitch * 0.08));
  const apart = mean.every((m, k) => k === 0 || m - mean[k - 1]! >= pitch * 0.12);
  if (!steady || !apart) return undefined;
  // Where one of the bars has no value, those that have one stand where they do over the other labels.
  const near = (v: Word, i: number, k: number) => Math.abs(v.x - axis[i]!.x - mean[k]!) <= pitch * 0.05;
  const series = mean.map((_, k) =>
    at.map(
      (v, i) =>
        v.find((w) => near(w, i, k)) ?? (v.length === most ? full.find((g) => g.c === axis[i])!.v[k] : undefined),
    ),
  );
  return series.flat().filter(Boolean).length === all.length ? series : undefined;
}

/** Which axis a series is of, as a legend says it after its name. */
const OF_LEFT = /\((?:좌|좌측|좌축|L|LHS|lhs|left)(?:\s*,[^()]*)?\)/;
const OF_RIGHT = /\((?:우|우측|우축|R|RHS|rhs|right)(?:\s*,[^()]*)?\)/;
/** Words on a chart that name none of its series: a note, a source, a rate written over it, a number. */
const NO_NAME = /[:：=]|^[*※]|^\W*[\d.,]+\s?\p{L}{0,2}\)?$/u;

/** What the series are, by the chart's legend, and in what unit, by the scale they stand on; undefined where that cannot be told of several. */
function namesOf(
  series: Series,
  rest: Word[],
  scales: Word[][],
  plot: { from: number; to: number },
): string[] | undefined {
  const width = plot.to - plot.from;
  const here = rest.filter((w) => w.right > plot.from - width * 0.3 && w.left < plot.to + width * 0.3);
  const units = here
    .filter((w) => UNIT.test(w.text) && !OF_LEFT.test(w.text) && !OF_RIGHT.test(w.text))
    .sort((a, b) => a.x - b.x);
  const legend = here.filter((w) => !units.includes(w) && /\p{L}{2}/u.test(w.text) && !NO_NAME.test(w.text));
  // The scale a series stands on is the one its values keep the same small distance from.
  const sideOf = (line: Array<Word | undefined>): 'left' | 'right' | undefined => {
    const fits = scales.filter((scale) => {
      const height = heightOn(scale);
      const off = line.filter((w): w is Word => !!w).map((w) => w.y - height(figureOf(w.text)));
      const mean = off.reduce((n, x) => n + x, 0) / off.length;
      const tall = Math.abs(scale[0]!.y - scale.at(-1)!.y);
      return Math.abs(mean) <= tall * 0.12 && off.every((x) => Math.abs(x - mean) <= tall * 0.06);
    });
    if (fits.length !== 1) return undefined;
    return fits[0]![0]!.x < plot.from ? 'left' : fits[0]![0]!.x > plot.to ? 'right' : undefined;
  };
  const named = series.map((line) => {
    const side = sideOf(line);
    const unit =
      side && units.length > 1
        ? units.at(side === 'left' ? 0 : -1)!.text
        : units.length === 1 && scales.length < 2
          ? units[0]!.text
          : '';
    const marked = legend.filter((w) => (side === 'left' ? OF_LEFT : OF_RIGHT).test(w.text));
    const name =
      side && marked.length === 1
        ? marked[0]!.text
        : series.length === 1 && scales.length < 2 && legend.length === 1
          ? legend[0]!.text
          : undefined;
    return { name, unit };
  });
  const text = (name: string, unit: string) => [name, unit].filter(Boolean).join(' ');
  if (series.length === 1) return [text(named[0]!.name ?? say.parse.chartValue, named[0]!.unit)];
  if (named.every((n) => n.name)) return named.map((n) => text(n.name!, n.unit));
  if (new Set(named.map((n) => n.unit)).size === named.length && named.every((n) => n.unit))
    return named.map((n) => text(n.name ?? say.parse.chartValue, n.unit));
  const shares = series.map((line) => line.some((w) => w && /%/.test(w.text)));
  if (shares.some(Boolean) && !shares.every(Boolean)) {
    // Told apart by the sign, they are named by it: of two names the one with the sign in it is the shares'.
    const signed = legend.filter((w) => /%/.test(w.text));
    const other = legend.filter((w) => !/%/.test(w.text));
    const both = signed.length === 1 && other.length === 1;
    const amounts = units.filter((u) => !/%/.test(u.text));
    return shares.map((is, k) =>
      is
        ? both
          ? signed[0]!.text
          : `${say.parse.chartValue} (%)`
        : text(
            both ? other[0]!.text : say.parse.chartValue,
            named[k]!.unit || (amounts.length === 1 ? amounts[0]!.text : ''),
          ),
    );
  }
  // As many names in one row as there are bars over a label, in the order they stand.
  if (scales.length > 1) return undefined;
  const byLine = new Map<number, Word[]>();
  for (const w of legend) byLine.set(Math.round(w.y), [...(byLine.get(Math.round(w.y)) ?? []), w]);
  const rows = [...byLine.values()].filter((l) => l.length === series.length);
  return rows.length === 1 ? rows[0]!.sort((a, b) => a.x - b.x).map((w, k) => text(w.text, named[k]!.unit)) : undefined;
}
