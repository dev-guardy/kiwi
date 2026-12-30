import { describe, expect, it } from 'vitest';
import type { Forms } from '../src/people/names.ts';
import { placesOf } from '../src/people/view.ts';
import { knownOf } from './helpers/people.ts';

type Seat = { person: string; units: string[]; post?: string; rank?: string; phones?: string[]; email?: string };
const at = (person: string, units: string[], more: Omit<Seat, 'person' | 'units'> = {}): Seat => ({
  person,
  units,
  ...more,
});
/** Enough others for a name to be rare, each in one unit of a company. */
const crowd = (company: string, unit: string, n: number): Seat[] =>
  Array.from({ length: n }, (_, i) =>
    at(`${GIVEN[i % GIVEN.length]} ${FAMILY[(i * 7 + unit.length + company.length) % FAMILY.length]}`, [company, unit]),
  );
const GIVEN = ['Ana', 'Ben', 'Cleo', 'Dara', 'Esme', 'Finn', 'Gus', 'Hana', 'Ivo', 'Jonas'];
const FAMILY = ['Abbot', 'Brandt', 'Costa', 'Dunn', 'Ekberg', 'Fry', 'Gallo', 'Holm', 'Ivers', 'Jansen', 'Kerr'];

const people = (told: Record<string, Seat[]>, forms?: Forms) => {
  const known = knownOf(
    Object.fromEntries(
      Object.entries(told).map(([title, seats], i) => [title, { title, date: `202${6 + i}-01-02`, seats }]),
    ),
    undefined,
    forms,
  );
  return {
    /** How many people the entries of a family name are. */
    called: (family: string) =>
      known.resolved.people.filter((p) => p.name.endsWith(family)).map((p) => [...p.names.keys()].sort()),
    /** How likely the two of a family name are one: surely, where they were taken for one. */
    likely: (family: string) => {
      const of = known.resolved.people.filter((p) => p.name.endsWith(family));
      const ids = new Set(of.flatMap((p) => p.places.map((x) => x.row.id)));
      return of.length === 1 ? 1 : (known.resolved.open.find((o) => ids.has(o.a))?.p ?? 0);
    },
    units: (name: string) => known.resolved.units.filter((u) => u.name === name).map((u) => u.key),
  };
};

