import { describe, expect, it } from 'vitest';
import { clipped } from '../src/api/wiki.ts';

describe('a source’s summary on the wiki’s front page', () => {
  it('ends at a sentence where whole sentences fill most of the room', () => {
    const text = `${'The guideline sets three levels of assurance for authenticators. '.repeat(5)}It then turns to the lifecycle of each one.`;
    const out = clipped(text)!;
    expect(out.endsWith('authenticators.')).toBe(true);
    expect([...out].length).toBeLessThanOrEqual(240);
  });
  it('else ends at a whole word with "…", never inside one', () => {
    const out = clipped(`Requirements ${'requirements '.repeat(30)}`)!;
    expect(out.endsWith('requirements…')).toBe(true);
  });
  it('is left whole when it fits', () => {
    expect(clipped('Short.')).toBe('Short.');
    expect(clipped(null)).toBeNull();
  });
});
