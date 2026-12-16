/**
 * What the evaluation's judge of claims (eval/suite/claims.ts) is shown beside a line: what a
 * reader of the page sees with it. Deterministic: the page is written here.
 */
import { describe, expect, it } from 'vitest';
import { sourceRecord, surroundings } from '../src/eval/suite/claims.ts';
import { tableHeaderOf } from '../src/eval/suite/lines.ts';
import type { World } from '../src/eval/suite/world.ts';

const page = [
  '## 두 규정의 차이',
  '',
  '| 항목 | 가람시 규정 | 동부구 세칙 |',
  '| --- | --- | --- |',
  '| 신고 처리 시간 | 12시간 이내 | 48시간 이내 |[@seg_a]',
  '',
  '견인료와 보관료는 다음과 같다.[@seg_b]',
  '',
  '- 견인료: 1회 25,000원',
  '- 보관료: 하루 8,000원',
  '',
  '이 세칙은 동부구 관할 구역에만 적용된다.[@seg_c]',
  '그다음 문단이다.',
].join('\n');

describe('the judge of claims', () => {
  it('reads a table row with its header, which says whose rule each column is', () => {
    expect(surroundings(page, '| 신고 처리 시간 | 12시간 이내 | 48시간 이내 |[@seg_a]')).toBe(
      'Table header: | 항목 | 가람시 규정 | 동부구 세칙 |',
    );
  });

  it('reads a line that introduces a list with the list, the table rule left out', () => {
    expect(surroundings(page, '견인료와 보관료는 다음과 같다.[@seg_b]')).toBe(
      'Followed on the page by:\n- 견인료: 1회 25,000원\n- 보관료: 하루 8,000원',
    );
  });

  it('adds nothing to a sentence that stands on its own, or to a line it cannot find', () => {
    expect(surroundings(page, '이 세칙은 동부구 관할 구역에만 적용된다.[@seg_c]')).toBe('');
    expect(surroundings(page, '없는 줄이다.')).toBe('');
  });

  it('reads a table row with its header, which says whose figures each column holds and of when', () => {
    const t = [
      '## 전망',
      '| 항목 | 2026년 4월 보고서 | 2026년 8월 보고서 |',
      '| --- | --- | --- |',
      '| 목표주가 (원) | 48,000 | 41,500 [@seg_a] |',
      '',
      '| a | b |',
      '| c | d |',
    ];
    expect(tableHeaderOf(t, 3)).toBe('| 항목 | 2026년 4월 보고서 | 2026년 8월 보고서 |');
    // The header itself, the rule, a line outside a table and a table with no rule under its header have none.
    expect([1, 2, 0, 6].map((n) => tableHeaderOf(t, n))).toEqual(['', '', '', '']);
  });

  it('reads a passage with the record of its source, dated by the version the passage stands in', () => {
    const version = (id: string, issued: string | null) => ({
      id,
      document_id: 'doc_n',
      issued_date: issued,
      effective_date: null,
    });
    const w = {
      documents: new Map([
        ['doc_n', { id: 'doc_n', title: 'Quillon Mobility: downgrade to Hold', issuer: 'Ninefold Research' }],
        ['doc_x', { id: 'doc_x', title: '', issuer: null }],
      ]),
      versionsOf: new Map([['doc_n', [version('v1', '2026-04-14'), version('v2', '2026-08-20')]]]),
      placed: new Map([
        ['v1', [{ segment_id: 'seg_old' }, { segment_id: 'seg_both' }]],
        ['v2', [{ segment_id: 'seg_both' }]],
      ]),
    } as unknown as World;
    expect(sourceRecord(w, 'seg_old', 'doc_n')).toBe(
      'Source: "Quillon Mobility: downgrade to Hold", issued by Ninefold Research, dated 2026-04-14',
    );
    expect(sourceRecord(w, 'seg_both', 'doc_n')).toBe(
      'Source: "Quillon Mobility: downgrade to Hold", issued by Ninefold Research, dated 2026-08-20',
    );
    // Nothing recorded, nothing said.
    expect(sourceRecord(w, 'seg_x', 'doc_x')).toBe('');
  });
});
