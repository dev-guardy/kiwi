import { describe, expect, it } from 'vitest';
import { kindsOf } from '../src/api/wiki.ts';

const times = (kind: string | null, n: number) => Array.from({ length: n }, () => kind);

describe('the kinds the wiki’s front groups its sources by', () => {
  it('puts the largest first and what the vocabulary has no word for under "other", last', () => {
    const { kinds, under } = kindsOf([
      ...times('law', 2),
      ...times('regulation', 5),
      'a kind a model named',
      null,
      'document',
    ]);
    expect(kinds).toEqual([
      { kind: 'regulation', n: 5 },
      { kind: 'law', n: 2 },
      { kind: 'other', n: 3 },
    ]);
    expect(under.get('law')).toBe('law');
  });

  it('names six at most: the smallest are counted, and listed, under "other"', () => {
    const own = ['regulation', 'law', 'report', 'manual', 'plan', 'minutes', 'contract'].flatMap((k, i) =>
      times(k, 9 - i),
    );
    const { kinds, under } = kindsOf(own);
    expect(kinds).toHaveLength(6);
    expect(kinds.at(-1)).toEqual({ kind: 'other', n: 4 + 3 });
    expect([under.get('minutes'), under.get('contract'), under.get('plan')]).toEqual(['other', 'other', 'plan']);
    expect(kinds.reduce((n, k) => n + k.n, 0)).toBe(own.length);
  });

  it('has no "other" where every source has a kind of its own, up to six', () => {
    expect(kindsOf(['law', 'report']).kinds.map((k) => k.kind)).toEqual(['law', 'report']);
    expect(kindsOf([]).kinds).toEqual([]);
  });
});