describe('one person in several lists', () => {
  const list = [...crowd('Larkfield', 'Sales', 12), ...crowd('Larkfield', 'Operations', 14)];

  it('is known by another form of the name, a second name left out and an initial', () => {
    const { called } = people(
      {
        phones: [...list, at('Kate Weir', ['Larkfield', 'Payroll'], { post: 'Payroll Clerk' })],
        staff: [...list, at('Katherine F. Weir', ['Larkfield', 'Payroll'], { post: 'Payroll Clerk' })],
      },
      new Map([['katherine', ['kate']]]),
    );
    expect(called('Weir')).toEqual([['Kate Weir', 'Katherine F. Weir']]);
  });

  it('is two where the names are no forms of each other', () => {
    const { called } = people({
      phones: [...list, at('Kate Weir', ['Larkfield', 'Payroll'], { post: 'Payroll Clerk' })],
      staff: [...list, at('Karen Weir', ['Larkfield', 'Payroll'], { post: 'Payroll Clerk' })],
    });
    expect(called('Weir')).toHaveLength(2);
  });

  it('is two at sister companies whose addresses begin alike', () => {
    const { called } = people({
      energy: [
        ...crowd('Larkfield Energy', 'Sales', 12),
        at('Omar Okoro', ['Larkfield Energy', 'Fleet'], { email: 'o.okoro@energy.example' }),
      ],
      logistics: [
        ...crowd('Larkfield Logistics', 'Sales', 12),
        at('Omar Okoro', ['Larkfield Logistics', 'Brand'], { email: 'o.okoro@logistics.example' }),
      ],
    });
    expect(called('Okoro')).toHaveLength(2);
  });

  it('is one by their rise, and two where they would have fallen', () => {
    // The lists begin each unit with whoever is highest.
    const ranked = (unit: string) =>
      crowd('Larkfield', unit, 12).map((s, i) => ({ ...s, rank: i < 2 ? 'Manager' : i < 6 ? 'Senior' : 'Junior' }));
    const lists = (then: string, now: string) => ({
      before: [...ranked('Sales'), ...ranked('Operations'), at('Omar Okoro', ['Larkfield', 'Payroll'], { rank: then })],
      after: [...ranked('Sales'), ...ranked('Operations'), at('Omar Okoro', ['Larkfield', 'Fleet'], { rank: now })],
    });
    const [up, down] = [lists('Junior', 'Senior'), lists('Manager', 'Junior')].map((l) => people(l).likely('Okoro'));
    expect(up).toBeGreaterThan(down!);
  });

  it('is less likely one who went to a sister company and came back than one who went', () => {
    const lists = (last: string) => {
      const sales = crowd('Larkfield Energy', 'Sales', 12);
      const okoro = (company: string) => at('Omar Okoro', [company, 'Payroll'], { post: 'Payroll Clerk' });
      return {
        first: [...sales, okoro('Larkfield Energy')],
        next: [...crowd('Larkfield Logistics', 'Sales', 12), okoro('Larkfield Logistics')],
        last: [...sales, okoro(last)],
      };
    };
    const [stayed, back] = ['Larkfield Logistics', 'Larkfield Energy'].map((l) => people(lists(l)).likely('Okoro'));
    expect(stayed).toBeGreaterThan(back!);
  });

  it('is one by an address, whatever else has changed', () => {
    const { called } = people({
      before: [...list, at('Omar Okoro', ['Larkfield', 'Sales'], { post: 'Sales Clerk', email: 'okoro@lark.example' })],
      after: [
        ...list,
        at('Omar Okoro', ['Larkfield', 'Payroll'], { post: 'Payroll Manager', email: 'okoro@lark.example' }),
      ],
    });
    expect(called('Okoro')).toHaveLength(1);
  });

  it('is who heads a division, though one list has them beside its teams and another in its office', () => {
    const teams = ['Sales', 'Fleet', 'Customs'].flatMap((t) => crowd('Larkfield Logistics', t, 9));
    const { called } = people({
      chart: [at('Kofi Weir', ['Larkfield Logistics']), ...teams],
      phones: [at('Kofi Weir', ['Larkfield Logistics', 'Management'], { post: 'Managing Director' }), ...teams],
    });
    expect(called('Weir')).toHaveLength(1);
  });

  it('is likelier who went to the next team than who went across the company', () => {
    const teams = (division: string) =>
      ['One', 'Two', 'Three'].map((team): [string, string] => [division, `${division} ${team}`]);
    const company = ['Sales', 'Plant', 'Freight', 'Stores'].flatMap((d) =>
      teams(d).flatMap(([division, team], i) =>
        crowd('Larkfield', team, 9 + i).map((s) => ({ ...s, units: ['Larkfield', division, team] })),
      ),
    );
    const going = (to: string[]) =>
      people({
        before: [...company, at('Kate Weir', ['Larkfield', 'Sales', 'Sales One'])],
        after: [...company, at('Kate Weir', ['Larkfield', ...to])],
      }).likely('Weir');
    const [near, far] = [going(['Sales', 'Sales Two']), going(['Freight', 'Freight Two'])];
    expect(near).toBeGreaterThan(far);
    expect(near).toBeGreaterThan(0.5);
  });

  it('is no likelier for minutes that name one of the two without a place', () => {
    const lists = (inMinutes: string) => ({
      sales: [...list, at('Kate Weir', ['Larkfield', 'Payroll'], { rank: 'Manager', phones: ['0113 496 0101'] })],
      minutes: [at(inMinutes, [], { rank: 'Manager', phones: inMinutes === 'Kate Weir' ? ['0113 496 0101'] : [] })],
      freight: [
        ...crowd('Larkfield Freight', 'Yard', 14),
        at('Kate Weir', ['Larkfield Freight', 'Yard'], { rank: 'Manager' }),
      ],
    });
    const [named, other] = ['Kate Weir', 'Omar Okoro'].map((n) => people(lists(n)).likely('Weir'));
    expect(named).toBeLessThanOrEqual(other! + 0.02);
  });
});

