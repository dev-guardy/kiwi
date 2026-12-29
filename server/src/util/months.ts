/**
 * Days and years as the languages and countries a source may be from write them: "December 2019", "20 กันยายน 2545",
 * "令和7年4月14日", "二〇二五年六月一日", "民國114年". Read, they are days of the one calendar a page is written by. Pure.
 */
import { hanNumber } from '../segment/han.ts';

/** The months by their names: "December 2019" is 2019년 12월. */
const LANGUAGES =
  'en de fr es it pt nl pl cs sk sl sv da nb fi et lv lt hu ro bg ru uk el tr id ms ca he ar fa hi bn th'.split(' ');
const MONTHS: Array<[name: string, month: number]> = [];
const THAI: string[] = [];
const asLooked = (name: string) => name.normalize('NFKC').toLowerCase();
for (const lang of LANGUAGES)
  for (let month = 1; month <= 12; month++) {
    const day = new Date(Date.UTC(2021, month - 1, 4));
    // On its own and in a date: "январь" and "4 января".
    for (const f of [{ month: 'long' }, { month: 'long', day: 'numeric' }] as const) {
      const said = new Intl.DateTimeFormat(lang, { ...f, timeZone: 'UTC', calendar: 'gregory' })
        .formatToParts(day)
        .find((p) => p.type === 'month')!.value;
      // "de gener", "d’abril".
      const name = asLooked(said).replace(/^d(?:e\s|’)/, '');
      if (name.length < 3 || /[\s\d]/.test(name)) continue;
      MONTHS.push([name, month]);
      // "באוגוסט": in August.
      if (lang === 'he') MONTHS.push([`ב${name}`, month]);
      if (lang === 'th') THAI.push(name);
    }
  }
for (const [i, short] of 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').entries())
  MONTHS.push([short.toLowerCase(), i + 1]);
MONTHS.push(['sept', 9]);
/** The month a word names, in small letters. */
export const MONTH_OF: ReadonlyMap<string, number> = new Map(MONTHS);

/** The year before the first of a reign or an era: 令和7年 is 2025. */
const ERAS: Record<string, number> = {
  令和: 2018,
  平成: 1988,
  昭和: 1925,
  大正: 1911,
  明治: 1867,
  民國: 1911,
  民国: 1911,
};
const SHORT_ERAS: Record<string, number> = { R: 2018, H: 1988, S: 1925 };
const SAID = '[〇零○一二三四五六七八九十]';
const HAN_DAY = new RegExp(
  `(?:(?:中華)?(${Object.keys(ERAS).join('|')})\\s?)?(元|\\d{1,4}|${SAID}{1,5})\\s?年(?:\\s?(\\d{1,2}|${SAID}{1,3})\\s?月(?:\\s?(\\d{1,2}|${SAID}{1,3})\\s?[日號号])?)?`,
  'g',
);
const HAN_DATE = new RegExp(`(?<!${SAID})(${SAID}{1,3})月(${SAID}{1,3})[日號号]`, 'g');
/** "R7.4.14" in a sheet; in a text of another language it is the number of a clause. */
const SHORT_ERA = /(?<![\p{L}\p{N}.])([RHS])(\d{1,2})\.(\d{1,2})\.(\d{1,2})(?![\d.])/gu;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const BUDDHIST = /(?:พ\s?\.\s?ศ\s?\.?|พุทธศักราช)\s?(2[45]\d{2})(?!\d)/g;
const AFTER_THAI = new RegExp(`(${THAI.join('|')})\\s+(2[45]\\d{2})(?!\\d)`, 'g');
const TANGUN = /(?:단기|단군기원)\s?(4[23]\d{2})\s?년/g;

const saidAs = (said: string) => (said === '元' ? 1 : hanNumber(said.replace(/○/g, '〇')));

/**
 * A text with the years of other calendars and the days said in Chinese numerals written in figures of the common one.
 * `japanese`: "R7.4.14" is a day in it.
 */
export function inCommonYears(
  text: string,
  japanese = KANA.test(text),
  /** Told of every year of another calendar: as printed, and in the common one. */
  met: (printed: string, year: number) => void = () => {},
): string {
  let out = text;
  if (/年/.test(out))
    out = out.replace(HAN_DAY, (whole, era: string | undefined, y: string, m?: string, d?: string) => {
      const year = saidAs(y) + (era ? ERAS[era]! : 0);
      if (year < 1000 || year > 2999) return whole;
      if (era) met(`${era}${y}年`, year);
      return `${year}年${m ? `${saidAs(m)}月` : ''}${d ? `${saidAs(d)}日` : ''}`;
    });
  if (/月/.test(out)) out = out.replace(HAN_DATE, (_, m: string, d: string) => `${saidAs(m)}月${saidAs(d)}日`);
  if (japanese)
    out = out.replace(SHORT_ERA, (_, era: string, y, m, d) => {
      const year = SHORT_ERAS[era]! + Number(y);
      met(`${era}${y}`, year);
      return `${year}.${m}.${d}`;
    });
  const buddhist = (y: string): number => {
    met(y, Number(y) - 543);
    return Number(y) - 543;
  };
  if (/[\u0e00-\u0e7f]/.test(out))
    out = out
      .replace(BUDDHIST, (_, y) => ` ${buddhist(y)}`)
      .replace(/ค\s?\.\s?ศ\s?\.\s?(?=\d{4})/g, ' ')
      .replace(AFTER_THAI, (_, month, y) => `${month} ${buddhist(y)}`);
  return out.replace(TANGUN, (whole, y) => {
    met(whole.replace(/\s?년$/, '년'), Number(y) - 2333);
    return `${Number(y) - 2333}년`;
  });
}

const asPlainDigits = (text: string) => text.replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0));

/** Years told beside a passage at most: a register of a century of deaths needs no more to be understood. */
const YEARS_TOLD = 12;

/**
 * The years of other calendars in a text, each as printed and in the common one: "2568 = 2025", "令和7年 = 2025". Said
 * beside a passage to whoever writes from it. Left to itself a model carried them over ("expenses for the year 2568") or
 * worked them out wrong.
 */
export function yearsElsewhere(text: string): string[] {
  const met = new Map<string, number>();
  // Its figures may be as wide as its letters: "令和７年".
  inCommonYears(asPlainDigits(text), undefined, (printed, year) => met.set(printed, year));
  return [...met].slice(0, YEARS_TOLD).map(([printed, year]) => `${printed} = ${year}`);
}

/** The years in words said of a Thai name in another language ("Club expenses 2568"), as the common calendar counts them. */
export const yearsOfName = (said: string, name: string): string =>
  /\p{Script=Thai}/u.test(name)
    ? said.replace(/(?<!\d)2[45]\d{2}(?!\d)/g, (y) => (name.includes(y) ? String(Number(y) - 543) : y))
    : said;
