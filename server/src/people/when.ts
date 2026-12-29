/**
 * The words a source says a time in ("매 분기 다음 달 10일까지", "the first week of March and September"), made out as rules a
 * calendar can count with (due.ts).
 *
 * People say when in more ways than a list of patterns holds, and a model asked for the days miscounts them. So the
 * model writes the rule and code counts, the division of work "A Semantic Parsing Framework for End-to-End Time
 * Normalization" (arXiv 2507.06450) found to do better than either alone. Each telling is read twice, on its own and in
 * another order, and believed where both readings come to the same days, whatever rules they wrote; where they do not,
 * it is read again with the days each came to. Two readings can be wrong alike, and are not believed against a month the
 * words name. What still comes to nothing sure keeps its words and is put on no day.
 */
import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { chatJson, TruncatedError } from '../llm/client.ts';
import { mapLimit } from '../util/concurrency.ts';
import { localDay } from '../util/day.ts';
import { saysYear } from './date.ts';
import { type Due, falls, isDay, oftenOf, onceFrom, plusDays, RuleReply, ruleOf, weekdayOf, weekly } from './due.ts';
import { dayNamed, monthsNamed } from './period.ts';
import { type Duty, hourSaid } from './said.ts';

const PURPOSE = 'ingest.people';
const AT_ONCE = 4;
/** Tellings put to the model at once. */
const BATCH = 25;
const REPLY_TOKENS = 4000;
/** How far two readings are held against each other: past every month of a year, whatever day the source is of. */
const COMPARED_DAYS = 430;
/** Days shown of a reading that another did not come to. */
const DAYS_SHOWN = 6;

/** A time as a source tells it, with what is to be done then. */
export interface Telling {
  when: string;
  what: string;
  /** The headings it stands under: a year is often said only there. */
  over: string;
}
export interface WhenRead {
  due: Due[];
  /** The last day it can be done, and not the day it is held. */
  deadline: boolean;
  /** The hour it is at, where the words give one: "15:00". */
  time: string | null;
}

const Reply = z.object({
  times: z
    .array(
      z.object({
        n: z.coerce.number().int(),
        day: z.string().nullish().catch(null),
        repeats: z.boolean().nullish().catch(null),
        rules: z.array(RuleReply.nullable().catch(null)).nullish().catch(null),
        by: z.boolean().nullish().catch(null),
        time: z.string().nullish().catch(null),
      }),
    )
    .catch([]),
});

/** What a reading comes to: the days it falls on, and those of the week. Two readings that come to the same say the same. */
const comesTo = (r: WhenRead, from: string): string =>
  JSON.stringify([falls(r.due, plusDays(from, -31), plusDays(from, COMPARED_DAYS)), weekly(r.due), oftenOf(r.due)]);

const MONTHS = 12;
/** A reading, and whether it could say which words tell the day a round comes on. */
interface Reading extends WhenRead {
  pointed: boolean;
}
/**
 * The reading has a day that no word gives ("매월" read as the last of each month), or the words name a month it does not
 * keep to: "매년 8월 말까지" read as the end of every month, "반기 1회(6월, 12월)" as twice a year and no more.
 */
function astray(r: Reading, when: string): boolean {
  if (!r.pointed && r.due.some((d) => 'months' in d && !d.year)) return true;
  const named = [...monthsNamed(when)];
  const often = oftenOf(r.due);
  if (often) return named.length > 0 && !often.n;
  const months = r.due.flatMap((d) => ('months' in d ? [d.months] : []));
  const every = months.some((m) => m.length === MONTHS);
  return every && named.length === 1 && !months.some((m) => m.length < MONTHS && m.includes(named[0]!));
}

/** What the times are read with: `date` is the day, month or year the source is of, where that is known. */
export interface Dated {
  title: string;
  date: string | null;
}
const firstDay = (date: string | null): string => (date ? `${date}-01-01`.slice(0, 10) : localDay());

