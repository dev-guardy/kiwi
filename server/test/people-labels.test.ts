import { describe, expect, it } from 'vitest';
import { linesNamed } from '../src/people/labels.ts';
import { blankSeat, type Phone, type Seat } from '../src/people/said.ts';
import { knownOf } from './helpers/people.ts';

const desk = (post: string, contact: { phones?: Phone[]; email?: string }, more: Partial<Seat> = {}): Seat => ({
  ...blankSeat('s1'),
  units: ['Larkfield Inn'],
  post,
  contact: { phones: [], ...contact },
  ...more,
});
const line = (number: string, name: string | null = null): Phone => ({ name, number });

describe('a word that is only the name of a line', () => {
  it('is no desk: the number is the unit’s, and called so', () => {
    const seats = [
      desk('Tel.', { phones: [line('020 7946 0000')] }),
      desk('Fax', { phones: [line('020 7946 0001')] }),
      desk('E-mail', { email: 'inn@lark.example' }),
      desk('Reception', { phones: [line('020 7946 0002')] }),
      desk('문의처', { phones: [line('02-555-0134', '대표')] }, { units: ['가온상사'] }),
    ];
    linesNamed(seats);
    expect(seats.map((s) => [s.post, s.contact.phones.map((p) => p.name)])).toEqual([
      [null, ['Tel.']],
      [null, ['Fax']],
      [null, []],
      ['Reception', [null]],
      [null, ['대표']],
    ]);
    const { resolved } = knownOf({
      bill: { seats: seats.map(({ contact, ...s }) => ({ ...s, listed: false, ...contact })) },
    });
    expect(resolved.desks.map((d) => [d.name, d.places.length])).toEqual([
      ['Larkfield Inn', 3],
      ['Reception', 1],
      ['가온상사', 1],
    ]);
  });

  it('stays what somebody is, and what a number of no unit is found by', () => {
    const seats = [
      desk('Contact', { phones: [line('020 7946 0003')] }, { person: 'Kate Weir' }),
      desk('Enquiries', { phones: [line('020 7946 0004')] }, { units: [] }),
    ];
    linesNamed(seats);
    expect(seats.map((s) => s.post)).toEqual(['Contact', 'Enquiries']);
  });
});
