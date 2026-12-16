/**
 * A source as its own table of contents: the names of its passages, in its order, under the chapters
 * and sections they stand in.
 *
 * What a document as a whole deals with is said nowhere in it better than in the names of its parts
 * (the clauses of a regulation, the slides of a deck, the sections of a report). The segmenter read
 * them when it cut the document, so the outline costs nothing to give, and it is complete, where a
 * summary written from the document covers what its writer found worth saying. Pure.
 */

export interface OutlinePart {
  /** The passage's own name: a clause with its title, a slide's title, a heading. */
  label: string;
  /** The chapters and sections it stands under, outermost first. */
  path: string[];
  /** The pages it is on, where its name is a heading the file prints and its place tells it from the next passage under that heading. */
  pages?: { from: number; to: number };
}

/** How much of an outline is given at once: about a thousand tokens. A longer one is thinned evenly, never cut at the end. */
export const OUTLINE_CHARS = 2400;

/** A long passage cut in several carries which piece it is ("(2/10)"): one name for all of them. */
const ownName = (label: string): string => label.replace(/\s*\(\d+\/\d+\)\s*$/, '').trim();

const BETWEEN = ' · ';
const LEFT_OUT = '…';

/**
 * The outline as text: a line for each run of passages under one chapter or section ("Chapter 2 > Section
 * 1: Article 10 (…) · Article 11 (…)"). Passages that follow each other under one name are named once, with
 * the pages they span between them (`placed` words a name with its pages). When the text is longer than
 * `limit`, names are left out at even intervals from beginning to end (marked "…"), so that what is given
 * still runs through the whole document.
 */
export function outlineText(
  parts: OutlinePart[],
  placed: (label: string, from: number, to: number) => string,
  limit = OUTLINE_CHARS,
): string {
  const named: OutlinePart[] = [];
  for (const p of parts) {
    const label = ownName(p.label);
    if (!label) continue;
    const prev = named[named.length - 1];
    if (prev && prev.label === label && prev.path.join('>') === p.path.join('>')) {
      if (prev.pages && p.pages)
        prev.pages = { from: Math.min(prev.pages.from, p.pages.from), to: Math.max(prev.pages.to, p.pages.to) };
      continue;
    }
    named.push({ label, path: p.path, ...(p.pages ? { pages: { ...p.pages } } : {}) });
  }
  const nameOf = (p: OutlinePart) => (p.pages ? placed(p.label, p.pages.from, p.pages.to) : p.label);
  // `at` are the places of the names given, among all of them: where two are not neighbours, names were left out between.
  const write = (at: number[]): string => {
    const lines: string[] = [];
    let under: string | undefined;
    at.forEach((i, k) => {
      const p = named[i]!;
      const gap = i - (k === 0 ? -1 : at[k - 1]!) > 1 ? `${LEFT_OUT}${BETWEEN}` : '';
      const where = p.path.join(' > ');
      if (k === 0 || where !== under) lines.push(`${where ? `${where}: ` : ''}${gap}${nameOf(p)}`);
      else lines[lines.length - 1] += `${BETWEEN}${gap}${nameOf(p)}`;
      under = where;
    });
    const last = at[at.length - 1];
    return lines.join('\n') + (last !== undefined && last < named.length - 1 ? `${BETWEEN}${LEFT_OUT}` : '');
  };
  const whole = write(named.map((_, i) => i));
  if (whole.length <= limit) return whole;
  // As many names as fit, taken at even intervals; a tenth fewer until the text fits (the marks and the paths take room too).
  for (
    let keep = Math.max(1, Math.floor((named.length * limit) / whole.length));
    ;
    keep = Math.max(1, Math.floor(keep * 0.9))
  ) {
    const text = write(Array.from({ length: keep }, (_, k) => Math.floor((k * named.length) / keep)));
    if (text.length <= limit || keep === 1) return text;
  }
}
