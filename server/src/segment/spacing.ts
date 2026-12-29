/**
 * Whether a space stood where a line of Korean broke.
 *
 * Korean is set two ways. A word processor for Korean breaks a line at any letter ("국민의 정" / "보공개"), and a file made
 * from it says nothing of the space that fell at the end of a line; others break only between words. Joined by rules of
 * thumb, one break in five came out wrong: "전자적형태로", "그 예 규". What letters stand on either side of a space in
 * Korean is learned instead (spacing.txt, by scripts/train-spacing.ts), and how a file breaks its lines is told from the
 * file itself: where hardly a break looks like the middle of a word, none is taken for one. Pure.
 */
import { readFileSync } from 'node:fs';

/** The share of places between two letters of running Korean that hold a space: what the weights were learned on. */
export const SHARE = 0.29;

/** As much of either line as is looked at. */
const REACH = 12;

/** The clues on either side of a break: the last and first letters, alone and together, and how much of a word each side is. */
export function clues(before: string, after: string): string[] {
  const left = before.slice(-REACH);
  const right = after.slice(0, REACH);
  // The word cut off on either side, and the space that shows where it began and where it ends.
  const l = ` ${left.slice(left.lastIndexOf(' ') + 1)}`;
  const r = `${right.split(' ', 1)[0]} `;
  const [l1, l2, l3] = [l.slice(-1), l.slice(-2), l.slice(-3)];
  const [r1, r2, r3] = [r.slice(0, 1), r.slice(0, 2), r.slice(0, 3)];
  const long = Math.min(l.length - 1, 7);
  return [
    `a${l1}`,
    `b${l2}`,
    `c${l3}`,
    `d${r1}`,
    `e${r2}`,
    `f${r3}`,
    `g${l1}${r1}`,
    `h${l2}${r1}`,
    `i${l1}${r2}`,
    `j${l2}${r2}`,
    `k${long}`,
    `l${Math.min(r.length - 1, 7)}`,
    `m${Math.min(long, 5)}${l1}`,
  ];
}

interface Weights {
  bias: number;
  of: Map<string, number>;
}

let read: Weights | undefined;
/** The weights, each line of the file a kind of clue, its weight in tenths and the letters it is of, with tabs between. */
function weights(): Weights {
  if (read) return read;
  const of = new Map<string, number>();
  let bias = 0;
  for (const line of readFileSync(new URL('./spacing.txt', import.meta.url), 'utf8').split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const [kind, tenths, ...keys] = line.split('\t');
    if (kind === 'bias') bias = Number(tenths) / 10;
    else for (const key of keys) of.set(kind + key, Number(tenths) / 10);
  }
  read = { bias, of };
  return read;
}

/** How likely a space is between two lines, as log odds: above nothing, more likely than not. */
export function spaceOdds(before: string, after: string): number {
  const w = weights();
  return clues(before, after).reduce((sum, clue) => sum + (w.of.get(clue) ?? 0), w.bias);
}

const odds = (p: number) => Math.log(p / (1 - p));
const chance = (o: number) => 1 / (1 + Math.exp(-o));

/** Breaks that count for the usual share, so that a file of few lines is not judged by one of them. */
const USUAL = 8;

/**
 * How much more, or less, likely than in running text a space is where this file breaks its lines, to be added to the
 * odds of each: none where it breaks at any letter, much where it breaks only between words, and much the other way
 * where it writes the spaces at its line ends, so that a line without one ends inside a word.
 */
export function habitOf(breaks: readonly number[]): number {
  let share = SHARE;
  for (let turn = 0; turn < 30; turn++) {
    const shift = odds(share) - odds(SHARE);
    const spaces = breaks.reduce((sum, o) => sum + chance(o + shift), 0);
    const next = Math.min(0.995, Math.max(0.005, (spaces + USUAL * SHARE) / (breaks.length + USUAL)));
    if (Math.abs(next - share) < 1e-4) break;
    share = next;
  }
  return odds(share) - odds(SHARE);
}
