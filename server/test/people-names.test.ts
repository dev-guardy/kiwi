import { describe, expect, it } from 'vitest';
import { givenNames, inFull, namesIn, namesOf, spoken } from '../src/people/names.ts';

const called = (...names: string[]) => names.map((name) => ({ name, also: [] }));
const forms = new Map([
  ['robert', ['bob', 'rob']],
  ['katherine', ['kate', 'katie']],
]);

describe('how two names are alike', () => {
  const names = namesOf([], forms);
  it.each([
    ['Robert Smith', 'Robert Smith', 'same'],
    ['José Álvarez', 'Jose Alvarez', 'same'],
    ['김 하늘', '김하늘', 'same'],
    ['Kim Minjun', 'Minjun Kim', 'same'],
    ['Yuki F. Patel', 'Yuki Patel', 'middle'],
    ['Bob Smith', 'Robert Smith', 'form'],
    ['Kate F. Weir', 'Katherine Weir', 'form'],
    ['R. Smith', 'Robert Smith', 'initial'],
    ['R. Smith', 'Bob Smith', 'initial'],
    ['S. van der Berg', 'Saar van der Berg', 'initial'],
    ['S. Berg', 'Saar van der Berg', null],
    ['Weir', 'Kate Weir', 'family'],
    ['van der Berg', 'Saar van der Berg', 'family'],
    ['Kate', 'Kate Weir', null],
    // Two of the same family, with second names that differ, or one's own that are no forms of each other.
    ['Yuki F. Patel', 'Yuki G. Patel', null],
    ['Robert Smith', 'Rowan Smith', null],
    ['Robert Smith', 'Robert Smythe', null],
    ['김하늘', '김하은', null],
  ])('%s and %s: %s', (a, b, as) => {
    expect(names.alike(a, b)).toBe(as);
    expect(names.alike(b, a)).toBe(as);
  });

  it('believes a list that says what somebody goes by, for that family alone', () => {
    const told = namesOf([
      { name: 'Haruka Ito', also: ['Hal'] },
      { name: '김유진', also: ['Eugene Kim'] },
      ...called('Haruka Mori'),
    ]);
    expect(told.alike('Hal Ito', 'Haruka Ito')).toBe('form');
    expect(told.alike('Hal Mori', 'Haruka Mori')).toBe(null);
    expect(told.alike('Eugene Kim', '김유진')).toBe('form');
    expect(told.group('Eugene Kim')).toBe(told.group('김유진'));
  });

  it('puts in one group whoever may be one, however far round about', () => {
    const all = namesOf(called('Bob Smith', 'Robert Smith', 'R. Smith', 'Rowan Smith', 'Kate Weir'), forms);
    expect(new Set(['Bob Smith', 'Robert Smith', 'R. Smith'].map(all.group)).size).toBe(1);
    expect(all.group('Kate Weir')).not.toBe(all.group('Bob Smith'));
    expect(all.like('Robert Smith').map((x) => x.name)).toEqual(['Robert Smith', 'Bob Smith', 'R. Smith']);
  });
});

it("tells one's own name from the family's alone", () => {
  expect(['Kate Weir', '김하늘', '김구'].every(inFull)).toBe(true);
  expect(['Weir', 'K. Weir', 'K. F. Weir'].some(inFull)).toBe(false);
});

describe('names in a cell', () => {
  it.each([
    ['Kate Weir / Rob Smith', ['Kate Weir', 'Rob Smith']],
    ['김하늘, 이바다', ['김하늘', '이바다']],
    ['Kate Weir and Rob Smith', ['Kate Weir', 'Rob Smith']],
    ['Smith, Robert', ['Robert Smith']],
    ['김하늘', ['김하늘']],
  ])('%s', (cell, all) => expect(namesIn(cell)).toEqual(all));

  it('are said the way they are spoken', () => {
    expect(spoken('van der Berg, Lena')).toBe('Lena van der Berg');
    expect(spoken('Lena Fry')).toBe('Lena Fry');
  });

  it("are asked about by one's own part of them, initials left out", () => {
    expect(givenNames(['Katherine F. Weir', '김하늘', 'Kate Weir'])).toEqual(['katherine', 'kate']);
  });
});
