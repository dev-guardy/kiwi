/**
 * A comparison drawn as pictures (eval/rag/figures.ts): the figures a report's tables hold, as SVG. No model, no
 * index and no database: a run's summary is made up here.
 */
import { describe, expect, it } from 'vitest';
import { armName, crowdFigure, kindsFigure, overallFigure, scaleFigure, widthOf } from '../src/eval/rag/figures.ts';
import type { ArmSummary, Run } from '../src/eval/rag/report.ts';
import type { Arm } from '../src/eval/rag/types.ts';

const e = (mean: number, n = 100) => ({ n, mean, low: mean - 0.03, high: mean + 0.03 });
const arm = (right: number): ArmSummary => ({
  n: 400,
  right: e(right, 400),
  made_up: e(0.05, 400),
  partial: 0.02,
  not_found: 0.1,
  context_holds: 0.8,
  evidence: 0.8,
  citations_right: 0.9,
  summary_coverage: null,
  survey_coverage: null,
  context_tokens: 2900,
  items: 6,
  retrieve_ms_median: 900,
});
const ARMS: Arm[] = ['rag-dense', 'rag-hybrid', 'rag-contextual', 'ext:lightrag', 'wiki', 'gold'];
const right: Record<string, number> = {
  'rag-dense': 0.61,
  'rag-hybrid': 0.78,
  'rag-contextual': 0.8,
  'ext:lightrag': 0.7,
  wiki: 0.88,
  gold: 0.92,
};

function run(over: Partial<Run> = {}, scale = 1): Run {
  const per = (bump: Record<string, number>) =>
    Object.fromEntries(ARMS.map((a) => [a, e(Math.min(1, right[a]! * scale + (bump[a] ?? 0)))]));
  return {
    at: '2026-12-12T00:00:00.000Z',
    viewer: 'guest',
    corpus: { documents: 49 * scale, editions: 62, characters: 1_000_000, hash: 'h', pages: 478 },
    stale: false,
    settings: {
      budget: 3000,
      chunk: 512,
      overlap: 64,
      chunks: 2207 * scale,
      answer_model: 'a',
      judge_model: 'j',
      embedding_model: 'e',
      rerank_model: 'r',
    },
    questions: { n: 400, by_kind: {}, seed: 's', made_at: '' },
    arms: ARMS,
    reranked: {},
    summary: {
      arms: Object.fromEntries(ARMS.map((a) => [a, arm(right[a]! / scale)])),
      by_kind: {
        fact: per({}),
        table: per({ 'rag-contextual': 0.1, wiki: -0.02 }),
        summary: per({ 'rag-hybrid': -0.2 }),
        none: per({}),
      },
      versus: {},
      by_crowd: { '1': per({}), '2–3': per({ wiki: 0.01 }), '8+': per({ 'rag-hybrid': -0.2, 'rag-dense': -0.3 }) },
    },
    failed: [],
    cost: { calls: 0, prompt_tokens: 0, completion_tokens: 0, usd: null },
    ms: 0,
    outcomes: [],
    ...over,
  };
}

const sound = (svg: string) => {
  expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
  expect(svg.trimEnd().endsWith('</svg>')).toBe(true);
  expect(svg).toContain('<title>');
  expect(svg).toContain('<desc>');
  expect(svg).not.toMatch(/NaN|undefined|Infinity/);
};

describe('right answers by way of retrieving', () => {
  it("is one bar for each way, the longest first, KiWi's alone in the accent, under the line of the right context", () => {
    const svg = overallFigure(run(), 'light', 'en');
    sound(svg);
    const names = ['KiWi', 'Contextual retrieval', 'Hybrid search + reranker', 'LightRAG', 'Naive RAG (dense top-k)'];
    const at = names.map((n) => svg.indexOf(`>${n}</text>`));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(svg.match(/<path [^>]*fill="#257de0"/g)).toHaveLength(1);
    expect(svg.match(/<path [^>]*fill="#8c8c8c"/g)).toHaveLength(4);
    // The right context is no bar: it is what the bars are read against.
    expect(svg).toContain('right context handed over: 92.0%');
    expect(svg).toContain('>88.0%</text>');
    expect(svg).toContain('400 questions · 49 documents · 2,207 chunks');
  });

  it("is drawn for a dark page in that page's own colours, and in Korean under the names a Korean reader knows", () => {
    const svg = overallFigure(run(), 'dark', 'ko');
    sound(svg);
    expect(svg).toContain('fill="#338ced"');
    expect(svg).not.toContain('#257de0');
    expect(svg).toContain('>하이브리드 검색 + 리랭커</text>');
    expect(svg).toContain('질문 400개 · 문서 49건 · 청크 2,207개');
    expect(armName('ext:our-old-search', 'ko')).toBe('our-old-search');
    expect(armName('rag-raptor', 'en')).toBe('RAPTOR');
  });
});

