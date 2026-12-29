/**
 * The numbers a text says without their digits: "eighteen thousand four hundred", "the twenty-third", "half past nine",
 * "December", "일천이백만 원", "第二十三条", "dreißig Tage", "XIX secolo".
 *
 * A page writes figures, and a figure that stands nowhere in the passage its line cites is taken for an invention
 * (numbers.ts). People do not speak in figures, and laws, contracts and old books do not write in them: a meeting
 * that chose "eighteen thousand four hundred" over "fifteen thousand nine hundred" was left with a page of who had
 * come, every line of what was decided having been taken off for figures that "were not in the source". Pure.
 */
import { HAN, hanNumber } from '../segment/han.ts';
import { MONTH_OF } from '../util/months.ts';

/** What a word adds, and to what: a digit goes after a ten, a hundred multiplies what is before it, a scale closes a group. */
type Word = { as: 'one' | 'teen' | 'ten' | 'hundred' | 'scale'; n: number; last?: boolean };

const table = (rows: Record<string, [as: Word['as'], n: number, last?: boolean]>): Map<string, Word> =>
  new Map(Object.entries(rows).flatMap(([said, [as, n, last]]) => said.split(' ').map((w) => [w, { as, n, last }])));
/** Words in the order of what they are worth, from `from` by `by`. */
const run = (as: Word['as'], from: number, by: number, said: string, last = false): Array<[string, Word]> =>
  said.split(' ').map((w, i) => [w, { as, n: from + i * by, last }]);

const ENGLISH = new Map<string, Word>([
  ...run('one', 1, 1, 'one two three four five six seven eight nine'),
  ...run('teen', 10, 1, 'ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'),
  ...run('ten', 20, 10, 'twenty thirty forty fifty sixty seventy eighty ninety'),
  ...run('one', 1, 1, 'first second third fourth fifth sixth seventh eighth ninth', true),
  ...run(
    'teen',
    10,
    1,
    'tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth',
    true,
  ),
  ...run('ten', 20, 10, 'twentieth thirtieth fortieth fiftieth sixtieth seventieth eightieth ninetieth', true),
  ...table({
    hundred: ['hundred', 100],
    hundredth: ['hundred', 100, true],
    thousand: ['scale', 1e3],
    thousandth: ['scale', 1e3, true],
    million: ['scale', 1e6],
    billion: ['scale', 1e9],
    trillion: ['scale', 1e12],
    dozen: ['scale', 12, true],
  }),
]);
const GERMAN = new Map<string, Word>([
  ...run('one', 1, 1, 'ein zwei drei vier fünf sechs sieben acht neun'),
  ...run('teen', 10, 1, 'zehn elf zwölf dreizehn vierzehn fünfzehn sechzehn siebzehn achtzehn neunzehn'),
  ...run('ten', 20, 10, 'zwanzig dreißig vierzig fünfzig sechzig siebzig achtzig neunzig'),
  ...table({
    'eins eine einen einer': ['one', 1],
    dreissig: ['ten', 30],
    hundert: ['hundred', 100],
    tausend: ['scale', 1e3],
    'million millionen': ['scale', 1e6],
    'milliarde milliarden': ['scale', 1e9],
  }),
]);
const FRENCH = new Map<string, Word>([
  ...run('one', 1, 1, 'un deux trois quatre cinq six sept huit neuf'),
  ...run('teen', 10, 1, 'dix onze douze treize quatorze quinze seize'),
  ...run('teen', 17, 1, 'dixsept dixhuit dixneuf'),
  ...run('ten', 20, 10, 'vingt trente quarante cinquante soixante septante huitante nonante'),
  ...table({
    une: ['one', 1],
    'cent cents': ['hundred', 100],
    mille: ['scale', 1e3],
    'million millions': ['scale', 1e6],
    'milliard milliards': ['scale', 1e9],
  }),
]);
const SPANISH = new Map<string, Word>([
  ...run('one', 1, 1, 'uno dos tres cuatro cinco seis siete ocho nueve'),
  ...run('teen', 10, 1, 'diez once doce trece catorce quince dieciséis diecisiete dieciocho diecinueve'),
  ...run(
    'teen',
    20,
    1,
    'veinte veintiuno veintidós veintitrés veinticuatro veinticinco veintiséis veintisiete veintiocho veintinueve',
  ),
  ...run('ten', 30, 10, 'treinta cuarenta cincuenta sesenta setenta ochenta noventa'),
  ...run(
    'teen',
    200,
    100,
    'doscientos trescientos cuatrocientos quinientos seiscientos setecientos ochocientos novecientos',
  ),
  ...table({
    'un una': ['one', 1],
    'cien ciento': ['teen', 100],
    mil: ['scale', 1e3],
    'millón millones': ['scale', 1e6],
  }),
]);

