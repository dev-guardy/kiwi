/**
 * When a block of a document gets a page of its own (compile/page-rule.ts), and which existing
 * section pages a plan under that rule keeps (compile/fold.ts): plain rules on values.
 */
import { describe, expect, it } from 'vitest';
import { compareSections } from '../src/compile/fold.ts';
import {
  type Block,
  type Decision,
  fitsOnePage,
  isPage,
  judge,
  keptPages,
  neededPages,
  type Why,
} from '../src/compile/page-rule.ts';
import { config } from '../src/config.ts';
import { translator } from '../src/i18n/index.ts';

const block = (title: string, ids: string[], o: Partial<Block> = {}, tokens = 300): Block => ({
  title,
  summary: '',
  passages: ids.map((id) => ({ id, tokens, figure: false })),
  page: true,
  aside: false,
  reason: '',
  ...o,
});
const none = { aside: new Set<string>(), untrusted: new Set<string>() };

describe('the rule for a page of its own', () => {
  it('makes a page of a block the planner wants and that is long enough', () => {
    expect(judge(block('근무 절차', ['a', 'b']), none)).toBe('page');
  });

  it('never makes a page of what is about the document itself, once every passage of it is confirmed to be', () => {
    expect(judge(block('고지 사항', ['n']), { ...none, aside: new Set(['n']) })).toBe('aside');
    // A block with content beside a notice is judged by its content.
    expect(judge(block('전망과 고지', ['n', 'x']), { ...none, aside: new Set(['n']) })).toBe('page');
  });

  it("does not take the planner's word alone that a block is about the document itself", () => {
    // The claims and the order of a judgment, called formal: confirmed for none of its passages, it is judged as content.
    expect(judge(block('청구취지와 주문', ['c'], { aside: true }), none)).toBe('page');
    expect(judge(block('청구취지와 주문', ['c'], { aside: true, page: false }), none)).toBe('overview');
    expect(judge(block('표지', ['c'], { aside: true, page: false }), { ...none, aside: new Set(['c']) })).toBe('aside');
  });

  it('holds a block that rests on poorly read tables alone, one the planner leaves to the overview, and a short one', () => {
    expect(judge(block('실적 표', ['t']), { ...none, untrusted: new Set(['t']) })).toBe('untrusted');
    expect(judge(block('목적', ['p'], { page: false }), none)).toBe('overview');
    expect(judge(block('휴무', ['h'], {}, config.compile.minPageTokens - 1), none)).toBe('short');
  });

  it('makes pages of the largest held blocks when the overview cannot hold all that is left to it', () => {
    const d = (title: string, why: Decision['why'], tokens: number): Decision => ({
      block: block(title, [title], {}, tokens),
      why,
    });
    const decisions = [
      d('a', 'overview', 900),
      d('b', 'short', 200),
      d('c', 'overview', 3000),
      d('n', 'aside', 5000),
      d('p', 'page', 4000),
    ];
    const left = (x: Decision) => x.block.passages.reduce((n, p) => n + p.tokens, 0);
    // 4,100 tokens are left to an overview that reads 2,000: the largest block goes, and that is enough.
    expect(neededPages(decisions, left, 4100 - 2000).map((x) => x.block.title)).toEqual(['c']);
    expect(decisions.filter((x) => isPage(x.why)).map((x) => x.block.title)).toEqual(['c', 'p']);
    expect(neededPages(decisions, left, -100)).toEqual([]);
  });

  it('makes a page of a block that is pictures for the most part only when the overview cannot carry it, after every block of text', () => {
    const pictures = (title: string, figures: number, text: number): Block => ({
      ...block(title, []),
      passages: [
        ...Array.from({ length: figures }, (_, i) => ({ id: `${title}_f${i}`, tokens: 150, figure: true })),
        ...Array.from({ length: text }, (_, i) => ({ id: `${title}_t${i}`, tokens: 150, figure: false })),
      ],
    });
    // A report's figures gathered under one heading, and a chart alone.
    expect(judge(pictures('서식 및 별표', 60, 5), none)).toBe('overview');
    expect(judge(pictures('주주환원정책', 3, 0), none)).toBe('overview');
    // Slides that show a subject, beside the words that say it, are a page.
    expect(judge(pictures('도킹 스테이션 개요', 13, 7), none)).toBe('page');
    const decisions = (): Decision[] => [
      { block: pictures('figures', 40, 0), why: 'overview' },
      { block: block('text', ['x'], {}, 2000), why: 'overview' },
      { block: block('more text', ['y'], {}, 1000), why: 'short' },
    ];
    const left = (x: Decision) => x.block.passages.reduce((n, p) => n + p.tokens, 0);
    // Text is enough: the pictures stay with the overview.
    expect(neededPages(decisions(), left, 2500).map((x) => x.block.title)).toEqual(['text', 'more text']);
    // Text is not: the pictures become a page of their own rather than being spread over the pages beside them.
    expect(neededPages(decisions(), left, 10_000).map((x) => x.block.title)).toEqual(['text', 'more text', 'figures']);
  });

  it('carries the whole of a document that fits one page on its overview, whatever the planner wanted', () => {
    expect(judge(block('근무 절차', ['a', 'b']), { ...none, whole: true })).toBe('whole');
    // What it would be anyway is said as that.
    expect(judge(block('목적', ['p'], { page: false }), { ...none, whole: true })).toBe('overview');
    expect(judge(block('고지', ['n']), { aside: new Set(['n']), untrusted: new Set(), whole: true })).toBe('aside');
    const passages = [
      { id: 'a', tokens: 3000 },
      { id: 'n', tokens: 2000 },
    ];
    // What is about the document itself is not counted.
    expect(fitsOnePage(passages, new Set(['n']), 4000)).toBe(true);
    expect(fitsOnePage(passages, new Set(), 4000)).toBe(false);
  });
});

