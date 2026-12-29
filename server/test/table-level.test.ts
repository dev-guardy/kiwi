/** The first rows of an order, with those level with the last (tables/level.ts), as the process that runs a query gives them. */
import { afterAll, describe, expect, it } from 'vitest';
import { levelRows, withLevel } from '../src/tables/level.ts';
import { openReckoner } from '../src/tables/run.ts';
import { wholeTables } from '../src/tables/whole.ts';

const DAYS: Array<[string, number, string]> = [
  ['Crane', 10, 'Works'],
  ['Winch', 10, 'Works'],
  ['Lamp', 10, 'Quay'],
  ['Rope', 10, 'Quay'],
  ['Gate', 7, 'Quay'],
  ['Buoy', 7, 'Works'],
  ['Slip', 3, 'Works'],
];
const text = ['| Matter | Days | Office |', ...DAYS.map((r) => `| ${r.join(' | ')} |`)].join('\n');
const [table] = wholeTables([{ segment_id: 's', label: 'Register', page: null, text }], () => 0);
const reckoner = openReckoner([{ name: 't1', table: table! }]);
afterAll(() => reckoner.close());
const first = async (sql: string) => (await reckoner.run(sql)).rows.map((r) => r[0]);

describe('the first of an order', () => {
  it('are given with all that are level with the last', async () => {
    expect(await first('select "Matter", "Days" from t1 order by "Days" desc limit 3')).toEqual([
      'Crane',
      'Winch',
      'Lamp',
      'Rope',
    ]);
    expect(await first('select "Matter" from t1 order by "Days" desc, "Matter" limit 5;')).toEqual([
      'Crane',
      'Lamp',
      'Rope',
      'Winch',
      'Buoy',
      'Gate',
    ]);
    expect(
      await first('select "Office", count(*) as n from t1 group by "Office" order by count(*) desc limit 1'),
    ).toEqual(['Works']);
    expect(await first('select "Matter", "Days" * 2 as twice from t1 order by twice desc limit 1')).toHaveLength(4);
    expect(await first('select "Matter", "Days" from t1 order by 2 desc limit 1')).toHaveLength(4);
  });
  it('have no column put in for it, and leave any other query as it is', async () => {
    const came = await reckoner.run('select "Matter" from t1 order by "Days" desc limit 1');
    expect(came).toMatchObject({ columns: ['Matter'], total: 4, first: { level: 3, more: true } });
    expect((await reckoner.run('select * from t1 order by "Matter" limit 9')).first).toEqual({ level: 0, more: false });
    expect(await first('select "Matter" from t1 limit 2')).toHaveLength(2);
    expect(await first('select distinct "Office" from t1 order by "Office" limit 1')).toEqual(['Quay']);
    expect(await first('select * from (select "Matter" from t1 order by "Days" desc limit 2)')).toHaveLength(2);
    expect(withLevel('select 1 from t1 order by 1 limit 5 offset 2')).toEqual([]);
    expect(withLevel(`select "limit 5" from t1 where "a" = 'order by x limit 3'`)).toEqual([]);
    expect(withLevel('select a from t1 union select b from t2 order by 1 limit 3')).toEqual([]);
    await expect(reckoner.run('select "Nothing" from t1 order by "Days" limit 1')).rejects.toThrow(/Nothing/);
  });
  it('stay as many as were asked for where all of them are level', () => {
    expect(levelRows(Array(60).fill(1), 5, (x) => x)).toHaveLength(5);
    expect(levelRows([3, 2, null, null, null], 3, (x) => x)).toHaveLength(3);
    expect(levelRows([1, 2], 5, (x) => x)).toEqual([1, 2]);
  });
});