const ITALIAN = new Map<string, Word>([
  ...run('one', 1, 1, 'uno due tre quattro cinque sei sette otto nove'),
  ...run(
    'teen',
    10,
    1,
    'dieci undici dodici tredici quattordici quindici sedici diciassette diciotto diciannove venti ventuno ventidue ventitré ventiquattro venticinque ventisei ventisette ventotto ventinove',
  ),
  ...run('ten', 30, 10, 'trenta quaranta cinquanta sessanta settanta ottanta novanta'),
  ...run('teen', 200, 100, 'duecento trecento quattrocento cinquecento seicento settecento ottocento novecento'),
  ...table({
    'un una': ['one', 1],
    cento: ['teen', 100],
    'mille mila': ['scale', 1e3],
    'milione milioni': ['scale', 1e6],
    'miliardo miliardi': ['scale', 1e9],
  }),
]);
const PORTUGUESE = new Map<string, Word>([
  ...run('one', 1, 1, 'um dois três quatro cinco seis sete oito nove'),
  ...run('teen', 10, 1, 'dez onze doze treze quatorze quinze dezasseis dezassete dezoito dezanove'),
  ...run('ten', 20, 10, 'vinte trinta quarenta cinquenta sessenta setenta oitenta noventa'),
  ...run('teen', 200, 100, 'duzentos trezentos quatrocentos quinhentos seiscentos setecentos oitocentos novecentos'),
  ...table({
    uma: ['one', 1],
    duas: ['one', 2],
    catorze: ['teen', 14],
    dezesseis: ['teen', 16],
    dezessete: ['teen', 17],
    dezenove: ['teen', 19],
    'cem cento': ['teen', 100],
    mil: ['scale', 1e3],
    'milhão milhões': ['scale', 1e6],
    'bilhão bilhões': ['scale', 1e9],
  }),
]);
const DUTCH = new Map<string, Word>([
  ...run('one', 1, 1, 'een twee drie vier vijf zes zeven acht negen'),
  ...run('teen', 10, 1, 'tien elf twaalf dertien veertien vijftien zestien zeventien achttien negentien'),
  ...run('ten', 20, 10, 'twintig dertig veertig vijftig zestig zeventig tachtig negentig'),
  ...table({
    één: ['one', 1],
    honderd: ['hundred', 100],
    duizend: ['scale', 1e3],
    miljoen: ['scale', 1e6],
    miljard: ['scale', 1e9],
  }),
]);

/** The tens, and what else a contract counts days and months by, of languages whose numbers bend or run together. */
const TENS: Array<[words: string, n: number]> = [
  ['десять десяти عشرة عشر on dziesięć dziesięciu עשרה', 10],
  ['двенадцать двенадцати oniki dwanaście dwunastu', 12],
  ['четырнадцать четырнадцати czternaście czternastu', 14],
  ['пятнадцать пятнадцати onbeş piętnaście piętnastu', 15],
  ['двадцать двадцати عشرون عشرين yirmi dwadzieścia dwudziestu עשרים ยี่สิบ', 20],
  ['тридцать тридцати ثلاثون ثلاثين otuz trzydzieści trzydziestu שלושים สามสิบ', 30],
  ['сорок сорока أربعون أربعين kırk czterdzieści czterdziestu ארבעים สี่สิบ', 40],
  ['пятьдесят пятидесяти خمسون خمسين elli pięćdziesiąt pięćdziesięciu חמישים ห้าสิบ', 50],
  ['шестьдесят шестидесяти ستون ستين altmış sześćdziesiąt sześćdziesięciu שישים หกสิบ', 60],
  ['девяносто девяноста تسعون تسعين doksan dziewięćdziesiąt dziewięćdziesięciu תשעים เก้าสิบ', 90],
  ['сто ста مائة مئة yüz sto stu מאה', 100],
];
const TEN_OF = new Map(TENS.flatMap(([words, n]) => words.split(' ').map((w): [string, number] => [w, n])));
/** A word that is only another language's ten beside a word for a day, a month or a year of it. */
const COUNTED_IN =
  /^\s*(?:\([^)]{1,8}\)\s*)?(?:календарн\S+ |рабоч\S+ |kolejnych |takvim |iş )?(?:дн|день|месяц|лет|год|يوم|شهر|سنة|عام|gün|ay|yıl|dni|miesi|lat|ימים|יום|חודש|שנ|วัน|เดือน|ปี)/iu;
