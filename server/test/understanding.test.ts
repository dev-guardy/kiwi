/**
 * Reading a document whole (compile/memo.ts) and what is made of it (compile/context.ts,
 * compile/plan.ts): the parts that are plain rules on values, without a database or a model.
 */
import { describe, expect, it } from 'vitest';
import {
  chooseContext,
  memoBackground,
  type OverviewSegment,
  overviewEvidence,
  pagePassage,
} from '../src/compile/context.ts';
import {
  carryForward,
  cutWindows,
  emptyMemo,
  fromReply,
  joinWindows,
  type Memo,
  type MemoSegment,
  namedByMemo,
  WindowReply,
  windowsAfter,
} from '../src/compile/memo.ts';
import { holdForOverview, keptFromSkip } from '../src/compile/plan.ts';
import { restsOnUntrusted } from '../src/compile/trust.ts';

const seg = (n: number, tokens = 100, prev: string | null = null): MemoSegment => ({
  id: `s${n}`,
  ordinal: n,
  kind: 'article',
  label: `제${n}조`,
  text: `본문 ${n}`,
  tokens,
  prev,
});

describe('the windows a document is read in', () => {
  it('are cut by the budget, in order, each holding at least one passage', () => {
    const segs = [seg(0, 60), seg(1, 60), seg(2, 60), seg(3, 300)];
    expect(cutWindows(segs, 150).map((w) => w.map((s) => s.id))).toEqual([['s0', 's1'], ['s2'], ['s3']]);
  });

  it('are read again only where the new edition changed something', () => {
    const before = [seg(0), seg(1), seg(2), seg(3)];
    const earlier = [
      { segments: ['s0', 's1'], memo: emptyMemo() },
      { segments: ['s2', 's3'], memo: emptyMemo() },
    ];
    // s3 was amended into s3b; s0 and s1 are as they were.
    const after = [before[0]!, before[1]!, before[2]!, { ...seg(3), id: 's3b', prev: 's3' }];
    const plan = windowsAfter(after, earlier, 1000);
    expect(plan.map((w) => ({ ids: w.segs.map((s) => s.id), reused: !!w.reuse }))).toEqual([
      { ids: ['s0', 's1'], reused: true },
      { ids: ['s2', 's3b'], reused: false },
    ]);
  });

  it('put a passage new to the document in the window of the passage before it', () => {
    const earlier = [{ segments: ['s0', 's1'], memo: emptyMemo() }];
    const after = [seg(0), { ...seg(5), id: 'new' }, seg(1)];
    const plan = windowsAfter(after, earlier, 1000);
    expect(plan).toHaveLength(1);
    expect(plan[0]!.reuse).toBeUndefined();
    expect(plan[0]!.segs.map((s) => s.id)).toEqual(['s0', 'new', 's1']);
  });
});

describe('a memo read from a reply', () => {
  const ids = new Map([
    [1, 'seg_def'],
    [2, 'seg_rule'],
    [9, 'seg_annex'],
  ]);
  const idOf = (n: number) => ids.get(n);

  it('keeps entries whose numbers are known and drops the rest, without failing the whole reply', () => {
    const reply = WindowReply.parse({
      about: [
        { text: '당직 운영을 정한다.', segments: [1, 77] },
        { text: '없는 조각만 가리킨다.', segments: [77] },
      ],
      terms: [
        { term: '당직', segment: '1' },
        { term: '엉뚱한', segment: 77 },
      ],
      parts: [{ segments: [1, 2], role: '본문' }],
      depends: [
        { segment: 2, on: [1, 9, 2], kind: 'definition', note: '당직의 뜻' },
        { segment: 9, on: [1], kind: 'something-else', note: '' },
        'not an object',
      ],
    });
    const memo = fromReply(reply, idOf, new Set(['seg_def', 'seg_rule']));
    expect(memo.about).toEqual([{ text: '당직 운영을 정한다.', segments: ['seg_def'] }]);
    expect(memo.terms).toEqual([{ term: '당직', segment: 'seg_def' }]);
    // A passage never relies on itself; an unknown kind is read as a reference.
    expect(memo.depends).toEqual([
      { segment: 'seg_rule', on: 'seg_def', kind: 'definition', note: '당직의 뜻' },
      { segment: 'seg_rule', on: 'seg_annex', kind: 'definition', note: '당직의 뜻' },
      { segment: 'seg_annex', on: 'seg_def', kind: 'reference', note: '' },
    ]);
  });

  it('drops a reliance between two passages the window did not read', () => {
    const reply = WindowReply.parse({ depends: [{ segment: 9, on: [1], kind: 'reference', note: '' }] });
    expect(fromReply(reply, idOf, new Set(['seg_rule'])).depends).toEqual([]);
  });
});

