/**
 * Sentences as the agents' words are weighed and put right: a paragraph's sentences, each with the citations that
 * follow it, and a list item's marker apart from them.
 */

/** A list item's marker, with the space after it. */
export const MARKER = /^(\s*(?:[-*+]|\d{1,2}[.)])\s+)/;
/** Marks that may close a sentence after its stop. */
const CLOSING = `'"’”」』)）`;
const OPENING_PAIRS: Record<string, string> = { '‘': '’', '“': '”', '「': '」', '『': '』', '(': ')', '（': '）' };
/** Words a stop ends without ending the sentence. */
const ABBREVIATION = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|cf|no|art|sec|approx|mr|ms|dr|st|fig|p|pp)$/i;

/**
 * The sentences of a paragraph, each with the citations that follow it. A stop inside quotes or brackets, a number's
 * point, a dotted date ("2024. 10. 30.") and an ellipsis end nothing. Pure.
 */
export function sentencesOf(text: string): string[] {
  // Straight quotes are followed only where they pair up: an apostrophe ("don't") would hide every stop after it.
  const straight = (text.match(/'/g)?.length ?? 0) % 2 === 0 && (text.match(/"/g)?.length ?? 0) % 2 === 0;
  // Pairs are followed only where they close: an unclosed bracket would likewise hide every stop after it.
  const count = (c: string) => text.split(c).length - 1;
  const pairs = Object.fromEntries(Object.entries(OPENING_PAIRS).filter(([o, c]) => count(o) === count(c)));
  const out: string[] = [];
  const open: string[] = [];
  let inSingle = false;
  let inDouble = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (text.startsWith('[[', i)) {
      open.push(']]');
      i++;
      continue;
    }
    if (open.length && text.startsWith(open[open.length - 1]!, i)) {
      i += open.pop()!.length - 1;
      continue;
    }
    if (pairs[ch]) {
      open.push(pairs[ch]);
      continue;
    }
    if (straight && ch === "'") inSingle = !inSingle;
    if (straight && ch === '"') inDouble = !inDouble;
    if (!'.!?。！？'.includes(ch) || open.length || inSingle || inDouble) continue;
    if (ch === '.' && (text[i + 1] === '.' || text[i - 1] === '.')) continue;
    if (ch === '.' && /\d/.test(text[i - 1] ?? '') && /^\s*\d/.test(text.slice(i + 1))) continue;
    // The last dot of a dotted date ("2024. 10. 30.") closes the date, not the sentence.
    if (ch === '.' && /\d{2,4}\.\s?\d{1,2}\.\s?\d{1,2}$/.test(text.slice(Math.max(0, i - 14), i))) continue;
    if (ch === '.' && ABBREVIATION.test(text.slice(Math.max(0, i - 8), i))) continue;
    let j = i + 1;
    while (j < text.length && CLOSING.includes(text[j]!)) j++;
    const marks = /^(?:\[@[a-z0-9_]+\])+/.exec(text.slice(j));
    if (marks) j += marks[0].length;
    const space = /^\s+/.exec(text.slice(j));
    if (!space || j + space[0].length >= text.length) continue;
    out.push(text.slice(start, j).trim());
    start = j + space[0].length;
    i = start - 1;
  }
  const rest = text.slice(start).trim();
  if (rest) out.push(rest);
  return out;
}

/**
 * A comment named by its number ("댓글 #2의 지적", "#2 says"), as the comments were numbered for the model: no reader
 * sees those numbers. The number named first, and the words without it. Pure.
 */
export function unnumbered(text: string): { n: number | null; text: string } {
  const m = /#(\d{1,2})(?!\d)/.exec(text);
  if (!m) return { n: null, text };
  const out = text
    .replace(
      /(?:댓글\s*|comment\s*)?#\d{1,2}(?!\d)(?:\s*번)?(?:\s*댓글)?(?:\s*(?:님의|님이|님은|님|의|에서|에|이|가|은|는|에서의))?(?=[\s,.]|$)\s*/gi,
      '',
    )
    .replace(/^[\s,.]+/, '')
    .trim();
  return { n: Number(m[1]), text: out };
}

/** A name as an address may carry it: one to three words, before "님". */
const NAME = '[가-힣A-Za-z]+(?: [가-힣A-Za-z]+){0,2}';

/**
 * Addresses to someone by a name nobody here has, taken out ("혜진님, …", "예비군중대장님, …", "답변님의 지적처럼"): an
 * agent addresses only those whose names it was given (`known`), and a model that was given none makes one up. A
 * vocative at the start of a sentence goes; "X님의 말씀" becomes "앞선 말씀". Pure.
 */
export function unaddressed(text: string, known: readonly string[]): string {
  const ok = new Set(known.flatMap((n) => [n.trim(), n.replace(/\s+/g, '')]));
  // The words before "님" may start before the name: a name is known where the last one, two or three are one.
  const knownTail = (words: string) => {
    const w = words.trim().split(/\s+/);
    return w.some((_, i) => ok.has(w.slice(i).join(' ')) || ok.has(w.slice(i).join('')));
  };
  return (
    text
      .replace(
        new RegExp(String.raw`(^|[.!?]\s+|\n)(${NAME}) ?님(?:[,!]|,? 안녕하세요[.!]?)\s*`, 'g'),
        (m, lead: string, name: string) => (knownTail(name) ? m : lead),
      )
      .replace(
        new RegExp(`(${NAME}) ?님의? (답변|답|말씀|지적|질문|설명|의견)`, 'g'),
        (m, name: string, what: string) => {
          if (knownTail(name)) return m;
          // The made-up name is the last word; the words before it are the sentence's own.
          const before = name.trim().split(/\s+/).slice(0, -1).join(' ');
          return `${before ? `${before} ` : ''}앞선 ${what}`;
        },
      )
      // An honorific left with no name before it ("감사해요, 님."): a name the model was not given, or one taken out.
      .replace(/(^|[.!?]\s+|\n)님,?\s*/g, '$1')
      .replace(/,\s*님(?=[.!?])/g, '')
  );
}
