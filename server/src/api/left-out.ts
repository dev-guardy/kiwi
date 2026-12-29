/**
 * What an answer that tells the first few of a count leaves untold.
 *
 * Asked how many questions each office asked, a model told ten of sixty-three offices and stopped, with no word of the
 * others: whoever reads it takes the ten for all there are. It was told to write how many it left out and did so once in
 * four. Which of them an answer names is seen in its words, so the rest is counted here.
 */
import { prompts } from '../content/index.ts';
import type { Group } from '../tables/crossed.ts';

/** An answer that names fewer than so many tells who had the most, and is no list. */
const LISTED = 3;
/** So few left out are named. */
const NAMED = 3;

const MONTH = /^(\d{4})-(\d{2})$/;
const inWords = new Intl.DateTimeFormat('en', { month: 'long', timeZone: 'UTC' });
/** What a value goes by in an answer: a month is written out in words as often as not. */
const spellings = (name: string): string[] => {
  const [, year, month] = MONTH.exec(name) ?? [];
  if (!year || !month) return [name];
  return [name, `${year}년 ${Number(month)}월`, `${inWords.format(new Date(`${name}-01`))} ${year}`];
};

/** The sentence to set after an answer; none where it tells all of a count, says itself how many more there are, or picks. Pure. */
export function leftOut(answer: string, counts: ReadonlyArray<readonly Group[]>): string {
  const t = prompts.answer.left_out;
  const told = counts
    .map((groups) => {
      // The longest first, each taken out as it is found: "Library" is not named by "Library Council".
      let rest = answer;
      /** Where the last it names ends. */
      let end = 0;
      const named = new Set<string>();
      for (const { name } of [...groups].sort((a, b) => b.name.length - a.name.length)) {
        const said = spellings(name).filter((s) => rest.includes(s));
        if (!said.length) continue;
        named.add(name);
        for (const s of said) {
          end = Math.max(end, answer.lastIndexOf(s) + s.length);
          rest = rest.replaceAll(s, '\n');
        }
      }
      return { groups, named, end, left: groups.filter((g) => !named.has(g.name)) };
    })
    .sort((a, b) => b.named.size - a.named.size)[0];
  if (!told || told.named.size < LISTED || !told.left.length) return '';
  const least = Math.min(...told.groups.filter((g) => told.named.has(g.name)).map((g) => g.count));
  // One left out with more than some that are named: the answer picked them, unless it tells them in order, from one end.
  const n = told.named.size;
  const inOrder = [told.groups.slice(0, n), told.groups.slice(-n)].some((run) =>
    run.every((g) => told.named.has(g.name)),
  );
  if (!inOrder && told.left.some((g) => g.count > least)) return '';
  const cases = told.left.reduce((n, g) => n + g.count, 0);
  // It says so itself, after the last it names.
  const numbers = (answer.slice(told.end).match(/\d+/g) ?? []).map(Number);
  if (numbers.includes(told.left.length)) return '';
  return `\n\n${told.left.length <= NAMED ? t.named(told.left) : t.counted({ all: told.groups.length, told: told.named.size, left: told.left.length, cases })}`;
}
