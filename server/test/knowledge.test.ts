/**
 * The knowledge loop's rules that need no model and no database (knowledge/): which lines hold claims, what a model's
 * claims are kept to, what a judgement of new material may conclude, the status a claim takes from it, and the state a
 * piece of content is shown in.
 */
import { describe, expect, it } from 'vitest';
import { claimLine, dateOf, keptClaims } from '../src/knowledge/claims.ts';
import { repeats } from '../src/knowledge/debate.ts';
import { raises, settle, statusFor } from '../src/knowledge/reconsider.ts';
import { stateOf } from '../src/knowledge/status.ts';

describe('the lines of content that hold claims', () => {
  it('are lines that cite a source and say something in words', () => {
    expect(claimLine('일반 도서는 14일 동안 빌릴 수 있다 [@seg_abc]')).toBe(true);
    expect(claimLine('- 연장은 한 번 할 수 있다[@seg_a1][@seg_b2]')).toBe(true);
    // No source, a heading, a quotation of a passage, a source shown in place, a table rule: none.
    expect(claimLine('이 제도는 꽤 편리하다.')).toBe(false);
    expect(claimLine('## 대출 기간 [@seg_abc]')).toBe(false);
    expect(claimLine('> 대출 기간은 14일로 한다 [@seg_abc]')).toBe(false);
    expect(claimLine('{{원문:seg_abc}}')).toBe(false);
    expect(claimLine('|---|---|')).toBe(false);
  });

  it('take a date only as a day of the calendar', () => {
    expect(dateOf('2027-01-01')).toBe('2027-01-01');
    expect(dateOf(' 2027-01-01 ')).toBe('2027-01-01');
    expect(dateOf('2027-13-45')).toBeNull();
    expect(dateOf('다음 달')).toBeNull();
    expect(dateOf(null)).toBeNull();
  });
});

describe("a model's claims", () => {
  const claim = (o: Partial<Parameters<typeof keptClaims>[0][number]>) => ({
    lines: [1],
    statement: '일반 도서의 대출 기간은 14일이다',
    subject: '일반 도서 대출',
    predicate: '대출 기간',
    object: '14일',
    scope: '',
    valid_from: null,
    valid_until: null,
    sources: [1],
    same_as: null,
    ...o,
  });

  it('are kept to the lines and the sources the lines cite', () => {
    const lines = [{ cites: [1, 2] }, { cites: [3] }];
    const kept = keptClaims(
      [
        claim({}),
        // A line that is not there, a statement too short to be one: dropped.
        claim({ lines: [3] }),
        claim({ statement: '네' }),
        // A source the line does not cite is not its source; naming none rests it on all the line cites.
        claim({ lines: [2], statement: '연장은 한 번 할 수 있다', sources: [1] }),
        // The same claim given again (as a summary repeats a body) is one, stated in both lines.
        claim({ lines: [2], statement: '일반 도서의 대출 기간은 14일이다.', sources: [3] }),
        // An answer in the older shape, one line by number, is read alike.
        claim({ lines: [], line: 2, statement: '예약 도서는 연장할 수 없다' }),
      ],
      lines,
      [],
    );
    expect(kept.map((k) => [k.lines, k.statement, k.sources])).toEqual([
      [[1, 2], '일반 도서의 대출 기간은 14일이다', [1, 3]],
      [[2], '연장은 한 번 할 수 있다', [3]],
      [[2], '예약 도서는 연장할 수 없다', [3]],
    ]);
  });

  it('are the same as a known claim only where they share a passage with it', () => {
    const lines = [{ cites: [1] }, { cites: [2] }];
    const known = [
      { id: 'clm_a', sources: [1] },
      { id: 'clm_b', sources: [5] },
    ];
    const kept = keptClaims(
      [
        claim({ same_as: 'K1' }),
        claim({ lines: [2], statement: '연장은 한 번 할 수 있다', sources: [2], same_as: 'K2' }),
      ],
      lines,
      known,
    );
    expect(kept.map((k) => k.known)).toEqual(['clm_a', null]);
  });
});

