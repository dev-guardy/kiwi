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
 */

/** Length of the stretch at the end of the reply that is looked for again, spacing evened out. */
export const REPEAT_PROBE = 500;
/** How many times the stretch must occur in the recent text for the reply to be looping. */
export const REPEAT_TIMES = 3;
/** How far back the stretch is looked for, in characters, spacing evened out. */
export const REPEAT_WINDOW = 4000;

/** Whether `text` currently ends in a loop. */
export function repeating(text: string, probe = REPEAT_PROBE, times = REPEAT_TIMES, window = REPEAT_WINDOW): boolean {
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
