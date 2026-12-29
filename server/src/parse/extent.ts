/**
 * The least and the most of what a page holds. A page may draw hundreds of thousands of strokes (a map, a scatter of
 * points): `Math.min(...list)` passes each as an argument, and a list that long is refused.
 */
export function least<T>(list: Iterable<T>, of: (x: T) => number): number {
  let n = Number.POSITIVE_INFINITY;
  for (const x of list) n = Math.min(n, of(x));
  return n;
}

export function most<T>(list: Iterable<T>, of: (x: T) => number): number {
  let n = Number.NEGATIVE_INFINITY;
  for (const x of list) n = Math.max(n, of(x));
  return n;
}
