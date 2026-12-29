import { describe, expect, it } from 'vitest';
import { leftOut } from '../src/api/left-out.ts';

const desks = [
  { name: '시설과', count: 9 },
  { name: '회계과', count: 7 },
  { name: '열람과', count: 4 },
  { name: '열람과 야간반', count: 3 },
  { name: '수서과', count: 2 },
  { name: '보존과', count: 1 },
  { name: '전산과', count: 1 },
  { name: '총무과', count: 1 },
];

describe('what an answer that tells the first few of a count leaves untold', () => {
  it('is counted and said', () => {
    expect(leftOut('시설과 9건, 회계과 7건, 열람과 4건 순이다.', [desks])).toBe(
      '\n\n모두 8개 가운데 3개를 적었다. 나머지 5개는 합쳐서 8건이다.',
    );
  });

  it('is named where it is a few', () => {
    expect(leftOut('시설과 9건, 회계과 7건, 열람과 야간반 3건', [desks.slice(0, 4)])).toBe('');
    expect(leftOut('시설과 9건, 회계과 7건, 열람과 4건', [desks.slice(0, 5)])).toBe(
      '\n\n이 밖에 열람과 야간반 3건, 수서과 2건이 있다.',
    );
  });

  it('is nothing where all is told, where the answer says it, picks a few or tells who has the most', () => {
    expect(leftOut(desks.map((d) => `${d.name} ${d.count}건`).join('\n'), [desks])).toBe('');
    expect(leftOut('시설과 9건, 회계과 7건, 열람과 4건이다. 나머지 5곳은 8건이다.', [desks])).toBe('');
    expect(leftOut('시설과 9건, 수서과 2건, 총무과 1건이다.', [desks])).toBe('');
    expect(leftOut('시설과가 9건으로 가장 많다.', [desks])).toBe('');
    expect(leftOut('찾지 못했다.', [])).toBe('');
  });

  it('is told of months that stop before the last, whatever each has', () => {
    const months = [4, 5, 3, 5, 6, 2, 7].map((count, k) => ({ name: `2025-0${k + 1}`, count }));
    const told = (n: number) =>
      months
        .slice(0, n)
        .map((m) => `- ${m.name}: ${m.count}건`)
        .join('\n');
    expect(leftOut(told(5), [months])).toBe('\n\n이 밖에 2025-06 2건, 2025-07 7건이 있다.');
    expect(leftOut(told(7), [months])).toBe('');
    expect(leftOut('2025년 7월 7건, 2025년 5월 6건, 2025년 4월 5건이 많다.', [months])).toContain('7개 가운데 3개');
    expect(leftOut('January 2025: 4, February 2025: 5, March 2025: 3, April 2025: 5', [months])).toContain(
      '2025-05 6건',
    );
  });

  it('goes by the count the answer is of', () => {
    const years = ['2024', '2025'].map((name) => ({ name, count: 14 }));
    expect(leftOut('2024년에는 시설과 9건, 회계과 7건, 열람과 4건이다.', [years, desks])).toContain('8개 가운데 3개');
  });
});
