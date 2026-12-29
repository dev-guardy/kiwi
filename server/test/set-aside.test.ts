/** The rows a column's figures were not reckoned over, told with the result (tables/reckon.ts). */
import { describe, expect, it } from 'vitest';
import { setAside } from '../src/tables/reckon.ts';
import { wholeTables } from '../src/tables/whole.ts';

const row = (i: number) => `| Yard ${i} | ${i % 20 === 0 ? `${1900 + i} (1850)` : 1900 + i} | Garam |`;
const table = wholeTables([
  {
    segment_id: 's1',
    label: '',
    page: null,
    text: ['| Yard | Founded | Town |', ...Array.from({ length: 40 }, (_, i) => row(i + 1))].join('\n'),
  },
]);

describe('cells of a column of figures that hold something else', () => {
  it('are told of where a query asks the column', () => {
    const [said] = setAside(table, 'select avg("Founded") from t1');
    expect(said).toContain('"Founded"');
    expect(said).toMatch(/\b2(?:행| rows)/);
    expect(said).toContain('1920 (1850)');
  });

  it('are not where it asks another', () => {
    expect(setAside(table, 'select count(*) from t1 where "Town" = \'Garam\'')).toEqual([]);
  });
});
