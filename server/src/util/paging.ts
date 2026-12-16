/** Either way a list can run. */
export type SortDirection = 'asc' | 'desc';
export const SORT_DIRECTIONS: readonly SortDirection[] = ['asc', 'desc'];

export interface PageOf {
  /** Counted from 1. */
  page: number;
  size: number;
  /** Rows before this page. */
  offset: number;
}

/**
 * Which part of a long list was asked for. Anything that is not a whole number from 1 up is
 * taken as not said: the first page, the usual size. `most` is the ceiling on one request,
 * so no address can ask for the whole table at once.
 */
export function pageOf(page: unknown, size: unknown, usual: number, most: number): PageOf {
  const whole = (value: unknown) => {
    const n = Math.trunc(Number(value));
    return Number.isFinite(n) && n >= 1 ? n : undefined;
  };
  const at = whole(page) ?? 1;
  const rows = Math.min(most, whole(size) ?? usual);
  return { page: at, size: rows, offset: (at - 1) * rows };
}
