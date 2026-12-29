/**
 * What a question asks of the calendar: "이사회 언제야?", "다음 주 회의", "deadlines in March".
 *
 * Its words are taken apart into the time it asks of (period.ts), words that ask only when ("언제", "일정", "마감"), and what
 * is left, which names a thing, a unit or somebody. Where nothing in the calendar has those words, "연말정산 서류" is
 * looked for by its meaning: the nearest things by their vectors, and of them those the wiki's cross-encoder finds the
 * question to be about.
 */
import { prompts, asked as said } from '../content/index.ts';
import { judge } from '../search/query.ts';
import { errorMessage, log } from '../util/log.ts';
import {
  type CalendarAsked,
  type CalendarEntry,
  type CalendarView,
  calendarOf,
  isSame,
  onItsDay,
  type Thing,
  thingsIn,
} from './calendar.ts';
import { plusDays } from './due.ts';
import { alike, nearestOf } from './meaning.ts';
import { dayNamed, periodIn } from './period.ts';
import { joins, plain, wordsOf } from './short.ts';
import { askedOf, type Known } from './store.ts';
import { daysTold, type PeopleTold } from './told.ts';
import type { Unit } from './units.ts';

/** How far ahead something asked for without a time is looked for: what comes once a year is in it once. */
export const AHEAD_DAYS = 365;
/** Where nothing is nearer: a year, and long enough for what comes round every few years. */
const FARTHER = [366, 6 * 366];
/** Things nearest in meaning that the cross-encoder is asked about. */
const NEAR_MOST = 16;
/** What it must make of a question and a thing for the one to be about the other; and of one that has the question's words. */
const ABOUT = 0.5;
const ABOUT_SAID = 0.2;
/** Shown over the results of a search. */
const SHOWN_MOST = 3;

const t = prompts.people.told;
const c = t.columns.duties;

export interface AskedWhen extends CalendarAsked {
  /** The question names a time: the days are of that, and not of whatever stretch was looked at. */
  period: boolean;
  /** It asks when, or for the calendar itself, and does not only name something: "3월" by itself names a month. */
  asks: boolean;
  /** What the question is about in its own words, for its meaning: `words` with the verbs, "회사 쉬는 날". */
  about: string;
  /** The question as it was typed. */
  question: string;
  /** Nobody said until when: what it names is looked for farther on, where it is on none of these days. */
  open?: boolean;
}

/** A question as the calendar is asked it, over a stretch of time unless it names one of its own. */
export async function askedWhen(
  known: Known,
  question: string,
  over: { from: string; to: string; unit?: Unit | null; open?: boolean },
): Promise<AskedWhen> {
  await askedOf(known, question);
  const heard = known.directory.heard.get(question);
  const stems = (w: string) => heard?.get(w)?.stems ?? [];
  const period = periodIn(question, known.today, stems);
  const left = wordsOf(question).filter((w) => !period?.words.includes(w));
  const says = (list: readonly string[]) => {
    const all = new Set(list.map(plain));
    return (w: string) => [w, ...stems(w)].some((x) => all.has(plain(x)));
  };
  const [isWhen, isDue] = [says(said.when), says(said.due)];
  const due = left.some(isDue);
  // Of one letter ("할 일") a word is in too much to say anything.
  let words = left.filter((w) => plain(w).length > 1 && !isWhen(w) && !isDue(w) && !heard?.get(w)?.asking);
  const isSaid = (w: string) => thingsIn(known).some((x) => x.text.includes(plain(w)));
  words = asOne(words, left, isSaid);
  words = words.map((w) => (isSaid(w) ? w : (stems(w).find(isSaid) ?? w)));
  // "스케쥴" is in no list. A word some dated thing has says something, whatever it is like.
  const strange = words.filter((w) => !isSaid(w));
  const like = strange.length ? await alike(strange, said.when).catch(() => strange.map(() => false)) : [];
  words = words.filter((w) => !like[strange.indexOf(w)]);
  // "쉬는 날" asks for one kind of day, and "뭐 하는 날" for whatever there is.
  const about = left.filter((w) => !isWhen(w) && !isDue(w));
  if (!words.length && about.some((w) => heard?.get(w)?.does?.some((v) => !said.lightVerbs.includes(v)))) words = about;
  return {
    ...over,
    question,
    about: about.join(' '),
    ...(period ? { from: period.from, to: period.to } : {}),
    words: words.join(' '),
    due,
    period: !!period,
    open: !!over.open && !period,
    asks: left.length > 0 && (!!period || due || left.some(isWhen) || like.some(Boolean)),
  };
}

