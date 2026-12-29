// A value a query looks for that its column does not hold (tables/values.ts).
import { describe, expect, it } from 'vitest';
import { strangeValues, withoutEach } from '../src/tables/values.ts';

const kind = { name: 'Kind', values: ['ticket', 'finding', 'complaint'] };
const site = { name: '장소', values: ['본관', '별관'] };

describe('a value a column does not hold', () => {
  it('is told with the ones it does', () => {
    expect(strangeValues(`select count(*) from t5 where "Kind" = 'feedback record'`, [kind])).toEqual([
      { column: 'Kind', sought: 'feedback record', values: kind.values },
    ]);
    expect(
      strangeValues(`select 1 from t1 where t1."Kind" in ('fault', 'defect') and "장소" like '%도서관%'`, [kind, site]),
    ).toMatchObject([{ sought: 'fault' }, { sought: 'defect' }, { sought: '도서관' }]);
  });

  it('is not found where the query asks for what is there, or of another column', () => {
    expect(
      strangeValues(`select 1 from t1 where "Kind" = 'ticket' and "장소" like '%관%' and "Title" = 'Kind'`, [
        kind,
        site,
      ]),
    ).toEqual([]);
    expect(strangeValues(`select 1 from t1 where lower("Kind") = 'ticket'`, [kind])).toEqual([]);
    expect(strangeValues(`select 1 from t1 where "Kind" in ('ticket', 'fault')`, [kind])).toEqual([]);
  });
});

describe('a query that found nothing', () => {
  it('is tried without each of its conditions', () => {
    const sql = `select "Kind" from t5 where t5."Kind" in ('ticket', 'fault') and ("Source" like '%mail%' or "Source" like '%note%') and substr("Date", 1, 4) = '2025' order by "Date"`;
    expect(withoutEach(sql)).toEqual([
      { column: 'Kind', query: sql.replace(`t5."Kind" in ('ticket', 'fault')`, '1 = 1') },
      {
        column: 'Source',
        query: sql.replace(`"Source" like '%mail%' or "Source" like '%note%'`, '1 = 1 or 1 = 1'),
      },
      { column: 'Date', query: sql.replace(`substr("Date", 1, 4) = '2025'`, '1 = 1') },
    ]);
    expect(withoutEach(`select 1 from t1 where "Kind" = 'fault'`)).toEqual([]);
    expect(withoutEach('select count(*) from t1')).toEqual([]);
  });
});