describe('one person in a running text', () => {
  type Said = Omit<Seat, 'person'> & { person: string; state?: 'now' | 'past'; from?: string };
  const council = ['Larkfield Council'];
  const said = (person: string, more: Partial<Said> = {}): Said => ({ person, units: council, ...more });
  /** The people of one text, each by every name they have in it, beside a company of others. */
  const text = (seats: Said[], today = '2027-01-04') => {
    const known = knownOf(
      {
        minutes: { seats: seats.map((s) => ({ ...s, listed: false, row: null })) },
        staff: { seats: [...crowd('Larkfield', 'Sales', 12), ...crowd('Larkfield', 'Operations', 14)] },
      },
      today,
    );
    const here = known.directory.cards.filter((c) => c.person.places.some((p) => p.row.document_id === 'minutes'));
    return here.map((c) => ({
      names: [c.person.name, ...[...c.person.names.keys()].filter((n) => n !== c.person.name)],
      places: placesOf(known, c).map((p) => `${p.path.at(-1)?.name}: ${p.post} ${p.when}`),
    }));
  };

  it('goes on by the name of their family, and is called by their own', () => {
    const post = 'Councilmember';
    const found = text([
      said('Kate Weir', { post }),
      said('Omar Okoro', { post }),
      said('Weir'),
      said('Weir', { post }),
      said('Okoro', { post }),
    ]);
    expect(found.map((p) => p.names)).toEqual([
      ['Kate Weir', 'Weir'],
      ['Omar Okoro', 'Okoro'],
    ]);
  });

  it('is not told by the name of a family two of them have', () => {
    const found = text([said('Kate Weir'), said('Karl Weir'), said('Weir')]);
    expect(found.map((p) => p.names)).toEqual([['Kate Weir'], ['Karl Weir'], ['Weir']]);
  });

  it('is one by however many names of one post, on however many pages', () => {
    const found = text([
      ...['Judge', 'J.', 'JUDGE', 'Judge, dissenting', undefined, 'Judge'].map((post) => said('Okoro', { post })),
      ...['Chief Judge', 'C. J.', 'Chief Judge'].map((post) => said('Weir', { post })),
    ]);
    expect(found).toEqual([
      { names: ['Okoro'], places: ['Larkfield Council: Judge now'] },
      { names: ['Weir'], places: ['Larkfield Council: Chief Judge now'] },
    ]);
  });

  it('is another than whom the text tells from them', () => {
    const units = (team: string) => ['Larkfield', team];
    expect(
      text([
        said('Omar Okoro', { units: units('Sales'), rank: 'Manager' }),
        said('Omar Okoro', { units: units('Operations'), rank: 'Trainee' }),
      ]),
    ).toHaveLength(2);
    // Who held the post before had the same name.
    expect(text([said('Okoro', { post: 'Judge' }), said('Okoro', { post: 'Judge', state: 'past' })])).toHaveLength(2);
    // A word for what somebody is, of no unit, is not held by one after the other.
    const engineer = { units: [], post: 'Engineer' };
    expect(text([said('Okoro', engineer), said('Okoro', { ...engineer, state: 'past' })])).toHaveLength(1);
  });

  it('is of the unit their title tells of, not of the one the text comes from', () => {
    const post = 'Secretary of Trade';
    const found = text([
      said('Kate Weir', { units: ['Department of Trade'], post }),
      said('Weir', { units: ['Department of Trade'], post }),
      said('Weir', { post }),
    ]);
    expect(found).toEqual([{ names: ['Kate Weir', 'Weir'], places: ['Department of Trade: Secretary of Trade now'] }]);
  });

  it('is where they were until the day an order moves them', () => {
    const order = [
      said('Omar Okoro', { units: ['Larkfield', 'Sales'], post: 'Trader', state: 'past' }),
      said('Omar Okoro', { units: ['Larkfield', 'Operations'], post: 'Head of Operations', from: '2027-01-11' }),
    ];
    expect(text(order).map((p) => p.places)).toEqual([['Sales: Trader now', 'Operations: Head of Operations next']]);
    expect(text(order, '2027-01-12').map((p) => p.places)).toEqual([
      ['Operations: Head of Operations now', 'Sales: Trader past'],
    ]);
  });
});

