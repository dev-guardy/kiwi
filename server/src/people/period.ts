/**
 * The stretch of time a question asks of: "다음 주 회의", "what is due in March", "1월 20일 당직".
 *
 * What people call a day, a week or a month is kept by the languages' own data (Unicode CLDR, which Intl speaks from):
 * "모레", "last week", "20 January". So the names of the days around today are written out from it and looked for in the
 * question, and none is spelled out here. What is said in more words than these is for a model to read (asked.ts).
 */
import { config } from '../config.ts';
import { asked, LANGUAGES as CONTENT } from '../content/index.ts';
import { plusDays, weekdayOf } from './due.ts';
import { plain, wordsOf } from './short.ts';

export interface Period {
  from: string;
  to: string;
  /** The words of the question that say it. */
  words: string[];
}
type Span = readonly [from: string, to: string];

/** The languages a question may be in; the dates of English are written in two orders. */
const LANGUAGES = CONTENT.flatMap((l) => (l === 'en' ? ['en-GB', 'en-US'] : [l]));
/** Words that name one stretch, at the most: "20 January 2027", "다음 주 화요일". */
const WORDS_MOST = 4;
const DAYS_AHEAD = 365;
const WEEK = 7;
const MONTHS = 12;
const QUARTER = 3;
const THIRD = 10;

const at = (day: string) => new Date(Date.parse(day));
const weekdays = new Intl.DateTimeFormat(config.contentLang, { weekday: 'short', timeZone: 'UTC' });
/** A day with the weekday it is, which a model gets wrong when it has to work it out. */
export const dayNamed = (day: string) => `${day}(${weekdays.format(at(day))})`;
const monthOf = (day: string, plus = 0, long = 1): Span => {
  const [y, m] = [Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1 + plus];
  const first = (n: number) => new Date(Date.UTC(y, n, 1)).toISOString().slice(0, 10);
  return [first(m), plusDays(first(m + long), -1)];
};
const weekOf = (day: string, plus = 0): Span => {
  const monday = plusDays(day, 1 - weekdayOf(day) + WEEK * plus);
  return [monday, plusDays(monday, WEEK - 1)];
};
const quarterOf = (day: string, plus = 0): Span =>
  monthOf(day, -((Number(day.slice(5, 7)) - 1) % QUARTER) + QUARTER * plus, QUARTER);
const yearOf = (day: string, plus = 0): Span => {
  const y = Number(day.slice(0, 4)) + plus;
  return [`${y}-01-01`, `${y}-12-31`];
};

let made: { today: string; names: Map<string, Span> } | undefined;
/** What the days, weeks and months around today are called, as names are compared. */
function namesOn(today: string): Map<string, Span> {
  if (made?.today === today) return made.names;
  const names = new Map<string, Span>();
  const { spans } = asked;
  // The first to come by a name is the one it means: "March" is this one while it lasts.
  const name = (said: string, span: Span) => {
    const key = plain(said);
    if (/\p{L}/u.test(key) && [...key].length > 1 && !names.has(key)) names.set(key, span);
  };
  for (const l of LANGUAGES) {
    const relative = new Intl.RelativeTimeFormat(l, { numeric: 'auto' });
    const written = (options: Intl.DateTimeFormatOptions) => {
      const f = new Intl.DateTimeFormat(l, { ...options, timeZone: 'UTC' });
      return (day: string) => f.format(at(day));
    };
    const weekday = written({ weekday: 'long' });
    for (const n of [0, 1, 2, -1]) {
      const day = plusDays(today, n);
      name(relative.format(n, 'day'), [day, day]);
      const week = weekOf(today, n);
      const called = relative.format(n, 'week');
      name(called, week);
      for (let i = 0; i < WEEK; i++) {
        const d = plusDays(week[0], i);
        name(`${called} ${weekday(d)}`, [d, d]);
        if (n === 1) for (const said of spans.next(weekday(d))) name(said, [d, d]);
      }
      name(relative.format(n, 'month'), monthOf(today, n));
      name(relative.format(n, 'quarter'), quarterOf(today, n));
      name(relative.format(n, 'year'), yearOf(today, n));
    }
    for (let n = 0; n < WEEK; n++) name(weekday(plusDays(today, n)), [plusDays(today, n), plusDays(today, n)]);
    const months = [written({ month: 'long' }), written({ month: 'short' })];
    const ofYear = written({ month: 'long', year: 'numeric' });
    const year = written({ year: 'numeric' });
    for (const n of [-1, 0, 1, 2]) name(year(yearOf(today, n)[0]), yearOf(today, n));
    for (let n = 0; n < MONTHS; n++) for (const f of months) name(f(monthOf(today, n)[0]), monthOf(today, n));
    for (let n = -MONTHS; n < 2 * MONTHS; n++) name(ofYear(monthOf(today, n)[0]), monthOf(today, n));
    const days = [
      written({ month: 'long', day: 'numeric' }),
      written({ month: 'short', day: 'numeric' }),
      written({ year: 'numeric', month: 'long', day: 'numeric' }),
    ];
    for (let n = 0; n < DAYS_AHEAD; n++)
      for (const f of days) name(f(plusDays(today, n)), [plusDays(today, n), plusDays(today, n)]);
  }
  // Quarters and halves by their number have no name in that data.
  const year = yearOf(today)[0];
  for (const y of [0, 1]) {
    const first = `${Number(year.slice(0, 4)) + y}-01-01`;
    const coming = (span: Span) => span[1] >= today;
    for (let q = 0; q < MONTHS / QUARTER; q++) {
      const span = quarterOf(first, q);
      if (coming(span)) for (const said of spans.quarter(q + 1)) name(said, span);
    }
    spans.half.forEach((said, h) => {
      const span = monthOf(first, (h * MONTHS) / 2, MONTHS / 2);
      if (coming(span)) for (const s of said) name(s, span);
    });
  }
  made = { today, names };
  return names;
}

