import { describe, expect, it } from 'vitest';
import { initials } from '../src/people/short.ts';

describe('the first letters of a name', () => {
  it('are of all its words but the small ones', () => {
    expect(initials('IT', ['Information', 'Technology'])).toBe(true);
    expect(initials('R&D', ['Research', 'and', 'Development'])).toBe(true);
  });

  it('are not of a name with a word more or less, nor of one word', () => {
    expect(initials('IT', ['Information', 'Technology', 'Support'])).toBe(false);
    expect(initials('ITS', ['Information', 'Technology'])).toBe(false);
    expect(initials('I', ['Information'])).toBe(false);
  });
});