describe('memos of several windows and editions', () => {
  const a: Memo = {
    ...emptyMemo(),
    terms: [{ term: '당직', segment: 's1' }],
    about: [{ text: '당직 규칙', segments: ['s1'] }],
    depends: [{ segment: 's2', on: 's1', kind: 'definition', note: '' }],
  };
  const b: Memo = {
    ...emptyMemo(),
    terms: [{ term: ' 당직 ', segment: 's5' }],
    about: [{ text: '당직  규칙', segments: ['s5'] }],
    depends: [{ segment: 's2', on: 's1', kind: 'reference', note: '' }],
  };

  it('are joined without saying the same thing twice', () => {
    const joined = joinWindows([a, b]);
    expect(joined.terms).toEqual([{ term: '당직', segment: 's1' }]);
    expect(joined.about).toHaveLength(1);
    expect(joined.depends).toEqual([{ segment: 's2', on: 's1', kind: 'definition', note: '' }]);
  });

  it('follow a passage to its successor and forget one that is gone', () => {
    const carried = carryForward(a, new Set(['s2', 's1b']), new Map([['s1', 's1b']]));
    expect(carried.terms).toEqual([{ term: '당직', segment: 's1b' }]);
    expect(carried.depends).toEqual([{ segment: 's2', on: 's1b', kind: 'definition', note: '' }]);
    expect(carryForward(a, new Set(['s2']), new Map()).depends).toEqual([]);
  });
});

describe('the passages a section is given from elsewhere in its document', () => {
  const sizes = new Map([
    ['def', { tokens: 50, ordinal: 1 }],
    ['annex', { tokens: 400, ordinal: 30 }],
    ['exception', { tokens: 80, ordinal: 12 }],
    ['own', { tokens: 100, ordinal: 10 }],
  ]);
  const depends = [
    { segment: 'own', on: 'annex', kind: 'reference' as const, note: '' },
    { segment: 'own', on: 'def', kind: 'definition' as const, note: '' },
    { segment: 'own', on: 'exception', kind: 'exception' as const, note: '' },
    // Not this section's passage: not its concern.
    { segment: 'other', on: 'def', kind: 'definition' as const, note: '' },
  ];

  it('are what its own passages rely on, definitions first, in the order of the document', () => {
    expect(chooseContext(new Set(['own']), depends, sizes, 1000)).toEqual(['def', 'exception', 'annex']);
  });

  it('leave out what does not fit and never repeat its own passages', () => {
    expect(chooseContext(new Set(['own']), depends, sizes, 200)).toEqual(['def', 'exception']);
    expect(chooseContext(new Set(['own', 'def']), depends, sizes, 1000)).toEqual(['exception', 'annex']);
  });
});

describe("an overview's passages", () => {
  const deck: OverviewSegment[] = Array.from({ length: 40 }, (_, i) => ({
    id: `slide${i + 1}`,
    ordinal: i,
    kind: 'slide',
    tokens: 500,
    material: true,
  }));

  it('are the whole document when it fits', () => {
    const small = deck.slice(0, 5);
    expect(overviewEvidence(small, undefined, 5000)).toEqual(small.map((s) => s.id));
  });

  it('come from every part the memo found, not from the first slides only', () => {
    const memo: Memo = {
      ...emptyMemo(),
      about: [{ text: '공유 킥보드 주차 관리 교육', segments: ['slide1'] }],
      parts: [0, 10, 20, 30].map((start) => ({
        segments: deck.slice(start, start + 10).map((s) => s.id),
        role: `부분 ${start}`,
      })),
      findings: [{ text: '신고 절차', segments: ['slide35'] }],
    };
    const chosen = overviewEvidence(deck, memo, 3000);
    expect(chosen).toEqual(['slide1', 'slide11', 'slide21', 'slide31', 'slide35']);
  });

  it('put what the planner left to the overview right after what says what the document is', () => {
    const memo: Memo = {
      ...emptyMemo(),
      about: [{ text: '보고서', segments: ['slide1'] }],
      parts: [{ segments: deck.map((s) => s.id), role: '전부' }],
    };
    expect(overviewEvidence(deck, memo, 1500, ['slide40', 'slide39'])).toEqual(['slide1', 'slide39', 'slide40']);
  });

  it('hold a passage of every page written from the document, before what the overview holds itself', () => {
    const memo: Memo = {
      ...emptyMemo(),
      about: [{ text: '보고서', segments: ['slide1'] }],
      parts: [{ segments: deck.map((s) => s.id), role: '전부' }],
    };
    // Room for four: what the document is, then a passage of each of the two pages, then one the overview holds.
    expect(overviewEvidence(deck, memo, 2000, ['slide40', 'slide39'], ['slide12', 'slide25'])).toEqual([
      'slide1',
      'slide12',
      'slide25',
      'slide40',
    ]);
    // Without a memo too.
    const opening: OverviewSegment[] = [
      { id: 'cover', ordinal: -1, kind: 'preamble', tokens: 100, material: true },
      ...deck,
    ];
    expect(overviewEvidence(opening, undefined, 1200, [], ['slide12', 'slide25'])).toEqual([
      'cover',
      'slide12',
      'slide25',
    ]);
  });
});

