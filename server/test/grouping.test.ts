/** One source, one place on a results page (search/grouping.ts). */
import { describe, expect, it } from 'vitest';
import { foldBySource, MORE_KEPT } from '../src/search/grouping.ts';
import type { SearchHit } from '../src/search/results.ts';

const hit = (id: string, o: Partial<SearchHit> = {}): SearchHit => ({
  type: 'article',
  id,
  kind: 'section',
  title: `Report / ${id}`,
  short_title: id,
  breadcrumb: [],
  snippet: '',
  passages: [],
  updated_at: null,
  score: 1,
  ...o,
});

describe('one source, one place', () => {
  it("folds a source's later results under its first, in ranked order, and leaves pages across sources alone", () => {
    const ranked = [
      hit('a1', { document_id: 'docA' }),
      hit('concept', { kind: 'concept' }),
      hit('a2', { document_id: 'docA' }),
      hit('b1', { document_id: 'docB' }),
      hit('across', { kind: 'synthesis' }),
      hit('a3', { document_id: 'docA', kind: 'doc' }),
      // The source's own text is a result of that source too.
      hit('docA', { type: 'document', kind: 'source', title: 'Report', short_title: 'Report' }),
    ];
    const folded = foldBySource(ranked);
    expect(folded.map((h) => h.id)).toEqual(['a1', 'concept', 'b1', 'across']);
    expect(folded[0]!.more).toEqual([
      { type: 'article', id: 'a2', title: 'Report / a2', name: 'a2', kind: 'section' },
      { type: 'article', id: 'a3', title: 'Report / a3', name: 'a3', kind: 'doc' },
      { type: 'document', id: 'docA', title: 'Report', name: 'Report', kind: 'source' },
    ]);
    expect(folded[0]!.more_total).toBe(3);
    expect(folded[2]!.more).toBeUndefined();
    // The list it was given is as it was: a cached ranking is folded again for the next reader.
    expect(ranked[0]!.more).toBeUndefined();
    expect(foldBySource(ranked)).toEqual(folded);
  });

  it('counts what it does not list, and keeps a result the query names in a place of its own', () => {
    const many = Array.from({ length: MORE_KEPT + 4 }, (_, i) => hit(`s${i}`, { document_id: 'doc' }));
    const [first, ...others] = foldBySource(many);
    expect(others).toEqual([]);
    expect(first!.more).toHaveLength(MORE_KEPT);
    expect(first!.more_total).toBe(MORE_KEPT + 3);

    const named = foldBySource([
      hit('s0', { document_id: 'doc' }),
      hit('named', { document_id: 'doc', exact: true }),
      hit('s1', { document_id: 'doc' }),
    ]);
    expect(named.map((h) => h.id)).toEqual(['s0', 'named']);
    expect(named[0]!.more?.map((m) => m.id)).toEqual(['s1']);
  });
});

describe('a fragment that reads as words', () => {
  it('tells a sentence with figures in it from a row of figures or the letters on a chart', async () => {
    const { reads } = await import('../src/search/ranking.ts');
    // Made-up values in the shapes the development wiki showed.
    expect(reads('(억원) 매출 (좌) 이익률 (우) (%) 120 40 30 80 20 40 10 0 0 1Q24 4Q24 3Q25 2Q26E')).toBe(false);
    expect(
      reads(
        '<mark>가람전자</mark> 연결 <mark>실적</mark> 추이 (단위: 억원) 1Q25 · 2Q25 · 3Q25 · 4Q25 매출 · 7,141 · 7,566 · 8,062 · 9,837',
      ),
    ).toBe(false);
    expect(
      reads(
        '서린증권은 2026년 1월 28일 보고서에서 가람전자의 2025년 매출을 30.1조 원, 영업이익을 3.2조 원으로 추정했다.',
      ),
    ).toBe(true);
    expect(reads('Revenue (USD m) 1Q25 2Q25 3Q25 4Q25 120 131 140 152 Operating margin 11% 12% 12% 13%')).toBe(false);
    expect(reads('The broker raised its 2026 estimate to 1,250 from 1,100 after the second-quarter results.')).toBe(
      true,
    );
    // Too short to judge: left as it is.
    expect(reads('표 3 2026E 12.5')).toBe(true);
  });
});