describe('what a judgement of new material may conclude', () => {
  const same = { lineage: true, freshAuthority: 70, oldAuthority: 70 };
  const other = (fresh: number, old: number) => ({ lineage: false, freshAuthority: fresh, oldAuthority: old });

  it('takes nothing from what is unrelated or a support it is not sure of', () => {
    expect(settle({ relation: 'unrelated', confidence: 'high' }, same)).toBeNull();
    expect(settle({ relation: 'supports', confidence: 'low' }, same)).toBeNull();
    expect(settle({ relation: 'supports', confidence: 'medium' }, same)).toBe('supports');
  });

  it('is unsure when the judgement is', () => {
    expect(settle({ relation: 'supersedes', confidence: 'low' }, same)).toBe('uncertain');
    expect(settle({ relation: 'exception', confidence: 'low' }, same)).toBe('uncertain');
  });

  it('lets an edition of the same rule replace it', () => {
    expect(settle({ relation: 'supersedes', confidence: 'high' }, same)).toBe('supersedes');
  });

  it('never lets a source of lower authority replace or contradict one of higher authority', () => {
    // An instruction (65) against an act (95): unsure, whatever the model said.
    expect(settle({ relation: 'supersedes', confidence: 'high' }, other(65, 95))).toBe('uncertain');
    expect(settle({ relation: 'contradicts', confidence: 'high' }, other(65, 95))).toBe('uncertain');
    // Another source that says otherwise contradicts; it replaces only where it says it does.
    expect(settle({ relation: 'supersedes', confidence: 'high' }, other(70, 75))).toBe('contradicts');
    expect(settle({ relation: 'supersedes', confidence: 'high' }, other(90, 75))).toBe('contradicts');
    expect(settle({ relation: 'supersedes', confidence: 'high' }, { ...other(90, 75), replaces: true })).toBe(
      'supersedes',
    );
    // What is not a change of the rule is taken as judged.
    expect(settle({ relation: 'different_scope', confidence: 'medium' }, other(50, 95))).toBe('different_scope');
  });

  it('takes no doubt from a source older than what the claim rests on, nor one it is not sure of', () => {
    // A rule of 2015 read in again says nothing against content written from a rule of 2024.
    const older = { ...other(75, 70), freshIssued: '2015-07-23', oldIssued: '2024-10-30' };
    expect(settle({ relation: 'contradicts', confidence: 'high' }, older)).toBeNull();
    expect(settle({ relation: 'supersedes', confidence: 'high' }, older)).toBeNull();
    // Two different sources contradict only when the judgement is sure; else it is unsure.
    expect(settle({ relation: 'contradicts', confidence: 'medium' }, other(75, 75))).toBe('uncertain');
    // An edition of the same rule says what it says, whatever its date.
    expect(
      settle(
        { relation: 'supersedes', confidence: 'medium' },
        { ...same, freshIssued: '2015-01-01', oldIssued: '2016-01-01' },
      ),
    ).toBe('supersedes');
  });

  it('raises a doubt in public only for a rule replaced, a contradiction or a missing exception', () => {
    const all = [
      'supersedes',
      'contradicts',
      'exception',
      'refines',
      'different_scope',
      'uncertain',
      'supports',
    ] as const;
    expect(all.filter((r) => raises(r))).toEqual(['supersedes', 'contradicts', 'exception']);
    // Where the claim's own passage was amended, an amendment that only made it more precise is raised too.
    expect(all.filter((r) => raises(r, true))).toEqual(['supersedes', 'contradicts', 'exception', 'refines']);
  });
});

describe('the status a claim takes from new material', () => {
  it('is a conflict for a change in force, scheduled for one still to come, a challenge otherwise', () => {
    expect(statusFor('supersedes', '2027-01-01', '2026-12-16')).toBe('scheduled');
    expect(statusFor('supersedes', '2026-12-01', '2026-12-16')).toBe('conflicting');
    expect(statusFor('contradicts', null, '2026-12-16')).toBe('conflicting');
    expect(statusFor('exception', null, '2026-12-16')).toBe('challenged');
    expect(statusFor('supports', null, '2026-12-16')).toBeNull();
  });
});

describe('the state a piece of content is shown in', () => {
  const seen = (status: string) => ({ status, seen: true });

  it('is the most pressing of its claims and challenges', () => {
    expect(stateOf({ read: false, claims: [], open: 0, unresolved: 0 })).toBeNull();
    expect(stateOf({ read: true, claims: [], open: 0, unresolved: 0 })).toBeNull();
    expect(stateOf({ read: true, claims: [seen('current'), seen('current')], open: 0, unresolved: 0 })).toBe(
      'verified',
    );
    expect(stateOf({ read: true, claims: [seen('current'), seen('scheduled')], open: 0, unresolved: 0 })).toBe(
      'scheduled',
    );
    expect(stateOf({ read: true, claims: [seen('scheduled'), seen('reviewing')], open: 0, unresolved: 0 })).toBe(
      'reviewing',
    );
    expect(stateOf({ read: true, claims: [seen('reviewing')], open: 1, unresolved: 0 })).toBe('challenged');
    expect(stateOf({ read: true, claims: [seen('current')], open: 0, unresolved: 1 })).toBe('challenged');
    expect(stateOf({ read: true, claims: [seen('conflicting')], open: 2, unresolved: 0 })).toBe('conflict');
    expect(stateOf({ read: true, claims: [seen('historical'), seen('historical')], open: 0, unresolved: 0 })).toBe(
      'historical',
    );
  });

  it('says nothing of a doubt raised from a source the reader may not read', () => {
    expect(stateOf({ read: true, claims: [{ status: 'conflicting', seen: false }], open: 0, unresolved: 0 })).toBe(
      'verified',
    );
  });
});

describe('a word in a talk', () => {
  it('says again what was said when most of its words were said before, sources and spacing aside', () => {
    const said = [
      '새 예규 제2조③은 비밀기록물의 관리와 처리에 관하여 「국방보안업무훈령」을 우선 적용한다고 정한다 [@seg_a1].',
    ];
    expect(
      repeats(
        '새 예규 제2조③은 비밀기록물 관리·처리에 관하여 「국방보안업무훈령」을 우선 적용한다고 정해요[@seg_b2]',
        said,
      ),
    ).toBe(true);
    expect(repeats('다만 이 예규의 적용 대상은 국방부 본부와 기록관 미설치 부대로 한정돼요 [@seg_a1].', said)).toBe(
      false,
    );
    // Too short to tell.
    expect(repeats('맞아요.', said)).toBe(false);
  });
});
