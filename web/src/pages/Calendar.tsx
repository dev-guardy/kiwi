/**
 * What falls on which day (`/calendar`): the meetings, deadlines and turns the reader's own sources name, day under day
 * from today on, or from the day the address names. Beside it the month, with a mark under each day that has something,
 * the units whose days they are, and what comes round on no day in particular: every week, or so often. Put together by
 * the server (api/calendar.ts).
 */
import { type KeyboardEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import type { CalendarEntry, CalendarHabit, CalendarOften, CalendarPage as Page } from '../api';
import { EntryLine, EntryTime } from '../components/calendar';
import { FindField } from '../components/find';
import { Calendar, Chevron } from '../components/icons';
import { UnitPath } from '../components/people';
import { Empty } from '../components/ui';
import { type Translate, useT } from '../i18n';
import { Sliding } from '../motion';
import { useRead } from '../reads';
import { calendarEnd, calendarRead } from '../routes';
import { at } from '../space';
import { fmtDay, fmtDays, fmtMonth, fmtMonthDay, fmtNum, fmtSpan, fmtWeekday, localDay, plusDays } from '../util';
import '../social.css';
import '../calendar.css';

/** A stretch of days as it is headed: a whole month by its name, any other by its first and last day. */
const named = ({ from, to }: { from: string; to: string }): string =>
  from.endsWith('-01') && to === plusDays(firstOf(plusDays(from, 31)), -1) ? fmtMonth(from) : fmtDays(from, to);

/** As much as the server gives at once (api/calendar.ts, DAYS_MOST). */
const TIMES_MOST = 12;

/** The address with some of it changed; what is empty is left out of it. */
function addressWith(params: URLSearchParams, change: Record<string, string | null>): string {
  const next = new URLSearchParams(params);
  for (const [k, v] of Object.entries(change)) {
    if (v) next.set(k, v);
    else next.delete(k);
  }
  return `/calendar${next.size ? `?${next}` : ''}`;
}
/** The day something stands under: the one it begins on, or among deadlines the last one for it. */
const dayOf = (e: CalendarEntry, due: boolean) => (due ? e.on : (e.from ?? e.on));

export function CalendarPage() {
  const t = useT();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const today = localDay();
  const only = params.get('only') === 'due';
  const place = ['from', 'q', 'unit'].map((k) => params.get(k) ?? '').join(' ');
  const [more, setMore] = useState({ of: place, times: 1 });
  const times = more.of === place ? more.times : 1;
  const { data, stale, error } = useRead<Page>(calendarRead(params, times), { keep: true });
  const unit = data?.unit ?? null;
  // Words that name a time ("3월 회의") are asked of that, whatever day the address begins on.
  const period = data?.period ? { from: data.from, to: data.to } : null;
  const from = period?.from ?? params.get('from') ?? today;
  const heading = unit ? `${unit.name} · ${t('calendar.title')}` : t('calendar.title');
  useEffect(() => {
    document.title = `${heading} · KiWi`;
  }, [heading]);
  if (error || data?.any === false)
    return (
      <div className="wiki-home">
        <Head unit={null} />
        <Empty title={t(error ? 'calendar.failed' : 'calendar.none')} alert={!!error}>
          {!error && t('calendar.none.hint')}
        </Empty>
      </div>
    );
  const q = params.get('q') ?? '';
  const shown = data?.entries.filter((e) => !only || e.deadline);
  const undated = roundsOf(t, data, only);
  // Words are answered wherever their days are: the month beside them opens where the first of those is.
  const opens = q && shown?.length && !stale ? later(dayOf(shown[0]!, only), from) : from;
  // Asked for by words, and on no day: how often it is done is the answer.
  const found = !!q && !shown?.length && undated.length > 0;
  // Words no day has are looked for as far ahead as there is anything (people/ask-when.ts): nothing more would come.
  const nowhere = !!q && !data?.entries.length;
  return (
    <div className="wiki-home calendar-page">
      <Head unit={unit} />
      <FindField q={q} label={t('calendar.find')} address={(words) => addressWith(params, { q: words })} />
      <div className="wiki-body">
        <div className="wiki-main" aria-busy={stale || !data || undefined}>
          <section className="tile agenda" aria-labelledby="agenda">
            <div className="tile-bar">
              <h2 id="agenda">
                {found
                  ? t('calendar.undated')
                  : period
                    ? named(period)
                    : from === today
                      ? t('calendar.fromToday')
                      : t('calendar.from', { date: fmtMonthDay(from) })}
                {shown && !found && <span className="count">{fmtNum(shown.length)}</span>}
              </h2>
              <div className="agenda-tools">
                {from !== today && !period && (
                  <Link className="btn soft small" to={addressWith(params, { from: null })}>
                    {t('calendar.today')}
                  </Link>
                )}
                <Sliding className="segmented" role="group" aria-label={t('calendar.kinds')}>
                  {(['all', 'due'] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={only === (k === 'due')}
                      onClick={() => navigate(addressWith(params, { only: k === 'due' ? k : null }), { replace: true })}
                    >
                      {t(`calendar.${k}`)}
                    </button>
                  ))}
                </Sliding>
              </div>
            </div>
            {found && <Undated of={undated} />}
            {shown && !found && (
              <Agenda
                entries={shown}
                due={only}
                from={from}
                today={today}
                q={q}
                headed={!!period && from.slice(0, 7) === period.to.slice(0, 7)}
              />
            )}
            {!shown && <Waiting />}
            {data && !nowhere && !period && data.to <= calendarEnd(from, times) && times < TIMES_MOST && (
              <div className="agenda-more">
                <button
                  type="button"
                  className="btn soft small"
                  disabled={stale}
                  onClick={() => setMore({ of: place, times: times + 1 })}
                >
                  {t('calendar.more')}
                </button>
              </div>
            )}
          </section>
        </div>
        <aside className="wiki-side">
          <Month params={params} from={from} opens={opens} today={today} only={only} />
          {data && <Units params={params} page={data} />}
          {!found && <Rounds of={undated} />}
          <a
            className="calendar-file"
            href={at(calendarRead(params).replace('/api/calendar?', '/api/calendar.ics?'))}
            download
          >
            <Calendar size={14} />
            {t('calendar.file')}
          </a>
        </aside>
      </div>
    </div>
  );
}

