// A value a query looks for that its column does not hold (tables/values.ts).
import { describe, expect, it } from 'vitest';
import { monthOfDays, monthsAsDays, strangeValues, withoutEach } from '../src/tables/values.ts';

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

describe('a month taken for its first day', () => {
  const month = { name: 'Monat', days: ['2025-01-01', '2025-02-01', '2025-02-14', '2025-02-28', '2025-03-01'] };
  const asked = '¿Cuánto se gastó en febrero de 2025?';

  it('is told where the column has other days of that month', () => {
    const took = [{ column: 'Monat', month: '2025-02', more: 2 }];
    for (const where of [
      `"Monat" = '2025-02-01'`,
      `"Monat" in ('2025-01-01', '2025-02-01')`,
      `"Monat" between '2025-01-01' and '2025-02-01'`,
      `date("Monat") <= '2025-02-01'`,
    ])
      expect(monthsAsDays(`select sum("Betrag") from t1 where ${where}`, [month], asked)).toEqual(took);
  });

  it('is no mistake over a column of months, by its letters, or where that day is asked for', () => {
    const one = `select sum("Betrag") from t1 where "Monat" = '2025-02-01'`;
    expect(monthsAsDays(one, [{ name: 'Monat', days: ['2025-01-01', '2025-02-01'] }], asked)).toEqual([]);
    expect(monthsAsDays(`select 1 from t1 where substr("Monat", 1, 7) = '2025-02'`, [month], asked)).toEqual([]);
    expect(monthsAsDays(`select 1 from t1 where "Monat" < '2025-02-01'`, [month], asked)).toEqual([]);
    for (const q of ['What was paid on 1 February 2025?', '2월 1일에 나간 돈은?', 'Was wurde am 1. Februar bezahlt?'])
      expect(monthsAsDays(one, [month], q)).toEqual([]);
    expect(monthsAsDays(one, [month], '1분기의 첫 두 달에 나간 돈은?')).toHaveLength(1);
  });

  it('is told of the column beforehand, where it has several days in a month', () => {
    expect(monthOfDays(month.days)).toBe('2025-02');
    expect(monthOfDays(['2025-01-01', '2025-02-01', '2025-02-01'])).toBeUndefined();
  });
});
