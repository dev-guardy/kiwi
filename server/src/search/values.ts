/**
 * The days, telephone numbers, sums and measures a text states, each in one form however it is written.
 *
 * A report is dated "2026. 1. 9." and somebody asks what came out on "2026년 1월 9일", or pastes "2026-01-09". To the word
 * index these share a year and two small numbers with every other date, and of fifty such questions 44% found the
 * passage; a telephone number typed without its hyphens found it for 16%, and a sum asked for in another unit
 * (3,000,000원 for 300만원) for 44%. So a passage is indexed with the values it states (search/schema.ts, `values`), a query
 * is read the same way, and where the two hold one in common that counts as a name they share would.
 *
 * What is read is only what is sure to be a value: a number with the marks or the unit that say what it is. Pure.
 */
import { inCommonYears, MONTH_OF } from '../util/months.ts';
import { SCALES_ELSEWHERE, scaleElsewhere, withPoints } from '../util/notation.ts';
import { withoutRaised } from '../util/raised.ts';

/** Values kept of one text, at the most: a page of figures states hundreds, and is asked for by its rows. */
const MOST = 300;

const YEAR = '(?:19|20)\\d{2}';
const DAY = new RegExp(`(?<!\\d)(${YEAR})\\s*[.년年/-]\\s*(\\d{1,2})\\s*[.월月/-]\\s*(\\d{1,2})(?!\\d)`, 'g');
/** "20260109", and nothing that is part of a longer number. */
const DAY_RUN = new RegExp(`(?<![\\d.,/-])(${YEAR})(0[1-9]|1[0-2])(0[1-9]|[12]\\d|3[01])(?!\\d|[.,-]\\d)`, 'g');
/** "'26. 1. 9.", "26년 1월 9일", "26.01.09": a year of two figures, where its marks leave no doubt. */
const DAY_SHORT =
  /['’‘`](\d{2})\s*[.년/-]\s*(\d{1,2})\s*[.월/-]\s*(\d{1,2})(?!\d)|(?<!\d)(\d{2})년\s*(\d{1,2})월\s*(\d{1,2})일|(?<![\d.,/-])(\d{2})[./](0\d|1[0-2])[./]([0-3]\d)(?![\d./])/g;
const MONTH = new RegExp(
  `(?<!\\d)(${YEAR})(?:\\s*[년年]\\s*(\\d{1,2})\\s*[월月]|-(0[1-9]|1[0-2])(?![\\d-])|\\.\\s*(\\d{1,2})\\.(?!\\s*\\d))`,
  'g',
);
/** A day with no year: "1월 9일". */
const DAY_OF_YEAR = /(?<!\d)(\d{1,2})\s*[월月]\s*(\d{1,2})\s*[일日号]/g;

const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const NAMED =
  '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b\\.?';
const DAY_EN = new RegExp(`\\b${NAMED}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(${YEAR}))?(?![\\d,]*\\d)`, 'gi');
const DAY_EN_FIRST = new RegExp(
  `(?<![\\d.,])(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${NAMED}(?:,?\\s+(${YEAR}))?(?!\\d)`,
  'gi',
);
/** "1/9/2026" as the United States write it, and "9/1/2026" only where the first can be no month. */
const DAY_LAST_YEAR = new RegExp(`(?<![\\d./])(\\d{1,2})/(\\d{1,2})/(${YEAR})(?![\\d/])`, 'g');
const MONTH_EN = new RegExp(`\\b${NAMED},?\\s+(${YEAR})(?!\\d)`, 'gi');
/** "05.03.2025": with points, the day stands first wherever it is written so. */
const DAY_FIRST = new RegExp(`(?<![\\d.])(\\d{1,2})\\.\\s?(\\d{1,2})\\.\\s?(${YEAR})(?!\\d)`, 'g');
/** "15. März 2025", "15 de marzo de 2025", "1er mars 2025", "15 марта 2025"; which words name a month, a list says. */
const DAY_NAMED = new RegExp(
  `(?<![\\d.,])(\\d{1,2})(?:\\.|er|º|°)?\\s+(?:de\\s+)?([\\p{L}\\p{M}]{3,16})\\.?,?\\s+(?:de\\s+|del\\s+)?(${YEAR})(?!\\d)`,
  'giu',
);
/** "2025. március 15.", "2025 m. kovo 15 d."; "tháng 3 năm 2025", with its day before it. */
const DAY_NAMED_LAST = new RegExp(
  `(?<!\\d)(${YEAR})\\.?\\s+(?:m\\.\\s+)?([\\p{L}\\p{M}]{3,16})\\s+(\\d{1,2})(?=\\.|\\s+d\\.|-)`,
  'giu',
);
const DAY_VIETNAMESE = new RegExp(`(?:(\\d{1,2})\\s+)?tháng\\s+(\\d{1,2})(?:\\s+năm\\s+|,\\s*)(${YEAR})(?!\\d)`, 'gi');
const MONTH_NAMED = new RegExp(`([\\p{L}\\p{M}]{3,16})\\.?,?\\s+(?:de\\s+|del\\s+)?(${YEAR})(?!\\d)`, 'giu');

/** "02-748-5935", "(02) 748 5935", "+82-2-748-5935"; "1588-1234"; "748-5935"; and typed as one run, "027485935". */
const PHONE = /(?<![\d-])(?:\+82[-\s]?|\(?0)(\d{1,2})\)?[-\s.]{0,2}(\d{3,4})[-\s.](\d{4})(?![\d-])/g;
const PHONE_SHORT = /(?<![\d-])(\d{3,4})-(\d{4})(?![\d-])/g;
const PHONE_RUN = /(?<![\d.,-])(0\d{8,10}|1[568]\d{6})(?![\d.,-]*\d)/g;
/** "+44 20 7946 0958", "+1 (555) 010-2030": with the code of its country, however it is grouped. */
const PHONE_ABROAD = /(?<![\d+])\+(\d[\d\s().-]{6,18}\d)(?!\d)/g;
/** "(555) 010-2030"; "01 42 68 53 00", "030 1234 5678": in groups, and longer than a day is. */
const PHONE_GROUPS =
  /(?<![\d.,+-]|\d\s)(?:\(?([2-9]\d{2})\)?[-\s.](\d{3})[-\s.](\d{4})|(0\d{1,4}(?:[\s/-]\d{2,4}){2,4}))(?![\d-]|\s\d)/g;
/** Two years with a hyphen between them ("2016-2018") are none. */
const YEARS = new RegExp(`^${YEAR}-${YEAR}$`);
/** The last figures of a number, which are all that is said of one within its area. */
const LOCAL = [7, 8];

const SCALES: Record<string, number> = {
  조: 1e12,
  천억: 1e11,
  백억: 1e10,
  십억: 1e9,
  억: 1e8,
  천만: 1e7,
  백만: 1e6,
  십만: 1e5,
  만: 1e4,
  천: 1e3,
  trillion: 1e12,
  tn: 1e12,
  billion: 1e9,
  bn: 1e9,
  million: 1e6,
  mn: 1e6,
  thousand: 1e3,
};
const SCALE = `${SCALES_ELSEWHERE}|${Object.keys(SCALES).join('|')}`;
const scaleOf = (said: string): number => scaleElsewhere(said) ?? SCALES[said.toLowerCase()] ?? 1;
const NUMBER = '\\d[\\d,]*(?:\\.\\d+)?';
const SCALED = new RegExp(
  `(?<![\\d.,제])(${NUMBER}\\s?(?:${SCALE})(?![a-z])(?:\\s?${NUMBER}\\s?(?:${SCALE})(?![a-z]))*(?:\\s?\\d{1,3}(?:,\\d{3})?(?=\\s?[원円元]))?)`,
  'gi',
);
const STEP = new RegExp(`(${NUMBER})\\s?(${SCALE})?`, 'gi');
/** A sum or a count written out: it says what it is of, or is set off in thousands. */
const WRITTEN =
  /(?<![\d.,제])(\d{1,3}(?:,\d{3})+|\d{4,})(?=\s?(?:원|달러|불|유로|엔|명|건|개|톤|대|주|호|가구|세대|won|dollars|euros?|€|people|[円元圆圓人名件個个台戸户]|zł|kr|₽|руб)(?![가-힣a-z]{3}))/gi;
const SUM_OF_MONEY = /(?<=[$₩€£¥₹฿₫₺₽₪]\s?)(\d{1,3}(?:,\d{3})+|\d{4,})(?![\d,.]*\d)/g;

/** Units by the name they are kept under. */
const UNITS: Record<string, string> = {
  km: 'km|킬로미터|키로미터|kilomet(?:er|re)s?|キロメートル|公里|千米|км|กิโลเมตร|كم',
  m: 'm|미터|met(?:er|re)s?|メートル|米|м|เมตร|متر',
  cm: 'cm|센티미터|센치미터|센티|센치',
  mm: 'mm|밀리미터|미리',
  kg: 'kg|킬로그램|키로그램|kilograms?|キログラム|公斤|千克|кг|กิโลกรัม',
  g: 'g|그램|grams?',
  t: 't|톤|tons?|tonnes?|トン|吨|噸|ตัน',
  l: 'l|리터|lit(?:er|re)s?',
  ml: 'ml|밀리리터',
  ft: 'ft|피트|feet|foot',
  nm: 'nm|해리|nautical miles?',
  kt: 'kts?|노트|knots?',
  m2: 'm2|㎡|m²|제곱미터|평방미터|square met(?:er|re)s?|平方メートル|平方米|平方公尺',
  '%': '%|퍼센트|프로(?![가-힣])|percent|per cent|パーセント',
  c: '℃|°c|섭씨',
};
const UNIT_OF = Object.entries(UNITS).map(([name, said]) => [name, new RegExp(`^(?:${said})$`, 'i')] as const);
const UNIT = `(${Object.values(UNITS).join('|')})(?![a-z\\d²])`;
const MEASURE = new RegExp(`(?<![\\d.,제])(${NUMBER})\\s?${UNIT}`, 'gi');
const UNIT_AFTER = new RegExp(`^\\s?${UNIT}`, 'i');

/** "오후 6시", "18시 30분", "午後3時半", "下午3点", "6:30 pm", "18:30"; not "8시간", "8時間". */
const HOUR =
  /(?:(오전|오후|낮|밤|새벽|午前|午後|上午|下午|晚上|凌晨)\s*)?(?<!\d)(\d{1,2})\s*(?:시(?!간)|[時时](?![間间點点])|(?<=[午上晨]\s?\d{1,2}\s?)[点點])(?:\s*(\d{1,2})\s*[분分]|\s*([반半]))?/g;
const CLOCK =
  /(?:(오전|오후|午前|午後|上午|下午|晚上|凌晨)\s*)?(?<![\d:.])([01]?\d|2[0-4]):([0-5]\d)(?![\d:])(?:\s*([ap])\.?m\b)?/gi;

const two = (n: number | string) => String(n).padStart(2, '0');
const amount = (written: string) => Number(written.replace(/,/g, ''));
const rounded = (n: number) => String(Math.round(n * 1000) / 1000);
/** A year of two figures: '99 is 1999, '26 is 2026. */
const century = (yy: string) => `${Number(yy) >= 50 ? 19 : 20}${yy}`;

/** The text without its days, hours and telephone numbers: a number left in it is of something else. */
export const withoutTimes = (text: string): string =>
  [DAY, DAY_SHORT, DAY_EN, DAY_EN_FIRST, DAY_LAST_YEAR, DAY_OF_YEAR, MONTH, MONTH_EN, PHONE, PHONE_SHORT, HOUR, CLOCK]
    .reduce(
      (t, re) => t.replace(re, ' '),
      withoutRaised(text)
        .normalize('NFKC')
        .replace(/[‐‑‒–—−]/g, '-'),
    )
    // What is left of one whose beginning went: the last day of "4. 5.(월)~5. 28.", the month of "매년 3월".
    .replace(/(?<![\d.])\d{1,2}\.\s?\d{1,2}\.(?!\d)|(?<!\d)\d{1,2}\s?[월일](?![가-힣])/g, ' ');

/** The values a text states, the most telling first: whole dates and telephone numbers, then the rest. */
export function valuesIn(text: string, most = MOST): string[] {
  const t = inCommonYears(
    withPoints(
      withoutRaised(text)
        .normalize('NFKC')
        .replace(/[‐‑‒–—−]/g, '-'),
    ),
  );
  const sure = new Set<string>();
  const rest = new Set<string>();
  const day = (y: string | undefined, m: string | number, d: string) => {
    const [month, date] = [Number(m), Number(d)];
    if (month < 1 || month > 12 || date < 1 || date > 31) return;
    if (y) {
      sure.add(`${y}-${two(month)}-${two(date)}`);
      rest.add(`${y}-${two(month)}`);
    }
    rest.add(`--${two(month)}-${two(date)}`);
  };
  const month = (y: string, m: string | number) => {
    if (Number(m) >= 1 && Number(m) <= 12) rest.add(`${y}-${two(m)}`);
  };
  const named = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
  for (const m of t.matchAll(DAY)) day(m[1], m[2]!, m[3]!);
  for (const m of t.matchAll(DAY_RUN)) day(m[1], m[2]!, m[3]!);
  for (const m of t.matchAll(DAY_SHORT))
    day(century((m[1] ?? m[4] ?? m[7])!), (m[2] ?? m[5] ?? m[8])!, (m[3] ?? m[6] ?? m[9])!);
  for (const m of t.matchAll(DAY_EN)) day(m[3], named(m[1]!), m[2]!);
  for (const m of t.matchAll(DAY_EN_FIRST)) day(m[3], named(m[2]!), m[1]!);
  for (const m of t.matchAll(DAY_FIRST)) day(m[3], m[2]!, m[1]!);
  for (const m of t.matchAll(DAY_NAMED)) {
    const its = MONTH_OF.get(m[2]!.toLowerCase());
    if (its) day(m[3], its, m[1]!);
  }
  for (const m of t.matchAll(DAY_NAMED_LAST)) {
    const its = MONTH_OF.get(m[2]!.toLowerCase());
    if (its) day(m[1], its, m[3]!);
  }
  for (const m of t.matchAll(DAY_VIETNAMESE)) {
    if (m[1]) day(m[3], m[2]!, m[1]);
    else month(m[3]!, m[2]!);
  }
  for (const m of t.matchAll(DAY_LAST_YEAR)) {
    const [first, second] = [m[1]!, m[2]!];
    if (Number(first) > 12) day(m[3], second, first);
    else day(m[3], first, second);
  }
  for (const m of t.matchAll(DAY_OF_YEAR)) day(undefined, m[1]!, m[2]!);
  for (const m of t.matchAll(MONTH)) month(m[1]!, (m[2] ?? m[3] ?? m[4])!);
  for (const m of t.matchAll(MONTH_EN)) month(m[2]!, named(m[1]!));
  for (const m of t.matchAll(MONTH_NAMED)) {
    const its = MONTH_OF.get(m[1]!.toLowerCase());
    if (its) month(m[2]!, its);
  }

  const phone = (digits: string, local: string) => {
    sure.add(`tel:${digits}`);
    sure.add(`tel:${local}`);
  };
  for (const m of t.matchAll(PHONE)) phone(`0${m[1]}${m[2]}${m[3]}`, `${m[2]}${m[3]}`);
  for (const m of t.matchAll(PHONE_ABROAD)) {
    const digits = m[1]!.replace(/\D/g, '');
    if (digits.length >= 9 && digits.length <= 15) sure.add(`tel:${digits}`);
  }
  for (const m of t.matchAll(PHONE_GROUPS)) {
    if (m[1]) phone(`${m[1]}${m[2]}${m[3]}`, `${m[2]}${m[3]}`);
    else {
      const digits = m[4]!.replace(/\D/g, '');
      if (digits.length >= 9 && digits.length <= 12) sure.add(`tel:${digits}`);
    }
  }
  for (const m of t.matchAll(PHONE_SHORT)) if (!YEARS.test(m[0])) sure.add(`tel:${m[1]}${m[2]}`);
  for (const [run] of t.matchAll(PHONE_RUN)) {
    sure.add(`tel:${run}`);
    if (run.startsWith('0')) for (const n of LOCAL) if (run.length - n >= 2) sure.add(`tel:${run.slice(-n)}`);
  }

  const measured = (n: number, said: string | undefined) => {
    const unit = said && UNIT_OF.find(([, names]) => names.test(said))?.[0];
    if (unit) rest.add(`${rounded(n)}${unit}`);
  };
  for (const m of t.matchAll(SCALED)) {
    let sum = 0;
    for (const [, n, scale] of m[1]!.matchAll(STEP)) sum += amount(n!) * (scale ? scaleOf(scale) : 1);
    if (sum >= 1000) rest.add(`n:${rounded(sum)}`);
    // "1만 피트" is a measure as "10,000ft" is.
    measured(sum, UNIT_AFTER.exec(t.slice(m.index + m[0].length))?.[1]);
  }
  for (const re of [WRITTEN, SUM_OF_MONEY])
    for (const m of t.matchAll(re)) if (amount(m[1]!) >= 1000) rest.add(`n:${amount(m[1]!)}`);
  for (const m of t.matchAll(MEASURE)) measured(amount(m[1]!), m[2]);

  const time = (half: string | undefined, h: string, min: string | undefined) => {
    let hour = Number(h);
    if (hour > 24) return;
    if (/^(?:오후|밤|午後|下午|晚上|p)$/i.test(half ?? '') && hour < 12) hour += 12;
    if (/^(?:오전|새벽|午前|上午|凌晨|a)$/i.test(half ?? '') && hour === 12) hour = 0;
    rest.add(`${two(hour)}:${two(min ?? 0)}`);
  };
  for (const m of t.matchAll(HOUR)) time(m[1], m[2]!, m[4] ? '30' : m[3]);
  for (const m of t.matchAll(CLOCK)) time(m[1] ?? m[4], m[2]!, m[3]);
  return [...sure, ...rest].slice(0, most);
}

/**
 * What a passage earns by stating a value the query states, beside what its words earn it (some 10 for a seldom word, 40
 * for a short query matched whole): a whole date or a telephone number says which passage is meant, "10%" is in a
 * hundred. The engine scores a keyword by its boost alone, however seldom it is, so the kinds are told apart here.
 */
const EARNS: Array<[RegExp, number]> = [
  [/^(?:\d{4}-\d{2}-\d{2}$|tel:)/, 30],
  [/^n:/, 20],
  [/^--/, 8],
  [/^\d{4}-\d{2}$/, 5],
  [/^[\d.]+(?!%)[a-z]/, 5],
  [/./, 2],
];
/** Values of a query looked for, at the most. */
const ASKED_MOST = 12;
const DAY_WHOLE = /^\d{4}-\d{2}-\d{2}$/;
const isSure = (v: string) => DAY_WHOLE.test(v) || v.startsWith('tel:');

/** The values a query states. A date said whole is asked for whole: its month, or its day in any year, is another date. */
function askedOf(query: string): string[] {
  const values = valuesIn(query, ASKED_MOST);
  // The one number of a query, seven or eight figures long, may be a telephone number typed without its hyphen.
  const run = /^\D*(\d{7,8})\D*$/.exec(query)?.[1];
  if (run && !values.some((v) => v.startsWith('tel:'))) values.push(`tel:${run}`);
  const whole = values.some((v) => DAY_WHOLE.test(v));
  // Of a telephone number, the longest form that is said.
  return values.filter((v) => !whole || !/^(?:\d{4}-\d{2}|--\d{2}-\d{2})$/.test(v));
}

/**
 * The clauses a query's values make over the passages: one each.
 * A passage that states the date, the number or the sum asked about holds what is asked however few of the other words it
 * has (`full.value`).
 */
export const valueClauses = (query: string): Record<string, unknown>[] =>
  askedOf(query).map((v) => {
    const boost = EARNS.find(([kind]) => kind.test(v))![1];
    return {
      term: { values: { value: v, boost, ...(isSure(v) || v.startsWith('n:') ? { _name: `full.value.${v}` } : {}) } },
    };
  });

/** Whether a text states a date, a telephone number or a sum that the query does, in whatever form. */
export function statesAsked(query: string): ((text: string) => boolean) | undefined {
  const asked = askedOf(query).filter((v) => isSure(v) || v.startsWith('n:'));
  if (!asked.length) return undefined;
  return (text) => {
    const said = new Set(valuesIn(text));
    return asked.some((v) => said.has(v));
  };
}

/** A query that is a date or a number and nothing else: what states it is what was looked for. */
export const isValue = (query: string): boolean =>
  !/[^\d\s.,:/()~'’+-]/.test(query.replace(/(?<=\d\s*)[년월일]/g, '')) && askedOf(query).some(isSure);