/** The tellings of a source that no column of days gave, made out: each time asked for once, however many things are due then. */
export async function withTimes(
  source: Dated,
  duties: readonly Duty[],
  overOf: (segment: string) => string,
  taskId?: string,
): Promise<Duty[]> {
  const asked = new Map<string, Telling>();
  const keyOf = (d: Duty) => [d.when, d.what, overOf(d.segment_id)].join('\n');
  for (const d of duties)
    if (d.when && !d.due.length) asked.set(keyOf(d), { when: d.when, what: d.what, over: overOf(d.segment_id) });
  // A column of days says when; whether that is the day of a thing or the last day for it, its heading says at times ("Due"),
  // and else the thing.
  const dated = duties.filter((d) => d.head && d.when && !d.turn);
  const [read, last] = await Promise.all([
    readWhen(source, [...asked.values()], taskId),
    lastDays(source, dated, overOf, taskId),
  ]);
  const made = new Map([...asked.keys()].map((k, i) => [k, read[i]!]));
  return duties.map((told) => {
    const { head: _, ...d } = told;
    const m = d.when && !d.due.length ? made.get(keyOf(d)) : undefined;
    const by = d.deadline || last.has(told);
    return m ? { ...d, ...m, deadline: by || m.deadline, time: d.time ?? m.time } : { ...d, deadline: by };
  });
}

const LAST_AT_ONCE = 60;
const LastReply = z.object({ last: z.array(z.coerce.number().int()).catch([]) });
/** Those of the things a table gives a day for that are due by it, and not held on it: both readings have to say so. */
async function lastDays(
  source: Dated,
  duties: readonly Duty[],
  overOf: (segment: string) => string,
  taskId?: string,
): Promise<Set<Duty>> {
  const t = prompts.people.last;
  const batches: Duty[][] = [];
  for (let i = 0; i < duties.length; i += LAST_AT_ONCE) batches.push(duties.slice(i, i + LAST_AT_ONCE));
  const ask = async (batch: readonly Duty[]): Promise<Duty[]> => {
    const items = batch.map((d, i) => ({
      n: i + 1,
      what: d.what,
      when: `${d.head}: ${d.when}`,
      over: overOf(d.segment_id),
    }));
    const reply = await chatJson(
      {
        purpose: PURPOSE,
        system: t.system,
        user: t.user({ title: source.title, items }),
        maxTokens: REPLY_TOKENS,
        temperature: 0,
        taskId,
      },
      LastReply,
    );
    return reply.last.flatMap((n) => batch[n - 1] ?? []);
  };
  const found = await mapLimit(batches, AT_ONCE, async (batch) => {
    const [one, two] = await Promise.all([ask(batch), ask([...batch].reverse())]);
    return one.filter((d) => two.includes(d));
  });
  return new Set(found.flat());
}

/** Readings of one telling that are not sure of it: after so many it is on no day. */
const READ_MOST = 3;
/** Each telling as rules; an empty list for one that names no day. */
export async function readWhen(source: Dated, tellings: readonly Telling[], taskId?: string): Promise<WhenRead[]> {
  const batches: number[][] = [];
  for (let i = 0; i < tellings.length; i += BATCH) batches.push(tellings.slice(i, i + BATCH).map((_, k) => i + k));
  const out: WhenRead[] = tellings.map(() => ({ due: [], deadline: false, time: null }));
  const from = firstDay(source.date);
  await mapLimit(batches, AT_ONCE, async (batch) => {
    const ask = (order: number[], other?: Map<number, WhenRead[]>) => read(source, tellings, order, other, taskId);
    const tried = new Map(batch.map((i) => [i, [] as Reading[]]));
    const sound = (i: number) => tried.get(i)!.filter((r) => !astray(r, tellings[i]!.when));
    /** Takes a reading in, and leaves those no two readings agree on yet. */
    const left = (of: readonly number[], reading: Map<number, Reading>) =>
      of.filter((i) => {
        const r = reading.get(i);
        if (!r) return true;
        const same = !astray(r, tellings[i]!.when) && sound(i).find((t) => comesTo(t, from) === comesTo(r, from));
        if (same) out[i] = { due: same.due, deadline: same.deadline, time: same.time };
        else tried.get(i)!.push(r);
        return !same;
      });
    const [one, two] = await Promise.all([ask(batch), ask([...batch].reverse())]);
    let unsure = left(left(batch, one), two);
    // A fourth time only where one of the three was no answer.
    for (let n = 2; n <= READ_MOST && unsure.length; n++) {
      unsure = left(unsure, await ask(unsure, tried));
      unsure = unsure.filter((i) => sound(i).length < READ_MOST);
    }
  });
  return out;
}