let monthNames: Array<readonly [RegExp, number]> | undefined;
/** The months a text names: "매년 8월 말까지" the eighth. */
export function monthsNamed(text: string): Set<number> {
  monthNames ??= LANGUAGES.flatMap((l) =>
    (['long', 'short'] as const).flatMap((month) => {
      const f = new Intl.DateTimeFormat(l, { month, timeZone: 'UTC' });
      return Array.from({ length: MONTHS }, (_, m) => {
        const said = f.format(new Date(Date.UTC(2000, m, 1)));
        // "11월" does not name the first month, nor does "Market" the third.
        return [
          new RegExp(`(?<![\\p{L}\\p{N}])${said}${/^\p{sc=Latin}+$/u.test(said) ? '(?!\\p{L})' : ''}`, 'u'),
          m + 1,
        ] as const;
      });
    }),
  );
  return new Set(monthNames.filter(([name]) => name.test(text)).map(([, m]) => m));
}

const daysIn = ([from, to]: Span) => (Date.parse(to) - Date.parse(from)) / 86_400_000;
const isIn = ([from, to]: Span, [first, last]: Span) => from >= first && to <= last;
/** The same days of a month, a quarter or a half in another year. */
const inYear = ([from, to]: Span, year: number): Span => {
  const by = year - Number(from.slice(0, 4));
  const moved = (day: string) => `${Number(day.slice(0, 4)) + by}${day.slice(4)}`;
  // The last of February is another day in a leap year.
  return [moved(from), plusDays(moved(plusDays(to, 1)), -1)];
};

/** The stretch of time a question names, where it names one; `stems` are what a word may be without what hangs on it ("3월에"). */
export function periodIn(question: string, today: string, stems: (word: string) => readonly string[]): Period | null {
  const names = namesOn(today);
  const words = wordsOf(question);
  const found: Array<{ span: Span; words: string[] }> = [];
  const taken = new Set<number>();
  for (let long = Math.min(WORDS_MOST, words.length); long > 0; long--)
    for (let i = 0; i + long <= words.length; i++) {
      const own = Array.from({ length: long }, (_, k) => i + k);
      if (own.some((k) => taken.has(k))) continue;
      const said = words.slice(i, i + long);
      const before = said.slice(0, -1).join('');
      const last = said.at(-1)!;
      const key = [last, ...stems(last)].map((x) => plain(before + x)).find((x) => names.has(x));
      if (!key) continue;
      found.push({ span: names.get(key)!, words: said });
      for (const k of own) taken.add(k);
    }
  if (!found.length) return null;
  const all = found.flatMap((x) => x.words);
  const [narrow, ...wider] = found.map((x) => x.span).sort((a, b) => daysIn(a) - daysIn(b)) as [Span, ...Span[]];
  // "내년 상반기" is that half of next year; "1월 5일부터 1월 10일까지" is from the one day to the other.
  const same = wider.find((x) => daysIn(x) === daysIn(narrow));
  if (same) {
    const ends = [narrow, same].flat().sort();
    return { from: ends[0]!, to: ends.at(-1)!, words: all };
  }
  const [year] = wider;
  const of = year && !isIn(narrow, year) ? inYear(narrow, Number(year[0].slice(0, 4))) : narrow;
  const whole = !year || isIn(of, year) ? of : narrow;
  const { parts } = asked.spans;
  // A third of a month, where a word beside it says which.
  const part = words.find((w, i) => !taken.has(i) && parts.some((p) => p.some((x) => plain(x) === plain(w))));
  const which =
    part && whole[0].endsWith('-01') && daysIn(whole) <= 31
      ? parts.findIndex((p) => p.some((x) => plain(x) === plain(part)))
      : -1;
  const from = which > 0 ? plusDays(whole[0], THIRD * which) : whole[0];
  const to = which === 0 || which === 1 ? plusDays(from, THIRD - 1) : whole[1];
  return { from, to, words: which < 0 ? all : [...all, part!] };
}
