/**
 * The part of a long passage that a query is about (search/excerpt.ts): where the engine's
 * highlighted fragment stands in the text, and the lines taken around it. No model and no database.
 */
import { describe, expect, it } from 'vitest';
import { excerptAround, matchAt } from '../src/search/excerpt.ts';

const rows = (n: number) =>
  Array.from({ length: n }, (_, i) => `| 항목 ${i + 1} | ${100 + i} | ${200 + i} | ${300 + i} |`);
const statement = [
  '포괄손익계산서',
  '| 12월 31일 기준 (십억원) | 2024 | 2025 | 2026E |',
  ...rows(80),
  '자료: 회사 자료',
].join('\n');

describe('where a query matched', () => {
  it('is the first marked word of the fragment, found in the text', () => {
    const text = '제3조(점검) 시설 점검은 매월 1회 실시한다. 다만, 동절기에는 2회로 한다.';
    expect(matchAt(text, '시설 <mark>점검</mark>은 매월 1회')).toBe(text.indexOf('점검은 매월'));
    // The engine escapes what it returns.
    const quoted = 'A & B <에 따른> "점검" 주기는 매월이다.';
    expect(matchAt(quoted, 'A &amp; B &lt;에 따른&gt; &quot;<mark>점검</mark>&quot; 주기')).toBe(
      quoted.indexOf('점검'),
    );
    // A fragment the engine changed is still placed by its marked word.
    expect(matchAt(text, '시설   <mark>동절기</mark>에는')).toBe(text.indexOf('동절기'));
    expect(matchAt(text, '아무 표시도 없는 조각')).toBeUndefined();
    expect(matchAt(text, undefined)).toBeUndefined();
    expect(matchAt(text, '<mark>없는말</mark>')).toBeUndefined();
  });
});

describe('the excerpt', () => {
  it('is the whole passage when it fits', () => {
    expect(excerptAround('짧은 구간.\n둘째 줄.', 3, 1500)).toEqual({ text: '짧은 구간.\n둘째 줄.', cut: false });
  });

  it('is taken around the match in whole lines, and keeps the head row of a table it cuts into', () => {
    const at = statement.indexOf('| 항목 60 |');
    const e = excerptAround(statement, at, 600);
    expect(e.cut).toBe(true);
    expect(e.text.length).toBeLessThan(700);
    const lines = e.text.split('\n');
    // The table's head, a mark for what was left out, then rows around the one that matched.
    expect(lines[0]).toBe('| 12월 31일 기준 (십억원) | 2024 | 2025 | 2026E |');
    expect(lines[1]).toBe('…');
    expect(e.text).toContain('| 항목 60 | 159 | 259 | 359 |');
    expect(lines.slice(2).every((l) => l === '…' || l.startsWith('| 항목') || l.startsWith('자료'))).toBe(true);
    // A little of what stands before the match, most of what follows it.
    const shown = lines.filter((l) => l.startsWith('| 항목')).map((l) => Number(/항목 (\d+)/.exec(l)![1]));
    expect(shown[0]).toBeLessThan(60);
    expect(shown[0]).toBeGreaterThan(50);
    expect(shown[shown.length - 1]).toBeGreaterThan(65);
  });

  it('opens with the passage when nothing matched, and ends with it when the match is near the end', () => {
    const head = excerptAround(statement, undefined, 400);
    expect(head.text.startsWith('포괄손익계산서\n| 12월 31일 기준')).toBe(true);
    expect(head.text.endsWith('\n…')).toBe(true);
    const tail = excerptAround(statement, statement.indexOf('자료: 회사 자료'), 400);
    expect(tail.text.endsWith('자료: 회사 자료')).toBe(true);
    // The room the end leaves goes to the rows before it.
    expect(tail.text.split('\n').filter((l) => l.startsWith('| 항목')).length).toBeGreaterThan(8);
  });

  it('does not repeat the head row when the excerpt starts at it or outside a table', () => {
    const prose = Array.from(
      { length: 60 },
      (_, i) => `문장 ${i + 1}: 점검은 매월 실시하며 결과는 다음 달 5일까지 보고한다.`,
    ).join('\n');
    const e = excerptAround(prose, prose.indexOf('문장 40'), 500);
    expect(e.text.startsWith('…\n문장')).toBe(true);
    const first = excerptAround(statement, statement.indexOf('| 항목 2 |'), 500);
    expect(first.text.split('\n').filter((l) => l.startsWith('| 12월 31일')).length).toBe(1);
  });

  it('cuts one over-long line by length around the match', () => {
    const line = `${'가'.repeat(3000)}찾는말${'나'.repeat(3000)}`;
    const e = excerptAround(line, 3000, 400);
    expect(e.cut).toBe(true);
    expect(e.text).toContain('찾는말');
    expect(e.text.length).toBeLessThanOrEqual(402);
    expect(e.text.startsWith('…') && e.text.endsWith('…')).toBe(true);
  });
});

describe('code that is cut', () => {
  const lines = Array.from({ length: 60 }, (_, i) => `  lamp-${i + 1}: { port: ${8000 + i}, oil: olive }`);
  const text = ['등대마다 이렇게 적는다.', '```yaml', 'lamps:', ...lines, '```', '끝.'].join('\n');

  it('is given between its fences, whatever is left out of it', () => {
    const cut = excerptAround(text, text.indexOf('lamp-40:'), 400).text.split('\n');
    expect(cut.slice(0, 2)).toEqual(['```yaml', '…']);
    expect(cut.slice(-2)).toEqual(['…', '```']);
    expect(cut).toContain(lines[39]);
  });
});
