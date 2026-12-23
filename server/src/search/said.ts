/**
 * What the passages given so far already say.
 *
 * The passages found for a question often say one thing several times: a clause, the section of a
 * page that restates it line by line, and the overview that copies the section. Each is found on its
 * own merits and judged relevant, and together they take the room of a passage that says something
 * else. So a passage whose words are nearly all in the passages above it is left out.
 *
 * "Nearly all its words" is counted over the text as letters and digits alone (no spacing, no
 * punctuation, no table rules): of the stretches of RUN characters in the passage, the share that
 * stand in what was given before. A section that puts a clause in its own words, or rounds a figure,
 * shares few stretches with the clause, and both are given; only a repeat is left out. Pure.
 */

/** Long enough that set phrases ("하여야 한다", "as provided in") do not make two passages alike. */
const RUN = 12;
/** A passage this much of which was said already says nothing new. */
export const REPEATED = 0.8;

export const lettersOf = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');

function runsOf(text: string): string[] {
  const s = lettersOf(text);
  if (s.length <= RUN) return s ? [s] : [];
  const out: string[] = [];
  for (let i = 0; i + RUN <= s.length; i++) out.push(s.slice(i, i + RUN));
  return out;
}

export class Said {
  private readonly runs = new Set<string>();

  /** How much of `text` was said before, 0 to 1. Nothing, of a text with no letters. */
  share(text: string): number {
    const own = runsOf(text);
    return own.length === 0 ? 0 : own.filter((r) => this.runs.has(r)).length / own.length;
  }

  /** Whether `text` only repeats what was said before. */
  repeats(text: string): boolean {
    return this.share(text) >= REPEATED;
  }

  add(text: string): void {
    for (const r of runsOf(text)) this.runs.add(r);
  }
}