describe('kind by kind', () => {
  it('sets KiWi beside whichever other way did best on that kind, and names that way in the description', () => {
    const svg = kindsFigure(run(), 'light', 'en');
    sound(svg);
    for (const kind of ['One fact', 'A value in a table', 'What a whole document says', 'Not in the documents'])
      expect(svg).toContain(`>${kind}</text>`);
    // On tables contextual retrieval was ahead; elsewhere it or plain hybrid retrieval was the best of the others.
    expect(svg).toContain('A value in a table: KiWi 86.0%, Contextual retrieval 90.0%');
    expect(svg).toContain('One fact: KiWi 88.0%, Contextual retrieval 80.0%');
    // Two dots a row, and the two named once above them.
    expect(svg.match(/<circle /g)).toHaveLength(4 * 2 + 2);
    expect(svg).toContain('>Best of the other ways on that kind</text>');
  });
});

describe("a benchmark's own groups", () => {
  it('stand in place of the ten kinds where the questions have groups of their own', () => {
    const base = run();
    const tagged = run({
      summary: {
        ...base.summary,
        by_tag: {
          inference: base.summary.by_kind.fact!,
          comparison: base.summary.by_kind.table!,
          null: base.summary.by_kind.none!,
        },
      },
    });
    const svg = kindsFigure(tagged, 'light', 'en');
    sound(svg);
    for (const group of ['inference', 'comparison', 'null']) expect(svg).toContain(`>${group}</text>`);
    expect(svg).not.toContain('>One fact</text>');
    expect(svg).toContain('comparison: KiWi 86.0%, Contextual retrieval 90.0%');
    // Groups may overlap: the questions are counted once, as the run counts them.
    expect(svg).toContain('>400 questions</text>');
  });
});

describe('by how many documents look like an answer, and by the size of the index', () => {
  it('draws a line for each way over the groups that have questions, and nothing where it was not measured', () => {
    const svg = crowdFigure(run(), 'light', 'en')!;
    sound(svg);
    expect(svg.match(/<polyline /g)).toHaveLength(5);
    expect(svg.match(/<polyline [^>]*stroke="#257de0"/g)).toHaveLength(1);
    for (const place of ['>1</text>', '>2–3</text>', '>8+</text>']) expect(svg).toContain(place);
    expect(svg).not.toContain('>4–7</text>');
    // KiWi and the best of the others where the crowd is largest are named at the ends of their lines.
    expect(svg).toContain('KiWi  88.0%');
    expect(svg).toContain('Contextual retrieval  80.0%');
    expect(crowdFigure(run({ summary: { ...run().summary, by_crowd: undefined } }), 'light', 'en')).toBeUndefined();
  });

  it('sets the same questions over a larger index beside the smaller, each under its documents and chunks', () => {
    const svg = scaleFigure([run(), run({}, 2)], 'light', 'en');
    sound(svg);
    expect(svg).toContain('>49 documents · 2,207 chunks</text>');
    expect(svg).toContain('>98 documents · 4,414 chunks</text>');
    expect(svg).toContain('KiWi  44.0%');
    // No name runs off the picture: the first place stands in from the edge by half its name.
    const first = Number(/<text x="([\d.]+)"[^>]*>49 documents/.exec(svg)![1]);
    expect(first - widthOf('49 documents · 2,207 chunks', 11.5) / 2).toBeGreaterThanOrEqual(0);
  });
});
