import { describe, expect, it } from 'vitest';
import { containing, shortTitle, typedFilter } from '../src/api/views.ts';

describe('filter boxes', () => {
  it('takes what was typed without the space around it, up to a sane length', () => {
    expect(typedFilter(undefined)).toBe('');
    expect(typedFilter('  당직 근무  ')).toBe('당직 근무');
    expect(typedFilter('가'.repeat(500))).toHaveLength(80);
  });

  it('matches the text anywhere and takes the characters LIKE gives a meaning to literally', () => {
    expect(containing('정보보호')).toBe('%정보보호%');
    expect(containing('100%')).toBe('%100\\%%');
    expect(containing('a_b')).toBe('%a\\_b%');
    expect(containing('c:\\x')).toBe('%c:\\\\x%');
  });
});

describe('short titles', () => {
  // A section is stored as "<source title>/<topic name>", and source titles carry slashes of their own.
  it('takes the topic name, never the stored title cut at a slash', () => {
    expect(shortTitle('퀼론모빌리티 (900120/KS)/공유 킥보드 산업 구조', 'section', '공유 킥보드 산업 구조')).toBe(
      '공유 킥보드 산업 구조',
    );
    expect(shortTitle('| IT/반도체 | 2026. 4. 15/재무제표 및 투자지표', 'section', '재무제표 및 투자지표')).toBe(
      '재무제표 및 투자지표',
    );
    expect(shortTitle('2026/03/11 리포트/2026-11-02 제123호 개정', 'changes', '2026-11-02 제123호 개정')).toBe(
      '2026-11-02 제123호 개정',
    );
  });

  it('without the name, takes off the source title when it leads, and otherwise keeps the whole title', () => {
    expect(
      shortTitle('퀼론모빌리티 (900120/KS)/공유 킥보드 산업 구조', 'section', null, '퀼론모빌리티 (900120/KS)'),
    ).toBe('공유 킥보드 산업 구조');
    expect(shortTitle('퀼론모빌리티 (900120/KS)/공유 킥보드 산업 구조', 'section')).toBe(
      '퀼론모빌리티 (900120/KS)/공유 킥보드 산업 구조',
    );
  });

  it('leaves pages that are not part of a source as they are, slashes and all', () => {
    expect(shortTitle('TCP/IP', 'concept', 'TCP/IP')).toBe('TCP/IP');
    expect(shortTitle('가람시 당직 및 비상근무 규정', 'doc', '가람시 당직 및 비상근무 규정')).toBe(
      '가람시 당직 및 비상근무 규정',
    );
  });
});