describe('which pages of an earlier plan a new plan of the same document keeps', () => {
  const tokens = (id: string) => Number(id.split(':')[1] ?? 100);
  const ids = (prefix: string, n: number, each = 100) => Array.from({ length: n }, (_, i) => `${prefix}${i}:${each}`);

  it('keeps a page split in parts with the largest of them', () => {
    const old = ids('p', 12);
    const blocks = [
      { key: 'b1', passages: old.slice(0, 3) },
      { key: 'b2', passages: old.slice(3, 9) },
      { key: 'b3', passages: old.slice(9) },
    ];
    expect([...keptPages(blocks, [{ key: 'old', passages: old }], tokens)]).toEqual([['b2', 'old']]);
  });

  it('keeps, of pages joined into one block, the one that shares most with it', () => {
    const a = ids('a', 2);
    const b = ids('b', 3);
    expect([
      ...keptPages(
        [{ key: 'joined', passages: [...a, ...b] }],
        [
          { key: 'A', passages: a },
          { key: 'B', passages: b },
        ],
        tokens,
      ),
    ]).toEqual([['joined', 'B']]);
  });

  it('keeps a page by its name before anything else', () => {
    const a = ids('a', 4);
    const blocks = [
      { key: 'same name', passages: a.slice(0, 1), name: '특별휴가' },
      { key: 'most', passages: a.slice(1) },
    ];
    expect([...keptPages(blocks, [{ key: 'P', passages: a, name: '특별휴가' }], tokens)]).toEqual([['same name', 'P']]);
  });

  it('does not keep a page that shares little with any block', () => {
    const page = ids('p', 10);
    // One passage of ten, in a block of nine others.
    const blocks = [{ key: 'b', passages: [page[0]!, ...ids('x', 9)] }];
    expect(keptPages(blocks, [{ key: 'P', passages: page }], tokens).size).toBe(0);
  });

  it('weighs passages by their length', () => {
    // A page whose one long passage went to a block of its own keeps that block, not the one with more short passages.
    const page = ['long:3000', ...ids('s', 5)];
    const blocks = [
      { key: 'short ones', passages: ids('s', 5) },
      { key: 'the long one', passages: ['long:3000'] },
    ];
    expect([...keptPages(blocks, [{ key: 'P', passages: page }], tokens)]).toEqual([['the long one', 'P']]);
  });
});

describe('the section pages a new plan keeps', () => {
  const tokens = (id: string) => (id.startsWith('long') ? 600 : 100);
  const decisions: Decision[] = [
    { block: block('근무 절차', ['long1', 'long2']), why: 'page' },
    { block: block('연락처', ['c1'], { reason: '작성자 연락처' }), why: 'aside' },
    { block: block('목적', ['s1', 's2'], { reason: '개요로 충분' }), why: 'overview' },
  ];
  const pages = [{ title: '근무 절차', segments: ['long1', 'long2'] }];

  it('are those a new page covers for the most part', () => {
    const [kept] = compareSections(
      [{ id: 'top_a', name: '근무 절차와 서식', segments: ['long1', 's1'] }],
      pages,
      decisions,
      tokens,
    );
    expect(kept).toMatchObject({ kept: true, by: '근무 절차', tokens: 700 });
  });

  it('are not those left to the overview or aside, which say why', () => {
    const out = compareSections(
      [
        { id: 'top_b', name: '작성자와 연락처', segments: ['c1'] },
        { id: 'top_c', name: '목적과 정의', segments: ['s1', 's2', 'long2'] },
        { id: 'top_d', name: '빈 글', segments: ['gone'] },
      ],
      pages,
      decisions,
      tokens,
    );
    expect(out.map((s) => [s.name, s.kept, s.why ?? null])).toEqual([
      ['작성자와 연락처', false, 'aside'],
      // 600 of 800 tokens are on the new page: kept.
      ['목적과 정의', true, null],
      ['빈 글', false, 'unplaced'],
    ]);
    expect(out[0]!.reason).toBe('작성자 연락처');
  });
});

describe('the reasons a fold proposal gives', () => {
  // A Record over the type: a new reason that is not listed here does not compile.
  const reasons: Record<Why | 'unplaced', true> = {
    page: true,
    needed: true,
    aside: true,
    untrusted: true,
    overview: true,
    short: true,
    whole: true,
    unplaced: true,
  };
  it('are worded in every language, so an administrator never sees a code or nothing', () => {
    for (const locale of ['ko', 'en'] as const) {
      const t = translator(locale);
      for (const why of Object.keys(reasons)) expect(t.has(`editorial.fold.why.${why}`), `${locale} ${why}`).toBe(true);
    }
  });
});
