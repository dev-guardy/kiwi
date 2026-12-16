/**
 * The comparison with plain RAG (eval/rag, `cli eval rag`): the parts that are arithmetic. How a text is cut into
 * the baseline's chunks, how quoted words are found again, which pieces fit a budget, what counts
 * as holding an answer's place, and the figures and intervals a run comes to. No model and no
 * database.
 */
import { describe, expect, it } from 'vitest';
import { goldItems } from '../src/eval/rag/arms.ts';
import { chunkSpans } from '../src/eval/rag/chunks.ts';
import { contextOf, pack } from '../src/eval/rag/context.ts';
import type { SourceText } from '../src/eval/rag/corpus.ts';
import { importList, importQuestions, QuestionList, tableRows } from '../src/eval/rag/import.ts';
import { locate } from '../src/eval/rag/locate.ts';
import { MIX } from '../src/eval/rag/questions.ts';
import {
  covers,
  crowdOf,
  isMadeUp,
  isRight,
  markdown,
  pairsOf,
  type Run,
  reachOf,
  summarize,
} from '../src/eval/rag/report.ts';
import { difference, estimate, rng, shuffled } from '../src/eval/rag/stats.ts';
import {
  ARMS,
  type Arm,
  byPoints,
  type Gold,
  type Item,
  KINDS,
  type Outcome,
  type Question,
  rightContextKnown,
  SEARCH_ARMS,
} from '../src/eval/rag/types.ts';
import { byRelevance } from '../src/search/ranking.ts';
import { estimateTokens } from '../src/util/text.ts';

const sentence = (i: number) =>
  `Line ${i}: the depot at marker ${i * 7} keeps ${(i % 9) + 2} crates and reports on day ${(i % 28) + 1}.`;
const text = Array.from({ length: 60 }, (_, i) => sentence(i + 1)).join('\n');

describe('chunks', () => {
  it('covers the whole text in pieces within the size, cut at line ends', () => {
    const spans = chunkSpans(text, 120, 0);
    expect(spans.length).toBeGreaterThan(3);
    expect(spans[0]!.start).toBe(0);
    expect(spans[spans.length - 1]!.end).toBe(text.length);
    for (const s of spans) {
      const piece = text.slice(s.start, s.end);
      expect(estimateTokens(piece)).toBeLessThanOrEqual(120);
      expect(piece.startsWith('Line ')).toBe(true);
      expect(piece.endsWith('.')).toBe(true);
    }
    // Without overlap each line is in exactly one chunk.
    expect(spans.map((s) => text.slice(s.start, s.end)).join('\n')).toBe(text);
  });

  it('repeats the end of each chunk at the start of the next, and always moves on', () => {
    const spans = chunkSpans(text, 120, 40);
    for (let i = 1; i < spans.length; i++) {
      expect(spans[i]!.start).toBeLessThan(spans[i - 1]!.end);
      expect(spans[i]!.start).toBeGreaterThan(spans[i - 1]!.start);
      expect(estimateTokens(text.slice(spans[i]!.start, spans[i - 1]!.end))).toBeLessThanOrEqual(40);
    }
    // A statement at a cut is whole in one of the two chunks it touches.
    for (let n = 1; n <= 60; n++)
      expect(spans.some((s) => text.slice(s.start, s.end).includes(sentence(n)))).toBe(true);
  });

  it('cuts a line longer than a chunk by length, in Korean as in English', () => {
    for (const long of ['가나다라마바사아자차카타파하'.repeat(60), 'abcdefghij '.repeat(300).trim()]) {
      const spans = chunkSpans(long, 100, 10);
      expect(spans.length).toBeGreaterThan(2);
      for (const s of spans) expect(estimateTokens(long.slice(s.start, s.end))).toBeLessThanOrEqual(100);
      // Each piece is as long as the size lets it be: nothing is cut into slivers.
      expect(estimateTokens(long.slice(spans[0]!.start, spans[0]!.end))).toBeGreaterThan(90);
      expect(spans[spans.length - 1]!.end).toBe(long.length);
    }
  });

  it('refuses an overlap as large as the chunk', () => {
    expect(() => chunkSpans(text, 100, 100)).toThrow(/overlap/);
  });
});

