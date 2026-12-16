import { describe, expect, it } from 'vitest';
import { titleLike } from '../src/compile/patrol.ts';
import { ignorable } from '../src/ingest/watch.ts';

describe('titleLike', () => {
  it('accepts terms that could head a page', () => {
    for (const q of ['특별휴가', '기록물 보존기간', '개인정보 영향평가', 'CCTV', '보안-점검'])
      expect(titleLike(q)).toBe(true);
  });
  it('rejects questions, sentences and noise', () => {
    for (const q of [
      '휴가는 며칠인가요',
      '연가 신청 방법',
      '기록물을 어떻게',
      '보존기간 알려줘',
      '2026',
      'a',
      '기록물 관리 책임자 지정 절차 전체',
      '휴가?',
    ])
      expect(titleLike(q)).toBe(false);
  });
});

describe('inbox', () => {
  it('ignores hidden, lock and partial files', () => {
    for (const n of ['.DS_Store', '~$규정.docx', '규정.pdf.crdownload', '규정.tmp', 'Thumbs.db', '.~lock.규정.hwp#'])
      expect(ignorable(n)).toBe(true);
    for (const n of ['규정.pdf', '인사 지침 (개정).hwp', '2026 훈령.docx']) expect(ignorable(n)).toBe(false);
  });
});