const inTens = (text: string): number[] =>
  [
    ...text
      .toLowerCase()
      .matchAll(
        /[\p{Script=Cyrillic}]+|[\p{Script=Arabic}\p{M}]+|[\p{Script=Hebrew}]+|(?:ยี่|สาม|สี่|ห้า|หก|เก้า)สิบ|[a-ząćęłńóśźżçğıöşü]+/gu,
      ),
  ]
    .filter((m) => TEN_OF.has(m[0]) && COUNTED_IN.test(text.slice(m.index + m[0].length, m.index + m[0].length + 40)))
    .map((m) => TEN_OF.get(m[0])!);

const LATIN = /[a-zà-öø-ÿ]+|[\d.,]*\d|\s+|[^\sa-zà-öø-ÿ]/gi;
/** Two numbers of two figures said one after the other are a year or a number of four: "nineteen eighty-four". */
const pair = (a: number, b: number) => a >= 10 && a < 100 && b >= 10 && b < 100;
/** What a sum or a length is said in, with its hundredths after it: "two metres forty", "four pounds fifty". */
const UNIT = /^(?:met(?:re|er)s?|pounds?|dollars?|euros?|francs?)$/i;

/**
 * The numbers of a text of words set apart by spaces. `and`: the word that joins the parts of one number.
 * A number ends where the next word cannot belong to it: "ten, five" is two, "a hundred and five" is one.
 */
function inWordsOf(text: string, words: Map<string, Word>, and: string): number[] {
  const out: number[] = [];
  // What is worth more than a group, the group being said, and the smallest place it has reached.
  let [total, group, open] = [0, 0, false];
  let ceiling = Number.POSITIVE_INFINITY;
  let direct = true;
  let before: { n: number; unit: boolean } | undefined;
  const close = () => {
    if (!open) return;
    const n = total + group;
    out.push(n);
    if (before && pair(before.unit ? 10 : before.n, n)) out.push(before.unit ? before.n + n / 100 : before.n * 100 + n);
    before = { n, unit: false };
    [total, group, open, ceiling] = [0, 0, false, Number.POSITIVE_INFINITY];
  };
  const tokens = text.toLowerCase().match(LATIN) ?? [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const w = words.get(t);
    if (!w) {
      if (/^\s+$/.test(t) || t === '-') continue;
      if (open && t === and) {
        direct = false;
        continue;
      }
      // "two and a half", "two and a half million"; "two point five".
      if (t === 'half' && open && !direct) {
        group += 0.5;
        continue;
      }
      if (open && (t === 'a' || t === 'an') && !direct) continue;
      if (open && t === 'point') {
        let decimals = '';
        for (let k = i + 1; k < tokens.length; k++) {
          const d = words.get(tokens[k]!);
          if (d?.as === 'one' && !d.last) decimals += d.n;
          else if (tokens[k] === 'zero' || tokens[k] === 'nought') decimals += '0';
          else if (!/^[\s-]+$/.test(tokens[k]!)) break;
          i = k;
        }
        if (decimals) group += Number(`0.${decimals}`);
        close();
        continue;
      }
      // A thousand and what follows it may be set apart by a comma.
      if (t === ',' && open && total > 0 && group === 0) continue;
      const unit = open && UNIT.test(t);
      close();
      before = unit && before ? { n: before.n, unit: true } : undefined;
      direct = true;
      continue;
    }
    const low = group % 100;
    const fits =
      !open ||
      (w.as === 'one'
        ? low === 0 || (low >= 20 && low % 10 === 0)
        : w.as === 'teen' || w.as === 'ten'
          ? low === 0 || (low < 10 && !direct && w.as === 'ten') || (low >= 60 && low % 20 === 0 && w.n < 20)
          : w.as === 'hundred'
            ? group > 0 && group < 100
            : group > 0 && w.n < ceiling);
    if (!fits) close();
    if (w.as === 'hundred') group = (group || 1) * 100;
    else if (w.as === 'scale') {
      total += (group || 1) * w.n;
      [group, ceiling] = [0, w.n];
    } else group += w.n;
    [open, direct] = [true, true];
    if (w.last) close();
  }
  close();
  return out;
}

