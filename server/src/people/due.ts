/**
 * When something is due (people/): the days "매 분기 다음 달 10일까지" or "the third Thursday of each month" fall on. Pure.
 *
 * A model is not asked to work days out. It writes what the words mean as a rule (when.ts), the way a calendar keeps a
 * repeating entry (RFC 5545), and the days are counted here for whatever stretch of time is looked at.
 */
import { z } from 'zod';
import { realDate } from '../ingest/profile-check.ts';

/** One day, or a stretch that ends on it. */
export interface Once {
  on: string;
  from?: string;
  /** Only the month is known ("2027년 1월 중"), or only the week: `on` is its last day. */
  only?: 'month' | 'week';
}
/**
 * What comes round in months of the year, or in those of one year: a day of the month, its last, a weekday of one of its
 * weeks ("셋째 주 수요일"; Monday is 1), or a whole week; or one of its working days. `from` is where a stretch begins, in the same month unless it names one.
 */
export interface Round {
  months: number[];
  year?: number;
  day?: number | 'end';
  week?: number | 'last';
  weekday?: number;
  /** The fifth working day, or the last: counted Monday to Friday, as RFC 5545 has it (BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1). */
  workday?: number | 'last';
  from?: { month?: number; day?: number; weekday?: number };
  /** Days after it: "within 45 days of the end of each quarter". */
  plus?: number;
  /** Only in every so many years counted from a day: "by 31 December of every third year from 1 January 2027". */
  apart?: { years: number; since: string };
}
/** What comes round every week, on these days of it. */
export interface Weekly {
  weekdays: number[];
}
/**
 * How often, and no word of when: "분기별 1회", "every other month". What RFC 5545 has as FREQ and INTERVAL, with nothing
 * to count from; TimeML calls it a set. It is on no day, and is not to be put on one.
 */
export interface Often {
  every: (typeof SPANS)[number];
  /** Every so many of them, where that is more than one. */
  n?: number;
}
/** The shortest first. */
export const SPANS = ['week', 'month', 'quarter', 'half', 'year'] as const;
export type Due = Once | Round | Weekly | Often;

/** A day something falls on, or the stretch that ends on it. */
export interface Falls {
  on: string;
  from?: string;
  /** Only the month is known ("매년 3월에"), or only the week: it stands for the whole of it and not for its last day. */
  only?: 'month' | 'week';
}

/** A day written out in full, and one there is. */
export const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && realDate(s);
const pad = (n: number) => String(n).padStart(2, '0');
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
/** Days in a month. */
const length = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
export const plusDays = (day: string, n: number) =>
  new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);
/** Monday is 1, Sunday 7. */
export const weekdayOf = (day: string): number => new Date(Date.parse(day)).getUTCDay() || 7;

const THURSDAY = 4;
/** A weekday of a month: its third Wednesday, its last Friday. */
function nth(y: number, m: number, week: number | 'last', weekday: number): string | undefined {
  const first = 1 + ((weekday - weekdayOf(iso(y, m, 1)) + 7) % 7);
  const all = [0, 7, 14, 21, 28].map((n) => first + n).filter((d) => d <= length(y, m));
  const d = week === 'last' ? all.at(-1) : all[week - 1];
  return d ? iso(y, m, d) : undefined;
}

/** A working day of a month. No holiday is known here: the words of the source stand beside the day. */
function working(y: number, m: number, n: number | 'last'): string | undefined {
  const all = Array.from({ length: length(y, m) }, (_, i) => iso(y, m, i + 1)).filter((d) => weekdayOf(d) < 6);
  return n === 'last' ? all.at(-1) : all[n - 1];
}

/** Which year from a day another is in: the first until a year has gone by, and on the very day three years on the third. */
function yearFrom(since: string, day: string): number {
  const gone = Number(day.slice(0, 4)) - Number(since.slice(0, 4)) - (day.slice(5) < since.slice(5) ? 1 : 0);
  return day.slice(5) === since.slice(5) ? gone : gone + 1;
}
const isYear = ({ years, since }: NonNullable<Round['apart']>, day: string): boolean => {
  const n = yearFrom(since, day);
  return n > 0 && n % years === 0;
};

