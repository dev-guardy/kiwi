/**
 * Values of one thing at different times that a line gives as if they held side by side.
 *
 * "외국인 지분율은 53.0% 또는 53.47%이다": three reports of February, April and July each give the share of their day, and
 * the page across them gave all three as alternatives, or as the ends of a range, and none with its date. Nothing in the
 * line is untrue to its passages, so neither the figures' check nor the verifier found fault with it. Code can tell: the
 * two values stand in passages of different dates, and neither passage has the other's.
 */
import { numberHaystack, sentencesOf } from '../markup.ts';
import { CITE, inText, isTableRow } from './lines.ts';

/** Two values joined as alternatives or as the ends of a range: "53.0% 또는 53.47%", "164,800원(또는 173,800원)", "2.1~2.4". */
const SIDE_BY_SIDE =
  /(?<![\d.,])(\d[\d,]*(?:\.\d+)?)\s?[%\p{L}]{0,8}\s?\(?\s?(?:또는|혹은|내지|or|~|∼|–)\s?(\d[\d,]*(?:\.\d+)?)/gu;

/** The values of a line that stand so, each with the date of the source it is from; none is the usual answer. Pure. */
export function valuesOfDates(
  text: string,
  cited: ReadonlyArray<{ text: string; issued: string | null }>,
): Array<{ value: string; issued: string }> {
  const dated = cited.filter((c): c is { text: string; issued: string } => !!c.issued);
  if (new Set(dated.map((c) => c.issued)).size < 2) return [];
  const passages = dated.map((c) => ({ issued: c.issued, text: numberHaystack([c.text]) }));
  const out = new Map<string, string>();
  for (const m of text.matchAll(SIDE_BY_SIDE)) {
    const [a, b] = [m[1]!, m[2]!].map((value) => ({
      value,
      from: passages.filter((p) => inText(value.replace(/,/g, ''), p.text)),
    }));
    if (!a?.from.length || !b?.from.length) continue;
    if (a.from.some((p) => b.from.includes(p)) || a.from.some((p) => b.from.some((q) => q.issued === p.issued)))
      continue;
    for (const v of [a, b]) out.set(v.value, v.from[0]!.issued);
  }
  return [...out].map(([value, issued]) => ({ value, issued }));
}

const HEADING = /^#{1,6}\s/;
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,2}[.)])\s/;
const YEAR = /(?<!\d)(?:19|20)\d{2}(?!\d)/;

/** A sentence that rests on what was said years ago and does not say so: the year, and its opening words. */
export interface Undated {
  year: string;
  words: string;
}

/** The first sentence of a text that rests on such passages alone, unless the text gives a year. `saidIn` is the year of a sentence's passages. */
function undatedIn(
  sentences: readonly string[],
  saidIn: (sentence: string) => string | undefined,
): Undated | 'told' | null {
  for (const s of sentences) {
    const year = saidIn(s);
    if (!year) continue;
    const words = s.replace(CITE, '').trim();
    return YEAR.test(words) ? 'told' : { year, words: words.split(/\s+/).slice(0, 4).join(' ') };
  }
  return null;
}

/**
 * The lines that rest on what was said years ago and stand in a section that has not said when: the first such line of
 * each section, by its place.
 *
 * "Ten days may be allowed": a reply ten years old repeated the guideline of its time, and the page had it as the rule.
 * The line is true to its passage, so the verifier passed it. One year is enough for a section that rests on such
 * passages; every line with its year is a page nobody reads. A row of a table and an item of a list are let be: the
 * sentence above them is where it is said.
 */
export function yearsUnsaid(
  lines: readonly string[],
  saidIn: (sentence: string) => string | undefined,
): Map<number, Undated> {
  const out = new Map<number, Undated>();
  let told = false;
  lines.forEach((line, i) => {
    if (HEADING.test(line)) {
      told = false;
      return;
    }
    if (told || isTableRow(line) || LIST_ITEM.test(line)) return;
    const found = undatedIn(sentencesOf(line), saidIn);
    if (!found) return;
    told = true;
    if (found !== 'told') out.set(i, found);
  });
  return out;
}

/** The same of a lead. Its first sentence says what the thing is, and is let be: "According to a reply of 2018, leave is …" defines nothing. */
export function leadUndated(lead: string, saidIn: (sentence: string) => string | undefined): Undated | undefined {
  const found = undatedIn(sentencesOf(lead).slice(1), saidIn);
  return found && found !== 'told' ? found : undefined;
}
