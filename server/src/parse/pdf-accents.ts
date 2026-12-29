/**
 * Letters a PDF builds from two: the accent as a sign of its own, printed over the letter it belongs to.
 *
 * The fonts of older TeX and of some typesetters hold no "ü". The page shows one, and its text says "M¨uller" or
 * "Ko¨ln": a name nobody finds by typing it. Which letter the accent is on is told by where it is printed, over the
 * letter before it or over the one after. An accent that stands over neither, or makes no letter with it ("ρ̂" in a
 * formula, a prime, the degrees of an angle), is left as it is. Pure.
 */
export interface Printed {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const COMBINING: Record<string, string> = {
  '¨': '\u0308',
  '´': '\u0301',
  '`': '\u0300',
  ˆ: '\u0302',
  '˜': '\u0303',
  '˚': '\u030a',
  '¸': '\u0327',
  ˇ: '\u030c',
  '˘': '\u0306',
  '˝': '\u030b',
  '˙': '\u0307',
  '¯': '\u0304',
};
const MARKS = Object.keys(COMBINING).join('');
const ENDS = new RegExp(`[${MARKS}]$`);
const BEGINS = new RegExp(`^[${MARKS}]`);
/** Letters with accents that languages written in Latin letters use: up to here in Unicode. */
const LAST_LETTER = 0x17f;
/** Printed over a letter: the two overlap by this much of the line's height at the least. */
const OVERLAP = 0.08;

/** A letter with an accent on it, where there is such a letter; an i without its dot takes one as an i does. */
function accented(letter: string, mark: string): string | undefined {
  const base = letter === 'ı' ? 'i' : letter === 'ȷ' ? 'j' : letter;
  if (!/^\p{L}$/u.test(base)) return undefined;
  const made = (base + COMBINING[mark]!).normalize('NFC');
  return made.length === 1 && made.charCodeAt(0) <= LAST_LETTER ? made : undefined;
}

/** The runs of a page, in the order they were written, with each accent put on its letter. */
export function accentsOnLetters<T extends Printed>(runs: readonly T[]): T[] {
  const out = runs.map((r) => ({ ...r }));
  const words = out.filter((r) => r.str.trim());
  const level = (a: T, b: T) => Math.abs(a.y - b.y) <= Math.max(a.h, b.h) * 0.5;
  const over = (a: T, b: T) => level(a, b) && b.x > a.x - a.h && a.x + a.w - b.x >= Math.max(a.h, b.h) * OVERLAP;
  for (const [i, run] of words.entries()) {
    const before = words[i - 1];
    if (before && BEGINS.test(run.str) && over(before, run)) {
      const made = accented(before.str.slice(-1), run.str[0]!);
      if (made) {
        before.str = before.str.slice(0, -1) + made;
        run.str = run.str.slice(1).trimStart();
      }
    }
    const next = words[i + 1];
    if (next && ENDS.test(run.str) && over(run, next)) {
      const made = accented(next.str[0]!, run.str.slice(-1));
      if (made) {
        next.str = made + next.str.slice(1);
        run.str = run.str.slice(0, -1);
      }
    }
  }
  return out.filter((r) => r.str);
}
