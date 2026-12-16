import { describe, expect, it } from 'vitest';
import { pageOf } from '../src/util/paging.ts';

describe('which page of a list was asked for', () => {
  it('is the first page at the usual size when nothing is said', () => {
    expect(pageOf(undefined, undefined, 50, 100)).toEqual({ page: 1, size: 50, offset: 0 });
  });

  it('counts pages from 1 and skips the rows before the page', () => {
    expect(pageOf('3', '20', 50, 100)).toEqual({ page: 3, size: 20, offset: 40 });
    expect(pageOf(2, undefined, 50, 100)).toEqual({ page: 2, size: 50, offset: 50 });
  });

  it('takes what is not a whole number from 1 up as not said', () => {
    expect(pageOf('0', '0', 50, 100)).toEqual({ page: 1, size: 50, offset: 0 });
    expect(pageOf('-4', 'many', 50, 100)).toEqual({ page: 1, size: 50, offset: 0 });
    expect(pageOf('2.9', '10.5', 50, 100)).toEqual({ page: 2, size: 10, offset: 10 });
  });

  it('never hands out more rows at once than the ceiling', () => {
    expect(pageOf('2', '100000', 50, 100)).toEqual({ page: 2, size: 100, offset: 100 });
  });
});