function Head({ unit }: { unit: Page['unit'] }) {
  const t = useT();
  return (
    <header className="place-head">
      <div className="place-title">
        <h1>{t('calendar.title')}</h1>
        <p className="place-sub">
          {unit ? <UnitPath path={[...unit.path, { id: unit.id, name: unit.name }]} /> : t('calendar.tagline')}
        </p>
      </div>
    </header>
  );
}

// ───────────────────────── the days ─────────────────────────

/** What is known by the month alone, and what is on each of its days. */
interface OfMonth {
  sometime: CalendarEntry[];
  days: Map<string, CalendarEntry[]>;
}

/** Day under day, a month at a time: first what has begun before and goes on, and in a month what is known by the month alone. */
function Agenda({
  entries,
  due,
  from,
  today,
  q,
  headed,
}: {
  entries: CalendarEntry[];
  due: boolean;
  from: string;
  today: string;
  q: string;
  /** It is of one month, which stands over it already. */
  headed: boolean;
}) {
  const t = useT();
  const { ongoing, months } = useMemo(() => {
    const goesOn = (e: CalendarEntry) => dayOf(e, due) < from && e.only !== 'month';
    const months = new Map<string, OfMonth>();
    const inOrder = due ? [...entries].sort((a, b) => a.on.localeCompare(b.on)) : entries;
    for (const e of inOrder) {
      if (goesOn(e)) continue;
      const day = dayOf(e, due);
      const month: OfMonth = months.get(day.slice(0, 7)) ?? { sometime: [], days: new Map() };
      months.set(day.slice(0, 7), month);
      if (e.only === 'month') month.sometime.push(e);
      else month.days.set(day, [...(month.days.get(day) ?? []), e]);
    }
    return { ongoing: entries.filter(goesOn), months };
  }, [entries, due, from]);
  if (!entries.length) return <p className="tile-empty">{q ? t('calendar.fits', { q }) : t('calendar.empty')}</p>;
  return (
    <>
      {ongoing.length > 0 && (
        <ol className="agenda-days">
          <DayOf label={t('calendar.ongoing')} entries={ongoing} />
        </ol>
      )}
      {[...months].map(([month, { sometime, days }]) => (
        <section key={month} aria-label={fmtMonth(month)}>
          {!headed && <h3 className="agenda-month">{fmtMonth(month)}</h3>}
          <ol className="agenda-days">
            {sometime.length > 0 && (
              <DayOf label={t('calendar.sometime', { month: monthOf(month) })} entries={sometime} />
            )}
            {[...days].map(([day, all]) => (
              <DayOf key={day} day={day} today={day === today} entries={all} />
            ))}
          </ol>
        </section>
      ))}
    </>
  );
}
/** "1월" of "2027-01", where the year stands over it. */
const monthOf = (month: string) => fmtMonth(month).replace(/\s*\d{4}년?\s*/, '');