describe('quotes', () => {
  it('finds quoted words as written, and with their spacing read loosely', () => {
    const t = '제3조(점검 주기)\n시설 점검은 매월  1회\n실시한다. 다만, 동절기에는 2회로 한다.';
    expect(t.slice(locate(t, '동절기에는 2회')!.start, locate(t, '동절기에는 2회')!.end)).toBe('동절기에는 2회');
    const loose = locate(t, '점검은 매월 1회 실시한다.')!;
    expect(t.slice(loose.start, loose.end)).toBe('점검은 매월  1회\n실시한다.');
    expect(locate(t, '매주 1회')).toBeUndefined();
    expect(locate(t, '   ')).toBeUndefined();
  });

  it('finds a long enough quote by its letters and digits when its punctuation was copied loosely', () => {
    const t = '| 영업이익률(%) | 10.8 | 12.1 | 14.4 |\n접수ㆍ처리 기간은 ‘7일’ 이내로 한다.';
    const row = locate(t, '영업이익률(%) 10.8 12.1 14.4')!;
    expect(t.slice(row.start, row.end)).toBe('영업이익률(%) | 10.8 | 12.1 | 14.4');
    const dots = locate(t, "접수·처리 기간은 '7일' 이내로 한다")!;
    expect(t.slice(dots.start, dots.end)).toBe('접수ㆍ처리 기간은 ‘7일’ 이내로 한다');
    // Too few letters to be told apart without their punctuation: not looked for that way.
    expect(locate(t, '10.9, 13')).toBeUndefined();
  });
});

const item = (n: number, tokens: number, more: Partial<Item> = {}): Item => ({
  ref: `x:${n}`,
  title: `Doc ${n}`,
  where: 'p. 1',
  text: 'word '.repeat(Math.round((tokens * 3.6) / 5)).trim(),
  segment_ids: [],
  ...more,
});

describe('context', () => {
  it('takes pieces in order while they fit and cuts the first that does not to what is left', () => {
    const items = [item(1, 300), item(2, 300), item(3, 300), item(4, 300)];
    const packed = pack(items, 800);
    expect(packed.map((p) => p.ref)).toEqual(['x:1', 'x:2', 'x:3']);
    expect(packed[2]!.text.length).toBeLessThan(items[2]!.text.length);
    expect(estimateTokens(contextOf(packed))).toBeLessThanOrEqual(800);
    expect(estimateTokens(contextOf(packed))).toBeGreaterThan(760);
    // The same budget is spent whatever the size of the pieces.
    const small = pack(
      Array.from({ length: 40 }, (_, i) => item(i, 60)),
      800,
    );
    expect(estimateTokens(contextOf(small))).toBeGreaterThan(700);
    expect(estimateTokens(contextOf(small))).toBeLessThanOrEqual(800);
  });

  it("leaves out a remainder too short to say anything, and says so in a cut chunk's range", () => {
    expect(pack([item(1, 300), item(2, 300)], 340).map((p) => p.ref)).toEqual(['x:1']);
    const chunk = item(1, 600, { range: { version_id: 'v', start: 100, end: 100 + item(1, 600).text.length } });
    const [cut] = pack([chunk], 300);
    expect(cut!.range!.end).toBe(100 + cut!.text.length);
    expect(contextOf(pack([item(1, 50)], 300))).toMatch(/^\[1\] Doc 1 — p\. 1\n/);
  });
});

const gold: Gold = {
  document_id: 'd',
  version_id: 'v',
  start: 500,
  end: 540,
  quote: '점검은 매월 1회',
  segment_ids: ['seg_a'],
};

describe('where an answer stands', () => {
  it('is held by a chunk that contains the words, a passage that is theirs and has them, a section that cites their passage', () => {
    expect(covers(item(1, 10, { range: { version_id: 'v', start: 400, end: 600 } }), gold)).toBe(true);
    expect(covers(item(1, 10, { range: { version_id: 'v', start: 520, end: 700 } }), gold)).toBe(false);
    expect(covers(item(1, 10, { range: { version_id: 'earlier', start: 400, end: 600 } }), gold)).toBe(false);
    expect(
      covers(
        { ...item(1, 10), ref: 'segment:seg_a', segment_ids: ['seg_a'], text: '시설 점검은 매월 1회 실시한다.' },
        gold,
      ),
    ).toBe(true);
    // The passage, but cut before the words.
    expect(covers({ ...item(1, 10), ref: 'segment:seg_a', segment_ids: ['seg_a'], text: '시설 점검은' }, gold)).toBe(
      false,
    );
    expect(covers({ ...item(1, 10), ref: 'article:a#s', segment_ids: ['seg_b', 'seg_a'] }, gold)).toBe(true);
    expect(covers({ ...item(1, 10), ref: 'article:a#s', segment_ids: ['seg_b'] }, gold)).toBe(false);
  });
});

describe('the order of passages', () => {
  it('puts what the cross-encoder judged first, best first, and leaves the rest in their own order', () => {
    const ps = [
      { id: 'a', r: undefined, n: 0 },
      { id: 'b', r: 0.2, n: 1 },
      { id: 'c', r: 0.9, n: 2 },
      { id: 'd', r: undefined, n: 3 },
      { id: 'e', r: 0.9, n: 4 },
    ] as Array<{ id: string; r: number | undefined; n: number }>;
    expect(
      [...ps]
        .sort(
          byRelevance(
            (p) => p.r,
            (x, y) => x.n - y.n,
          ),
        )
        .map((p) => p.id)
        .join(''),
    ).toBe('cebad');
    // With no cross-encoder, the search's own order stands.
    expect(
      [...ps]
        .sort(
          byRelevance(
            () => undefined,
            (x, y) => x.n - y.n,
          ),
        )
        .map((p) => p.id)
        .join(''),
    ).toBe('abcde');
  });
});