/** "achtzehntausendvierhundert", said as one word, taken apart; "drei-und-zwanzig" is said back to front. */
const apartGerman = (() => {
  const known = [...GERMAN.keys(), 'und'].sort((a, b) => b.length - a.length).join('|');
  const whole = new RegExp(`^(?:${known}){2,}$`);
  const piece = new RegExp(known, 'g');
  return (text: string) =>
    text.toLowerCase().replace(/[a-zäöüß]{7,}/g, (w) => (whole.test(w) ? w.match(piece)!.join(' ') : w));
})();

/** "quatre-vingts" and "dix-huit" are one word each. */
const apartFrench = (text: string): string =>
  text.replace(/\bquatre[- ]vingts?\b/gi, 'huitante').replace(/\bdix-(sept|huit|neuf)\b/gi, 'dix$1');

const DOZENS = /\bhalf (?:a |an )?(dozen|thousand|million|billion)\b/gi;
/** The hour and the shares that are said and not counted. */
function saidInEnglish(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(DOZENS)) out.push(ENGLISH.get(m[1]!.toLowerCase())!.n / 2);
  if (/\bhalf past\b/i.test(text)) out.push(30);
  if (/\bquarter past\b/i.test(text)) out.push(15);
  if (/\bquarter to\b/i.test(text)) out.push(45);
  if (/\bnoon\b|\bmidday\b|\bmidnight\b/i.test(text)) out.push(12);
  if (/\b(?:half (?:of|the|its|their)|one[- ]half|half as)\b/i.test(text)) out.push(50);
  if (/\bthree[- ]quarters\b/i.test(text)) out.push(75);
  if (/\b(?:a|one)[- ]quarter of\b/i.test(text)) out.push(25);
  // A page writes the months of a year and a half, and the minutes of an hour and a half.
  for (const [, of] of text.matchAll(/\b(?:an?|one) (\w+) and a half\b/gi))
    out.push(1.5, ...(/^year$/i.test(of!) ? [18] : /^hour$/i.test(of!) ? [90] : []));
  return out;
}

const HAN_GROUP: Record<string, number> = { 万: 1e4, 萬: 1e4, 億: 1e8, 亿: 1e8, 兆: 1e12 };
const HAN_NUMBER = new RegExp(`[${HAN.replace(/０-９|0-9/g, '')}廿卅万萬億亿兆]{2,}|十`, 'g');
/** "叁万陆仟元整": as contracts and receipts write a sum, so that nobody adds a stroke to it. */
const FORMAL = '壹壱弌贰貳弐叁參参肆伍陆陸柒漆捌玖拾佰仟';
const FORMAL_SAID = '一一一二二二三三三四五六六七七八九十百千';
const FORMAL_NUMBER = new RegExp(`[${FORMAL}零万萬亿億]*[拾佰仟][${FORMAL}零万萬亿億]*`, 'g');
const plainHan = (text: string): string =>
  text.replace(FORMAL_NUMBER, (said) => said.replace(/./g, (c) => FORMAL_SAID[FORMAL.indexOf(c)] ?? c));
/** "一千二百万": twelve million, and the 1,200 of it a page may write before 万. */
function inHan(text: string): number[] {
  const out: number[] = [];
  for (const [said] of plainHan(text).matchAll(HAN_NUMBER)) {
    let total = 0;
    for (const m of said
      .replace(/廿/g, '二十')
      .replace(/卅/g, '三十')
      .matchAll(/([^万萬億亿兆]*)([万萬億亿兆]?)/g)) {
      if (!m[0]) continue;
      const n = m[1] ? hanNumber(m[1]) : 1;
      total += n * (HAN_GROUP[m[2]!] ?? 1);
      if (m[2] && m[1]) out.push(n);
    }
    out.push(total);
  }
  return out;
}