function DayOf({
  day,
  label,
  today = false,
  entries,
}: {
  day?: string;
  label?: string;
  today?: boolean;
  entries: CalendarEntry[];
}) {
  const t = useT();
  return (
    <li className="agenda-day" data-today={today || undefined}>
      {day ? (
        <time className="agenda-on" dateTime={day}>
          <b>{Number(day.slice(8))}</b>
          <span>{today ? t('calendar.today') : fmtWeekday(day)}</span>
        </time>
      ) : (
        <span className="agenda-on">
          <span>{label}</span>
        </span>
      )}
      <ol>
        {entries.map((e) => (
          <EntryLine key={`${e.id} ${e.on}`} of={e} day={day} />
        ))}
      </ol>
    </li>
  );
}

function Waiting() {
  return (
    <ol className="agenda-days" aria-hidden>
      {Array.from({ length: 8 }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed set of placeholders, never reordered
        <li key={i} className="agenda-day skeleton">
          <span className="blog-skel" />
          <span className="blog-skel" />
        </li>
      ))}
    </ol>
  );
}

// ───────────────────────── beside them ─────────────────────────

const DAYS = [0, 1, 2, 3, 4, 5, 6];
const firstOf = (day: string) => `${day.slice(0, 7)}-01`;
/** The Monday a month's page begins on. */
const mondayOf = (day: string) => plusDays(day, -((new Date(Date.parse(day)).getUTCDay() + 6) % 7));

const later = (a: string, b: string) => (a > b ? a : b);

/** Days a key goes by in a month: the arrows by a day and a week, and to the ends of the week. */
const steps = (day: string): Record<string, number> => {
  const at = DAYS.findIndex((d) => plusDays(mondayOf(day), d) === day);
  return { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -at, End: 6 - at };
};
/** The same day of the month before or after, or the last one of it. */
function monthOn(day: string, by: 1 | -1): string {
  const first = by > 0 ? firstOf(plusDays(firstOf(day), 31)) : firstOf(plusDays(firstOf(day), -1));
  const last = plusDays(firstOf(plusDays(first, 31)), -1);
  const same = `${first.slice(0, 8)}${day.slice(8)}`;
  return same < last ? same : last;
}

/**
 * A month at a glance: a mark under each day that has something, and each day a way to it. It is one stop of the Tab
 * key, and the arrows go from day to day in it, over the end of a month into the next.
 */
