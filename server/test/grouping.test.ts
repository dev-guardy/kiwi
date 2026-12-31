/** One source, one place on a results page (search/grouping.ts). */
import { describe, expect, it } from 'vitest';
import { foldBySource, heldShare, MORE_KEPT, markWhole, ORIGINAL_KEPT, rowSaid } from '../src/search/grouping.ts';
import type { PassageHit, SearchHit } from '../src/search/results.ts';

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

describe("the source's own text under a page written from it", () => {
  const ROSTER = [
    '근무 편성표',
    '| 직책 | 이름 | 비고 |',
    '| --- | --- | --- |',
    '| 야간 순찰조장 | 한가람 | 1조 |',
    '| 야간 당직조장 | 윤새벽 <임시> | 2조 |',
  ].join('\n');
  const passage = (id: string, o: Partial<PassageHit> = {}): PassageHit => ({
    anchor: id,
    segment_id: id,
    heading: id,
    snippet: `${id} …`,
    text: '',
    ...o,
  });
  const folded = (q: string, passages: PassageHit[], asking = false) =>
    foldBySource(
      [
        hit('page', { document_id: 'doc' }),
        hit('doc', { type: 'document', kind: 'source', format: 'pdf', title: 'Report', passages }),
      ],
      q,
      asking,
    )[0]!;

  it('is shown by the passage that holds most of the query, not by the one judged best, and is no link of the rest', () => {
    const h = folded('야간 당직조장 이름', [
      passage('seg_rules', { text: '당직조장은 야간에 둔다.', relevance: 0.97 }),
      passage('seg_roster', { text: ROSTER, relevance: 0.6, page: 3 }),
      passage('seg_other', { text: '식단표', relevance: 0.01 }),
    ]);
    expect(h.original).toMatchObject({ id: 'doc', format: 'pdf' });
    expect(h.original!.passages.map((p) => [p.segment_id, p.page])).toEqual([['seg_roster', 3]]);
    expect(h.more).toBeUndefined();
    expect(h.more_total).toBeUndefined();
  });

  it('is shown for a question by the passage judged best, and by the words among those judged alike', () => {
    const q = '야간 당직조장은 어떤 일을 하는 사람인가요';
    const h = folded(
      q,
      [
        passage('seg_words', {
          text: '당직조장은 어떤 일을 하는 사람인가요? 이 절에서 야간 순찰을 정한다.',
          relevance: 0.3,
        }),
        passage('seg_answer', { text: '순찰 기록을 남기고 열쇠를 넘겨받는다.', relevance: 0.96 }),
      ],
      true,
    );
    expect(h.original!.passages.map((p) => p.segment_id)).toEqual(['seg_answer']);
    const alike = folded(
      q,
      [
        passage('seg_other', { text: '순찰 기록을 남긴다.', relevance: 0.99 }),
        passage('seg_named', { text: '당직조장은 순찰 기록을 남긴다.', relevance: 0.98 }),
      ],
      true,
    );
    expect(alike.original!.passages.map((p) => p.segment_id)).toEqual(['seg_named', 'seg_other']);
  });

  it('stays a link where nothing in it answers', () => {
    const h = folded('야간 당직조장', [passage('seg_other', { text: '식단표', relevance: 0.01 })]);
    expect(h.original).toBeUndefined();
    expect(h.more?.map((m) => m.id)).toEqual(['doc']);
  });

  it('shows no more than a few, the others only where they hold as much', () => {
    const same = ['a', 'b', 'c'].map((id) => passage(id, { text: '당직조장 교대', relevance: 0.9 }));
    expect(folded('당직조장', same).original!.passages).toHaveLength(ORIGINAL_KEPT);
  });

  it('is the row asked for, its words marked and the rest escaped', () => {
    expect(rowSaid(ROSTER, '야간 당직조장 이름')).toBe(
      '<mark>야간</mark> <mark>당직조장</mark> · 윤새벽 &lt;임시&gt; · 2조',
    );
    // The row of the post, not the one that heads the names.
    expect(rowSaid(ROSTER, '당직조장 이름')).toContain('<mark>당직조장</mark> · ');
    // Where a sentence says more of it than any row does, the search's own fragment stands.
    expect(rowSaid(`${ROSTER}\n야간 당직조장의 이름은 게시한다.`, '야간 당직조장 이름 게시')).toBeUndefined();
    expect(rowSaid('표가 없는 글', '당직조장')).toBeUndefined();
  });

  it('marks a word of the query whole where the engine marked the pieces it cut it into', () => {
    expect(markWhole('새로 체결된 <mark>수</mark>의<mark>계약</mark>은 6건', '수의계약은 몇 건')).toBe(
      '새로 체결된 <mark>수의계약은</mark> 6건',
    );
    expect(markWhole('<mark>수</mark>의<mark>계약</mark>을 맺은 <mark>계약</mark> 상대', '수의계약')).toBe(
      '<mark>수의계약</mark>을 맺은 <mark>계약</mark> 상대',
    );
    // A word the engine did not mark is left as it is, and so is what the query does not have.
    expect(markWhole('수의계약과 <mark>일반</mark> 경쟁', '수의계약 일반')).toBe('수의계약과 <mark>일반</mark> 경쟁');
    expect(markWhole('a &lt;b&gt; <mark>kiln</mark>', 'kiln (b)')).toBe('a &lt;b&gt; <mark>kiln</mark>');
    expect(markWhole('no marks here', 'marks')).toBe('no marks here');
  });

  it('counts a word with its particle or without', () => {
    expect(heldShare('당직조장의 이름은', '당직조장 이름')).toBe(1);
    expect(heldShare('당직조장 전화번호', '당직조장 이름')).toBe(0.5);
  });
});

describe('a picture found by its words', () => {
  it('is not found by a bare number of a query that has words', async () => {
    const { markedWord } = await import('../src/search/ranking.ts');
    expect(markedWord('사서장은 <mark>28</mark>년 근속이 필요하다', '도서관법 28조')).toBe(false);
    expect(markedWord('<mark>도서관법</mark>에 따른 <mark>28</mark>개 관', '도서관법 28조')).toBe(true);
    expect(markedWord('회원 <mark>2,048</mark>명', '2,048')).toBe(true);
  });
});
