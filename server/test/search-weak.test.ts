/**
 * Results the reranker judged to answer a query hardly at all, beside one it judged to answer it (search/results.ts,
 * markWeak): a results page folds them away. Where nothing answers well, nothing is folded.
 */
import { describe, expect, it } from 'vitest';
import { lettersAlike } from '../src/search/query.ts';
import { markWeak } from '../src/search/results.ts';

type Hit = { id: string; relevance?: number; exact?: boolean; named?: true; weak?: true };
const hit = (id: string, relevance?: number, more: { exact?: boolean; named?: true } = {}): Hit => ({
  id,
  relevance,
  ...more,
});

describe('weak results', () => {
  it('are those judged a tenth as good as the best or less, beside a result that answers', () => {
    const marked = markWeak([hit('rule', 0.995), hit('overview', 0.99), hit('index', 0.05), hit('form', 0.02)]);
    expect(marked.filter((h) => h.weak).map((h) => h.id)).toEqual(['index', 'form']);
  });

  it('are none where nothing answers well, and never a page asked for by name or of the source named', () => {
    expect(markWeak([hit('a', 0.3), hit('b', 0.01)]).some((h) => h.weak)).toBe(false);
    const marked = markWeak([hit('a', 0.9), hit('title', 0.01, { exact: true }), hit('named', 0.01, { named: true })]);
    expect(marked.some((h) => h.weak)).toBe(false);
  });

  it('leave results the reranker did not judge as they are', () => {
    expect(markWeak([hit('a', 0.9), hit('unjudged')]).some((h) => h.weak)).toBe(false);
  });
});

describe('a title offered where a search found little', () => {
  it('is made of the same letters as the search, and not merely long enough to have them', () => {
    expect(lettersAlike('당직근무표 규정', '당직 근무 규정')).toBe(true);
    expect(lettersAlike('Harbor moorring fees', 'Harbour mooring fees')).toBe(true);
    expect(
      lettersAlike(
        'What is the capital of France?',
        'Dissenting Opinion of the Harbour Board: The Rationale of the Capital Plan and the Majority’s Answer',
      ),
    ).toBe(false);
  });
});
