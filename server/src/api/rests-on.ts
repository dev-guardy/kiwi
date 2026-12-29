/**
 * The sources a short answer rests on, where it names none.
 *
 * A count is told to the model beside the passages and not as one of them, and it is told to number passages alone: "The
 * year with the most was 2015, with three" came with no source, or with the name of the part it was told in. Other
 * answers of one sentence now and then forget theirs. A reader who wants to see for themselves is then given nothing to
 * open, though it is known what was counted, and which passage has the sentence.
 */

import { support } from '../compile/amend.ts';
import { figureCheck } from '../compile/stated.ts';

/** Longer than this an answer has sentences of several sources, and one number at its end would be taken for all of them. */
const SHORT = 400;
/** How much of what an answer says a passage has to hold to be what it was written from. */
const HELD = 0.6;
/** Of the sources of a count, so many are named: they are all under the answer. */
const COUNTED = 2;

const NUMBERED = /\[\d+\]/;
const numbersIn = (text: string): string[] => text.replace(/(?<=\d),(?=\d{3})/g, '').match(/\d+/g) ?? [];
/** Whether each number stands there as it is, a single digit too: "5권" is no source for "7권". */
const hasNumbers = (passage: string, text: string): boolean => {
  const there = new Set(numbersIn(passage));
  return numbersIn(text).every((n) => there.has(n));
};

export const marksOf = (numbers: readonly number[]): string =>
  numbers
    .slice(0, COUNTED)
    .map((n) => `[${n}]`)
    .join('');

/** The marks to set at the end of an answer; none where it has its own, is long, or nothing bears it out. Pure. */
export function restsOn(answer: string, passages: readonly string[], counted: readonly number[]): string {
  const text = answer.trim();
  if (!text || text.length > SHORT || NUMBERED.test(text)) return '';
  const best = passages
    .map((passage) => ({
      n: Number(/^\[(\d+)\]/.exec(passage)?.[1]),
      held: figureCheck([passage], [])(text).length || !hasNumbers(passage, text) ? 0 : support(text, passage),
    }))
    .filter((x) => x.n && x.held >= HELD)
    .sort((a, b) => b.held - a.held)[0];
  if (counted.length && !best) return marksOf(counted);
  return best ? marksOf([best.n]) : '';
}
