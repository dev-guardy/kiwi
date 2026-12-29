import { describe, expect, it } from 'vitest';
import { boxesAsColumns, saidIn } from '../src/tables/boxes.ts';

type Told = Parameters<typeof boxesAsColumns>[0][number];
const one = (x: Partial<Told>, boxes: Record<string, string> = {}): Told => ({
  kind: 'request',
  raised_by: 'Dana Reyes',
  role: 'Library Board, member',
  raised_on: '2026-03-01',
  title: 'Lift out of order',
  outcome_on: null,
  handled_by: 'Facilities',
  fields: Object.entries(boxes).map(([name, value]) => ({ name, value })),
  ...x,
});

describe('the boxes of the sources beside what every case is read for', () => {
  it('knows a box for the column it repeats, by what is in it', () => {
    const cases = [
      one({}, { 'Dept.': 'Facilities', Asker: 'Dana Reyes, member', Board: 'Library Board', Site: 'North' }),
      one(
        { handled_by: 'Finance' },
        { 'Dept.': 'Finance', Asker: 'Dana Reyes', Board: 'Library Board', Site: 'South' },
      ),
      one({ handled_by: 'IT' }, { 'Dept.': 'IT', Asker: 'Dana Reyes', Board: 'Library Board', Site: 'North' }),
      one({}),
      one({ handled_by: 'Finance' }),
    ];
    expect(boxesAsColumns(cases, [])).toEqual({
      own: ['Site'],
      called: { by: ['Dept.'], who: ['Asker'], role: ['Board'] },
    });
  });

  it('keeps a box of its own where it says more than the column, or something else', () => {
    // As many cases have the box as the column: the committee alone is worth counting by.
    const boards = ['Library Board', 'Parks Board', 'Library Board'].map((board) =>
      one({ role: `${board}, member` }, { Board: board }),
    );
    expect(boxesAsColumns(boards, [])).toEqual({ own: ['Board'], called: {} });
    // A category that a title happens to hold is no title.
    const kinds = [1, 2, 3, 4].map((n) => one({ title: `Lift ${n} out of order` }, { Category: 'Lift' }));
    expect(boxesAsColumns(kinds, [])).toEqual({ own: ['Category'], called: {} });
  });

  it('leaves out a box of a few cases, and one named as a column is', () => {
    const cases = [one({}, { Site: 'North', State: 'open' }), one({}, { State: 'done' }), one({}, { State: 'open' })];
    expect(boxesAsColumns(cases, ['state'])).toEqual({ own: [], called: {} });
  });

  it('reads a case the column is empty for in the box', () => {
    const cases = [
      ...Array.from({ length: 10 }, () => one({}, { 'Dept.': 'Facilities' })),
      one({ handled_by: null }, { 'Dept.': 'Finance' }),
    ];
    const boxes = boxesAsColumns(cases, []);
    expect(boxes.called.by).toEqual(['Dept.']);
    expect(cases.map((c) => saidIn(c, 'by', boxes)).slice(-2)).toEqual(['Facilities', 'Finance']);
  });
});
