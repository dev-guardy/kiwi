/**
 * A reply going round in circles, told while it is being generated.
 *
 * A model asked to compare long runs of numbers sometimes settles into a loop ("5.7, 6.4가 아니라
 * 5.7, 6.4가 아님. 5.7, 6.4가 아니라 …") and writes it until the token limit, which costs the
 * whole limit and yields nothing usable. A reply in that state ends with the same stretch of text
 * several times over, so the stretch at its end is looked for in what came just before it.
 *
 * A sound reply repeats a good deal too, and the stretch must be long enough not to be taken for
 * a loop. A list of verdicts repeats its keys and indentation for every entry ("verdict": "ok",
 * "kind": "fact", "problem": null, "quotes": …), and when one passage supports several lines in a
 * row, the same quotation and the same reason come back with them: in a reply of the verifier,
 * what differs from one entry to the next can be a line number alone. So spacing is evened out
 * first (indentation is not content), and the stretch is longer than such an entry: 500
 * characters, found three times in the last 4,000. A loop is then stopped after about a thousand
 * tokens of it rather than at the limit.
 *
 * A reply can also settle on one mark: the verifier, quoting a line of a table of contents, wrote its leader dots
 * ("···") until the limit, thousands of them. Five hundred characters of one mark, spaces aside, are that and nothing
 * else; a table's rule ("|---|---|") is two marks and is let be.
 *
 * Or on nothing at all: a form filled in and its last string never closed, line break after line break ("\n\n\n…", as
 * characters or as JSON writes them) until the limit. No reply has six hundred characters of blank in it.
 */

/** Length of the stretch at the end of the reply that is looked for again, spacing evened out. */
export const REPEAT_PROBE = 500;
/** How many times the stretch must occur in the recent text for the reply to be looping. */
export const REPEAT_TIMES = 3;
/** How far back the stretch is looked for, in characters, spacing evened out. */
export const REPEAT_WINDOW = 4000;

/** How long a run of blanks at the end of the reply is a loop of them: longer than any indentation or padding. */
const BLANK_RUN = 600;
/** Blanks at the end of a text, as they are or as JSON writes them; the last of these may be only half there. */
const BLANKS = /(?:\\+[nrt]|\s)+\\*$/;

/** Whether `text` currently ends in a loop. */
export function repeating(text: string, probe = REPEAT_PROBE, times = REPEAT_TIMES, window = REPEAT_WINDOW): boolean {
  if ((BLANKS.exec(text.slice(-BLANK_RUN * 2))?.[0].length ?? 0) >= BLANK_RUN) return true;
  const recent = text
    .slice(-window * 3)
    .replace(/\s+/g, ' ')
    .slice(-window);
  if (recent.length < probe * times) return false;
  const tail = recent.slice(-probe);
  if (tail.length >= probe && new Set(tail.replace(/ /g, '')).size === 1) return true;
  // A stretch of two characters (a table's rule, dashes and spaces) is padding, not a loop of words.
  if (new Set(tail).size < 3) return false;
  let n = 0;
  for (let at = recent.indexOf(tail); at !== -1; at = recent.indexOf(tail, at + 1)) if (++n >= times) return true;
  return false;
}

/** The longest stretch looked for as what a loop repeats, and the shortest run of it that is one. */
const LOOP_UNIT = 1200;
const LOOP_RUN = 400;

/** What a reply said before the loop it ends in: the text up to the first time round, without the blanks before it. Pure. */
export function beforeLoop(text: string): string {
  for (let unit = 1; unit <= Math.min(LOOP_UNIT, text.length / 2); unit++) {
    let from = text.length - unit;
    while (from > 0 && text[from - 1] === text[from - 1 + unit]) from--;
    if (text.length - unit - from >= Math.max(LOOP_RUN, unit)) return text.slice(0, from + unit).replace(BLANKS, '');
  }
  return text.replace(BLANKS, '');
}
