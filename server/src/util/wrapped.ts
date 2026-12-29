/** Lines of a Latin text put together again where a break cut a word. Pure. */

/** What is written with a hyphen before any word: "self-employed", "all-inclusive". */
const HYPHENED = /^(?:self|all|well|quasi|cross)$/i;
/** What opens a word and is seldom one half of a word with a hyphen, though it may be a word of its own: "in-" + "competent". */
const OPENS_WORD = /^(?:in|re|un|dis|con|com|de|im|en|per|ad|be|ac|ap|ob)$/i;

/**
 * Two lines of a wrapped paragraph as one text. A Latin word a line broke at its end was given a hyphen by the
 * typesetter, or had one of its own: what the document writes elsewhere tells which ("har-" + "bour", as it writes
 * "harbour"; "high-" + "level", as it writes "high-level", or both on their own), and a half that is no word was cut.
 * Left in, "har-bour lights" is not found by who looks for "harbour".
 */
export function joinWrapped(prev: string, next: string, glue: '' | ' ', writes: (word: string) => boolean): string {
  const left = /(?<=^|[\s("“‘[/—–])((?:\p{Script=Latin}+-)*\p{Script=Latin}+)[-\u00AD]$/u.exec(prev)?.[1];
  const right = /^(?:\p{Ll}+|\p{Lu}{2,})(?=$|[^\p{L}\p{N}])/u.exec(next)?.[0];
  if (glue || !left || !right || (/^\p{Lu}/u.test(right) && !/^[\p{Lu}-]+$/u.test(left))) return prev + glue + next;
  // A heading in capitals has its words from the text under it.
  const known = (w: string) => {
    const low = w.toLowerCase();
    return writes(w) || writes(low) || writes(low[0]!.toUpperCase() + low.slice(1));
  };
  const own =
    known(`${left}-${right}`) ||
    (!known(left + right) && (HYPHENED.test(left) || (!OPENS_WORD.test(left) && known(left) && known(right))));
  return own && !prev.endsWith('\u00AD') ? prev + next : prev.slice(0, -1) + next;
}
