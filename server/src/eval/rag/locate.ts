/**
 * Finding quoted words in a text again. A model asked to copy the words that give an answer copies
 * them faithfully but not always with the text's spacing (a line break for a space, two spaces for
 * one), so a quote is looked for as written first and then with spacing read loosely. Pure.
 */
import { MIDDLE_DOTS } from '../../util/text.ts';

/** Fewer letters and digits than this are too few to look for without their punctuation: they would be found anywhere. */
const LEAST_LETTERS = 8;

/** `text` reduced by `keep` (a character to what stands for it, or to nothing), with where each kept character stood. */
function reduced(text: string, keep: (ch: string, before: string) => string): { text: string; at: number[] } {
  const at: number[] = [];
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const k = keep(text[i]!, out);
    for (const ch of k) {
      out += ch;
      at.push(i);
    }
  }
  return { text: out, at };
}

/** Runs of spacing as one space. */
const spaced = (ch: string, before: string) => (/\s/.test(ch) ? (before && !before.endsWith(' ') ? ' ' : '') : ch);
/** Letters and digits alone, in their compatibility form and lower case: "１회" and "1회", "ＲＤ-200" and "rd200" are the same words. (Two middle dots are letters to Unicode: util/text.ts.) */
const lettered = (ch: string) =>
  [...ch.replace(MIDDLE_DOTS, '').normalize('NFKC').toLowerCase()].filter((c) => /[\p{L}\p{N}]/u.test(c)).join('');

/**
 * Where `quote` stands in `text`: as written; or with its spacing read loosely; or, for a quote long
 * enough to be told by its letters and digits alone, with its punctuation read loosely too (a middle
 * dot for another, a straight quote for a curved one, the bars of a table row left out).
 */
export function locate(text: string, quote: string): { start: number; end: number } | undefined {
  const q = quote.trim();
  if (!q) return undefined;
  const exact = text.indexOf(q);
  if (exact !== -1) return { start: exact, end: exact + q.length };
  for (const keep of [spaced, lettered]) {
    const t = reduced(text, keep);
    const wanted = reduced(q, keep).text.trim();
    if (!wanted || (keep === lettered && wanted.length < LEAST_LETTERS)) continue;
    const found = t.text.indexOf(wanted);
    if (found !== -1) return { start: t.at[found]!, end: t.at[found + wanted.length - 1]! + 1 };
  }
  return undefined;
}
