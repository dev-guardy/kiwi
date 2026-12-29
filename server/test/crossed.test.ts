import { describe, expect, it } from 'vitest';
import { crossable, crossed } from '../src/tables/crossed.ts';

const sql = `select "누가", "분야", count(*) as "건수" from t5 group by 1, 2`;
const columns = ['누가', '분야', '건수'];
const of = (rows: Array<[string | null, string | null, number]>, query = sql) =>
  crossed(query, { columns, rows }, '(없음)');

describe('a count by two things at once', () => {
  it('is gathered by the first, the busiest first, with what each has most of', () => {
    const found = of([
      ['가온', '요금', 1],
      ['가온', '시설', 1],
      ['나루', '시설', 2],
      ['나루', '요금', 5],
      ['다솔', '강좌', 1],
    ]);
    expect(found?.rows.map((r) => [r.name, r.count, r.values[0]])).toEqual([
      ['나루', 7, { name: '요금', count: 5 }],
      ['가온', 2, { name: '요금', count: 1 }],
      ['다솔', 1, { name: '강좌', count: 1 }],
    ]);
    expect(found?.rest).toBeUndefined();
  });

  it('keeps years in their own order, and what nobody wrote last', () => {
    const found = of([
      [null, '요금', 9],
      ['2025', '요금', 1],
      ['2024', '시설', 1],
      ['2025', '시설', 4],
      ['2024', '요금', 1],
    ]);
    expect(found?.rows.map((r) => r.name)).toEqual(['2024', '2025', '(없음)']);
  });

  it('shows the last of a long line of months', () => {
    const rows = Array.from({ length: 30 }, (_, k): [string, string, number][] => {
      const month = `${2023 + Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, '0')}`;
      return [
        [month, '요금', 1],
        [month, '시설', 2],
      ];
    }).flat();
    const found = of(rows);
    expect(found?.rows).toHaveLength(24);
    expect([found?.rows[0]?.name, found?.rows.at(-1)?.name]).toEqual(['2023-07', '2025-06']);
    expect(found?.rest).toEqual({ values: 6, count: 18, most: 3 });
  });

  it('says how many it leaves out, of the first and of what each has', () => {
    const rows = Array.from({ length: 30 }, (_, k): [string, string, number] => [`사람 ${k}`, '요금', 30 - k]);
    const more = Array.from({ length: 12 }, (_, k): [string, string, number] => ['사람 0', `일 ${k}`, 1]);
    const found = of([...rows, ...more]);
    expect(found?.every).toHaveLength(30);
    expect(found?.rows).toHaveLength(12);
    expect(found?.rest).toEqual({ values: 18, count: 171, most: 18 });
    expect(found?.rows[0]).toMatchObject({ count: 42, rest: { values: 8, count: 8 } });
  });

  it('is left alone where it is by one thing, by three, or no count', () => {
    expect(of([['가', '요금', 1]])).toBeUndefined();
    const one = ['가', '나', '다', '라', '마'].map((x): [string, string, number] => [x, '요금', 1]);
    expect(of(one)).toBeUndefined();
    expect(of([...one, ['가', '요금', 2]])).toBeUndefined();
    expect(of([...one, ['가', '시설', 2]], 'select "누가", "분야", "건수" from t5')).toBeUndefined();
  });

  it('is asked for whole, and not where some were picked by their count', () => {
    expect(crossable(`${sql} order by 3 desc limit 10`)).toBe(`${sql} order by 3 desc`);
    expect(crossable(`${sql} having count(*) > 1`)).toBeUndefined();
    expect(crossable('select "누가" from t5')).toBeUndefined();
  });
});