describe('figures', () => {
  it('draws the same numbers for the same seed', () => {
    const [a, b, c] = [rng('s'), rng('s'), rng('t')];
    const xs = Array.from({ length: 5 }, () => a());
    expect(Array.from({ length: 5 }, () => b())).toEqual(xs);
    expect(Array.from({ length: 5 }, () => c())).not.toEqual(xs);
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
    expect(shuffled([1, 2, 3, 4, 5, 6], rng('s')).sort()).toEqual([1, 2, 3, 4, 5, 6]);
    expect(shuffled([1, 2, 3, 4, 5, 6], rng('s'))).toEqual(shuffled([1, 2, 3, 4, 5, 6], rng('s')));
  });

  it('gives a mean its interval, narrower with more questions', () => {
    const few = estimate([1, 0, 1, 1, 0, 1, 0, 1, 1, 1]);
    const many = estimate(Array.from({ length: 400 }, (_, i) => (i % 10 < 7 ? 1 : 0)));
    expect(few.mean).toBeCloseTo(0.7);
    expect(few.low).toBeLessThan(0.7);
    expect(few.high).toBeGreaterThan(0.7);
    expect(many.high - many.low).toBeLessThan(few.high - few.low);
    expect(many.low).toBeGreaterThan(0.6);
    expect(estimate([])).toEqual({ n: 0, mean: 0, low: 0, high: 0 });
    expect(estimate([1])).toEqual({ n: 1, mean: 1, low: 1, high: 1 });
  });

  it('compares two arms question by question, and says when the difference is not clear', () => {
    // Better on 30 of 100 questions, worse on 5: clear. Better on 6, worse on 5: not.
    const b = Array.from({ length: 100 }, (_, i) => (i < 50 ? 1 : 0));
    const better = b.map((x, i) => (i >= 50 && i < 80 ? 1 : i < 5 ? 0 : x));
    const d = difference(better, b);
    expect(d).toMatchObject({ wins: 30, losses: 5, ties: 65, clear: true });
    expect(d.mean).toBeCloseTo(0.25);
    expect(d.low).toBeGreaterThan(0);
    const same = difference(
      b.map((x, i) => (i >= 50 && i < 56 ? 1 : i < 5 ? 0 : x)),
      b,
    );
    expect(same).toMatchObject({ wins: 6, losses: 5, clear: false });
    expect(() => difference([1], [1, 0])).toThrow(/differ in number/);
  });

  const questions: Question[] = [
    { id: 'q1', kind: 'fact', question: 'How often is the depot inspected?', answer: 'Monthly.', gold: [gold] },
    { id: 'q2', kind: 'fact', question: 'Who signs the report?', answer: 'The duty officer.', gold: [gold] },
    { id: 'q3', kind: 'none', question: 'What does the depot pay for crates?', answer: '', gold: [] },
    {
      id: 'q4',
      kind: 'cross',
      question: 'Which depot keeps more crates?',
      answer: 'The northern one.',
      gold: [gold, gold],
    },
  ];
  const outcome = (question_id: string, arm: Arm, grade: Outcome['grade'], more: Partial<Outcome> = {}): Outcome => ({
    question_id,
    arm,
    grade,
    why: '',
    answer: grade === 'abstained' ? '' : 'An answer.',
    context_tokens: 2900,
    items: 6,
    refs: [],
    cited_refs: [],
    retrieve_ms: 80,
    ...more,
  });
  const outcomes: Outcome[] = [
    outcome('q1', 'wiki', 'correct', { holds: 'yes', evidence: true, cited: 2, cited_right: 2 }),
    outcome('q2', 'wiki', 'abstained', { holds: 'no', evidence: false }),
    outcome('q3', 'wiki', 'abstained'),
    outcome('q4', 'wiki', 'correct', { holds: 'yes', evidence: true, cited: 2, cited_right: 1 }),
    outcome('q1', 'rag-hybrid', 'correct', { holds: 'yes', evidence: true, cited: 1, cited_right: 1 }),
    outcome('q2', 'rag-hybrid', 'wrong', { holds: 'partly', evidence: false, cited: 1, cited_right: 0 }),
    outcome('q3', 'rag-hybrid', 'wrong'),
    // q4 failed for rag-hybrid: it is compared for neither.
  ];

  it('counts an answer right or made up by what the question had to give', () => {
    expect(isRight(outcomes[2]!, questions[2]!)).toBe(true);
    expect(isMadeUp(outcomes[6]!, questions[2]!)).toBe(true);
    // "Not found" to a question that has an answer is neither right nor made up.
    expect([isRight(outcomes[1]!, questions[1]!), isMadeUp(outcomes[1]!, questions[1]!)]).toEqual([false, false]);
    expect(pairsOf(['wiki', 'rag-dense'])).toEqual([['wiki', 'rag-dense']]);
  });

  it('sums a run up over the questions every arm answered', () => {
    const s = summarize(questions, outcomes, ['wiki', 'rag-hybrid']);
    expect(s.arms.wiki).toMatchObject({
      n: 3,
      partial: 0,
      not_found: 0.5,
      context_holds: 0.5,
      evidence: 0.5,
      citations_right: 1,
      context_tokens: 2900,
    });
    expect(s.arms.wiki!.right.mean).toBeCloseTo(2 / 3);
    expect(s.arms.wiki!.made_up.mean).toBe(0);
    expect(s.arms['rag-hybrid']!.right.mean).toBeCloseTo(1 / 3);
    expect(s.arms['rag-hybrid']!.made_up.mean).toBeCloseTo(2 / 3);
    expect(s.arms['rag-hybrid']!.citations_right).toBe(0.5);
    expect(Object.keys(s.by_kind)).toEqual(['fact', 'none']);
    expect(s.by_kind.none!.wiki!.mean).toBe(1);
    expect(s.versus['wiki vs rag-hybrid']!.right).toMatchObject({ wins: 1, losses: 0, ties: 2 });
    expect(s.versus['wiki vs rag-hybrid']!.made_up.mean).toBeCloseTo(-2 / 3);
  });

  it('counts right answers by how many documents look like an answer, over the questions that have one', () => {
    // q1 is spoken to by its own document alone, q2 by nine; q3 has no answer and is in neither group.
    const s = summarize(questions, outcomes, ['wiki', 'rag-hybrid'], 'kiwi', { q1: 1, q2: 9, q3: 4 });
    expect(Object.keys(s.by_crowd!)).toEqual(['1', '8+']);
    expect(s.by_crowd!['1']!.wiki).toMatchObject({ n: 1, mean: 1 });
    expect(s.by_crowd!['8+']!['rag-hybrid']).toMatchObject({ n: 1, mean: 0 });
    expect([0, 1, 2, 3, 4, 7, 8, 40].map(crowdOf)).toEqual(['1', '1', '2–3', '2–3', '4–7', '4–7', '8+', '8+']);
    expect(summarize(questions, outcomes, ['wiki', 'rag-hybrid']).by_crowd).toBeUndefined();
  });

  it('writes the report with every figure and, for people, the answers that differ', () => {
    const run: Run = {
      at: '2026-12-11T00:00:00.000Z',
      viewer: 'guest',
      corpus: { documents: 4, editions: 5, characters: 120_000, hash: 'abc', pages: 30 },
      stale: true,
      settings: {
        budget: 3000,
        chunk: 512,
        overlap: 64,
        chunks: 210,
        answer_model: 'model-a',
        judge_model: 'model-j',
        embedding_model: 'embed-e',
        rerank_model: 'rerank-r',
      },
      questions: { n: 4, by_kind: { fact: 2, none: 1, cross: 1 }, seed: 'kiwi', made_at: '2026-12-10T00:00:00.000Z' },
      arms: ['wiki', 'rag-hybrid'],
      reranked: { wiki: 1, 'rag-hybrid': 0.75 },
      summary: summarize(questions, outcomes, ['wiki', 'rag-hybrid']),
      failed: [{ question_id: 'q4', arm: 'rag-hybrid', error: 'timeout' }],
      cost: { calls: 20, prompt_tokens: 61234, completion_tokens: 2100, usd: 0.02 },
      ms: 65_000,
      outcomes,
    };
    const md = markdown(run, questions);
    expect(md).toContain('| `wiki` | 66.7% (');
    expect(md).toContain('`wiki vs rag-hybrid` (not clear)');
    expect(md).toContain('The documents have changed since the questions were written');
    expect(md).toContain('`wiki` 100.0%, `rag-hybrid` 75.0%');
    expect(md).toContain('61,234 tokens in');
    expect(md).toContain('1 answers could not be produced');
    expect(md).toContain('## Where `wiki` was right and `rag-hybrid` was not (1)');
    expect(md).toContain('**What does the depot pay for crates?** *(none)*');
    expect(md).toContain('(the documents do not answer this)');
    expect(md).not.toContain('## Where `rag-hybrid` was right and `wiki` was not');
    // Without the questions, only figures: what may be shown where the documents may not.
    expect(markdown(run)).not.toContain('What does the depot pay');
  });
});

