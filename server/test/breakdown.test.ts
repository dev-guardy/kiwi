import { describe, expect, it } from 'vitest';
import { breakdown } from '../src/tables/breakdown.ts';

type Told = Parameters<typeof breakdown>[0][number];
const one = (x: Partial<Told>): Told => ({
  kind: 'request',
  raised_by: 'Dana Reyes',
  theme: null,
  area: null,
  handled_by: null,
  raised_on: null,
  outcome: null,
  outcome_on: null,
  state: 'done',
  fields: [],
  sources: [],
  ...x,
});
const stateOf = (c: Pick<Told, 'state'>) => c.state ?? 'unsaid';
const of = (x: ReturnType<typeof breakdown>, facet: string) => x?.facets.find((f) => f.of === facet);
const counts = (x: ReturnType<typeof breakdown>, facet: string) =>
  of(x, facet)?.values.map((v): [string, number] => [v.name, v.cases]);

const from = (...titles: string[]) =>
  titles.map((title, k) => ({ id: `doc_${k}`, title })) as unknown as Told['sources'];

describe('a list of cases counted by what is written of each', () => {
  it('says how many were told in each source, where they were told in several', () => {
    const audit = Array.from({ length: 3 }, () => one({ sources: from('Spring audit') }));
    const meeting = one({ sources: from('Tenants’ meeting') });
    const both = one({ sources: from('Spring audit', 'Tenants’ meeting') });
    expect(counts(breakdown([...audit, meeting, both], stateOf), 'source')).toEqual([
      ['Spring audit', 3],
      ['Spring audit · Tenants’ meeting', 1],
      ['Tenants’ meeting', 1],
    ]);
    expect(counts(breakdown([...audit, ...audit], stateOf), 'source')).toBeUndefined();
  });

  it('counts none by source where one is told by a source that is not shown, whose being there it would tell', () => {
    const audit = Array.from({ length: 3 }, () => one({ kind: 'finding', sources: from('Spring audit') }));
    const meeting = Array.from({ length: 2 }, () => one({ kind: 'request', sources: from('Tenants’ meeting') }));
    const x = breakdown([...audit, ...meeting, one({ kind: 'finding' })], stateOf);
    expect(of(x, 'source')).toBeUndefined();
    expect(counts(x, 'kind')).toEqual([
      ['finding', 4],
      ['request', 2],
    ]);
  });

  const nine = [
    one({ theme: 'Repairs', handled_by: 'Facilities', raised_on: '2025-05-07', outcome_on: '2025-05-10' }),
    one({ theme: 'Fire safety', handled_by: 'Facilities', raised_on: '2025-06-10', outcome_on: '2025-06-20' }),
    one({ theme: 'Repairs', handled_by: 'Facilities', raised_on: '2025-12-15', outcome_on: '2025-12-21' }),
    one({ theme: 'Contracts', handled_by: 'Finance', raised_on: '2026-05-09', outcome_on: '2026-05-13' }),
    one({ theme: 'Repairs', handled_by: 'Facilities', raised_on: '2026-06-03', outcome_on: '2026-06-13' }),
    one({ theme: 'Contracts', handled_by: 'Finance', raised_on: '2026-07-23' }),
    one({ theme: 'Contracts', handled_by: null, raised_on: '2026-08' }),
    one({ theme: 'Repairs', handled_by: 'Facilities', raised_on: '2026-08-27', state: 'open' }),
    one({ theme: 'Fire safety', handled_by: 'Facilities', raised_on: '2026-09-15' }),
  ];

  it('says how many there are of each, the most first, and years in their order', () => {
    const x = breakdown(nine, stateOf);
    expect(counts(x, 'theme')).toEqual([
      ['Repairs', 4],
      ['Contracts', 3],
      ['Fire safety', 2],
    ]);
    expect(of(x, 'theme')?.unsaid).toBe(0);
    expect(counts(x, 'by')).toEqual([
      ['Facilities', 6],
      ['Finance', 2],
    ]);
    expect(of(x, 'by')?.unsaid).toBe(1);
    expect(counts(x, 'year')).toEqual([
      ['2025', 3],
      ['2026', 6],
    ]);
    expect(counts(x, 'state')).toEqual([
      ['done', 8],
      ['open', 1],
    ]);
    // What nothing is written of is no count at all.
    expect(of(x, 'area')).toBeUndefined();
  });

  it('gives the days between the dates that are both whole', () => {
    const x = breakdown(nine, stateOf);
    expect(x?.took).toEqual({ cases: 5, days: 33, mean: 6.6, least: 3, most: 10 });
    // Of each desk as well: nobody is left to add up its dates. One case alone says it by its own.
    expect(of(x, 'by')?.values.map((v) => v.took)).toEqual([
      { cases: 4, days: 29, mean: 7.3, least: 3, most: 10 },
      null,
    ]);
    expect(of(x, 'state')?.values.every((v) => v.took === null)).toBe(true);
    expect([x?.first, x?.last]).toEqual(['2025-05-07', '2026-09-15']);
  });

  it('gives every month between the first and the last, those without a case as well', () => {
    const some = ['2025-11-03', '2025-11-20', '2026-02-01', '2026-02-14', '2026-02-20'];
    const x = breakdown(
      some.map((raised_on) => one({ raised_on })),
      stateOf,
    );
    expect(counts(x, 'month')).toEqual([
      ['2025-11', 2],
      ['2025-12', 0],
      ['2026-01', 0],
      ['2026-02', 3],
    ]);
    // Over many years the years tell it.
    const long = ['2019-11-03', '2019-11-20', '2026-02-01', '2026-02-14', '2026-02-20'];
    const y = breakdown(
      long.map((raised_on) => one({ raised_on })),
      stateOf,
    );
    expect(of(y, 'month')).toBeUndefined();
    expect(counts(y, 'year')).toEqual([
      ['2019', 2],
      ['2026', 3],
    ]);
  });

  it('counts by the boxes the sources have, where a box groups the cases', () => {
    const some = [
      ['Building 2', 'Noise', 'Dog'],
      ['Building 2', 'Noise', 'Drill'],
      ['Building 1', 'Noise', 'Party'],
      ['Building 2', 'Noise', 'Music'],
      ['Building 1', 'Noise', null],
    ].map(([site, sort, detail]) =>
      one({
        fields: [
          { name: 'Building', value: site! },
          { name: 'Sort', value: sort! },
          ...(detail ? [{ name: 'Detail', value: detail }] : []),
        ],
      }),
    );
    const x = breakdown(some, stateOf, ['Building', 'Sort', 'Detail']);
    expect(
      x?.facets.filter((f) => f.of === 'box').map((f) => [f.name, f.values.map((v) => [v.name, v.cases])]),
    ).toEqual([
      [
        'Building',
        [
          ['Building 2', 3],
          ['Building 1', 2],
        ],
      ],
      ['Sort', [['Noise', 5]]],
    ]);
  });

  it('says how many took how many days, where several took as many', () => {
    const some = [3, 5, 5, 3, 5].map((n) => one({ raised_on: '2026-03-01', outcome_on: `2026-03-0${n + 1}` }));
    expect(breakdown(some, stateOf)?.spread).toEqual([
      { days: 3, cases: 2 },
      { days: 5, cases: 3 },
    ]);
    expect(breakdown(nine, stateOf)?.spread).toEqual([]);
  });

  it('counts neither a few, nor what every case has its own of, nor what most say nothing of', () => {
    expect(breakdown(nine.slice(0, 3), stateOf)).toBeUndefined();
    const apart = breakdown(
      nine.map((c, k) => ({ ...c, raised_by: `Person ${k}`, handled_by: k < 2 ? 'Facilities' : null })),
      stateOf,
    );
    expect(of(apart, 'who')).toBeUndefined();
    expect(of(apart, 'by')).toBeUndefined();
  });

  it('adds up what a long list leaves out', () => {
    const many = Array.from({ length: 30 }, (_, k) => one({ theme: `Subject ${k % 12}` }));
    const themes = of(breakdown(many, stateOf), 'theme');
    expect(themes?.values).toHaveLength(8);
    expect(themes?.rest).toEqual({ values: 4, cases: 8 });
    expect(themes!.values.reduce((n, v) => n + v.cases, 0) + themes!.rest!.cases).toBe(30);
  });
});
