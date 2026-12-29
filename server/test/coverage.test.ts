/**
 * The coverage of a document (compile/coverage.ts): what is counted, and what the patrol does about a document
 * that is carried too little. Plain rules on values; the measuring against a database is in the e2e suite.
 */
import { describe, expect, it } from 'vitest';
import { asideBatches } from '../src/compile/aside.ts';
import { coverageOf, repairFor, together } from '../src/compile/coverage.ts';

const p = (id: string, text: string, aside = false) => ({ id, text, aside });
const leave = '특별휴가는 30일 이내로 하며 소속 부서장이 허가한다.';
const notice = '본 자료는 투자 판단의 참고 자료이며 무단 복제를 금한다.';
const contact = '휴가 중 연락처를 소속 부서에 알려야 하며 복귀 예정일을 지켜야 한다.';

describe('the coverage of a document', () => {
  it('counts what is cited and what is carried, and what is about the document itself apart', () => {
    const said = new Map([['a', '특별휴가는 30일 이내로 하며 소속 부서장이 허가한다.[@a]']]);
    const c = coverageOf(
      [p('a', leave), p('b', contact), p('n', notice, true)],
      (id) => said.get(id),
      () => false,
    );
    expect(c).toMatchObject({ passages: 2, cited: 1, lines: 2, carried: 1, aside: 1, figures: 1, figuresCarried: 1 });
    expect(c.each).toEqual([
      { id: 'a', lines: 1, carried: 1 },
      { id: 'b', lines: 1, carried: 0 },
    ]);
  });

  it('takes a passage a page shows whole as cited and carried, and counts it as shown', () => {
    const c = coverageOf(
      [p('b', contact), p('a', leave)],
      (id) => (id === 'a' ? '특별휴가는 30일 이내로 하며 소속 부서장이 허가한다.[@a]' : undefined),
      (id) => id === 'b',
    );
    expect(c).toMatchObject({ passages: 2, cited: 2, lines: 2, carried: 2, shown: 1 });
  });

  it('counts a passage cited by a line that carries none of it as cited and not carried', () => {
    const c = coverageOf(
      [p('a', leave)],
      () => '휴가 제도가 있다.[@a]',
      () => false,
    );
    expect(c).toMatchObject({ cited: 1, lines: 1, carried: 0 });
  });

  it('counts the messages of a conversation as one thing said, carried where a page cites them', () => {
    const talk = { ...p('t', `[09:02] 서누리: ${contact}\n[09:03] 류도담: ${leave}`), talk: true };
    const c = coverageOf(
      [talk, { ...talk, id: 'u' }],
      (id) => (id === 't' ? '서누리는 휴가 중 연락처를 알려 달라고 했다.[@t]' : undefined),
      () => false,
    );
    expect(c).toMatchObject({ passages: 2, cited: 1, lines: 2, carried: 1 });
  });

  it('adds documents together', () => {
    const one = coverageOf(
      [p('a', leave)],
      () => undefined,
      () => false,
    );
    expect(together([one, one])).toMatchObject({ passages: 2, lines: 2, carried: 0 });
    expect(together([])).toMatchObject({ passages: 0, lines: 0 });
  });
});

describe('what is done about a document carried too little', () => {
  const hold = 4000;
  it('places passages no page holds before anything else', () => {
    expect(repairFor({ unplaced: 2, heldTokens: 9000, hold, oversized: 1, pages: 3 })).toBe('place');
  });

  it('plans again a document whose overview holds more than one page carries, or whose section pages were planned from more', () => {
    expect(repairFor({ unplaced: 0, heldTokens: 4001, hold, oversized: 0, pages: 1 })).toBe('replan');
    expect(repairFor({ unplaced: 0, heldTokens: 0, hold, oversized: 1, pages: 1 })).toBe('replan');
  });

  it('writes again the pages that leave lines out, when the plan is not the cause', () => {
    expect(repairFor({ unplaced: 0, heldTokens: 4000, hold, oversized: 0, pages: 2 })).toBe('rewrite');
  });

  it('does nothing when no page may be written again: a person wrote them, or they are locked', () => {
    expect(repairFor({ unplaced: 0, heldTokens: 0, hold, oversized: 0, pages: 0 })).toBe('none');
  });
});

describe('the passages put to one check of what is about the document itself', () => {
  const c = (id: string, chars: number) => ({ id, label: id, text: 'x'.repeat(chars) });
  it('keeps to the length a request is read at, without cutting a passage', () => {
    const batches = asideBatches([c('a', 600), c('b', 500), c('c', 300), c('d', 900)], 1000);
    expect(batches.map((b) => b.map((x) => x.id))).toEqual([['a'], ['b', 'c'], ['d']]);
  });

  it('puts a passage longer than a request alone', () => {
    expect(asideBatches([c('a', 5000), c('b', 10)], 1000).map((b) => b.length)).toEqual([1, 1]);
    expect(asideBatches([], 1000)).toEqual([]);
  });
});
