/**
 * Questions and their answers, as a guide of them prints them: a mark ("Q7", "문 3.", "질의") and what is asked, then a
 * mark ("A", "답", "회신") and what is answered. The question is the only name its answer has. Cut by length, four of
 * them were one passage under the name of the first, and what a fifth asks stood at the end of it while its answer was
 * in the next. Each opens a passage of its own, and goes by what it asks. Pure.
 */
import type { CutLine } from './turns.ts';

const ASKED =
  /^[[<〈【(]?(?:Q(?:uestion)?|문|질문|질의)\s?(?:\d{1,3}(?:-\d{1,2})?)?\s?[\]>〉】)]?\s?[.):：]?\s+(\S.*)$/;
const ASKED_MARK = /^[[<〈【(]?(?:Q(?:uestion)?|문|질문|질의)\s?(?:\d{1,3}(?:-\d{1,2})?)?\s?[\]>〉】)]?\s?[.):：]?$/;
const ANSWERED =
  /^[[<〈【(]?(?:A(?:nswer)?|답|답변|회신|회답)\s?(?:\d{1,3}(?:-\d{1,2})?)?\s?[\]>〉】)]?\s?[.):：]?(?:\s+\S|$)/;
/** Pairs that make a text of questions and answers, and the lines a question takes at the most. */
const PAIRS_LEAST = 3;
const ASKED_IN = 12;
/** A heading this near above a question is its own. */
const HEADED_IN = 3;
const MOST = 0.6;
/** A name of this many letters is read at a glance; of a longer question, the sentence that asks. */
const NAME_MOST = 110;

/** What a question goes by: its number and itself, or the last thing it asks where it tells a story first. */
function nameOf(mark: string, said: string): string {
  const whole = said.replace(/\s+/g, ' ').trim();
  if (whole.length <= NAME_MOST) return `${mark}${whole}`;
  const asks = whole
    .match(/[^.?!。？]+[?？]/g)
    ?.at(-1)
    ?.trim();
  return `${mark}${asks && asks.length <= NAME_MOST ? asks : `${whole.slice(0, NAME_MOST).trimEnd()}…`}`;
}

/** Lines of questions and answers with each question a heading; the lines as they are where the text is none. */
export function byQuestions(lines: CutLine[]): CutLine[] {
  const pairs: Array<{ from: number; to: number; name: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i]!.text.trim();
    if (lines[i]!.table || lines[i]!.figure || !(ASKED.test(text) || ASKED_MARK.test(text))) continue;
    let to = i + 1;
    while (to < lines.length && to - i <= ASKED_IN && !ANSWERED.test(lines[to]!.text.trim())) to++;
    if (to === lines.length || to - i > ASKED_IN) continue;
    const words = ASKED.exec(text)?.[1] ?? '';
    const mark = `${text.slice(0, text.length - words.length).trim()} `;
    const said = [words, ...lines.slice(i + 1, to).map((l) => l.text.trim())].filter(Boolean).join(' ');
    if (said) pairs.push({ from: i, to, name: nameOf(mark, said) });
    i = to;
  }
  // Questions that stand each under a heading of its own are named by it (the first of a chapter is not); and one asked
  // in a letter, of which the mark gives the number ("질의: 등대과-104"), says there nothing of what it asks.
  const headed = pairs.filter(({ from }) =>
    lines.slice(Math.max(0, from - HEADED_IN), from + 1).some((l) => l.heading),
  );
  const asking = pairs.filter((p) => /[?？]/.test(p.name));
  if (pairs.length < PAIRS_LEAST || headed.length >= pairs.length * MOST || asking.length < pairs.length * MOST)
    return lines;
  const deep = Math.max(1, ...lines.map((l) => l.heading ?? 0));
  const at = new Map(pairs.map((p) => [p.from, p]));
  const answers = new Set(pairs.map((p) => p.to));
  return lines.map((l, i) => {
    const pair = at.get(i);
    if (pair) return { ...l, apart: true, heading: deep + 1, called: pair.name };
    return answers.has(i) ? { ...l, apart: true } : l;
  });
}
