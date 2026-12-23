/**
 * Which article a special rule is special to: "제61조의2(사서의 근무정년에 관한 특례)" of a decree changes what an article of
 * its act says of the retirement age of a librarian, and names no article of it, or only the addendum that made it.
 *
 * Whoever asks for the general rule needs both: the act says 50, and until the years the decree names have passed it is
 * less. The heading says what it is special in, and the article that lays that down is the one whose text holds those
 * words, in the same source or in the one it carries out. Where several do and none is headed by them, nothing is said.
 * Pure.
 */
import { normName } from '../util/text.ts';

/** What an article is headed by: the words in the brackets after its number. */
const HEADED = /^제\s*\d+\s*조(?:\s*의\s*\d+)?\s*[(（](.+)[)）]\s*$/;
/** A heading that ends as a special rule's does; what goes before says what it is special in. */
const SPECIAL =
  /^(.{2,60}?)(?:에\s*(?:관한|대한|따른)|의|상)?\s*(?:적용\s*)?(?:특례|예외(?:\s*사유|\s*적용)?|(?:적용\s*)?(?:제외|배제))$/;
/** What Korean sets after a word, the longest first. */
const AFTER = /(?:에\s*(?:관한|대한|따른)|에게|에서|으로|의|에|을|를|과|와|은|는)$/;
/** Words that say nothing of what the rule is about. */
const EMPTY =
  /^(?:관한|대한|따른|적용|규정|훈령|예규|지침|기준|사항|경우|사람|대상|대상자|직무|업무|사유|특별|일부|기타|등|및|또는)$/;
/** One word alone says what is meant only when it is as long as this. */
const ALONE_MIN = 4;
/** More articles than this holding the words: none of them is surely meant. */
const MEANT_MOST = 1;

/** The words an article is headed by, without its number: "사서의 근무정년에 관한 특례". */
export const headingOf = (label: string): string => HEADED.exec(label.trim())?.[1]?.trim() ?? '';

/** The words of what a heading says it is a special rule on, each in normal form; nothing for any other heading. */
export function specialIn(label: string): string[] | undefined {
  const on = SPECIAL.exec(headingOf(label))?.[1];
  if (!on) return undefined;
  const words = [
    ...new Set(
      on
        .split(/[\s·ㆍ･,]+/)
        .map((w) => normName(w.replace(AFTER, '')))
        .filter((w) => w.length >= 2 && !EMPTY.test(w)),
    ),
  ];
  return words.length > 1 || (words[0]?.length ?? 0) >= ALONE_MIN ? words : undefined;
}

/** The article that lays down what the special rule changes: the one headed by its words, or the only one that holds them all. */
export function generalRule(
  words: readonly string[],
  articles: ReadonlyArray<{ key: string; label: string; text: string }>,
): string | undefined {
  const holding = articles
    .filter((a) => !specialIn(a.label))
    .map((a) => ({
      key: a.key.replace(/#\d+$/, ''),
      head: normName(headingOf(a.label)),
      text: normName(a.text),
    }))
    .filter((a) => words.every((w) => a.text.includes(w)));
  const keys = (list: typeof holding) => [...new Set(list.map((a) => a.key))];
  const headed = keys(holding.filter((a) => words.every((w) => a.head.includes(w))));
  if (headed.length) return headed.length <= MEANT_MOST ? headed[0] : undefined;
  const all = keys(holding);
  return all.length <= MEANT_MOST ? all[0] : undefined;
}
