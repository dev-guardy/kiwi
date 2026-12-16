/**
 * The context a model answers from: the pieces an arm found, as many as fit the budget, shown the
 * same way for every arm. Pure.
 */
import { estimateTokens } from '../../util/text.ts';
import type { Item } from './types.ts';

/** How a piece of context is shown to the model, and what it costs of the budget. */
export const shown = (it: Item, n: number): string =>
  `[${n}] ${[it.title, it.where].filter(Boolean).join(' — ')}\n${it.text}`;

/** A cut piece shorter than this says too little to be worth its place. */
const LEAST = 80;

/**
 * The pieces, best first, that fit `budget` tokens. A piece that does not fit whole is cut to what
 * is left, so that every arm spends the same budget whatever the size of its pieces; nothing is
 * taken after it.
 */
export function pack(items: Item[], budget: number): Item[] {
  const out: Item[] = [];
  let left = budget;
  for (const it of items) {
    const cost = estimateTokens(shown(it, out.length + 1)) + 1;
    if (cost <= left) {
      out.push(it);
      left -= cost;
      continue;
    }
    const head = estimateTokens(shown({ ...it, text: '' }, out.length + 1)) + 1;
    if (left - head >= LEAST) {
      // The longest opening of the text that still fits.
      let lo = 0;
      let hi = it.text.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (estimateTokens(it.text.slice(0, mid)) <= left - head) lo = mid;
        else hi = mid - 1;
      }
      out.push({
        ...it,
        text: it.text.slice(0, lo),
        ...(it.range ? { range: { ...it.range, end: it.range.start + lo } } : {}),
      });
    }
    break;
  }
  return out;
}

export const contextOf = (items: Item[]): string => items.map((it, i) => shown(it, i + 1)).join('\n\n');
