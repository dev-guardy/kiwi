/**
 * Numbers as other countries write them: "1.234.567,89" in Germany, Spain or Brazil, "1 234 567,89" in France, Russia or
 * Sweden, "1’234’567.89" in Switzerland, "१२३" and "١٢٣" in letters of their own.
 *
 * A page is written with points for decimals, and its figures are looked for in the source they are cited to. Read by
 * the rules of the page, "Die Miete beträgt 1.250,00 Euro" holds no 1,250, and "stieg um 3,5 Prozent" no 3.5: of ten
 * right lines from German, French, Spanish, Italian, Portuguese and Russian sources none was left on the page, each
 * taken off for a figure "not in the source"; and a column of such prices was added up a thousand times too small. Pure.
 */

import { tonguesOf } from './tongue.ts';

/** What sets thousands apart besides a mark: a space, wide or narrow, an apostrophe. */
const APART = "[ \\u00a0\\u202f\\u2009'’]";
/** A number with every mark in it, in whatever way it is written. */
const WRITTEN = new RegExp(`(?<![\\d.,])\\d+(?:[.,]\\d+|${APART}\\d{3}(?!\\d))*`, 'g');
/** "1 234 567,89", "1’234.50". */
const SPACED = new RegExp(`^([1-9]\\d{0,2}(${APART})\\d{3}(?:\\2\\d{3})*)(?:[.,](\\d+))?$`);
/** "1.234.567,89"; and "1.234.567", which no decimal is either. */
const POINTED = /^(\d{1,3}(?:\.\d{3})+),(\d+)$/;
const MILLIONS = /^[1-9]\d{0,2}(?:\.\d{3}){2,}$/;
/** "3,5" is three and a half and "1.250" a thousand and more, in a text that writes decimals with a comma. */
const DECIMAL = /^(\d+),(\d+)$/;
const THOUSANDS = /^[1-9]\d{0,2}\.\d{3}$/;
/** Anything of the above may be there at all. */
const MAYBE = /\d[.,' ’\u00a0\u202f\u2009]\d{3}|\d,\d|[^\P{Nd}0-9]/u;

/** The naughts of the digits of other scripts, each with the nine after it. */
const NAUGHTS = [
  0x660, 0x6f0, 0x7c0, 0x966, 0x9e6, 0xa66, 0xae6, 0xb66, 0xbe6, 0xc66, 0xce6, 0xd66, 0xe50, 0xed0, 0xf20, 0x1040,
  0x17e0, 0x1810, 0xff10,
];
const inDigits = (text: string): string =>
  text
    .replace(/[^\P{Nd}0-9]/gu, (c) => {
      const at = c.codePointAt(0)!;
      const naught = NAUGHTS.find((n) => at >= n && at < n + 10);
      return naught === undefined ? c : String(at - naught);
    })
    .replace(/(?<=\d)٬(?=\d{3})/g, ',')
    .replace(/(?<=\d)٫(?=\d)/g, '.');

const count = (text: string, what: RegExp): number => text.match(what)?.length ?? 0;
/** Enough of a text to tell how it writes: a hint is asked for passages, now and then for a whole source. */
const LOOKED_AT = 20_000;

/** Which way the words of a text point: 1 to a comma for decimals, -1 to a point, -2 surely to a point, 0 nowhere. */
function byWords(text: string): number {
  const letters = count(text, /\p{L}/gu);
  if (!letters) return 0;
  if (count(text, /[\p{Script=Cyrillic}\p{Script=Greek}]/gu) * 2 > letters) return 1;
  if (
    count(text, /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/gu) * 4 >
    letters
  )
    return -2;
  const tongues = tonguesOf(text);
  if (!tongues.length) return 0;
  return tongues.includes('en') ? -1 : 1;
}

/** What a figure is measured in: "6,6 km" is one figure, and no two items of a list. */
const UNIT = String.raw`\s?(?:%|‰|°|€|(?:EUR|USD|CHF|[cdkmµ]?m[²³]?|km\/h|[kmµ]?g|t|[cm]?l|ha|[kMG]?Wh?|[kMG]?Hz|bar|Nm)(?![\p{L}\d]))`;
const MEASURED = new RegExp(`(?<![\\d.,[])\\d+,\\d{1,2}(?=${UNIT})`, 'gu');

/** Letters no English word has: names of places alone tell so much of a table. */
const ACCENTED = /[äöüßàâçéèêëîïôûùñãõáíóúąćęłńśźżčďěňřšťůžőűğışøåæ]/i;

/**
 * How a text writes its decimals: with a comma (1), with a point (-1), or it does not say (0). By the numbers that can be
 * read in one way only ("1.234,5", "0,75", "1,234.5"), then by those that rarely mean the other ("3,5"; "12.75";
 * "1,234"), and by the language it is in: Spanish is written with a comma in Madrid and with a point in Mexico.
 * `sure`: a number of the first kind says so.
 */
function decimalsOf(whole: string): { way: 1 | 0 | -1; sure: boolean } {
  const text = whole.slice(0, LOOKED_AT);
  if (!/\d[.,]\d/.test(text)) return { way: 0, sure: false };
  const words = byWords(text);
  const sure =
    count(text, /(?<![\d.,])\d{1,3}(?:[. \u00a0\u202f\u2009'’]\d{3})+,\d+(?![\d.,]*\d)/g) +
    count(text, /(?<![\d.,[])0,\d+(?![\d,]|\.\d)/g) +
    (words === -2 ? 0 : count(text, MEASURED));
  // "1,2" in a Korean or a Chinese text is two items.
  const halves = words === -2 ? 0 : count(text, /(?<![\d.,[]|\d,\s)\d+,\d{1,2}(?![\d,]|\.\d|,?\s?\d+[\],])/g);
  const surely =
    count(text, /(?<![\d.,])\d{1,3}(?:,\d{3})+\.\d+(?![\d.,]*\d)/g) + count(text, /(?<![\d.,])0\.\d+(?![\d.,]*\d)/g);
  // "5,885 km" beside "6,6 km" is under six.
  const against = 3 * surely + (sure ? 0 : count(text, /(?<![\d.,])\d{1,3}(?:,\d{3})+(?![\d.,]*\d)/g));
  // "4.2" may be the number of a section, "05.03." a day.
  const weak = count(text, /(?<![\d.,]|^\s*)\d+\.\d{1,2}(?![\d.])/gm);
  // Figures all in groups of three behind a point, two of them at least, and none in another way.
  const grouped = new Set(text.match(/(?<![\d.,])[1-9]\d{0,2}\.\d{3}(?![\d.,]*\d)/g) ?? []).size;
  const all = grouped > 1 && !weak && !against && words === 0 && ACCENTED.test(text) ? 1 : 0;
  const comma = 3 * sure + halves + all + Math.max(0, words);
  const point = against + (words > 0 ? 0 : weak + (words < 0 ? 1 : 0));
  return { way: comma > point ? 1 : point > comma ? -1 : 0, sure: comma > point ? sure > 0 : surely > 0 };
}

/**
 * Whether a text writes its decimals with a comma. `around`: what it is a part of, asked where it does not surely say
 * itself: "65,986 km" alone is sixty-five thousand, and in a Spanish report sixty-five.
 */
export function decimalComma(text: string, around = ''): boolean {
  const own = decimalsOf(text);
  if (own.sure || !around) return own.way > 0;
  return (decimalsOf(around).way || own.way) > 0;
}

/** A text and, where it is known from what it is a part of, whether it writes its decimals with a comma. */
export interface Noted {
  text: string;
  comma?: boolean;
}

/** What thousands, millions and more are called in other languages, after a number: "3,5 Millionen", "12 Md€", "5 млн". */
const ELSEWHERE: ReadonlyArray<[by: number, said: string]> = [
  [
    1e12,
    '兆,billionen,billones,billón,bilioni,bilioner,trilhões,trilhão,bilionów,biliony,трлн,триллион,триллиона,триллионов,triliun,trilyon',
  ],
  [
    1e9,
    '十億,十亿,พันล้าน,مليار,מיליארד,mil millones,mil milhões,milliarden,milliarde,mrd,milliards,milliard,md€,mds€,miliardi,miliardo,mld,miljarder,miljard,bilhões,bilhão,miliardów,miliardy,miliard,млрд,миллиард,миллиарда,миллиардов,miliar,milyar,tỷ',
  ],
  [
    1e6,
    '百万,百萬,ล้าน,مليون,מיליון,millionen,millions,mio,millones,millón,milioni,milione,milhões,milhão,miljoen,miljoner,miljoonaa,milionów,miliony,milion,mln,млн,миллион,миллиона,миллионов,juta,milyon,triệu,m€',
  ],
  [1e3, 'ألف,tausend,tsd,mille,mila,mil,tysięcy,tys,тыс,тысяч,тысячи,ribu,nghìn,k€'],
  // Counted by ten thousands in Chinese and Japanese, and by a hundred of them in India.
  [1e11, '千億,千亿'],
  [1e10, '百億,百亿'],
  [1e8, '億,亿'],
  [1e7, '千万,千萬,crores,crore,करोड़'],
  [1e5, '十万,十萬,lakhs,lakh,लाख,แสน'],
  [1e4, '万,萬,หมื่น'],
];
const WORTH = new Map(
  ELSEWHERE.flatMap(([by, said]) => said.split(',').map((w) => [w.normalize('NFKC').replace(/\s/g, ''), by] as const)),
);
/** Those words for a pattern of other ones, the longer first. A letter after one makes it another word. */
export const SCALES_ELSEWHERE = `(?:${ELSEWHERE.flatMap(([, said]) => said.split(','))
  .sort((a, b) => b.length - a.length)
  .map((w) => w.replace(' ', '\\s').replace('€', '\\s?€'))
  .join('|')})(?![a-zà-ÿа-я])\\.?`;
/** What one of them is worth. */
export const scaleElsewhere = (said: string): number | undefined => WORTH.get(said.toLowerCase().replace(/[\s.]/g, ''));

const commas = (n: string) => n.replace(/\D/g, ',');

/** One number as a page writes it. `ends`: nothing goes on after it that makes it part of a longer row of digits. */
function pointed(n: string, comma: boolean, ends: boolean): string {
  const spaced = SPACED.exec(n);
  if (spaced && ends) return `${commas(spaced[1]!)}${spaced[3] ? `.${spaced[3]}` : ''}`;
  if (/[^\d.,]/.test(n)) return n.replace(/[\d.,]+/g, (part) => pointed(part, comma, true));
  const both = POINTED.exec(n);
  if (both) return `${commas(both[1]!)}.${both[2]}`;
  if (MILLIONS.test(n)) return commas(n);
  if (!comma) return n;
  return THOUSANDS.test(n) ? commas(n) : n.replace(DECIMAL, '$1.$2');
}

/**
 * The text with its numbers written as a page writes them, everything else as it stands: "1.234,50 €" as "1,234.50 €".
 * `comma`: whether it writes decimals with a comma, where that is known from more than the text (a cell of a table).
 */
export function withPoints(text: string, comma?: boolean): string {
  if (!MAYBE.test(text)) return text;
  const plain = inDigits(text);
  const own = comma ?? decimalComma(plain);
  return plain.replace(WRITTEN, (n, at: number) =>
    // "[1,2]" are two notes.
    plain[at - 1] === '[' ? n : pointed(n, own, !/^\s?\d/.test(plain.slice(at + n.length, at + n.length + 2))),
  );
}

/** What stands in marks of its own in a line: the formula of a computed value, words quoted as they are. */
const KEPT = /\{\{[^}]*\}\}|“[^”]*”|"[^"]*"/g;

/**
 * A line of a page with the numbers it copied from sources that write them another way put into its own: "a rent of
 * 1.250 euros", taken letter by letter from a German lease, is one euro and a quarter to whoever reads the page.
 */
export function inPageNotation(line: string, sources: readonly Noted[]): string {
  if (!MAYBE.test(line)) return line;
  let known: Array<{ text: string; comma: boolean }> | undefined;
  const kept = [...line.matchAll(KEPT)].map((m) => [m.index, m.index + m[0].length] as const);
  return line.replace(WRITTEN, (n, at: number) => {
    const own = pointed(n, true, true);
    if (own === n || line[at - 1] === '[' || kept.some(([from, to]) => at >= from && at < to)) return n;
    known ??= sources.map((s) => ({ text: s.text, comma: s.comma ?? decimalComma(s.text) }));
    const there = new RegExp(`(?<![\\d.,])${n.replace(/\./g, '\\.')}(?![\\d.,]*\\d)`);
    const holding = known.filter((s) => there.test(s.text));
    // Set apart by spaces it can be read in one way; with a point or a comma its source says in which.
    const plainly = pointed(n, false, true) !== n;
    return holding.length && (plainly || holding.every((s) => s.comma)) ? own : n;
  });
}
