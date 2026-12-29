/**
 * Passages of other sources that go by the same name as one of the first found.
 *
 * Several rules lay down one matter, each for its own people: the leave of absence of teachers is an article of one act,
 * that of officials an article of another, and both are headed "Leave of absence". Asked about a third group that the
 * second act covers too, the search put the first act's article at the head and the second's twenty-second, where only
 * its title is given: whoever answered saw that the act has such an article and told it from memory, as it read before
 * it was last amended. So where the question names what an article is headed by, the articles of other sources under
 * the same heading stand after the first passages, with their text. Pure.
 */
import { headingOf } from '../segment/special.ts';
import { normName } from '../util/text.ts';

/** A number before a heading, with or without what is counted: "3.2", "§ 12", "Section 12.", "제3장". */
const NUMBERED =
  /^(?:(?:section|article|chapter|part|clause|annex|appendix|rule|§)\s*)?(?:제\s*)?\d+(?:[.-]\d+)*\s*(?:장|절|관|항|편)?[.):\s—–-]*/i;
/** A name shorter than this, in letters, is no name. */
const NAME_MIN = 2;
/** What a passage is headed by, without its number, in normal form; nothing for a number alone. */
export function namedBy(label: string): string | undefined {
  const name = normName(headingOf(label) || label.trim().replace(NUMBERED, ''));
  return name.length >= NAME_MIN ? name : undefined;
}

interface Read<T> {
  /** What a passage is headed by (its label); nothing for one that is no passage of a source, or was asked for by its place. */
  label: (x: T) => string | undefined;
  source: (x: T) => string;
}

/** The first this many are looked at for a name, and namesakes stand after them. */
const FIRST = 3;
/** A source with a passage among the first this many has its say already. */
const HEARD = 6;
/** So many are brought up, at most. */
const MOST = 2;

export function namesakesUp<T>(list: readonly T[], question: string, { label, source }: Read<T>): T[] {
  const asked = normName(question);
  const nameOf = (x: T): string | undefined => {
    const l = label(x);
    const name = l === undefined ? undefined : namedBy(l);
    return name && asked.includes(name) ? name : undefined;
  };
  const names = new Map(list.slice(0, FIRST).flatMap((x) => (nameOf(x) ? [[nameOf(x)!, source(x)] as const] : [])));
  if (names.size === 0) return [...list];
  const heard = new Set(list.slice(0, HEARD).map(source));
  const up: T[] = [];
  for (const x of list.slice(HEARD)) {
    const name = nameOf(x);
    if (up.length === MOST || !name || !names.has(name) || heard.has(source(x))) continue;
    heard.add(source(x));
    up.push(x);
  }
  return up.length ? [...list.slice(0, FIRST), ...up, ...list.slice(FIRST).filter((x) => !up.includes(x))] : [...list];
}