const HANGUL_DIGITS = '영일이삼사오육칠팔구';
const HANGUL_PLACE: Record<string, number> = { 십: 10, 백: 100, 천: 1000 };
const HANGUL_GROUP: Record<string, number> = { 만: 1e4, 억: 1e8, 조: 1e12 };
/** "일천이백만 원", "삼십일", "백오십 명": counted in Chinese numerals, before what it counts. */
const HANGUL_NUMBER =
  /(?<![가-힣])(?:금\s?)?((?:[일이삼사오육칠팔구]?[십백천])+[일이삼사오육칠팔구]?(?:[만억조](?:[일이삼사오육칠팔구십백천]+[만억]?)*)?|[일이삼사오육칠팔구]?[만억조](?=\s?(?:원|달러|명)))(?=\s?(?:일|명|개|년|월|주|세|분|시간|조|항|호|퍼센트|회|건|배|원|달러|점|권|대|톤|평|평방|제곱|킬로|미터)(?![가-힣]{3}))/g;
function inHangul(text: string): number[] {
  const out: number[] = [];
  for (const [, said] of text.matchAll(HANGUL_NUMBER)) {
    let [total, group, one] = [0, 0, 0];
    for (const c of said!) {
      if (HANGUL_PLACE[c]) {
        group += (one || 1) * HANGUL_PLACE[c]!;
        one = 0;
      } else if (HANGUL_GROUP[c]) {
        if (group + one) out.push(group + one);
        total += (group + one || 1) * HANGUL_GROUP[c]!;
        [group, one] = [0, 0];
      } else one = HANGUL_DIGITS.indexOf(c);
    }
    out.push(total + group + one);
  }
  return out;
}

const NATIVE_TENS: Record<string, number> = Object.fromEntries(
  '열 스물 서른 마흔 쉰 예순 일흔 여든 아흔'.split(' ').map((w, i) => [w, (i + 1) * 10]),
);
NATIVE_TENS.스무 = 20;
const NATIVE_ONES: Record<string, number> = {
  ...Object.fromEntries('하나 둘 셋 넷 다섯 여섯 일곱 여덟 아홉'.split(' ').map((w, i) => [w, i + 1])),
  ...Object.fromEntries('한 두 세 네'.split(' ').map((w, i) => [w, i + 1])),
};
const oneOf = (o: object) => Object.keys(o).join('|');
const NATIVE = new RegExp(
  `(?<![가-힣])(${oneOf(NATIVE_TENS)})(?:\\s?(${oneOf(NATIVE_ONES)}))?(?=\\s|[명개번건시살권대장가곳척]|$)`,
  'g',
);
const NATIVE_ONE = new RegExp(`(?<![가-힣])(${oneOf(NATIVE_ONES)})(?=\\s?[명개번건시살권대장가곳척]|\\s)`, 'g');
const inNative = (text: string): number[] =>
  [...text.matchAll(NATIVE)].map((m) => NATIVE_TENS[m[1]!]! + (m[2] ? NATIVE_ONES[m[2]]! : 0));

/** "XIX secolo", "siglo XVIII", "Louis XIV": two letters or more, and written as Roman numbers are. */
const ROMAN = /(?<![\p{L}\p{N}])(?=[XVI]{2})(X{0,3})(IX|IV|V?I{0,3})(?:e|er|ème|º|°)?(?![\p{L}\p{N}])/gu;
const ROMAN_ONES = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX'];
const inRoman = (text: string): number[] =>
  [...text.matchAll(ROMAN)].map((m) => m[1]!.length * 10 + ROMAN_ONES.indexOf(m[2]!));

/** Italian says a century by its hundreds: "l'Ottocento", "tecnica ottocentesca" are of the nineteenth. */
const HUNDREDS = 'due tre quattro cinque sei sette otto nove'.split(' ');
const CENTURY = new RegExp(`(?<!\\p{L})(${HUNDREDS.join('|')})cent(?:o|esc(?:o|a|hi|he))(?!\\p{L})`, 'giu');
const inCenturies = (text: string): number[] =>
  [...text.matchAll(CENTURY)].map((m) => HUNDREDS.indexOf(m[1]!.toLowerCase()) + 13);

/** "anderthalb Jahre", "zweieinhalb Millionen", "ein anderthalbjähriger Baustopp": the half is in the word; and in months. */
const HALVES = 'eineinhalb zweieinhalb dreieinhalb viereinhalb fünfeinhalb sechseinhalb'.split(' ');
const HALF = new RegExp(`(?<!\\p{L})(anderthalb|${HALVES.join('|')})(\\s?jähr|\\s?jahr)?`, 'giu');
const inHalves = (text: string): number[] =>
  [...text.matchAll(HALF)].flatMap((m) => {
    const n = Math.max(0, HALVES.indexOf(m[1]!.toLowerCase())) + 1.5;
    return m[2] ? [n, n * 12] : [n];
  });

