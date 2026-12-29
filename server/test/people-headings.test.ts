/** A list whose unit only its heading says (people/headings.ts). The company is made up. */
import { describe, expect, it } from 'vitest';
import { underHeadings } from '../src/people/headings.ts';
import { blankSeat, nothing, type Said } from '../src/people/said.ts';

const row = (person: string, units: string[]) => ({ ...blankSeat('seg_p'), person, units, listed: true });
const head = { ...blankSeat('seg_p'), person: 'Amara Ito', units: ['Group Services', 'People Operations'] };
const at = (label: string) => [{ segment_id: 'seg_p', label, path: ['Contacts'] }];
const lists: Said = {
  ...nothing(),
  seats: [row('Nina Ortega', ['Larkfield', 'Group Services', 'Recruitment'])],
  units: [{ segment_id: 'seg_p', name: 'Recruitment', under: 'Group Services', short: [], was: [] }],
};
const text: Said = {
  ...nothing(),
  seats: [head, { ...head, person: 'Michael Silva', units: ['Group Services', 'Legal'] }],
};

describe('a list under the name of a unit', () => {
  it('is of that unit, which the line on its head has for one', () => {
    const said = underHeadings(lists, text, at('People Operations'));
    expect(said.seats[0]!.units).toEqual(['Larkfield', 'Group Services', 'People Operations', 'Recruitment']);
    expect(said.units).toMatchObject([{ name: 'Recruitment', under: 'People Operations' }]);
    const plain = { ...lists, seats: [row('Nina Ortega', ['Group Services'])], units: [] };
    expect(underHeadings(plain, text, at('Legal (2/3)')).seats[0]!.units).toEqual(['Group Services', 'Legal']);
  });

  it('is left as it is under a heading that is no unit, and where its rows name another in the same place', () => {
    expect(underHeadings(lists, text, at('Team leads'))).toBe(lists);
    const legal = { ...lists, seats: [row('Kofi Sharma', ['Group Services', 'Legal', 'Contracts'])] };
    expect(underHeadings(legal, text, at('People Operations'))).toBe(legal);
    const own = { ...lists, seats: [row('Nina Ortega', ['Group Services', 'People Operations', 'Recruitment'])] };
    expect(underHeadings(own, text, at('People Operations'))).toBe(own);
  });
});
