import { describe, expect, it } from 'vitest';
import { measure, type Outcome, regressions, summarize } from '../src/eval/metrics.ts';

const row = (o: Partial<Outcome>): Outcome => ({
  q: 'q',
  kind: 'question',
  source: 'file',
  expect: ['x'],
  rank: null,
  assisted_rank: null,
  total: 5,
  got: [],
  ...o,
});

describe('search evaluation metrics', () => {
  const rows = [row({ rank: 1 }), row({ rank: 3 }), row({ rank: 10 }), row({ rank: null, total: 0, assisted_rank: 1 })];

  it('counts recall at 1, 3 and 10, reciprocal rank, and empty results', () => {
    // nDCG@10 with one right page: (1/log2(2) + 1/log2(4) + 1/log2(11) + 0) / 4.
    expect(measure(rows)).toEqual({
      n: 4,
      recall_at_1: 0.25,
      recall_at_3: 0.5,
      recall_at_10: 0.75,
      mrr: 0.3583,
      ndcg_at_10: 0.4473,
      no_result: 0.25,
      assisted_recall_at_10: 1,
    });
    expect(measure([])).toMatchObject({ n: 0, recall_at_1: 0, mrr: 0 });
  });

  it('keeps negative queries out of recall and scores them on returning nothing', () => {
    const s = summarize([
      ...rows,
      row({ kind: 'negative', expect: [], total: 0 }),
      row({ kind: 'negative', expect: [], total: 3 }),
      row({ kind: 'chosung', rank: null, suggested: true }),
    ]);
    expect(s.overall.n).toBe(5);
    expect(s.negatives).toEqual({ n: 2, correct_empty: 0.5 });
    expect(s.suggest).toEqual({ n: 1, offered: 1 });
    expect(Object.keys(s.groups)).toEqual(['file:question', 'file:chosung']);
  });

  it('reports a drop beyond the tolerance and nothing within it', () => {
    const many = (hits: number) => summarize(Array.from({ length: 20 }, (_, i) => row({ rank: i < hits ? 1 : null })));
    expect(regressions(many(15), many(15), 0.03)).toEqual([]);
    expect(regressions(many(16), many(15), 0.03)).toEqual([]); // better is not a regression
    const worse = regressions(many(13), many(15), 0.03);
    expect(worse.map((r) => `${r.where}:${r.metric}`)).toContain('overall:recall_at_1');
    expect(worse.map((r) => `${r.where}:${r.metric}`)).toContain('file:question:recall_at_10');
    expect(worse.find((r) => r.where === 'overall' && r.metric === 'recall_at_1')).toMatchObject({
      was: 0.75,
      now: 0.65,
    });
    // More negative queries finding something is a regression too.
    const neg = (wrong: number) =>
      summarize([
        row({ rank: 1 }),
        ...Array.from({ length: 10 }, (_, i) =>
          row({ kind: 'negative' as const, expect: [], total: i < wrong ? 2 : 0 }),
        ),
      ]);
    expect(regressions(neg(3), neg(0), 0.03)).toEqual([
      { where: 'negative', metric: 'correct_empty', was: 1, now: 0.7 },
    ]);
  });
});