/** The one day or stretch of a round in a month. */
function inMonth(r: Round, y: number, m: number): Falls | undefined {
  if (r.workday !== undefined) {
    const on = working(y, m, r.workday);
    return on ? { on } : undefined;
  }
  if (r.week !== undefined && r.weekday === undefined) {
    // A week belongs to the month that has its Thursday, as weeks of a year are counted (ISO 8601).
    const thursday = nth(y, m, r.week, THURSDAY);
    return thursday
      ? { from: plusDays(thursday, 1 - THURSDAY), on: plusDays(thursday, 7 - THURSDAY), only: 'week' }
      : undefined;
  }
  const last = r.day === undefined || r.day === 'end';
  // "Monday to Friday of the first week" is one week: its Friday is that of the week the Monday is in.
  const begins = r.from?.weekday !== undefined && r.week !== undefined ? nth(y, m, r.week, r.from.weekday) : undefined;
  if (begins) return { from: begins, on: plusDays(begins, (r.weekday! - r.from!.weekday! + 7) % 7) };
  const on =
    r.week !== undefined
      ? nth(y, m, r.week, r.weekday!)
      : iso(y, m, last ? length(y, m) : Math.min(r.day as number, length(y, m)));
  if (!on) return undefined;
  if (r.from?.day !== undefined) {
    const { month = m, day } = r.from;
    const at = (year: number) => iso(year, month, Math.min(day, length(year, month)));
    // From the 20th of December to the 10th of January begins the year before.
    return { from: at(y) <= on ? at(y) : at(y - 1), on };
  }
  return r.week === undefined && r.day === undefined ? { from: iso(y, m, 1), on, only: 'month' } : { on };
}

/** The days of what is held once though told as if of any year ("1. 7.(목)"): the first to come from a day on, in the year after it. */
export const onceFrom = (due: readonly Due[], day: string): Due[] =>
  due.flatMap((d): Due[] => ('months' in d && !d.year ? falls([d], day, plusDays(day, 365)) : [d]));

/** From the first of a month to its last is the month. */
const asMonth = (f: Falls): Falls =>
  f.from === `${f.on.slice(0, 7)}-01` && !f.only && plusDays(f.on, 1).endsWith('-01') ? { ...f, only: 'month' } : f;

const isWeekly = (d: Due): d is Weekly => 'weekdays' in d;
const isOften = (d: Due): d is Often => 'every' in d;

/** The days things fall on between two days, both counted, in order. What comes round every week fills no calendar, and what is on no known day is on none. */
export function falls(due: readonly Due[], first: string, last: string): Falls[] {
  const out = new Map<string, Falls>();
  const take = (told: Falls | undefined) => {
    const f = told && asMonth(told);
    if (f && f.on >= first && (f.from ?? f.on) <= last) out.set(`${f.from ?? ''}/${f.on}`, f);
  };
  for (const d of due) {
    if (isWeekly(d) || isOften(d)) continue;
    if ('on' in d) {
      take(d);
      continue;
    }
    // A stretch can end the year after the last day asked for.
    const years = d.year ? [d.year, d.year] : [Number(first.slice(0, 4)), Number(last.slice(0, 4)) + (d.from ? 1 : 0)];
    // Counted on from a day, it can come the year after that.
    const plus = d.plus ?? 0;
    for (let y = years[0]! - (plus > 0 && !d.year ? 1 : 0); y <= years[1]! + (plus < 0 && !d.year ? 1 : 0); y++)
      for (const m of d.months) {
        const f = inMonth(d, y, m);
        if (f && d.apart && !isYear(d.apart, f.on)) continue;
        take(f && plus ? { on: plusDays(f.on, plus) } : f);
      }
  }
  return [...out.values()].sort((a, b) => a.on.localeCompare(b.on) || (a.from ?? a.on).localeCompare(b.from ?? b.on));
}

/** The days of the week it comes round on, every week. */
export const weekly = (due: readonly Due[]): number[] =>
  [...new Set(due.filter(isWeekly).flatMap((d) => d.weekdays))].sort((a, b) => a - b);
const WEEK = 7;
/** The first of some days of the week, from a day on. */
export const firstOn = (weekdays: readonly number[], from: string): string =>
  plusDays(from, Math.min(...weekdays.map((w) => (w - weekdayOf(from) + WEEK) % WEEK)));
/** How often it is, where that is all that is known. */
export const oftenOf = (due: readonly Due[]): Often | null => (due.every(isOften) && due[0]) || null;
/** Whether it comes round, and is not of one time only. */
export const comesRound = (due: readonly Due[]): boolean =>
  due.some((d) => isWeekly(d) || isOften(d) || ('months' in d && !d.year));
/** The last of the days that are written out, and not of what comes round. */
export const lastDay = (due: readonly Due[]): string | null =>
  due.reduce<string | null>((last, d) => ('on' in d && d.on > (last ?? '') ? d.on : last), null);