describe('the passage that stands for a page in its overview', () => {
  const seg = (id: string, tokens: number, kind = 'article', material = true): OverviewSegment => ({
    id,
    ordinal: Number(id.replace(/\D/g, '')),
    kind,
    tokens,
    material,
  });

  it('is the first passage of the page with text of a modest length', () => {
    expect(pagePassage([seg('p1', 120), seg('p2', 90)])).toBe('p1');
    expect(pagePassage([seg('p1', 1800), seg('p2', 300), seg('p3', 80)])).toBe('p2');
    // Nothing that is not content: a heading the segmenter marked as such.
    expect(pagePassage([seg('p1', 40, 'article', false), seg('p2', 200)])).toBe('p2');
  });

  it('is the shortest where every passage is long, and a picture only where there is nothing else', () => {
    expect(pagePassage([seg('p1', 1800), seg('p2', 900), seg('p3', 1200)])).toBe('p2');
    expect(pagePassage([seg('p1', 60, 'figure'), seg('p2', 700)])).toBe('p2');
    expect(pagePassage([seg('p1', 60, 'figure')])).toBe('p1');
    // A passage whose figures were not read reliably is passed over while the page has another.
    expect(pagePassage([seg('p1', 120), seg('p2', 90)], new Set(['p1']))).toBe('p2');
    expect(pagePassage([seg('p1', 120)], new Set(['p1']))).toBe('p1');
    expect(pagePassage([])).toBeUndefined();
    expect(pagePassage([seg('p1', 60, 'article', false)])).toBeUndefined();
  });
});

describe('the background a writer is given', () => {
  const memo: Memo = {
    ...emptyMemo(),
    about: [{ text: '당직 근무를 정한 예규다.', segments: ['s1'] }],
    terms: [{ term: '당직', segment: 's2' }],
    parts: [{ segments: ['s3', 's4'], role: '당직 편성' }],
    findings: [{ text: '당직은 2명이 선다.', segments: ['s3'] }],
  };
  const label = (id: string) => ({ s1: '제1조(목적)', s2: '제2조(정의)', s3: '제3조', s4: '제4조' })[id];

  it('names passages by their labels, never by source numbers, and keeps the findings for the overview', () => {
    const forSection = memoBackground(memo, label, false);
    expect(forSection).toMatch(/당직 ?\(제2조\(정의\)\)/);
    expect(forSection).toMatch(/당직 편성 ?\(제3조.*제4조\)/);
    expect(forSection).not.toMatch(/\[S\d+\]/);
    expect(forSection).not.toContain('2명이 선다');
    expect(memoBackground(memo, label, true)).toContain('2명이 선다');
  });

  it('is nothing when the memo found nothing', () => {
    expect(memoBackground(emptyMemo(), label, true)).toBe('');
  });
});

describe('what the planner leaves to the overview', () => {
  it('is held in the order of the document, as far as the overview reads', () => {
    const left = [
      { ordinal: 7, tokens: 300 },
      { ordinal: 2, tokens: 500 },
      { ordinal: 9, tokens: 400 },
    ];
    expect(holdForOverview(left, 1000)).toEqual({ held: [2, 7], overflow: [9] });
    expect(holdForOverview(left, 0)).toEqual({ held: [], overflow: [2, 7, 9] });
  });
});

describe('what the planner may skip', () => {
  it('is not a passage the memo says something of', () => {
    const memo: Memo = {
      ...emptyMemo(),
      about: [{ text: '당직 예규', segments: ['s1'] }],
      dates: [{ text: '2021. 12. 7. 개정', segments: ['s9'] }],
      depends: [{ segment: 's4', on: 's7', kind: 'reference', note: '' }],
      parts: [{ segments: ['s2', 's3'], role: '본문' }],
    };
    const named = namedByMemo(memo);
    expect([...named].sort()).toEqual(['s1', 's4', 's7', 's9']);
    // The layout names every part, so it does not count: s2 and s3 may still be skipped.
    const skipped = new Set([1, 2, 3, 7]);
    expect(keptFromSkip(skipped, (o) => `s${o}`, named)).toEqual([1, 7]);
    expect([...skipped]).toEqual([2, 3]);
    expect(namedByMemo(undefined).size).toBe(0);
  });
});

describe('a page on poorly read numbers', () => {
  const untrusted = new Set(['table']);
  it('is one whose every passage of text is flagged; pictures do not count either way', () => {
    expect(restsOnUntrusted([{ id: 'table', figure: false }], untrusted)).toBe(true);
    expect(
      restsOnUntrusted(
        [
          { id: 'table', figure: false },
          { id: 'chart', figure: true },
        ],
        untrusted,
      ),
    ).toBe(true);
    expect(
      restsOnUntrusted(
        [
          { id: 'table', figure: false },
          { id: 'prose', figure: false },
        ],
        untrusted,
      ),
    ).toBe(false);
    expect(restsOnUntrusted([{ id: 'chart', figure: true }], untrusted)).toBe(false);
  });
});
