/**
 * The money an amount is said to be in, where nothing the text was written from says so.
 *
 * A sheet of amounts seldom names its currency. Whoever writes from it in another language guesses one by the language
 * it is in: "THB 52,056.25" of a sheet in Thai, "£18,400" of a meeting held in English. The guess is often right and
 * never a source's; of a price list in Spanish it is as likely wrong. The amount stays, and the guess goes.
 */

const CODES =
  'USD|EUR|GBP|JPY|CNY|RMB|KRW|CHF|THB|TRY|INR|ILS|PLN|RUB|AED|SAR|EGP|CAD|AUD|NZD|HKD|SGD|TWD|SEK|NOK|DKK|CZK|HUF|BRL|MXN|VND|IDR|PHP|MYR|ZAR';
const SIGNS = '$€£¥￥₩₽₹₺₴฿₪₫₱₦';

/** Whether a text names any money at all, in any of the languages sources come in. Wide on purpose: then nothing is touched. */
const SIGNED = new RegExp(`[${SIGNS}]|(?<!\\p{L})(?:${CODES}|TL|Kč|kr|Ft|zł|Rs)(?!\\p{L})`, 'u');
const WORDED = new RegExp(
  [
    'dollar|dólar|sterling|\\bpounds?\\b|\\bpence\\b|\\bcents?\\b|baht|renminbi|yuan|rupee|rupia|ringgit|shekel|forint|złot|dirham|dinar|riyal|korun|kronor',
    '(?<!\\p{L})(?:euros?|yen|won|lira|liras|lire|francs?|franken|pesos?|reais|reales|krone|kroner|krona)(?!\\p{L})',
    '[元圆圓円원엔]|달러|유로|바트|위안|파운드|บาท|đồng',
    'دينار|درهم|ريال|جنيه|ليرة|دولار|يورو|руб|долл|евро|гривн|ευρώ|שקל|ש"ח|ש״ח|דולר|אירו|रुपय|रुपए',
  ].join('|'),
  'iu',
);

/** Whether what stands beside a figure is money: "€", "THB", "원", "zł". */
export const namesMoney = (unit: string): boolean => !!unit && (SIGNED.test(unit) || WORDED.test(unit));

/** Not words that mean something else beside a number: "5 pounds", "team 3 won". */
const WORDS = 'baht|euros?|(?:US |Canadian |Australian )?dollars?|yen|yuan|바트|유로|달러|위안';
const GUESSES = [
  // "Amount (THB)" at the head of a column; "the amount in Thai baht".
  new RegExp(`\\s?\\((?:in )?(?:[A-Z][a-z]+ )?(?:${CODES}|[${SIGNS}]|${WORDS})\\)`, 'gu'),
  new RegExp(`\\sin (?:[A-Z][a-z]+ )?(?:${WORDS}|${CODES})(?![\\p{L}\\d])`, 'gu'),
  // Before an amount, and after one.
  new RegExp(`(?:(?<![\\p{L}\\d])(?:${CODES})|(?:(?<!\\p{L})[A-Z]{1,3})?[${SIGNS}])\\s?(?=\\d)`, 'gu'),
  new RegExp(`(?<=\\d)\\s?(?:(?:${CODES})(?![\\p{L}\\d])|[${SIGNS}]|(?:${WORDS})(?![a-z]))`, 'gu'),
];
/** "The amounts are given in Thai baht": what is true of them instead. */
const GIVEN_IN = new RegExp(
  `(?<=\\b(?:given|stated|expressed|listed|recorded|shown) )in (?:[A-Z][a-z]+ )?(?:${WORDS}|${CODES})(?![\\p{L}\\d])`,
  'gu',
);
/** A formula between dollar signs. */
const FORMULA = /\$[^$\n]*[\\^_=+][^$\n]*\$/;

/** What takes the currencies out of a text written from `sources`, where none of them names money. */
export function withoutGuessedCurrency(sources: Iterable<string>): (text: string) => string {
  let named: boolean | undefined;
  return (text) => {
    if (FORMULA.test(text)) return text;
    const bare = GUESSES.reduce((t, guess) => t.replace(guess, ''), text.replace(GIVEN_IN, 'without a currency'));
    if (bare === text) return text;
    named ??= [...sources].some((s) => SIGNED.test(s) || WORDED.test(s));
    return named ? text : bare;
  };
}
