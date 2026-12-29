/**
 * Figures set small and high: the power of a number, the square of a unit, the mark of a note.
 *
 * Read as if they stood on the line they change what is said: "10" with a small 4 over it came out as "104", and
 * "생산량 35.2" with the mark of note 1 as "35.21". They are written with the characters made for it, which every reader sees
 * as they were printed and no reader of numbers takes for one more figure. Letters set high ("1st", "TM") stay as they
 * are. Pure.
 */

const HIGH: Record<string, string> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '+': '⁺',
  '-': '⁻',
  '−': '⁻',
  '–': '⁻',
  '(': '⁽',
  ')': '⁾',
};
/** What is set high as a figure: a power, or the marks of notes ("1", "3,4", "1)", "-3", "*"). */
const FIGURES = /^[\s\d,，*†‡§()+\-−–~∼]*\d[\s\d,，*†‡§()+\-−–~∼]*$/;

/** Words set high, as they are written in a line of text. */
export function raised(text: string): string {
  if (text.length > 24 || !FIGURES.test(text)) return text;
  return text.replace(/[\d+\-−–()]/g, (c) => HIGH[c] ?? c);
}

/**
 * A text without the figures set high after a number, for a reader of its values: "35.2¹⁾" says 35.2, and normalized
 * whole it would say 35.21. A unit keeps its power ("m²").
 */
export const withoutRaised = (text: string): string => text.replace(/(?<=[\d.)%])[⁰¹²³⁴-⁹⁺⁻⁽⁾]+/g, '');
