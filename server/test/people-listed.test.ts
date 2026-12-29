import { describe, expect, it } from 'vitest';
import { words } from '../src/content/index.ts';
import { LISTED_LEAST, listingsOf, withoutListed } from '../src/people/listed.ts';

/** `n` people of a unit, on one passage. */
const staff = (n: number, units: string[], segment_id = 'seg_a', document_id = 'doc_a') =>
  Array.from({ length: n }, (_, i) => ({ document_id, segment_id, person: `${units.join(' ')} ${i}`, units }));

describe('what a list of people comes to', () => {
  it('counts a unit over the whole list, those of the units below it included, and tells a passage the units it names', () => {
    const listed = listingsOf([
      ...staff(1, ['Finance']),
      ...staff(6, ['Finance', 'Payables']),
      ...staff(3, ['Finance', 'Treasury'], 'seg_b'),
      ...staff(4, ['Sales'], 'seg_b'),
    ]);
    expect(listed.get('seg_a')).toMatchObject({
      here: 7,
      total: 14,
      units: [
        { name: 'Finance', depth: 0, people: 10 },
        { name: 'Payables', depth: 1, people: 6 },
      ],
    });
    expect(listed.get('seg_b')!.units).toEqual([
      { name: 'Finance', depth: 0, people: 10 },
      { name: 'Treasury', depth: 1, people: 3 },
      { name: 'Sales', depth: 0, people: 4 },
    ]);
    expect(listed.get('seg_b')!.people).toHaveLength(7);
  });

  it('counts the head named over the rows of a unit, and nobody else who has a number there', () => {
    const beside = (person: string, units: string[]) => ({ ...staff(1, units)[0]!, person, beside: true });
    const listed = listingsOf([
      ...staff(9, ['Larkfield', 'Group Services', 'People Operations', 'Recruitment']),
      ...staff(4, ['Larkfield', 'Group Services', 'People Operations', 'Training']),
      beside('Amara Ito', ['Group Services', 'People Operations']),
      beside('Susan Novak', ['Finance']),
      beside('Larkfield Group Services People Operations Training 0', ['Group Services', 'People Operations']),
    ]).get('seg_a')!;
    expect(listed).toMatchObject({ total: 14, here: 14, tops: 2, under: false });
    expect(listed.units.map((u) => [u.name, u.people])).toEqual([
      ['Larkfield', 14],
      ['Group Services', 14],
      ['People Operations', 14],
      ['Recruitment', 9],
      ['Training', 4],
    ]);
    // Her line has a head to tell of, and is left to be told.
    expect(listed.people).not.toContain('Amara Ito');
  });

  it('is told of no list of a few, and of a long one by its larger units', () => {
    expect(listingsOf(staff(LISTED_LEAST - 1, ['Finance'])).size).toBe(0);
    const many = Array.from({ length: 90 }, (_, i) => staff(1, [`Office ${i % 9}`, `Team ${i}`])).flat();
    const { units } = listingsOf(many).get('seg_a')!;
    expect(units).toHaveLength(60);
    expect(units.filter((u) => u.depth === 0)).toHaveLength(9);
  });

  it('says so where the list does not tell which unit is under which', () => {
    const tell = (l: ReturnType<typeof listingsOf>) => words.parse.listed(l.get('seg_a')!);
    expect(tell(listingsOf([...staff(1, ['Finance']), ...staff(14, ['Payables'])]))).toMatch(/목록에 없음/);
    expect(tell(listingsOf([...staff(1, ['Finance']), ...staff(14, ['Finance', 'Payables'])]))).not.toMatch(/없음/);
  });

  it('leaves a passage what is no line of a person', () => {
    const text = '| Walsh | Vera | Director |\n| Novak | Susan | Clerk |\nThe desk is staffed from 08:00.';
    expect(withoutListed(text, ['Vera Walsh', 'Susan Novak'])).toBe('The desk is staffed from 08:00.');
    expect(withoutListed(text, undefined)).toBe(text);
  });
});