const inMonths = (text: string): number[] => [
  ...new Set(
    (
      text
        .normalize('NFKC')
        .toLowerCase()
        .match(/[\p{L}\p{M}]{3,}/gu) ?? []
    ).flatMap((w) => MONTH_OF.get(w) ?? []),
  ),
];

const HAN_SHARE = new RegExp(
  `([百千万萬])分之([${HAN.replace(/０-９|0-9/g, '')}]+)(?:[点點]([${HAN.replace(/０-９|0-9/g, '')}]+))?`,
  'g',
);
const SHARE_OF: Record<string, number> = { 백: 100, 百: 100, 천: 1e3, 千: 1e3, 만: 1e4, 万: 1e4, 萬: 1e4 };
const PARTS = /(?<![\d.,])(\d[\d,]*)?\s?([백천만百千万])?\s?(?:분의|分の)\s?(\d+(?:\.\d+)?)/g;
const TENTHS = /([\d一二三四五六七八九])割(?:([\d一二三四五六七八九])分)?/g;
/** Shares as laws and contracts say them, in per cent: "万分之五" and "1만분의 5" are 0.05, "1천분의 5" 0.5, "3割5分" 35. */
function inShares(text: string): number[] {
  const out: number[] = [];
  const percent = (n: number, of: number) => Number(((n / of) * 100).toPrecision(12));
  for (const [, of, whole, rest] of text.matchAll(HAN_SHARE))
    out.push(percent(hanNumber(whole!) + (rest ? Number(`0.${String(hanNumber(rest))}`) : 0), SHARE_OF[of!]!));
  for (const [, figure, word, n] of text.matchAll(PARTS)) {
    const of = Number(figure?.replace(/,/g, '') ?? 1) * (SHARE_OF[word ?? ''] ?? 1);
    if (/^10{2,5}$/.test(String(of))) out.push(percent(Number(n), of));
  }
  for (const [, tenths, hundredths] of text.matchAll(TENTHS))
    out.push(hanNumber(tenths!) * 10 + (hundredths ? hanNumber(hundredths) : 0));
  return out;
}

/** Words a text of a language is never long without: its numbers are read by its own words where it has a few of them. */
const OTHERS: Array<[words: Map<string, Word>, and: string, of: RegExp, asWords?: (text: string) => string]> = [
  [GERMAN, 'und', /\b(?:der|die|das|und|nicht|ist|von|den|zu)\b/gi, apartGerman],
  [FRENCH, 'et', /\b(?:le|la|les|des|du|et|est|une|dans|que)\b/gi, apartFrench],
  [SPANISH, 'y', /\b(?:el|la|los|las|del|que|en|es|por|una)\b/gi],
  [ITALIAN, 'e', /\b(?:il|lo|la|gli|di|del|della|che|per|con|una|è)(?![a-zà-ÿ])/gi],
  [PORTUGUESE, 'e', /\b(?:o|os|as|do|da|dos|das|que|em|para|com|uma|não)(?![a-zà-ÿ])/gi],
  [DUTCH, 'en', /\b(?:de|het|een|van|en|is|op|dat|niet|met)\b/gi],
];

/** The numbers a text says in words, from ten on. */
export function spelledNumbers(text: string): number[] {
  const out = [...inHan(text), ...inHangul(text), ...inNative(text), ...inMonths(text)];
  out.push(...inRoman(text), ...inCenturies(text), ...inHalves(text), ...inTens(text));
  if (/[a-z]{3}/i.test(text)) {
    out.push(...inWordsOf(text, ENGLISH, 'and'), ...saidInEnglish(text));
    for (const [words, and, of, asWords] of OTHERS)
      if ((text.match(of)?.length ?? 0) >= 2) out.push(...inWordsOf(asWords ? asWords(text) : text, words, and));
  }
  // A share is told as one however small it is: "百分之四" is 4 per cent.
  return [...out.filter((n) => n >= 10 || !Number.isInteger(n)), ...inShares(text)];
}

/** Every number a text says in words, "six" and "네 개" among them. */
export const wordNumbers = (text: string): number[] => [
  ...spelledNumbers(text),
  ...inWordsOf(text, ENGLISH, 'and'),
  ...[...text.matchAll(NATIVE_ONE)].map((m) => NATIVE_ONES[m[1]!]!),
];
