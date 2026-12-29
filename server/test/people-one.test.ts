import { describe, expect, it } from 'vitest';
import type { Forms } from '../src/people/names.ts';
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