async function read(
  source: Dated,
  tellings: readonly Telling[],
  order: number[],
  tried: Map<number, WhenRead[]> | undefined,
  taskId?: string,
): Promise<Map<number, Reading>> {
  const t = prompts.people.when;
  const from = firstDay(source.date);
  const exact = source.date && isDay(source.date) ? source.date : null;
  const days = (r: WhenRead): string => {
    const on = falls(r.due, plusDays(from, -31), plusDays(from, COMPARED_DAYS)).slice(0, DAYS_SHOWN);
    return on.map((f) => (f.from ? `${dayNamed(f.from)}~${dayNamed(f.on)}` : dayNamed(f.on))).join(', ') || t.none;
  };
  const items = order.map((i, k) => ({
    n: k + 1,
    ...tellings[i]!,
    tried: [...new Set((tried?.get(i) ?? []).map(days))],
  }));
  try {
    const reply = await chatJson(
      {
        purpose: PURPOSE,
        system: t.system,
        user: t.user({
          title: source.title,
          date: exact ? dayNamed(exact) : source.date,
          weeks: weeksOf(exact),
          items,
        }),
        maxTokens: REPLY_TOKENS,
        temperature: 0,
        taskId,
      },
      Reply,
    );
    const out = new Map<number, Reading>();
    for (const x of reply.times) {
      const i = order[x.n - 1];
      if (i === undefined || out.has(i)) continue;
      const rules = (x.rules ?? []).map((r) => r && ruleOf(r));
      const { when, over } = tellings[i]!;
      const says = (year: string | number) => saysYear([source.title, over, when].join('\n'), year);
      const base = rules.flatMap((r) => (r && 'months' in r && r.apart ? r.apart.since.slice(0, 4) : []));
      const years = new Set(rules.flatMap((r) => (r && 'months' in r && r.year) || []));
      // "매 3년째의 12월 31일까지": from which year on is only known where something says it.
      const begun = base.every(says) && (years.size < 2 || [...years].some(says));
      // So is any year of a source of no date.
      const guessed = (d: Due) => {
        const year = 'on' in d ? d.on.slice(0, 4) : 'year' in d ? d.year : undefined;
        return !begun || (!source.date && !!year && !says(year));
      };
      // One rule that does not hold spoils the telling: part of the days would pass for all of them.
      const due = rules.every((r) => !!r && !guessed(r)) ? (rules as Due[]) : [];
      // Told without a year and held once, it is the next to come after the source; of a source of no date, nobody knows which.
      const known = x.repeats
        ? due
        : source.date
          ? onceFrom(due, from)
          : due.filter((d) => !('months' in d && !d.year));
      // It says them in words of its own as often as not, but knows where there are none.
      out.set(i, { due: known, deadline: !!x.by, time: hourSaid(x.time, when), pointed: !!x.day?.trim() });
    }
    return out;
  } catch (e) {
    if (!(e instanceof TruncatedError) || order.length < 2) throw e;
    const half = Math.ceil(order.length / 2);
    const both = await Promise.all([
      read(source, tellings, order.slice(0, half), tried, taskId),
      read(source, tellings, order.slice(half), tried, taskId),
    ]);
    return new Map(both.flatMap((m) => [...m]));
  }
}

/** The week a source is of and the two after it, for "이번 주 금요일" and "next Tuesday". */
function weeksOf(date: string | null): string[] {
  if (!date) return [];
  const monday = plusDays(date, 1 - weekdayOf(date));
  return [0, 1, 2].map((w) => [0, 1, 2, 3, 4, 5, 6].map((d) => dayNamed(plusDays(monday, 7 * w + d))).join(' '));
}
