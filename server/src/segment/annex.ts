/**
 * The appendices of a regulation ("별표 1", "별지 제3호서식"): what opens one, what only speaks of one, and what a
 * source has of one but its name.
 *
 * The national law database exports a law with the titles of its appendices listed at its end, and each appendix in a
 * file of its own. Read as it stands, such a list is ten appendices of one line each: whoever asked for one was given
 * its title as if that were all it said, and pages were written that say of a table only that there is one. A title
 * with nothing under it is kept, since it tells what there is, and is told apart (`onlyNamed`), so that search says
 * the text is not in the file (search/place-found.ts), no page is written from it (compile/plan.ts), and an
 * administrator sees what to add (search/linked.ts, untold). Pure.
 */

/** What an appendix opens with, with or without brackets. */
export const APPENDIX =
  /^[[［【<〈]?\s*(별표|별지|별첨|서식|붙임)\s*(?:제?\s*(\d+)\s*호?(?:\s*의\s*(\d+))?)?\s*(?:서식)?\s*[\]］】>〉]?/;

/** What follows the name of an appendix in a sentence about it: a particle, "중", or a number within it. */
const SPOKEN_OF =
  /^(?:\s*(?:중|의|을|를|과|와|부터|까지|에)(?=[\s“"‘'「])|\s*제\s*\d+\s*호[^\n]{0,24}?(?:중|란|을|를|의|삭제))/;

/**
 * Whether a line that begins with the name of an appendix is a sentence about it and not its title: an addendum amends
 * the appendices of this law and of others ("[별표 1]의 사서란을 다음과 같이 한다", "별표 6을 삭제한다"), and its
 * lines begin as an appendix does. Taken for one, an amendment made in 1993 stood in the place of the appendix in force.
 */
export function speaksOfAnnex(line: string): boolean {
  const name = APPENDIX.exec(line);
  return !!name && SPOKEN_OF.test(line.slice(name[0].length));
}

const DELETED = /^\s*[<〈［[(（]?\s*삭\s*제/;

/** Whether a passage is the title of an appendix and nothing else. A deleted one has nothing more to say, and is not one. */
export function onlyNamed(text: string): boolean {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length !== 1) return false;
  const name = APPENDIX.exec(lines[0]!);
  if (!name?.[2]) return false;
  const title = lines[0]!.slice(name[0].length);
  return /[가-힣A-Za-z]{2}/.test(title) && !DELETED.test(title) && !SPOKEN_OF.test(title) && !/[.。]$/.test(title);
}

const ANNEX_KEY = /^(별표|별지|별첨|서식|붙임)/;
/** Whether a passage's key is an appendix's. */
export const isAnnexKey = (key: string): boolean => ANNEX_KEY.test(key);

/**
 * The keys of a source's appendices as they are given now, for passages cut before a sentence of an addendum was told
 * from an appendix's title: the sentence is the addendum's, and the appendix in force has its number to itself. Only
 * the keys that change, by the passage's place. The passages stay as they were cut until the file is read again.
 */
export function annexKeys(
  passages: ReadonlyArray<{ ordinal: number; key: string; text: string }>,
): Map<number, string> {
  const out = new Map<number, string>();
  const seen = new Map<string, number>();
  let last: { from: string; to: string } | undefined;
  for (const p of [...passages].sort((a, b) => a.ordinal - b.ordinal)) {
    if (!isAnnexKey(p.key)) continue;
    const part = /#\d+$/.exec(p.key)?.[0] ?? '';
    const whole = p.key.slice(0, p.key.length - part.length);
    // The parts of a long appendix go by what its first one is.
    if (!last || last.from !== whole || part === '#1' || !part) {
      const base = whole.replace(/ \(\d+\)$/, '');
      if (speaksOfAnnex(p.text.trimStart())) last = { from: whole, to: `부칙 ${whole}` };
      else {
        const n = (seen.get(base) ?? 0) + 1;
        seen.set(base, n);
        last = { from: whole, to: n === 1 ? base : `${base} (${n})` };
      }
    }
    if (last.to !== whole) out.set(p.ordinal, last.to + part);
  }
  return out;
}
