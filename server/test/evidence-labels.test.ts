import { describe, expect, it } from 'vitest';
import { namesNothing } from '../src/compile/write/evidence.ts';
import { words } from '../src/content/index.ts';

describe('the name of a passage whose source gives it none', () => {
  it('is kept where there is a second to tell it from, and names nothing where there is not', () => {
    const [one, two] = [words.segment.body(1), words.segment.body(2)];
    expect(namesNothing(one, [one])).toBe(true);
    expect(namesNothing(one, [one, 'Roles', 'Reviews'])).toBe(true);
    expect(namesNothing(one, [one, two])).toBe(false);
    expect(namesNothing('Roles', ['Roles'])).toBe(false);
  });
});
