/** The words of a PDF page as lines: runs on one baseline, and the runs of a line that stand together. */
import type { TextRun } from './pdf-table.ts';

/** Runs on one line of a cell, left to right. */
export interface Line {
  y: number;
  h: number;
  runs: TextRun[];
}

export function linesOf(runs: TextRun[]): Line[] {
  const lines: Line[] = [];
  for (const r of runs.filter((r) => r.str.trim()).sort((a, b) => b.y - a.y || a.x - b.x)) {
    const line = lines[lines.length - 1];
    if (line && Math.abs(line.y - r.y) <= Math.max(2, Math.min(line.h, r.h) * 0.5)) {
      line.runs.push(r);
      line.h = Math.max(line.h, r.h);
    } else lines.push({ y: r.y, h: r.h, runs: [r] });
  }
  for (const l of lines) l.runs.sort((a, b) => a.x - b.x);
  return lines;
}

/** The runs of a line that stand together, closer than the space between two columns. */
export function pieces(runs: TextRun[], gap: number): TextRun[][] {
  const out: TextRun[][] = [];
  let end = Number.NEGATIVE_INFINITY;
  for (const r of runs) {
    if (r.x - end > gap || out.length === 0) out.push([r]);
    else out[out.length - 1]!.push(r);
    end = Math.max(end, r.x + r.w);
  }
  return out;
}

export const textOf = (runs: TextRun[]): string => {
  let out = '';
  let end: number | undefined;
  for (const r of runs) {
    if (end !== undefined && r.x - end > r.h * 0.18 && !out.endsWith(' ')) out += ' ';
    out += r.str;
    end = r.x + r.w;
  }
  return out.trim();
};

/** Where runs on one line end. */
export const endOf = (runs: TextRun[]) => Math.max(...runs.map((r) => r.x + r.w));

/** So many figures under each other, each less than the one above by as much, are the scale of an axis. */
const TICKS = 4;
/** Of the marks of a scale, the share with something level beside them that makes them the rows of a table. */
const ROWS = 0.6;

/**
 * Whether what is printed between rulings is a chart: a scale runs down one side of it, evenly spaced and falling by
 * one step ("90 / 80 / 70 / 60"), and little of what else is printed, there or in the cells beside it, stands level
 * with its marks. The rows of a table stand level across.
 */
export function isPlotted(runs: TextRun[], beside: TextRun[][] = []): boolean {
  const own = wordsOf(runs);
  const ticks = scaleOf(own);
  if (!ticks.length) return false;
  const level = (a: Word, b: Word) => Math.abs(a.y - b.y) <= a.h * 0.25;
  const marked = (w: Word) => ticks.some((t) => level(t, w));
  const rest = own.filter((w) => !ticks.includes(w));
  // A cell beside it has the same rows where its lines stand level with the marks, not some mark with one of its many.
  const others = beside.map(wordsOf).map((words) => {
    const scale = new Set(scaleOf(words));
    return words.filter((w) => !scale.has(w));
  });
  const rows = others.filter((words) => words.filter(marked).length >= words.length * ROWS).flat();
  const company = [...rest, ...rows];
  return (
    [...rest, ...others.flat()].filter((w) => !marked(w)).length >= 2 &&
    ticks.filter((t) => company.some((w) => level(t, w))).length < ticks.length * ROWS
  );
}

interface Word {
  text: string;
  left: number;
  right: number;
  y: number;
  h: number;
}

const wordsOf = (runs: TextRun[]): Word[] =>
  linesOf(runs).flatMap((l) =>
    pieces(l.runs, l.h * 0.35).map((p) => ({ text: textOf(p), left: p[0]!.x, right: endOf(p), y: p[0]!.y, h: l.h })),
  );

/** The figures among the words that are the marks of a scale. */
function scaleOf(words: Word[]): Word[] {
  const figures = words
    .filter((w) => /^[-–−△]?\d[\d,.]*%?$/.test(w.text))
    .map((word) => ({ word, value: Number(word.text.replace(/[,%]/g, '').replace(/^[–−△]/, '-')) }))
    .filter((f) => Number.isFinite(f.value));
  const marks = new Set<Word>();
  for (const f of figures)
    for (const edge of ['left', 'right'] as const) {
      const column = figures
        .filter((o) => Math.abs(o.word[edge] - f.word[edge]) <= 2)
        .sort((a, b) => b.word.y - a.word.y);
      if (column.length < TICKS) continue;
      const step = column[0]!.value - column[1]!.value;
      const apart = column[0]!.word.y - column[1]!.word.y;
      const even = column.every((o, i) => {
        const above = column[i - 1];
        if (!above) return true;
        return (
          Math.abs(above.value - o.value - step) <= step * 0.02 && Math.abs(above.word.y - o.word.y - apart) <= 1.5
        );
      });
      if (step > 0 && even) for (const o of column) marks.add(o.word);
    }
  return [...marks];
}