describe('somebody a text only mentions', () => {
  type Told = Partial<Seat> & { about?: string; state?: 'now' | 'past' };
  const known = (person: string, ...told: Told[]) =>
    knownOf({
      article: { seats: told.map((s) => ({ person, units: [], listed: false, row: null, ...s })) },
      staff: { seats: crowd('Larkfield', 'Sales', 12) },
    }).resolved.people.some((p) => p.name === person);

  it('is nobody to look up, where it says what they were and not where', () => {
    expect(known('Omar Okoro', { post: 'Architect', state: 'past' }, { state: 'past' })).toBe(false);
    expect(known('Omar Okoro', {})).toBe(false);
  });

  it('is somebody by a unit, a grade, a number, or what they do today', () => {
    expect(known('Omar Okoro', { post: 'Architect', units: ['Larkfield', 'Design'], state: 'past' })).toBe(true);
    expect(known('Omar Okoro', { rank: 'Manager', state: 'past' })).toBe(true);
    expect(known('Omar Okoro', { phones: ['555-0101'] })).toBe(true);
    expect(known('Omar Okoro', { post: 'Tenant' })).toBe(true);
    expect(known('Omar Okoro', { about: 'keeps the boats' })).toBe(true);
    expect(known('Omar Okoro', { post: 'Architect', state: 'past' }, { post: 'Tenant' })).toBe(true);
  });

  it('is who another source has, with all that is said of them', () => {
    const { people } = knownOf({
      article: {
        seats: [{ person: 'Omar Okoro', units: [], post: 'Architect', state: 'past', listed: false, row: null }],
      },
      staff: { seats: [...crowd('Larkfield', 'Sales', 12), at('Omar Okoro', ['Larkfield', 'Design'])] },
    }).resolved;
    expect(people.filter((p) => p.name === 'Omar Okoro').some((p) => p.places.some((x) => x.unit))).toBe(true);
  });
});

describe('a title without a unit', () => {
  const units = (post: string) =>
    knownOf({
      article: { seats: [{ person: 'Kate Weir', units: [], post, listed: false, row: null }] },
      staff: { seats: [...crowd('Larkfield', 'Sales', 12), at('Omar Okoro', ['Larkfield', 'Payroll'])] },
    }).resolved.units.map((u) => u.name);

  it('is none for being of two words, and tells of one that is known', () => {
    expect(units('Premier ministre').sort()).toEqual(['Larkfield', 'Payroll', 'Sales']);
    expect(units('Payroll Manager').sort()).toEqual(['Larkfield', 'Payroll', 'Sales']);
  });
});

describe('a name spread over its line', () => {
  it('is shown as names are written, and is the one written so elsewhere', () => {
    const others = crowd('가온상사', '영업팀', 8);
    const lead = (name: string) => at(name, ['가온상사', '총무팀'], { post: '팀장' });
    const { resolved } = knownOf({
      preface: { seats: [lead('홍 길 동'), at('마이클 잭슨', ['가온상사', '영업팀']), ...others] },
      list: { seats: [lead('홍길동'), ...others] },
    });
    const names = resolved.people.flatMap((p) => [...p.names.keys()]).filter((n) => /\p{Script=Hangul}/u.test(n));
    expect(names.sort()).toEqual(['마이클 잭슨', '홍길동']);
  });
});

describe('units in English', () => {
  it('are one by several words, unless a list has one part within the other', () => {
    const { units } = people({
      staff: [
        at('Ana Reyes', ['Larkfield', 'Platform Engineering']),
        at('Ben Osei', ['Larkfield', 'Engineering']),
        at('Pia Lund', ['Larkfield Retail', 'Finance']),
        at('Kofi Weir', ['Larkfield Logistics', 'Finance']),
      ],
    });
    expect(units('Platform Engineering')).toEqual(['larkfield>platformengineering']);
    // Every company has a Finance of its own.
    expect(units('Finance').sort()).toEqual(['larkfieldlogistics>finance', 'larkfieldretail>finance']);
  });
});