/** Whether it is on a day or in days that were, and comes no more. */
export const isOver = (due: readonly Due[], today: string): boolean =>
  due.length > 0 &&
  due.every((d) => ('on' in d ? d.on < today : 'months' in d && !!d.year && !falls([d], today, '9999-12-31').length));

// ───────────────────────── as a model writes them ─────────────────────────

const whole = z.coerce.number().int();
const inRange = (from: number, to: number) => whole.min(from).max(to);
const maybe = <T extends z.ZodType>(t: T) => t.nullish().catch(null);
const dayOf = z.union([inRange(1, 31), z.literal('end')]);
/** An end of a stretch: a day written out, or one of any year. */
const End = z.union([
  z.string(),
  z.object({ month: maybe(inRange(1, 12)), day: maybe(dayOf), weekday: maybe(inRange(1, 7)) }),
]);
/** One rule as a model writes it: every field there may be, most of them left out. */
export const RuleReply = z.object({
  on: maybe(z.string()),
  from: maybe(End),
  to: maybe(End),
  year: maybe(inRange(1990, 2100)),
  months: maybe(z.array(inRange(1, 12))),
  day: maybe(dayOf),
  week: maybe(z.union([inRange(1, 5), z.literal('last')])),
  weekday: maybe(inRange(1, 7)),
  weekdays: maybe(z.array(inRange(1, 7))),
  workday: maybe(z.union([inRange(1, 23), z.literal('last')])),
  days_after: maybe(inRange(-366, 366)),
  every: maybe(z.enum(SPANS)),
  n: maybe(inRange(1, 100)),
  since: maybe(z.string()),
});
export type RuleReply = z.infer<typeof RuleReply>;

const each = (n: readonly number[]) => [...new Set(n)].sort((a, b) => a - b);
const MONTHS = 12;
/** Spans that are so many months, by how many. */
const OF_MONTHS = new Map<number, Often>([
  [3, { every: 'quarter' }],
  [6, { every: 'half' }],
  [MONTHS, { every: 'year' }],
]);
const oftenAs = (every: Often['every'], n: number): Often =>
  (every === 'month' && OF_MONTHS.get(n)) || (n > 1 ? { every, n } : { every });

/** A rule as it can be counted with; nothing where it says no day, or names a weekday its own date is not. */
export function ruleOf(r: RuleReply): Due | null {
  const since = r.since && isDay(r.since) ? r.since : null;
  const apart = r.every === 'year' && r.months?.length && since ? { years: r.n ?? 1, since } : null;
  if (apart) {
    const each = ruleOf({ ...r, every: null });
    return each && 'months' in each ? { ...each, apart } : null;
  }
  if (r.every) return oftenAs(r.every, r.n ?? 1);
  if (r.weekdays?.length) return { weekdays: each(r.weekdays) };
  const month = /^(\d{4})-(\d{2})$/.exec(r.on ?? '');
  if (month) {
    const [y, m] = [Number(month[1]), Number(month[2])];
    return m >= 1 && m <= 12 ? { from: iso(y, m, 1), on: iso(y, m, length(y, m)), only: 'month' } : null;
  }
  if (r.on) return isDay(r.on) && (!r.weekday || weekdayOf(r.on) === r.weekday) ? { on: r.on } : null;
  if (typeof r.from === 'string' || typeof r.to === 'string') {
    const { from, to } = r;
    return typeof from === 'string' && typeof to === 'string' && isDay(from) && isDay(to) && from <= to
      ? { ...(from < to ? { from } : {}), on: to }
      : null;
  }
  const { from, to } = r;
  if (!!from !== !!to) return null;
  const months = r.months?.length ? each(r.months) : to?.month ? [to.month] : [];
  if (!months.length) return null;
  const base = { months, ...(r.year ? { year: r.year } : {}) };
  if (r.workday) return { ...base, workday: r.workday };
  // Some day of every month is no day of any.
  if (months.length === MONTHS && !from && !r.week && !r.day) return { every: 'month' };
  if (!from || !to)
    return {
      ...base,
      ...(r.week ? { week: r.week, ...(r.weekday ? { weekday: r.weekday } : {}) } : r.day ? { day: r.day } : {}),
      ...(r.days_after ? { plus: r.days_after } : {}),
    };
  if (r.week)
    return from.weekday && to.weekday
      ? { ...base, week: r.week, weekday: to.weekday, from: { weekday: from.weekday } }
      : null;
  if (!from.day || from.day === 'end' || !to.day) return null;
  // Where the ends name their months, the stretch ends in the one the end names.
  const other = from.month && to.month && from.month !== to.month ? { month: from.month } : {};
  return { ...base, months: to.month ? [to.month] : months, day: to.day, from: { ...other, day: from.day } };
}
