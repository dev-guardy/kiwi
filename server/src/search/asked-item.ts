/**
 * The item of a list a question describes, with the sentence it stands under.
 *
 * "The duty ends at 36. However, for any of the following it ends at 38: …" and under it, seventh, the case that was
 * asked about. A model reads the first sentence, finds the case nowhere near it, and answers 36, four times of four. The
 * sentence an item hangs from is known to whoever reads the marks of the list (util/items.ts). Told only of an item the
 * question says most of, and only where the text has something else to say as well: another list, or a rule the list is
 * the exception to. Pure.
 */
import { ANNOUNCES, linesAbove, overLine, saidAgain } from '../util/items.ts';
import { bigrams, normName } from '../util/text.ts';

export interface ItemAsked {
  item: string;
  /** The sentence that announces its list. */
  under: string;
}

/** How much of an item a question says at least, for the question to be about it; and by how much more than of any other. */
const SAID_LEAST = 0.6;
const SAID_MORE = 0.1;
/** An item of fewer letters names a thing the question may name for another reason ("입찰참가자격 제한기간"). */
const ITEM_LEAST = 14;

/** Its number, the articles it names and what it was amended by: nobody says them. */
const UNSAID =
  /^\s*(?:[①-⑳]|\(?[\p{L}\d]{1,3}[.)])\s*|[(（<][^()（）<>]*[)）>]|(?:법|영|규칙)?\s*제\s?\d+\s?(?:조|항|호)(?:의\s?\d+)?(?:부터|까지|및|또는|,|ㆍ|·|에\s*따른|에\s*따라|의|\s)*/gu;

/** The sentence of a line that a list hangs from: the last that announces one. */
function announcing(line: string): string {
  const said = line
    .trim()
    .replace(/^(?:제\s?\d+\s?조(?:의\s?\d+)?\s*(?:[(（][^()（）]*[)）])?\s*)?[①-⑳]?\s*/u, '')
    .replace(/<[^<>]*>/g, '')
    .split(/(?<=(?:다|[a-z)])\.)\s+/);
  return (said.filter((s) => ANNOUNCES.test(s)).at(-1) ?? said.at(-1)!).trim();
}

export function itemAsked(text: string, asked: string): ItemAsked | undefined {
  const lines = text.split('\n');
  const above = linesAbove(lines);
  const items = [...above.keys()].flatMap((at) => {
    const over = overLine(lines, at, above).at(-1);
    return over === undefined ? [] : [{ at, over }];
  });
  if (items.length === 0) return undefined;
  const heads = new Set(items.map((x) => x.over));
  const question = bigrams(normName(asked));
  const said = items
    .map((x) => {
      const own = normName(lines[x.at]!.replace(UNSAID, ' '));
      const pairs = [...bigrams(own).keys()];
      const share = own.length < ITEM_LEAST ? 0 : pairs.filter((g) => question.has(g)).length / pairs.length;
      return { ...x, share };
    })
    .sort((a, b) => b.share - a.share);
  const best = said[0]!;
  if (best.share < SAID_LEAST) return undefined;
  const other = said.find((x) => x.over !== best.over);
  if (other && other.share > best.share - SAID_MORE) return undefined;
  const line = lines[best.over]!;
  const under = announcing(line);
  // One list, and the line over it says that much and no more: there is nothing to mistake it for.
  if (heads.size < 2 && normName(line).length < normName(under).length * 1.3) return undefined;
  return { item: saidAgain(lines[best.at]!), under: saidAgain(under) };
}
