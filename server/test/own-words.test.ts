import { describe, expect, it } from 'vitest';
import { phrasesOf, sharesOf } from '../src/drive/own-words.ts';

const written =
  'The night bus turns at the mill because the lower road floods in spring.[@seg_ab12cd] Drivers settled on it themselves, and the timetable came round to them a year later.[@seg_ef34gh]';
const rule = 'Article 9. A route is changed only by the timetable committee, which meets in March and in September.';

describe('what of a source the wiki wrote itself', () => {
  it('is told by its letters, whatever marks of sources either has', () => {
    const saved = written.replaceAll(/\[@\w+\]/g, '[1,2]');
    expect(sharesOf(saved, [written], [])).toEqual({ known: 1, theirs: 1 });
  });

  it('is not what a page copied out of a source', () => {
    const { known, theirs } = sharesOf(rule, [`${written}\n> ${rule}`], [rule]);
    expect(known).toBe(1);
    expect(theirs).toBe(0);
  });

  it('is looked for by stretches from all along it, none of them a mark or a menu', () => {
    const text = Array.from(
      { length: 40 },
      (_, k) =>
        `${'abcdefghijklmnopqrstuvwxyz'.slice(k % 20)}${k + 100}${'zyxwvutsrqponmlkjihgfedcba'.slice(k % 7)} [${k}].`,
    );
    const phrases = phrasesOf(['Home', 'Log in', ...text].join('\n'));
    expect(phrases).toHaveLength(16);
    expect(phrases.join()).not.toMatch(/\[|Home|Log in/);
    for (const p of phrases) expect(text.join('\n')).toContain(p);
  });
});