/** "who is on call": a small word is of the one it stands by, where some dated thing has them together ("on-call: first line"). */
function asOne(words: readonly string[], question: readonly string[], isSaid: (w: string) => boolean): string[] {
  return words.map((w) => {
    const before = question[question.indexOf(w) - 1];
    const both = before && joins(before) ? `${before}-${w}` : w;
    return both !== w && isSaid(both) ? both : w;
  });
}

/**
 * The calendar a question asks for, and its last day: by its words, those of the sources' titles where no thing has them,
 * and else by what they mean.
 */
export async function calendarAsked(known: Known, asked: AskedWhen): Promise<CalendarView & { to: string }> {
  const { from, to } = asked;
  const some = (v: CalendarView) => v.entries.length > 0 || v.weekly.length > 0 || v.often.length > 0;
  const by = (way: Partial<CalendarAsked>) => {
    const near = { ...calendarOf(known, { ...asked, ...way }), to };
    if (near.entries.length || !asked.open) return near;
    for (const days of FARTHER) {
      const until = plusDays(from, days);
      if (until <= to) continue;
      const far = calendarOf(known, { ...asked, ...way, to: until });
      if (far.entries.length) return { ...far, to: until };
    }
    return near;
  };
  if (!asked.words) return { ...calendarOf(known, asked), to };
  const own = by({});
  if (some(own)) return own;
  const view = by({ titles: true });
  if (some(view)) return view;
  const things = await meant(known, asked, ABOUT);
  return things.size ? by({ words: '', only: things }) : view;
}

/** Of the things in the calendar, those the question is about. */
async function meant(known: Known, asked: Pick<AskedWhen, 'about' | 'question'>, floor: number): Promise<Set<Thing>> {
  try {
    const near = await nearThings(known, asked.about, NEAR_MOST);
    const about = await aboutOf(asked, near);
    return new Set(near.filter((_, i) => (about?.[i] ?? 0) >= floor));
  } catch (e) {
    log.warn('what a question asks of the calendar could not be told by its meaning', { error: errorMessage(e) });
    return new Set();
  }
}
/**
 * What the cross-encoder makes of a question against each thing; nothing where there is none to ask. The words it is
 * about are put to the thing's name, and to that with its source; the question as it was typed, to the name. Of the
 * three the two that make most of it count, evenly: "점검 결과 보고" is .6 of "소방 점검" by its name alone and nothing by
 * either of the others, and "Pay day" is what "when do we get paid" asks for whatever the source it is in is called.
 */
async function aboutOf(
  asked: Pick<AskedWhen, 'about' | 'question'>,
  things: readonly Thing[],
): Promise<number[] | null> {
  if (!things.length) return [];
  const names = things.map((x) => x.row.said.what);
  const sourced = things.map((x) => [x.row.said.what, x.source].filter(Boolean).join(' - '));
  const { about, question } = asked;
  const made = await Promise.all([
    judge(about, names),
    judge(about, sourced),
    ...(question === about ? [] : [judge(question, names)]),
  ]);
  if (made.some((x) => !x)) return null;
  return things.map((_, i) => {
    const [most = 0, next = 0] = made.map((x) => x?.[i] ?? 0).sort((a, b) => b - a);
    return (most + next) / 2;
  });
}

