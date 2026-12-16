import { describe, expect, it } from 'vitest';
import { fullestOf } from '../src/auth/acl.ts';
import { renderEvidence } from '../src/compile/write/evidence.ts';
import { describeCause } from '../src/compile/write/task.ts';
import { prompts, unlabel } from '../src/content/index.ts';

describe('describeCause', () => {
  const ev = [{ id: 'seg_a', label: '제3조(정의)', document_id: 'doc_public' }];
  const docs = new Map([['doc_public', { title: '공개 훈령', issued: '2026-01-01', rule_no: '제1호' }]]);

  it('names the clauses and documents the variant was written from', () => {
    const cause = describeCause(
      [
        { type: 'modified', to: 'seg_a' },
        { type: 'evidence_added', document_id: 'doc_public' },
      ],
      ev,
      false,
      docs,
    );
    expect(cause).toEqual({
      kind: 'source_revision',
      note: '원문 개정 반영: 제3조(정의) 수정, 공개 훈령(2026-01-01) 반영',
    });
  });

  it('names the documents brought to the page together, with their dates', () => {
    const reports = new Map([
      ['doc_a', { title: '반도체 업황 점검', issued: '2026-05-11', rule_no: null }],
      ['doc_b', { title: '반도체 업황 점검', issued: '2026-05-18', rule_no: null }],
      ['doc_c', { title: '메모리 가격 전망', issued: null, rule_no: null }],
    ]);
    const reasons = [
      { type: 'mention', document_id: 'doc_a' },
      { type: 'evidence_added', document_id: 'doc_b' },
      { type: 'editorial', document_id: 'doc_c' },
      { type: 'mention', document_id: 'doc_a' },
    ];
    expect(describeCause(reasons, [], false, reports)).toEqual({
      kind: 'update',
      note: '자료 3건 반영(반도체 업황 점검(2026-05-11), 반도체 업황 점검(2026-05-18), 메모리 가격 전망)',
    });
  });

  it('says which document a clause belongs to when there are several', () => {
    const two = new Map<string, { title: string; issued: string | null; rule_no: string | null }>([
      ...docs,
      ['doc_other', { title: '다른 예규', issued: null, rule_no: null }],
    ]);
    expect(describeCause([{ type: 'added', to: 'seg_a' }], ev, false, two).note).toBe(
      '원문 개정 반영: 공개 훈령 제3조(정의) 신설',
    );
  });

  it('never names a document outside the variant', () => {
    // The caller filters reasons to the variant's documents; a reason that slips through must still not be worded.
    const cause = describeCause(
      [
        { type: 'evidence_added', document_id: 'doc_restricted' },
        { type: 'modified', to: 'seg_elsewhere' },
      ],
      ev,
      false,
      docs,
    );
    expect(cause.note).toBe('원문 개정 반영');
  });

  it('says which source was corrected, withdrawn, replaced or joined, and when such a relation was taken back', () => {
    const two = new Map<string, { title: string; issued: string | null; rule_no: string | null }>([
      ...docs,
      ['doc_new', { title: '정정 공고', issued: null, rule_no: null }],
    ]);
    expect(
      describeCause([{ type: 'corrected', document_id: 'doc_public', by_document_id: 'doc_new' }], ev, false, two),
    ).toEqual({ kind: 'update', note: '공개 훈령(2026-01-01) 정정 반영' });
    expect(
      describeCause([{ type: 'relation_withdrawn', relation: 'retracts', document_id: 'doc_public' }], ev, false, two)
        .note,
    ).toBe('공개 훈령(2026-01-01) 철회 취소 반영');
    expect(describeCause([{ type: 'superseded', document_id: 'doc_gone' }], ev, false, two).note).toBe(
      '근거 자료 대체 반영',
    );
    expect(
      describeCause([{ type: 'source_merged', document_id: 'doc_new', into: 'doc_public' }], ev, false, two).note,
    ).toBe('정정 공고을(를) 공개 훈령(2026-01-01)에 합친 것 반영');
  });

  it('says so when the article is new', () => {
    expect(describeCause([], ev, true, docs)).toEqual({ kind: 'create', note: '최초 작성' });
  });
});

describe('a laid-out slide nobody looked at', () => {
  // A heading, then short lines in no order: what a slide's text boxes give when read one by one.
  const text = ['슬라이드 3', '1분기', '2분기', '매출', '이익', '국내', '해외', '신규', '기존', '합계'].join('\n');
  const ev = [
    {
      id: 'seg_s',
      document_id: 'doc_deck',
      label: '슬라이드 3',
      path: [],
      text,
      shown: text,
      tokens: 30,
      role: 'current' as const,
    },
  ];
  const info = (format: string, unit: string | null) =>
    new Map([
      [
        'doc_deck',
        {
          id: 'doc_deck',
          title: '발표',
          audience_id: 'aud',
          level: 0,
          rule_no: null,
          issuer: null,
          issued: null,
          revision_kind: null,
          format,
          unit,
        },
      ],
    ]);

  it('is marked for the writer in a deck of any format, by what its reading found', () => {
    expect(renderEvidence(ev, info('odp', 'slide'))).toContain(prompts.evidence.loose);
    expect(renderEvidence(ev, info('pptx', 'slide'))).toContain(prompts.evidence.loose);
  });

  it('is marked by the format family for a version read before the unit was kept', () => {
    expect(renderEvidence(ev, info('ppt', null))).toContain(prompts.evidence.loose);
  });

  it('is not marked in a document of pages', () => {
    expect(renderEvidence(ev, info('pdf', 'page'))).not.toContain(prompts.evidence.loose);
  });
});

describe('fullestOf', () => {
  it('prefers the variant that requires the most audiences, then the highest level', () => {
    const pub = { id: 'pub', required_audiences: ['aud_all'], level: 0 };
    const team = { id: 'team', required_audiences: ['aud_all', 'aud_team'], level: 0 };
    const secret = { id: 'secret', required_audiences: ['aud_all', 'aud_team'], level: 2 };
    expect(fullestOf([pub, team])?.id).toBe('team');
    expect(fullestOf([secret, pub, team])?.id).toBe('secret');
    expect(fullestOf([])).toBeUndefined();
  });
});

describe('unlabel', () => {
  it('removes the label a line was shown under', () => {
    expect(unlabel('(요약): 처리과는 기록물을 관리한다. [S1]')).toBe('처리과는 기록물을 관리한다. [S1]');
    expect(unlabel('L0 (요약): 처리과는 기록물을 관리한다.')).toBe('처리과는 기록물을 관리한다.');
    expect(unlabel('L12: - 보존기간은 10년이다. [S2]')).toBe('- 보존기간은 10년이다. [S2]');
  });
  it('leaves ordinary lines alone', () => {
    expect(unlabel('| 구분 | 내용 |')).toBe('| 구분 | 내용 |');
    expect(unlabel('L형 옹벽: 높이 3m')).toBe('L형 옹벽: 높이 3m');
  });
});
