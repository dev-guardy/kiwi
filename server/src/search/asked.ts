/**
 * What is searched of a long question. A person tells the circumstances first and asks last: "우리 부서에 … 한 직원이
 * 있습니다. … 이 경우 며칠을 쉴 수 있나요?" Cut at its three-hundredth letter, a question of six hundred lost what it asked, and
 * the search looked for the circumstances. Pure.
 */

/** The most letters of a question that are searched, and judged by. */
export const ASKED_CHARS = 300;
/** The most letters of a question that are read by a model (search/plan.ts), which says what to search for. */
export const QUESTION_CHARS = 2000;

/** The sentences and lines of a text, spaces as one. */
export const sentencesIn = (text: string): string[] =>
  text
    .split(/(?<=[.?!。？！…][⁰¹²³⁴-⁹⁺⁻⁽⁾,]*)\s+|\s*\n\s*/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

/** The last letters of a text, from the beginning of a word. */
function lastOf(text: string, most: number): string {
  if (text.length <= most) return text;
  const end = text.slice(-most);
  const space = text[text.length - most - 1] === ' ' ? 0 : end.indexOf(' ') + 1;
  return end.slice(space).trim();
}

/**
 * A question within `most` letters: as it stands where it fits, else as many of its sentences as fit, in the order they
 * were written. Which go first: those that ask, and the last one; the one before them ("… 이 경우 며칠인가요?" asks about
 * what that one names); the one it opens with; then the others, from the nearest to the question backward.
 *
 * The sentences that ask are not searched without the others. Of 105 questions whose last sentence only points back,
 * told with some 280 letters of circumstances besides, the place of the answer was given for 83% this way and for 21%
 * searched by that sentence first.
 */
export function askOf(text: string, most = ASKED_CHARS): string {
  const whole = text.replace(/\s+/g, ' ').trim();
  if (whole.length <= most) return whole;
  const said = sentencesIn(text);
  const last = said.length - 1;
  const asks = said.flatMap((s, i) => (/[?？]["'”’)\]]*$/.test(s) ? [i] : [])).reverse();
  const before = [...said.keys()].slice(0, asks.at(-1) ?? last).reverse();
  const kept = new Map<number, string>();
  let room = most;
  for (const i of new Set([...asks, last, ...before.slice(0, 1), 0, ...before, ...said.keys()])) {
    const s = kept.size ? said[i]! : lastOf(said[i]!, most);
    if (s.length > room) continue;
    kept.set(i, s);
    room -= s.length + 1;
  }
  return [...kept]
    .sort((a, b) => a[0] - b[0])
    .map(([, s]) => s)
    .join(' ');
}