/** The days of a stretch with what comes round every week among them, once, on the first of its days. */
const inDays = (view: CalendarView, from: string, to: string): CalendarEntry[] =>
  [...view.entries, ...view.weekly.flatMap((h) => onItsDay(h, from, to) ?? [])].sort((a, b) =>
    dayOf(a).localeCompare(dayOf(b)),
  );

export interface DatesNamed {
  entries: CalendarEntry[];
  total: number;
}
/**
 * What a search is about that has a day: the next time of each, or all of it in the time the search names. Nothing where
 * it only names a unit or somebody, or a subject that a few dated things happen to touch.
 */
export async function datesNamed(known: Known, question: string): Promise<DatesNamed | null> {
  if (!thingsIn(known).length) return null;
  const { today } = known;
  const asked = await askedWhen(known, question, { from: today, to: plusDays(today, AHEAD_DAYS), open: true });
  if (!asked.words && !asked.asks) return null;
  const view = await calendarAsked(known, asked);
  const entries = inDays(view, asked.from, view.to);
  const says = (e: CalendarEntry) => plain([e.what, ...(e.turns ?? []).map((x) => x.what)].join(' '));
  const saying = (words: string) => entries.filter((e) => wordsOf(words).every((w) => says(e).includes(plain(w))));
  const named = asked.words ? saying(asked.words) : [];
  // "pay day": what has each word of it, "day" and all, comes before whatever else has "pay" in it.
  const best = [asked.words ? saying(question) : [], named, entries].find((list) => list.length) ?? [];
  const once = asked.period ? entries : nextOfEach(best);
  if (!once.length) return null;
  if (!asked.asks) {
    const things = new Map(thingsIn(known).map((x) => [x.id, x]));
    const own = once.flatMap((e) => things.get(e.id) ?? []);
    const about = await aboutOf(asked, own);
    // Without it, what has all of the words is taken for what they name, and nothing else is.
    const kept = about
      ? once.filter((_, i) => (about[i] ?? 0) >= (named.length ? ABOUT_SAID : ABOUT))
      : named.length
        ? once
        : [];
    return kept.length ? { entries: kept.slice(0, SHOWN_MOST), total: kept.length } : null;
  }
  return { entries: once.slice(0, SHOWN_MOST), total: once.length };
}
export interface DateSuggested {
  what: string;
  on: string;
  from?: string;
  only?: 'month' | 'week';
  time: string | null;
  deadline: boolean;
}
const SUGGESTED_MOST = 2;
/** Letters it takes before a thing is told by them: one is in too many. */
const SUGGESTED_FROM = 2;
/** The next days of the things whose names have the letters typed, those that begin with them first. */
export function datesBegun(known: Known, typed: string): DateSuggested[] {
  const letters = plain(typed);
  if (letters.length < SUGGESTED_FROM) return [];
  const begins = (x: Thing) => plain(x.view.what).startsWith(letters);
  const only = new Set(thingsIn(known).filter((x) => !x.row.said.turn && plain(x.view.what).includes(letters)));
  if (!only.size) return [];
  const first = new Set([...only].filter(begins).map((x) => x.id));
  const [from, to] = [known.today, plusDays(known.today, AHEAD_DAYS)];
  const next = nextOfEach(inDays(calendarOf(known, { from, to, only }), from, to));
  return [...next.filter((e) => first.has(e.id)), ...next.filter((e) => !first.has(e.id))]
    .slice(0, SUGGESTED_MOST)
    .map(({ what, on, from, only: known_, time, deadline }) => ({ what, on, from, only: known_, time, deadline }));
}

