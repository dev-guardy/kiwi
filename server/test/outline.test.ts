/**
 * A source as its own table of contents (segment/outline.ts), and a passage's label without the place
 * the segmenter added to it (content/index.ts). No model and no database.
 */
import { describe, expect, it } from 'vitest';
import { withoutPlace } from '../src/content/index.ts';
import { type OutlinePart, outlineText } from '../src/segment/outline.ts';

const placed = (label: string, from: number, to: number) =>
  `${label} (${from === to ? `p. ${from}` : `pp. ${from}–${to}`})`;

describe('the outline of a source', () => {
  it('is a line for each chapter or section, with the names of its passages in order', () => {
    const parts: OutlinePart[] = [
      { label: '머리말', path: [] },
      { label: '제1조(목적)', path: ['제1장 총칙'] },
      { label: '제2조(정의)', path: ['제1장 총칙'] },
      { label: '제10조(전화를 통한 상담)', path: ['제2장 민원의 처리', '제1절 민원의 신청 및 접수'] },
      { label: '제23조(민원의 처리기간)', path: ['제2장 민원의 처리', '제2절 민원의 처리기간'] },
      { label: '부칙', path: [] },
    ];
    expect(outlineText(parts, placed)).toBe(
      [
        '머리말',
        '제1장 총칙: 제1조(목적) · 제2조(정의)',
        '제2장 민원의 처리 > 제1절 민원의 신청 및 접수: 제10조(전화를 통한 상담)',
        '제2장 민원의 처리 > 제2절 민원의 처리기간: 제23조(민원의 처리기간)',
        '부칙',
      ].join('\n'),
    );
  });

  it('names passages that follow each other under one heading once, with the pages they span', () => {
    const parts: OutlinePart[] = [
      { label: 'Why read this report', path: [], pages: { from: 2, to: 2 } },
      { label: 'Why read this report', path: [], pages: { from: 2, to: 4 } },
      { label: 'The next bottleneck', path: [], pages: { from: 15, to: 16 } },
      { label: 'The next bottleneck', path: [], pages: { from: 16, to: 19 } },
      { label: 'The next bottleneck', path: [], pages: { from: 21, to: 21 } },
      // A long passage cut in pieces says which piece it is: one name for all of them.
      { label: 'Annex of forms (1/3)', path: [] },
      { label: 'Annex of forms (2/3)', path: [] },
      { label: 'Annex of forms (3/3)', path: [] },
      // The same name under another chapter is another part.
      { label: 'Annex of forms', path: ['Part two'] },
    ];
    expect(outlineText(parts, placed)).toBe(
      'Why read this report (pp. 2–4) · The next bottleneck (pp. 15–21) · Annex of forms\nPart two: Annex of forms',
    );
    expect(outlineText([], placed)).toBe('');
    expect(outlineText([{ label: '  ', path: [] }], placed)).toBe('');
  });

  it('is thinned evenly from beginning to end when it is long, never cut at the end', () => {
    const parts: OutlinePart[] = Array.from({ length: 200 }, (_, i) => ({
      label: `제${i + 1}조(${'항목'.repeat(4)} ${i + 1})`,
      path: [`제${Math.floor(i / 50) + 1}장`],
    }));
    const whole = outlineText(parts, placed, 100_000);
    expect(whole.split('\n')).toHaveLength(4);
    const text = outlineText(parts, placed, 1200);
    expect(text.length).toBeLessThanOrEqual(1200);
    expect(text.length).toBeGreaterThan(800);
    // It opens with the first passage, still has every chapter, and reaches the last quarter of the document.
    expect(text.startsWith('제1장: 제1조(')).toBe(true);
    expect(text.split('\n').map((l) => l.split(':')[0])).toEqual(['제1장', '제2장', '제3장', '제4장']);
    const numbers = [...text.matchAll(/제(\d+)조/g)].map((m) => Number(m[1]));
    expect(Math.max(...numbers)).toBeGreaterThan(180);
    // What was left out is marked where it was left out.
    expect(text).toContain(' · … · ');
    expect(whole).not.toContain('…');
    // The steps between the names kept are even.
    const steps = numbers.slice(1).map((n, i) => n - numbers[i]!);
    expect(Math.max(...steps) - Math.min(...steps)).toBeLessThanOrEqual(1);
  });
});

describe('a label without its place', () => {
  it("is the heading the file prints, in either language, when the place is the passage's own", () => {
    expect(withoutPlace('수주는 멈추지 않는다 (3쪽)', 3, 3)).toBe('수주는 멈추지 않는다');
    expect(withoutPlace('견인비는 느는데 주가는 왜 오를까 (4–5쪽)', 4, 5)).toBe('견인비는 느는데 주가는 왜 오를까');
    expect(withoutPlace('Investment points (pp. 13–14)', 13, 14)).toBe('Investment points');
    expect(withoutPlace('Company overview (p. 28)', 28, 28)).toBe('Company overview');
  });

  it("is the label itself where no place was added, or the pages are another passage's", () => {
    expect(withoutPlace('제38조(민원의 종결처리)', 12, 12)).toBe('제38조(민원의 종결처리)');
    expect(withoutPlace('수주는 멈추지 않는다 (3쪽)', 4, 4)).toBe('수주는 멈추지 않는다 (3쪽)');
    expect(withoutPlace('수주는 멈추지 않는다 (3쪽)', null, null)).toBe('수주는 멈추지 않는다 (3쪽)');
    // A passage with no heading of its own is named by its place alone: that is its name.
    expect(withoutPlace(' (3쪽)', 3, 3)).toBe(' (3쪽)');
  });
});