function Month(x: { params: URLSearchParams; from: string; opens: string; today: string; only: boolean }) {
  const t = useT();
  const [first, setFirst] = useState(firstOf(x.opens));
  const [opened, setOpened] = useState(first);
  if (opened !== firstOf(x.opens)) {
    setOpened(firstOf(x.opens));
    setFirst(firstOf(x.opens));
  }
  const [at, setAt] = useState<{ day: string } | null>(null);
  const days = useRef<HTMLTableSectionElement>(null);
  // The day the keys have come to, which may be of a month that was only now turned to.
  useEffect(() => {
    if (at) days.current?.querySelector<HTMLAnchorElement>(`a[data-day="${at.day}"]`)?.focus();
  }, [at]);
  const inIt = (day: string | undefined) => (day?.slice(0, 7) === first.slice(0, 7) ? day : null);
  const stop = inIt(at?.day) ?? inIt(x.from) ?? inIt(x.today) ?? first;
  const go = (e: KeyboardEvent<HTMLElement>) => {
    const day = (e.target as HTMLElement).dataset.day;
    if (!day || e.altKey || e.ctrlKey || e.metaKey) return;
    const by = steps(day)[e.key];
    const to =
      by !== undefined
        ? plusDays(day, by)
        : e.key === 'PageUp' || e.key === 'PageDown'
          ? monthOn(day, e.key === 'PageDown' ? 1 : -1)
          : null;
    if (!to) return;
    e.preventDefault();
    setFirst(firstOf(to));
    setAt({ day: to });
  };
  const next = firstOf(plusDays(first, 31));
  const start = mondayOf(first);
  const weeks = Array.from({ length: 6 }, (_, w) => plusDays(start, 7 * w)).filter((monday) => monday < next);
  const asked = new URLSearchParams({ from: first, to: plusDays(next, -1) });
  for (const k of ['q', 'unit']) if (x.params.get(k)) asked.set(k, x.params.get(k)!);
  const { data } = useRead<Page>(`/api/calendar?${asked}`, { keep: true });
  const marked = useMemo(() => {
    const n = new Map<string, number>();
    for (const e of data?.entries ?? [])
      if (!e.only && !e.turns && (!x.only || e.deadline)) n.set(dayOf(e, x.only), (n.get(dayOf(e, x.only)) ?? 0) + 1);
    return n;
  }, [data, x.only]);
  return (
    <section className="month" aria-label={fmtMonth(first)}>
      <div className="month-bar">
        <h2>{fmtMonth(first)}</h2>
        <button
          type="button"
          className="month-turn"
          data-back
          aria-label={t('calendar.month.before')}
          onClick={() => setFirst(firstOf(plusDays(first, -1)))}
        >
          <Chevron size={14} />
        </button>
        <button
          type="button"
          className="month-turn"
          aria-label={t('calendar.month.after')}
          onClick={() => setFirst(next)}
        >
          <Chevron size={14} />
        </button>
      </div>
      <table>
        <thead>
          <tr>
            {DAYS.map((d) => (
              <th key={d} scope="col">
                {fmtWeekday(plusDays(start, d))}
              </th>
            ))}
          </tr>
        </thead>
        <tbody ref={days} onKeyDown={go}>
          {weeks.map((monday) => (
            <tr key={monday}>
              {DAYS.map((d) => {
                const day = plusDays(monday, d);
                if (day.slice(0, 7) !== first.slice(0, 7)) return <td key={d} />;
                const n = marked.get(day) ?? 0;
                return (
                  <td key={d}>
                    <Link
                      to={addressWith(x.params, { from: day === x.today ? null : day })}
                      data-day={day}
                      tabIndex={day === stop ? undefined : -1}
                      data-marked={n > 0 || undefined}
                      data-today={day === x.today || undefined}
                      aria-current={day === x.from ? 'date' : undefined}
                      aria-label={n ? t.n('calendar.day', n, { day: fmtDay(new Date(`${day}T00:00`)) }) : undefined}
                    >
                      {Number(day.slice(8))}
                    </Link>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Whose days they are: the units that part them, and the way back up from one. */
function Units({ params, page }: { params: URLSearchParams; page: Page }) {
  const t = useT();
  const { unit, units } = page;
  if (!unit && units.length < 2) return null;
  const up = unit?.path.at(-1);
  return (
    <section className="wiki-side-box wiki-kinds" aria-labelledby="calendar-units">
      <h2 id="calendar-units" className="wiki-side-title">
        {unit?.name ?? t('calendar.units')}
      </h2>
      <ul>
        {unit && (
          <li>
            <Link to={addressWith(params, { unit: up?.id ?? null })}>
              <span>{up?.name ?? t('calendar.units.all')}</span>
              <Chevron size={12} />
            </Link>
          </li>
        )}
        {units
          .filter((u) => u.id !== unit?.id)
          .map((u) => (
            <li key={u.id}>
              <Link to={addressWith(params, { unit: u.id })}>
                <span>{u.name}</span>
                <span>{fmtNum(u.n)}</span>
              </Link>
            </li>
          ))}
      </ul>
    </section>
  );
}

const EVERY_DAY = 7;
/** Monday to Friday. */
const WORKING = '1,2,3,4,5';
/** What comes round and is on no one day, all that is done as often together. */
interface Round {
  often: string;
  /** Every week, on days of it: those stand before each of these. */
  weekly: boolean;
  things: Array<CalendarHabit | CalendarOften>;
}
function roundsOf(t: Translate, page: Page | null | undefined, due: boolean): Round[] {
  const kept = <T extends CalendarHabit | CalendarOften>(all: readonly T[] = []) =>
    all.filter((x) => !due || x.deadline);
  const weekly = kept(page?.weekly);
  const rounds = new Map<string, Round>();
  for (const x of kept(page?.often)) {
    const often = oftenSaid(t, x.every);
    const round = rounds.get(often) ?? { often, weekly: false, things: [] };
    rounds.set(often, round);
    round.things.push(x);
  }
  return [
    ...(weekly.length ? [{ often: t('calendar.weekly'), weekly: true, things: weekly }] : []),
    ...rounds.values(),
  ];
}
const oftenSaid = (t: Translate, { every, n }: CalendarOften['every']): string =>
  n && every !== 'quarter' && every !== 'half'
    ? t('calendar.often.each', { span: fmtSpan(n, every) })
    : t(`calendar.often.${every}`);
/** Its days of the week. */
function daysSaid(t: Translate, h: CalendarHabit | CalendarOften): string | null {
  if (!('weekdays' in h)) return null;
  if (h.weekdays.length === EVERY_DAY) return t('calendar.daily');
  if (h.weekdays.join() === WORKING) return t('calendar.weekdays');
  const monday = mondayOf(localDay());
  return h.weekdays.map((d) => fmtWeekday(plusDays(monday, d - 1))).join('·');
}

/** Where words are asked for and nothing of theirs has a day: how often each is done, in place of the days. */
function Undated({ of }: { of: Round[] }) {
  return (
    <ol className="agenda-days">
      {of.map((r) => (
        <DayOf
          key={r.often + r.weekly}
          label={r.often}
          entries={r.things.map(({ source, ...h }) => ({
            ...h,
            on: '',
            round: true,
            sources: source ? [source] : [],
            turns: null,
          }))}
        />
      ))}
    </ol>
  );
}

/** What comes round every week by its days, and under it, folded, what is only known to be done so often. */
function Rounds({ of }: { of: Round[] }) {
  const t = useT();
  const [weekly, often] = [of.filter((r) => r.weekly), of.filter((r) => !r.weekly)];
  const few = often.reduce((n, r) => n + r.things.length, 0) <= OPEN_MOST;
  return (
    <>
      {weekly.map((r) => (
        <Beside key={r.often} title={r.often}>
          <Habits of={r} />
        </Beside>
      ))}
      {often.length > 0 && (
        <Beside title={t('calendar.often')}>
          {often.map((r) => (
            <details key={r.often} className="often" open={few}>
              <summary>
                <span>{r.often}</span>
                <span>{fmtNum(r.things.length)}</span>
                <Chevron size={12} />
              </summary>
              <Habits of={r} />
            </details>
          ))}
        </Beside>
      )}
    </>
  );
}
/** As many of these stand open; more are for whoever looks for them. */
const OPEN_MOST = 5;

function Beside({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="wiki-side-box" aria-labelledby={id}>
      <h2 id={id} className="wiki-side-title">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Habits({ of }: { of: Round }) {
  const t = useT();
  return (
    <ul className="habits" data-weekly={of.weekly || undefined}>
      {of.things.map((h) => (
        <li key={h.id}>
          {of.weekly && <span className="habit-on">{daysSaid(t, h)}</span>}
          <span className="habit-what">
            {h.source ? (
              <Link to={`/d/${h.source.document_id}${h.source.segment_id ? `#${h.source.segment_id}` : ''}`}>
                {h.what}
              </Link>
            ) : (
              h.what
            )}
            {h.who && <span>{h.who}</span>}
            {!of.weekly && h.when && h.when !== of.often && <span>{h.when}</span>}
          </span>
          <EntryTime of={h} />
        </li>
      ))}
    </ul>
  );
}