/** How far ahead the first page looks, and how much of it is there. */
const COMING_DAYS = 30;
const COMING_MOST = 5;
/** What comes next, each thing once and nobody's turns. What began before today and goes on is no news of the day, but the end of it is. */
export function datesComing(known: Known): CalendarEntry[] {
  const { today } = known;
  const { entries } = calendarOf(known, { from: today, to: plusDays(today, COMING_DAYS) });
  return nextOfEach(entries)
    .filter((e) => !e.turns && e.only !== 'month' && (e.deadline || (e.from ?? e.on) >= today))
    .sort((a, b) => dayOf(a).localeCompare(dayOf(b)))
    .slice(0, COMING_MOST);
}
/** The day that counts of several: the last of those something is due in, or of a month where no more is known; the first of any other. */
const dayOf = (e: Omit<Dated, 'on'> & { on: string }) => (e.deadline || e.only === 'month' ? e.on : (e.from ?? e.on));

/** Dated things told of to a question; more than these are counted. */
const TOLD_MOST = 40;
/** What the calendar says to a question that asks when, or of a time, where every word of it is accounted for; no model is asked. */
export async function toldByDate(known: Known, question: string): Promise<PeopleTold | null> {
  if (!thingsIn(known).length) return null;
  const { today } = known;
  const asked = await askedWhen(known, question, { from: today, to: plusDays(today, AHEAD_DAYS), open: true });
  if (!asked.asks) return null;
  const view = await calendarAsked(known, asked);
  const entries = asked.period ? view.entries : nextOfEach(view.entries);
  // What comes round every week is on no one day: told where no time is named, or where it is all there is. What is
  // only known to be done so often is told of whatever is asked for by its words.
  const undated = asked.period && entries.length ? [] : [...view.weekly, ...(asked.words ? view.often : [])];
  if (!entries.length && !undated.length) return null;
  const told = entries.slice(0, TOLD_MOST);
  const sources = new Map<string, string[]>();
  const from = (list: ReadonlyArray<{ document_id: string } | null>, line: string) => {
    for (const s of list) if (s) sources.set(s.document_id, [...(sources.get(s.document_id) ?? []), line]);
    return line;
  };
  const text = [
    ...(asked.period
      ? [t.dates.within(asked.from, asked.to, entries.length, sinceToday(entries, asked, today))]
      : entries.length
        ? [t.dates.ahead(entries.length)]
        : []),
    ...(entries.length >= TALLIED_FROM ? [t.dates.tally(tallyOf(entries, { from: asked.from, to: view.to }))] : []),
    ...told.map((e) => from(e.sources, entryLine(e))),
    ...(entries.length > told.length ? [t.result.more(entries.length - told.length)] : []),
    ...(undated.length ? [t.dates.undated(undated.length)] : []),
    ...undated.slice(0, TOLD_MOST).map((h) => from([h.source], undatedLine(h))),
  ].join('\n');
  return { text, sources: [...sources].map(([id, lines]) => ({ id, record: lines.join('\n') })) };
}
/**
 * How many of a time that today is in are over and how many are to come, and of how many the day is not told. Asked what is
 * left of the month, a model that has to count the lines itself gave seven and wrote down eight.
 */
function sinceToday(entries: readonly CalendarEntry[], { from, to }: { from: string; to: string }, today: string) {
  if (!entries.length || from >= today || to < today) return null;
  const over = entries.filter((e) => e.on < today).length;
  const someDay = entries.filter((e) => e.on >= today && e.only).length;
  return { today, over, ahead: entries.length - over - someDay, someDay };
}
interface Dated extends Partial<Pick<CalendarEntry, 'only' | 'deadline'>> {
  on: string | null;
  from?: string | null;
}
/** So few are counted at a glance. */
export const TALLIED_FROM = 4;
/** A longer time than a month is counted by its months. */
const DAYS_TALLIED = 31;
/**
 * How many things there are on each day, those due by it apart from those held on it. Asked what is due when, a model that
 * counts the lines itself gives a day five that has four.
 */
