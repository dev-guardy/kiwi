/**
 * The part of a document a passage belongs to, as the head printed over its page names it.
 *
 * A report on several companies prints each one's name over its pages, and heads every balance sheet "재무상태표": the
 * passage said nothing of whose it was, and a question for one company's figures found any of them. A textbook whose
 * chapter opens with a picture says its name over the pages alone. Where no heading above a passage says it, the head
 * goes in front of them.
 */

/** Other parts whose heads open with the same words, for these to be the series' and not the part's ("COMPANY UPDATE"). */
const SERIES = 3;
/** The volumes of a work, which hold its chapters: "2편. …", "제1부 …", "Part II". */
const VOLUME = /^(?:제\s*)?\d{1,2}\s*[편부](?![가-힣])|^part\s+(?:\d{1,2}|[ivx]+)\b/i;

const squash = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();

/** A head without the words most heads of the document open with. */
function ownWords(head: string, all: readonly string[]): string {
  const words = head.split(/\s+/);
  for (let n = words.length - 1; n > 0; n--) {
    const opening = `${words.slice(0, n).join(' ')} `;
    const sharing = all.filter((o) => `${o} `.startsWith(opening)).length;
    if (sharing >= SERIES && sharing * 2 >= all.length) return words.slice(n).join(' ');
  }
  return head;
}

/** The head as its languages: "별의 밝기 Brightness of Stars" is said by either. */
const sayings = (head: string): string[] =>
  head
    .split(/(?<=[가-힣)])\s+(?=[A-Za-z(])|(?<=[A-Za-z)])\s+(?=[가-힣])/)
    .map(squash)
    .filter((s) => s.length >= 2);

/** The part each page is of, by page from 1, by its own words. */
export function partNames(heads: ReadonlyArray<string | null> | undefined): ReadonlyArray<string | null> | undefined {
  if (!heads?.some(Boolean)) return undefined;
  const all = [...new Set(heads.filter((h): h is string => !!h))];
  const own = new Map(all.map((head) => [head, ownWords(head, all)]));
  return heads.map((h) => (h && own.get(h)) || null);
}

/** Whether headings name the part themselves. */
export function saysPart(headings: readonly string[], part: string): boolean {
  const above = squash(headings.join(' '));
  return sayings(part).some((s) => above.includes(s));
}

export const isVolume = (heading: string): boolean => VOLUME.test(heading);

/** The passages with the part of their page above them, where no heading of theirs names it. */
export function underParts<T extends { path: string[]; label: string; page_start?: number }>(
  passages: readonly T[],
  parts: ReadonlyArray<string | null> | undefined,
): T[] {
  return passages.map((p) => {
    const part = p.page_start && parts?.[p.page_start - 1];
    if (!part || saysPart([...p.path, p.label], part)) return p;
    const at = p.path.findIndex((h) => !isVolume(h));
    const from = at === -1 ? p.path.length : at;
    return { ...p, path: [...p.path.slice(0, from), part, ...p.path.slice(from)] };
  });
}
