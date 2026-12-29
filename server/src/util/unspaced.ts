/**
 * Chinese, Japanese, Thai and their neighbours, which write no space between words. A file has them all the same: where a
 * line wrapped, and between the letters of a line set apart to fill its width. Left in, they part the letters of a word,
 * and neither a search nor a reader's copy of the sentence meets it again. Pure.
 */

const LETTER =
  '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}ー々〆';
/** A letter of such a script or a mark of its punctuation, for a class of a pattern. */
export const UNSPACED = `${LETTER}・、。，；：？！「」『』【】《》〈〉（）`;
/** Two such letters each standing alone between spaces. */
const APART = new RegExp(`(?<![^\\s|])[${UNSPACED}] (?=[${UNSPACED}](?![^\\s|]))`, 'gu');
const BETWEEN = new RegExp(`(?<=[${UNSPACED}]) (?=[${UNSPACED}])`, 'gu');
/** Letters standing alone in a line from which on the whole of it is set apart. */
const SET_APART = 4;
/**
 * A line of Chinese or Japanese whose letters are set apart to fill its width ("跨 科 学 学 科 开 展 的 工 作"), written
 * as it is read: a file gives each letter with the gap after it, and no word of the line would be found. Two alone
 * ("总 则", "目 次") are a label set wide. A wider gap parts two columns and stays.
 */
export function closedUp(line: string): string {
  const apart = line.match(APART)?.length ?? 0;
  if (apart === 0) return line;
  if (apart < SET_APART) return line.replace(APART, (m) => m.trimEnd());
  const closed = line.replace(BETWEEN, '');
  return closed.includes('|') ? closed : closed.replace(/(?<=(?:^|[^\d.,])\d(?: ?\d)*) (?=\d(?!\d))/g, '');
}

const ANY_UNSPACED = new RegExp(`[${UNSPACED}]`, 'gu');
/** How wide a space between two such letters is at the least, in the height of the type, where it is one. */
export const UNSPACED_GAP = 0.6;
/**
 * The same of one stretch of print whose width is known: letters of one width each fill it, and spaces that take less of
 * it than a space would are the room a justified line left between them ("表明世 界面临饥饿 的大多数").
 */
export function closedToWidth(run: string, width: number, height: number): string {
  const gaps = run.match(BETWEEN)?.length ?? 0;
  if (gaps === 0) return run;
  const letters = run.match(ANY_UNSPACED)?.length ?? 0;
  const others = run.replace(/\s/g, '').length - letters;
  return width - (letters + others / 2) * height < gaps * UNSPACED_GAP * height ? run.replace(BETWEEN, '') : run;
}

const MEET_UNSPACED = new RegExp(`^(?:[${LETTER}][${UNSPACED}]|[${UNSPACED}][${LETTER}])$`, 'u');
/** Whether two stretches of a line are of one such script where they meet. Brackets alone may stand in any. */
export const bothUnspaced = (before: string, after: string): boolean =>
  MEET_UNSPACED.test(before.slice(-1) + after.slice(0, 1));