export function tallyOf(entries: readonly Dated[], { from, to }: { from: string; to: string }) {
  const byDay = to < plusDays(from, DAYS_TALLIED);
  const count = (list: ReadonlyArray<Dated & { on: string }>) => {
    const days = new Map<string, number>();
    for (const e of [...list].sort((a, b) => dayOf(a).localeCompare(dayOf(b)))) {
      // What has gone on since before is told on the first day asked for.
      const on = dayOf(e) < from ? from : dayOf(e);
      const day = byDay ? dayNamed(on) : on.slice(0, 7);
      days.set(day, (days.get(day) ?? 0) + 1);
    }
    const several = [...days.values()].some((n) => n > 1);
    return { n: list.length, days: several ? [...days].map(([day, n]) => ({ day, n })) : [] };
  };
  const dated = entries.filter((e): e is Dated & { on: string } => !!e.on && !e.only);
  return {
    due: count(dated.filter((e) => e.deadline)),
    held: count(dated.filter((e) => !e.deadline)),
    someDay: entries.length - dated.length,
  };
}
/** What comes round on no one day, as one line: how, in the words of its source. */
const undatedLine = (h: Pick<CalendarEntry, 'what' | 'when' | 'time' | 'who' | 'place'>): string =>
  `- ${[h.what, h.when, h.time, h.who, h.place].filter(Boolean).join(' | ')}`;
/** A dated thing as one line: its days, what, whose, where, how it comes round. */
export function entryLine(e: CalendarEntry): string {
  const day = [daysTold(e, dayNamed), e.time].filter(Boolean).join(' ');
  const what = e.turns ? e.turns.map((x) => `${x.what} ${x.who}`).join(', ') : e.what;
  const about = [e.turns ? null : e.who, e.place, e.to && `${c.to} ${e.to}`, e.form, e.round ? e.when : null];
  return `- ${[e.deadline ? t.dates.by(day) : day, what, ...about].filter(Boolean).join(' | ')}`;
}

/**
 * What the dated things nearest in meaning to a question are called, each with its next day, for whoever writes the query;
 * where it names a time, of what is in that, and more of it: "행사" is a kind of thing, and no name of one.
 */
export async function datesNear(known: Known, question: string): Promise<string[]> {
  if (!thingsIn(known).length) return [];
  const ahead = { from: known.today, to: plusDays(known.today, AHEAD_DAYS) };
  const { from, to, period } = await askedWhen(known, question, ahead);
  const near = await nearThings(known, question, thingsIn(known).length).catch(() => []);
  const lines: string[] = [];
  for (const x of near) {
    const { entries, often } = calendarOf(known, { from, to, only: new Set([x]) });
    const line = entries[0] ? entryLine(entries[0]) : often[0] && !period ? undatedLine(often[0]) : null;
    if (line) lines.push(line.slice(2));
    if (lines.length >= (period ? NEAR_IN_PERIOD : NEAR_TOLD)) break;
  }
  return [...new Set(lines)];
}
/** Dated things a model is told the names of. */
const NEAR_TOLD = 10;
const NEAR_IN_PERIOD = 30;
const nearThings = (known: Known, words: string, most: number): Promise<Thing[]> =>
  nearestOf(
    known,
    'dates',
    () =>
      thingsIn(known)
        .filter((x) => !x.row.said.turn)
        .map((x) => ({ text: x.view.what, of: x })),
    words,
    most,
  );

/** Of what comes round, and of a roster, the next one. */
function nextOfEach(entries: readonly CalendarEntry[]): CalendarEntry[] {
  const seen = new Set<string>();
  // What is on some day of this month is told by the day it is next known to be on.
  const days = entries.filter((e) => !e.only && !e.turns);
  return entries.filter((e) => {
    if (e.only && days.some((d) => isSame(d, e))) return false;
    const key = e.turns ? (e.sources[0]?.document_id ?? e.id) : e.id;
    return !seen.has(key) && !!seen.add(key);
  });
}