describe('the right context handed over', () => {
  const body = [
    '제1조(목적) 이 내규는 창고 운영에 필요한 사항을 정한다.',
    ...Array.from(
      { length: 60 },
      (_, i) => `제${i + 2}조(항목 ${i + 2}) 이 조는 창고 운영의 ${i + 2}번째 사항을 정하며 그 내용은 다음과 같다.`,
    ),
    '제62조(점검) 창고는 매월 1회 점검한다.',
    '제63조(보고) 결과는 당직반장이 서명한다.',
  ].join('\n');
  const edition = (over: Partial<SourceText> = {}): SourceText => ({
    id: 'doc_1',
    version_id: 'ver_2',
    current: true,
    seq: 2,
    title: '창고 운영 내규',
    filename: '창고 운영 내규.hwp',
    issuer: null,
    issued: '2026-01-02',
    doc_type: 'regulation',
    text: body,
    parts: [],
    ...over,
  });
  const at = body.indexOf('창고는 매월 1회 점검한다.');
  const place: Gold = {
    document_id: 'doc_1',
    version_id: 'ver_2',
    start: at,
    end: at + 14,
    quote: '창고는 매월 1회 점검한다.',
    segment_ids: ['seg_a'],
  };

  it('is a stretch of the edition around each place of the reference, under the name a plain pipeline would know it by', () => {
    const editions = [edition(), edition({ version_id: 'ver_1', current: false, seq: 1, issued: '2024-03-04' })];
    const got = goldItems(
      { id: 'q', kind: 'fact', question: '창고 점검 주기는?', answer: '매월 1회', gold: [place] },
      editions,
    );
    expect(got.items).toHaveLength(1);
    const it0 = got.items[0]!;
    expect(it0.title).toBe('창고 운영 내규 (2026-01-02)');
    expect(it0.where).toBe('2026-01-02');
    // A file's name is shown where it says more than the title: often who issued it and when, which no chunk of it says.
    const report = edition({
      id: 'doc_2',
      version_id: 'ver_7',
      title: '4Q25 Review',
      filename: '900120-seorin-20260130-4q25-review.pdf',
      issuer: '서린투자리서치',
      issued: '2026-01-30',
    });
    const fromReport = goldItems(
      {
        id: 'q',
        kind: 'fact',
        question: '창고 점검 주기는?',
        answer: '매월 1회',
        gold: [{ ...place, document_id: 'doc_2', version_id: 'ver_7' }],
      },
      [report],
    ).items[0]!;
    expect(fromReport.title).toBe('4Q25 Review (900120-seorin-20260130-4q25-review.pdf)');
    expect(fromReport.where).toBe('서린투자리서치 · 2026-01-30');
    expect(it0.text).toContain('제62조(점검) 창고는 매월 1회 점검한다.');
    expect(it0.text.length).toBeLessThan(1500);
    expect(it0.text.length).toBeLessThan(body.length);
    expect(covers(it0, place)).toBe(true);
    expect(got.reranked).toBe(false);
  });

  it('is nothing for a question the documents do not answer, and leaves out a place whose edition is gone', () => {
    expect(
      goldItems({ id: 'q', kind: 'none', question: '창고의 임차료는?', answer: '', gold: [] }, [edition()]).items,
    ).toEqual([]);
    expect(
      goldItems(
        {
          id: 'q',
          kind: 'fact',
          question: '창고 점검 주기는?',
          answer: '매월 1회',
          gold: [{ ...place, version_id: 'ver_9' }],
        },
        [edition()],
      ).items,
    ).toEqual([]);
  });

  it('says how far the wiki goes of the way from plain RAG to it', () => {
    const arm = (mean: number) => ({ right: { n: 10, mean, low: mean, high: mean } }) as never;
    expect(
      reachOf({ arms: { 'rag-hybrid': arm(0.7), wiki: arm(0.85), gold: arm(0.9) }, by_kind: {}, versus: {} }),
    ).toEqual({ from: 'rag-hybrid', share: expect.closeTo(0.75) });
    // Without the baseline or the gold arm there is no way to measure along; nor where the baseline is already at the top.
    expect(reachOf({ arms: { wiki: arm(0.85), gold: arm(0.9) }, by_kind: {}, versus: {} })).toBeUndefined();
    expect(reachOf({ arms: { 'rag-hybrid': arm(0.7), wiki: arm(0.85) }, by_kind: {}, versus: {} })).toBeUndefined();
    expect(
      reachOf({ arms: { 'rag-hybrid': arm(0.9), wiki: arm(0.85), gold: arm(0.9) }, by_kind: {}, versus: {} }),
    ).toBeUndefined();
  });

  it('is not one of the arms that search, and kinds graded by points are told from the rest', () => {
    expect(SEARCH_ARMS).not.toContain('gold');
    expect(ARMS).toContain('gold');
    expect(KINDS.filter(byPoints)).toEqual(['summary', 'survey']);
    expect(Object.values(MIX).reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    expect(Object.keys(MIX).sort()).toEqual([...KINDS].sort());
  });
});

describe('questions people wrote', () => {
  const pageOne = '제1조(목적) 이 내규는 창고 운영에 필요한 사항을 정한다.';
  const pageTwo = '제2조(점검) 창고는 매월 1회 점검한다.';
  const pageThree = '제3조(보고) 결과는 당직반장이 서명한다.';
  const text = [pageOne, pageTwo, pageThree].join('\n\n');
  const at = (t: string) => text.indexOf(t);
  const doc: SourceText = {
    id: 'doc_1',
    version_id: 'ver_1',
    current: true,
    seq: 1,
    title: '창고 운영 내규',
    filename: '창고 운영 내규(최종).PDF',
    issuer: null,
    issued: null,
    doc_type: 'regulation',
    text,
    parts: [
      {
        segment_id: 'seg_1',
        kind: 'article',
        start: at(pageOne),
        end: at(pageOne) + pageOne.length,
        page_start: 1,
        page_end: 1,
      },
      {
        segment_id: 'seg_2',
        kind: 'article',
        start: at(pageTwo),
        end: at(pageTwo) + pageTwo.length,
        page_start: 2,
        page_end: 2,
      },
      {
        segment_id: 'seg_3',
        kind: 'article',
        start: at(pageThree),
        end: at(pageThree) + pageThree.length,
        page_start: 2,
        page_end: 3,
      },
    ],
  };
  const columns = {
    question: 'question',
    answer: 'answer',
    file: 'file',
    page: 'page',
    kind: 'kind',
    tags: ['domain', 'type'],
  };
  const table = [
    '\uFEFFdomain,question,answer,file,page,type,kind',
    '규정,"창고는 얼마나 자주 점검하나요?","매월 1회, 정기적으로",창고 운영 내규(최종).pdf,2,문단,',
    '규정,결과에는 누가 서명하나요?,당직반장,"/files/창고 운영 내규(최종)",2-3,문단,fact',
    '규정,창고의 임차료는 얼마인가요?,,,,문단,none',
    '재무,"줄이 바뀌는\n질문도 읽나요?",네,없는 파일.pdf,1,표,',
    '재무,쪽을 모르는 질문,답,창고 운영 내규(최종).pdf,,표,',
    '재무,읽은 것이 없는 쪽,답,창고 운영 내규(최종).pdf,9,표,',
    '재무,답이 없는 줄,,창고 운영 내규(최종).pdf,1,표,',
    '재무,종류가 틀린 줄,답,,,표,essay',
    '규정,결과에는 누가 서명하나요?,당직반장,,,문단,fact',
  ].join('\n');

  it('are read from a table by its column names, quoted cells and all', () => {
    const rows = tableRows(table);
    expect(rows).toHaveLength(9);
    expect(rows[0]).toMatchObject({
      domain: '규정',
      question: '창고는 얼마나 자주 점검하나요?',
      answer: '매월 1회, 정기적으로',
      page: '2',
    });
    expect(rows[3]!.question).toBe('줄이 바뀌는\n질문도 읽나요?');
    // A table cut by tabs or semicolons is read the same way.
    expect(tableRows('question;answer\n몇 회?;1회')).toEqual([{ question: '몇 회?', answer: '1회' }]);
  });

  it('are placed on the pages the table names, in the document of that file name', () => {
    const got = importQuestions(tableRows(table), [doc], columns);
    expect(got.rows).toBe(9);
    expect(got.questions.map((q) => q.kind)).toEqual(['fact', 'fact', 'none', 'fact', 'fact', 'fact']);
    const [first, second, none, unknown, noPage, emptyPage] = got.questions;
    // Page 2 holds the second passage and the start of the third: both are the place.
    expect(first!.gold).toEqual([
      {
        document_id: 'doc_1',
        version_id: 'ver_1',
        start: at(pageTwo),
        end: text.length,
        quote: '',
        segment_ids: ['seg_2', 'seg_3'],
      },
    ]);
    expect(first!.tags).toEqual(['규정', '문단']);
    // The file is known by its name whatever its folder, extension and case.
    expect(second!.gold[0]!.segment_ids).toEqual(['seg_2', 'seg_3']);
    expect(none).toMatchObject({ kind: 'none', answer: '', gold: [] });
    expect([unknown!.gold, noPage!.gold, emptyPage!.gold]).toEqual([[], [], []]);
    expect(unknown!.question).toBe('줄이 바뀌는 질문도 읽나요?');
    expect(got.unknown_files).toEqual(['없는 파일.pdf']);
    expect(got.dropped).toEqual({
      'kept without a place: no document has that file name': 1,
      'kept without a place: no page given': 1,
      'kept without a place: nothing was read on that page': 1,
      'no answer': 1,
      'kind "essay" is none of fact, plain, table, multi, cross, summary, survey, change, current, none': 1,
      'asked already': 1,
    });
  });

  it("count the right page as the answer's place: a chunk half on it, a passage of it, a section citing one", () => {
    const place = importQuestions(tableRows(table), [doc], columns).questions[0]!.gold[0]!;
    const chunk = (start: number, end: number): Item => ({
      ref: 'chunk:1',
      title: '',
      where: '',
      text: '',
      range: { version_id: 'ver_1', start, end },
      segment_ids: [],
    });
    expect(covers(chunk(place.start, place.start + 20), place)).toBe(true);
    expect(covers(chunk(0, place.start + 10), place)).toBe(false);
    expect(covers(chunk(0, text.length), place)).toBe(true);
    expect(
      covers(
        { ...chunk(place.start, place.end), range: { version_id: 'ver_0', start: place.start, end: place.end } },
        place,
      ),
    ).toBe(false);
    expect(covers({ ref: 'segment:seg_3', title: '', where: '', text: '…', segment_ids: ['seg_3'] }, place)).toBe(true);
    expect(covers({ ref: 'article:a#h', title: '', where: '', text: '…', segment_ids: ['seg_1'] }, place)).toBe(false);
  });

  it('are read from a list too, where one answer rests on several documents, has set answers, or is meant to have none', () => {
    const other: SourceText = {
      ...doc,
      id: 'doc_2',
      version_id: 'ver_2',
      title: '창고 점검 지침',
      filename: 'TechDaily - 2023-10-01 - 0042.md',
      text: '점검 결과는 다음 날까지 보고한다.\n\n보고는 서면으로 한다.',
      parts: [
        { segment_id: 'seg_9', kind: 'text', start: 0, end: 18, page_start: null, page_end: null },
        { segment_id: 'seg_10', kind: 'text', start: 20, end: 31, page_start: null, page_end: null },
      ],
    };
    const got = importList(
      QuestionList.parse([
        // Two documents, each with the sentence that counts; the second sentence is a paraphrase and is not found.
        {
          id: 'mhr_0007',
          question: '점검 주기와 보고 기한은 각각 어떻게 되나요?',
          answer: '매월 1회, 다음 날까지',
          tags: ['comparison'],
          places: [
            { file: '창고 운영 내규(최종).pdf', quote: '창고는 매월  1회 점검한다.' },
            { file: 'TechDaily - 2023-10-01 - 0042', quote: '보고 기한은 익일이다' },
          ],
        },
        {
          question: '점검은 얼마나 자주 하나요?',
          answer: '매월 1회',
          options: ['매주 1회', '매월 1회', '분기 1회', '연 1회'],
          places: [{ file: '창고 운영 내규(최종).pdf' }],
        },
        {
          question: '창고의 임차료는 얼마인가요?',
          kind: 'none',
          answer: 'Insufficient information.',
          places: [{ file: '창고 운영 내규(최종).pdf' }],
        },
        { question: '보기에 없는 답', answer: '격주', options: ['매주', '매월'] },
        { question: '없는 파일을 가리키는 질문', answer: '답', places: [{ file: '없는 파일.md' }] },
      ]),
      [doc, other],
    );
    expect(got.questions.map((q) => [q.id.slice(0, 8), q.kind, q.gold.length])).toEqual([
      ['mhr_0007', 'fact', 2],
      [got.questions[1]!.id.slice(0, 8), 'fact', 1],
      [got.questions[2]!.id.slice(0, 8), 'none', 0],
      [got.questions[3]!.id.slice(0, 8), 'fact', 0],
    ]);
    const [first, second] = got.questions[0]!.gold;
    // Found by its words, spacing read loosely: the place is the sentence, in the passage that holds it.
    expect(first).toMatchObject({
      version_id: 'ver_1',
      start: at(pageTwo) + '제2조(점검) '.length,
      segment_ids: ['seg_2'],
    });
    expect(first!.quote).toBe('창고는 매월  1회 점검한다.');
    // Not found as quoted: the document as a whole is the place.
    expect(second).toEqual({
      document_id: 'doc_2',
      version_id: 'ver_2',
      start: 0,
      end: other.text.length,
      quote: '',
      segment_ids: ['seg_9', 'seg_10'],
      whole: true,
    });
    // A question placed by a sentence has a right context to hand over; one placed by its document alone has none.
    expect(rightContextKnown(got.questions[0]!)).toBe(true);
    expect(rightContextKnown(got.questions[1]!)).toBe(false);
    expect(
      covers(
        {
          ref: 'chunk:x',
          title: '',
          where: '',
          text: '보고는 서면으로 한다.',
          range: { version_id: 'ver_2', start: 20, end: 31 },
          segment_ids: [],
        },
        second!,
      ),
    ).toBe(true);
    expect(
      covers(
        { ref: 'segment:seg_10', title: '', where: '', text: '보고는 서면으로 한다.', segment_ids: ['seg_10'] },
        second!,
      ),
    ).toBe(true);
    expect(got.questions[1]).toMatchObject({
      options: ['매주 1회', '매월 1회', '분기 1회', '연 1회'],
      answer: '매월 1회',
      gold: [{ start: 0, end: text.length, quote: '' }],
    });
    // A question meant to have no answer keeps neither a reference nor a place.
    expect(got.questions[2]).toMatchObject({ answer: '', gold: [] });
    expect(got.dropped).toEqual({
      'a place kept as its whole document: the quoted words were not found in it': 1,
      'the answer is none of the options': 1,
      'a place left out: no document has that file name': 1,
    });
    expect(got.unknown_files).toEqual(['없는 파일.md']);
  });

  it('are counted under their own groups, and without a place have no figure that needs one', () => {
    const qs: Question[] = [
      { id: 'a', kind: 'fact', question: 'A?', answer: 'a', gold: [], tags: ['규정', '문단'] },
      { id: 'b', kind: 'fact', question: 'B?', answer: 'b', gold: [], tags: ['재무', '문단'] },
    ];
    const o = (question_id: string, arm: Arm, grade: Outcome['grade']): Outcome => ({
      question_id,
      arm,
      grade,
      why: '',
      answer: 'x',
      context_tokens: 100,
      items: 2,
      refs: [],
      cited_refs: [],
      retrieve_ms: 5,
      holds: 'yes',
    });
    const s = summarize(
      qs,
      [
        o('a', 'wiki', 'correct'),
        o('b', 'wiki', 'wrong'),
        o('a', 'rag-hybrid', 'wrong'),
        o('b', 'rag-hybrid', 'wrong'),
      ],
      ['wiki', 'rag-hybrid'],
    );
    expect(Object.keys(s.by_tag!)).toEqual(['규정', '문단', '재무']);
    expect(s.by_tag!.문단!.wiki).toMatchObject({ n: 2, mean: 0.5 });
    expect(s.by_tag!.규정!.wiki!.mean).toBe(1);
    expect(s.arms.wiki!.evidence).toBeNull();
    expect(s.arms.wiki!.citations_right).toBeNull();
    // The gold arm has no answer where no place is known: its figures are over what it was handed, and the searching arms keep every question.
    const placed: Question[] = [
      { ...qs[0]!, gold: [{ document_id: 'd', version_id: 'v', start: 0, end: 9, quote: '', segment_ids: ['s'] }] },
      qs[1]!,
    ];
    const withGold = summarize(
      placed,
      [
        o('a', 'wiki', 'correct'),
        o('b', 'wiki', 'correct'),
        o('a', 'rag-hybrid', 'wrong'),
        o('b', 'rag-hybrid', 'wrong'),
        o('a', 'gold', 'correct'),
      ],
      ['wiki', 'rag-hybrid', 'gold'],
    );
    expect([withGold.arms.wiki!.n, withGold.arms['rag-hybrid']!.n, withGold.arms.gold!.n]).toEqual([2, 2, 1]);
    expect(withGold.versus['wiki vs rag-hybrid']!.right).toMatchObject({ wins: 2, losses: 0, ties: 0 });
    expect(withGold.by_tag!.재무!.gold!.n).toBe(0);
    // Questions with no groups of their own get no such table.
    expect(
      summarize(
        qs.map(({ tags: _tags, ...q }) => q),
        [o('a', 'wiki', 'correct'), o('b', 'wiki', 'wrong')],
        ['wiki'],
      ).by_tag,
    ).toBeUndefined();
  });
});

describe('the readings a judge takes of an answer graded by points', () => {
  it('count a point when most of them say it is stated, and say how many points they agreed on', async () => {
    const { readingsTogether } = await import('../src/eval/rag/answer.ts');
    const reading = (stated: boolean[], contradicts = false) => ({ stated, contradicts });
    expect(
      readingsTogether([
        reading([true, true, false, false]),
        reading([true, false, false, true]),
        reading([true, true, false, false]),
      ]),
    ).toEqual({ stated: [true, true, false, false], contradicts: false, agreed: 2 });
    // One reading that finds a contradiction does not make one; two of three do.
    expect(readingsTogether([reading([true], true), reading([true]), reading([true])]).contradicts).toBe(false);
    expect(readingsTogether([reading([true], true), reading([false], true), reading([true])])).toEqual({
      stated: [true],
      contradicts: true,
      agreed: 0,
    });
    // A reading that could not be read is not there: two that differ settle nothing in a point's favour.
    expect(readingsTogether([reading([true, false]), reading([false, false])]).stated).toEqual([false, false]);
  });
});
