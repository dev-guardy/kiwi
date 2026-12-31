/**
 * When a source spoke is said once. A post written from old replies has to say how old they are, and the check adds the
 * year where a sentence rests on one and does not (compile/write/dated.ts). It weighs a post sentence by sentence, and a
 * paragraph came back with "In a reply of 2019" before each of its sentences: true every time, and read by nobody. Once
 * is for each paragraph where a post also rests on what holds today, and for the post where all of it is of that year.
 */

import { citedIds } from '../compile/markup.ts';
import { setCites } from '../compile/write/lines.ts';
import { aside } from '../util/code.ts';
import { MARKER, sentencesOf } from './sentences.ts';

const YEAR = /(?<!\d)(?:19|20)\d{2}(?!\d)/g;
const YEAR_IN = /(?<!\d)(?:19|20)\d{2}(?!\d)/;
/** What stands before a sentence to say when its source spoke, whole up to where the sentence begins. */
const BEFORE = [
  /^(?<turn>(?:하지만|그러나|다만|반면에?|또한?|그리고),?\s*)?(?<year>(?:19|20)\d{2})년(?:\s?\d{1,2}월(?:\s?\d{1,2}일)?)?(?:\s당시|(?:[^,.0-9]{0,24}?\s)?(?:답변|회신|해석|자문|법률자문|보고서|질의회신)에\s(?:따르면|의하면)),?\s+(?=\S)/u,
  /^(?:according to|in|as of) (?:(?:a|an|the|its|their) )?(?:[a-z]+ ){0,4}(?:(?:of|from|in|dated) )?(?<year>(?:19|20)\d{2})(?: [a-z]+)?, (?=\S)/i,
];
/** Whose words they are put before the word a sentence turns on: "2019년 답변에 따르면, 다만 …". */
const TURNS = /^([^,.]{2,60}?(?:에 따르면|에 의하면)),?\s+(하지만|그러나|다만|반면에?|또한|그리고|따라서),?\s+(?=\S)/u;
/** The same in the midst of a sentence. */
const AMID = /(?<=\s|^)((?:19|20)\d{2})년\s당시\s+(?=\S)/gu;

/**
 * A text that says of each paragraph once when its source spoke: a sentence that begins with the year the one before it
 * gave, and gives no other year in between, begins with what it says; and one that turns on what came before begins
 * with the word it turns on. `throughout` is for a text whose every source spoke in one year: it says so once. Pure.
 */
export function datedOnce(text: string, throughout = false): string {
  const code = aside(text);
  let before: string | undefined;
  // In a text of one year, another in an example ("from 1 March 2025") is no other source's.
  const ever = new Set<string>();
  const lines = code.text.split('\n').map((line) => {
    if (/^\s*(?:#|>|\||\{\{)/.test(line)) return line;
    const prefix = MARKER.exec(line)?.[1] ?? '';
    const sentences = sentencesOf(line.slice(prefix.length));
    let last = throughout ? before : undefined;
    const out = sentences.map((sentence) => {
      const s = sentence.replace(TURNS, '$2 $1, ');
      let next = s;
      const m = BEFORE.map((r) => r.exec(s)).find((x) => x);
      if (m && (m.groups?.year === last || (throughout && ever.has(m.groups?.year ?? '')))) {
        const rest = `${m.groups?.turn ?? ''}${s.slice(m[0].length)}`;
        next = /^[a-z]/.test(rest) ? rest[0]!.toUpperCase() + rest.slice(1) : rest;
      }
      let seen = last;
      next = next.replace(AMID, (whole, year: string) => {
        if (year === seen) return '';
        seen = year;
        return whole;
      });
      const years = s.replace(/\[@[a-z0-9_]+\]/g, '').match(YEAR);
      if (years) last = years.at(-1);
      for (const y of years ?? []) ever.add(y);
      return next;
    });
    before = last;
    return out.some((s, i) => s !== sentences[i]) ? prefix + out.join(' ') : line;
  });
  return code.back(lines.join('\n'));
}

/** Who said it when, set before what a sentence says and made its subject: "2015년 답변은 …라고 보았다", "A reply of 2015 held that …". */
const SAYS = [
  /^(?:(?:19|20)\d{2})년[^,.]{0,30}?(?:은|는|이|가)\s+(?=\S)/u,
  /^(?:the|a|an|its|their)\s[^,.]{0,40}?(?<!\d)(?:19|20)\d{2}(?!\d)[^,.]{0,20}?\s(?:held|holds|found|finds|said|says|states?|stated|noted|notes)\s(?:that\s)?(?=\S)/i,
];
const wordsOf = (s: string) =>
  s
    .replace(/\[@[a-z0-9_]+\]/g, '')
    .replace(/[.!?]+\s*$/, '')
    .trim()
    .split(/\s+/);
/** Letters a word may end otherwise in, once whose words they are stands before it: "제3조는" is "제3조가", "있다" is "있다고". */
const OTHER_END = 2;

/** Whether two words are one but for a particle or an ending. */
function sameWord(a: string, b: string): boolean {
  if (a.toLowerCase() === b.toLowerCase()) return true;
  let same = 0;
  while (same < Math.min(a.length, b.length) && a[same] === b[same]) same++;
  return same > 0 && a.length - same <= 1 && b.length - same <= OTHER_END;
}

/** Whether `now` is `was` with nothing added but whose words of what year they are. Pure. */
export function onlyDated(was: string, now: string): boolean {
  const lead = [...BEFORE, ...SAYS].map((r) => r.exec(now)).find((m) => m);
  if (!lead || YEAR_IN.test(was)) return false;
  const [a, b] = [wordsOf(was), wordsOf(`${lead.groups?.turn ?? ''}${now.slice(lead[0].length)}`)];
  // "…라고 보았다", "…한다고 판단하였다": a word or two at the end say whose view it is.
  if (b.length < a.length || b.length > a.length + 2) return false;
  return a.every((w, i) => sameWord(w, b[i]!) || (i === a.length - 1 && sameWord(w.replace(/이?다$/, ''), b[i]!)));
}

/**
 * The check's lines, with a sentence it only gave a year given back as it was written where the year stands already
 * under the same heading, or anywhere before it in a text whose every source spoke in one year (`throughout`). Asked
 * for the year once in a section, the model that checks puts it to sentence after sentence. Pure.
 */
export function undated(
  written: readonly string[],
  checked: ReadonlyArray<string | null>,
  throughout: boolean,
): Array<string | null> {
  let said = new Set<string>();
  return checked.map((now, i) => {
    if (!now) return now;
    if (/^#{1,6}\s/.test(now) && !throughout) said = new Set();
    const years = now.replace(/\[@[a-z0-9_]+\]/g, '').match(YEAR) ?? [];
    const known = years.length > 0 && years.every((y) => said.has(y));
    for (const y of years) said.add(y);
    return known && now !== written[i] && onlyDated(written[i]!, now) ? setCites(written[i]!, citedIds(now)) : now;
  });
}
