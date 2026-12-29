/** Whether a space stood where a line of Korean broke (segment/spacing.ts), and how the lines of a PDF are joined by it. */
import { describe, expect, it } from 'vitest';
import type { Line } from '../src/parse/types.ts';
import { segmentFile, wrapGlue } from '../src/segment/segmenter.ts';
import { habitOf, SHARE, spaceOdds } from '../src/segment/spacing.ts';

const join = (broken: string) => {
  const [a, b] = broken.split('|') as [string, string];
  return a + wrapGlue(a, b) + b;
};

/** A PDF's lines: each filled to the margin but the last of its paragraph. */
const pdf = (paragraphs: string[][]) =>
  segmentFile({
    format: 'pdf',
    pageCount: 1,
    lines: paragraphs.flatMap((lines) =>
      lines.map((text, i): Line => ({ text, page: 1, full: i < lines.length - 1, trailingSpace: false })),
    ),
  } as never)
    .segments.map((s) => s.text)
    .join('\n');

describe('a line of Korean broken at any letter', () => {
  it('keeps the space that fell at its end', () => {
    expect(join('도서관은 전자적|형태로 보유한 자료를')).toBe('도서관은 전자적 형태로 보유한 자료를');
    expect(join('신청인이 요구하는 경우에는|서면으로')).toBe('신청인이 요구하는 경우에는 서면으로');
    expect(join('다음 각|호의 사항을')).toBe('다음 각 호의 사항을');
    expect(join('이를 공개할 수|있다.')).toBe('이를 공개할 수 있다.');
  });

  it('puts none inside a word', () => {
    expect(join('자료의 정|보공개 청구가')).toBe('자료의 정보공개 청구가');
    expect(join('기록물을 보존하여|야 한다.')).toBe('기록물을 보존하여야 한다.');
    expect(join('여러 사정을 고|려하여')).toBe('여러 사정을 고려하여');
    expect(join('담당 부서에|서 처리한다')).toBe('담당 부서에서 처리한다');
  });

  it('sets marks, dots and the numbers of parts against what they belong to', () => {
    expect(join('접수·|교부할')).toBe('접수·교부할');
    expect(join('별빛도서관「|자료 관리')).toBe('별빛도서관「자료 관리');
    expect(join('도서관법 제|19조에 따라')).toBe('도서관법 제19조에 따라');
    expect(join('같은 조 제2|항에 따라')).toBe('같은 조 제2항에 따라');
  });
});

describe('how a file breaks its lines', () => {
  it('is told from its breaks', () => {
    const anywhere = [
      '자료의 정|보공개 청구',
      '전자적|형태로 보유',
      '고|려하여 정한다',
      '운영하|는 도서관',
      '경우에는|서면으로',
    ];
    const words = [
      '전자적|형태로 보유',
      '경우에는|서면으로',
      '공개할 수|있다',
      '열람|신청을',
      '각|호의',
      '관한|사항을',
    ];
    const odds = (list: string[]) => list.map((x) => spaceOdds(...(x.split('|') as [string, string])));
    const many = (list: string[]) => Array.from({ length: 8 }, () => odds(list)).flat();
    expect(habitOf([])).toBeCloseTo(0);
    expect(habitOf(many(words))).toBeGreaterThan(2);
    expect(habitOf(many(words))).toBeGreaterThan(habitOf(many(anywhere)) + 2);
    expect(SHARE).toBeGreaterThan(0.2);
  });

  it('joins two nouns apart in a file that breaks between words only', () => {
    const paragraph = [
      '가람로보틱스는 올해 하반기 신규',
      '생산 설비를 증설할 계획이며 내년',
      '상반기 가동을 목표로 하고 있다고',
      '밝혔다 회사는 이번 투자로 연간',
      '생산 능력이 두 배로 늘어날 것으로',
      '전망하고 있으며 관련 부품 공급망',
      '확보에도 나선다는 방침을 세웠다',
    ];
    const text = pdf([
      paragraph,
      paragraph.map((l) => l.replace('올해', '이번')),
      paragraph.map((l) => l.replace('올해', '다음')),
    ]);
    expect(text).toContain('신규 생산 설비');
    expect(text).toContain('공급망 확보에도');
  });

  it('goes by what the document writes elsewhere', () => {
    const text = pdf([
      ['별빛도서관의 열람권 발급대장은 담당자가 관리한다.'],
      ['별빛도서관은 해마다 한 번 모든 자료를 점검하고 그 결과를 열람권 발급', '대장은 물론 자료 목록에도 적는다.'],
    ]);
    expect(text).toContain('열람권 발급대장은 물론');
  });
});
