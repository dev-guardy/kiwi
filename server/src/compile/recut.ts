/**
 * Pages over passages that were cut in several when their file was read again (ingest/successors.ts, partsNow). A form
 * that ran on into the next three is now four passages: a page that told of the third has its source in one of them, and
 * its lines are cited there. Left at the passage that is in no edition any more, they went from the page as if the source
 * had dropped them, and the page's source with them: a page on how long records are kept lost its table of the letters
 * people send in. Pure.
 */
import { type Passage, restsOn } from '../ingest/successors.ts';
import { normForHash } from '../util/text.ts';
import { citingParts } from './markup.ts';

/** A page's text as it cites those passages now: each stretch the part that holds what it says. */
export const citingCut = (text: string, parts: ReadonlyMap<string, Passage[]>): string =>
  parts.size === 0
    ? text
    : citingParts(text, (id, said) => {
        const into = parts.get(id);
        return said === undefined ? into?.[0]?.id : into && restsOn(said, into)?.id;
      });

/**
 * The parts of a passage that stay sources of a page that had the whole: those its lines rest on, or, where no line
 * cites it, those that name what the page is about.
 */
export function partsKept(id: string, into: readonly Passage[], page: { text: string; names: string[] }): Passage[] {
  const rested = new Set<string>();
  citingParts(page.text, (cited, said) => {
    const part = cited !== id ? undefined : said === undefined ? into[0] : restsOn(said, into);
    if (part) rested.add(part.id);
    return undefined;
  });
  if (rested.size) return into.filter((p) => rested.has(p.id));
  const names = page.names.map((n) => normForHash(n)).filter((n) => n.length > 1);
  return into.filter((p) => names.some((n) => normForHash(p.text).includes(n)));
}
