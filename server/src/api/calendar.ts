/**
 * The calendar (people/calendar.ts): the days a reader's own sources name for a meeting, a deadline or a turn, over a
 * stretch of time; for everybody, for a unit and all in it, or for whatever the words say. As a page, and as a file a
 * calendar program opens.
 */
import { Hono } from 'hono';
import type { Viewer } from '../auth/acl.ts';
import {
  type AskedWhen,
  askedWhen,
  calendarAsked,
  type DateSuggested,
  type DatesNamed,
  datesBegun,
  datesComing,
  datesNamed,
} from '../people/ask-when.ts';
import { type CalendarEntry, type CalendarView, calendarOf, onItsDay } from '../people/calendar.ts';
import { isDay, plusDays } from '../people/due.ts';
import { directoryFor, type Known } from '../people/store.ts';
import type { Unit } from '../people/units.ts';
import { pathOf, type UnitAt, unitAt } from '../people/view.ts';
import { icsOf } from '../util/ics.ts';
import { requestBase } from './client.ts';
import { type Env, Refuse } from './context.ts';

const QUERY_CHARS = 120;
/** Without a stretch asked for: from today, as many days (web/src/routes.tsx, CALENDAR_DAYS). */
const USUAL_DAYS = 61;
/** Two years: more than any page shows, and as far as a yearly round is worth counting. */
const DAYS_MOST = 732;
/** Days a calendar file reaches ahead: the coming year. */
const FILE_DAYS = 366;

export const calendar = new Hono<Env>();

/** What a search is about that has a day, for a card over its results. */
export async function datesOf(viewer: Viewer, query: string): Promise<DatesNamed | null> {
  const q = query.replace(/\s+/g, ' ').trim();
  return q && q.length <= QUERY_CHARS ? datesNamed(await directoryFor(viewer), q) : null;
}
/** The dated things whose names the letters typed so far begin or are in, for the search field. */
export async function datesSuggested(viewer: Viewer, query: string): Promise<DateSuggested[]> {
  const q = query.trim();
  return q && q.length <= QUERY_CHARS ? datesBegun(await directoryFor(viewer), q) : [];
}

/** How much of a unit's is on its calendar as it opens. */
export const datesIn = (known: Known, unit: Unit): number =>
  calendarOf(known, { from: known.today, to: plusDays(known.today, USUAL_DAYS), unit }).entries.length;

export interface CalendarPage extends CalendarView {
  from: string;
  to: string;
  /** The words asked for name a time of their own, and the days are of that. */
  period: boolean;
  /** The unit it is of, with those it lies in. */
  unit: { id: string; name: string; path: UnitAt[] } | null;
}

type Query = (name: string) => string | undefined;

async function askedIn(known: Known, query: Query): Promise<AskedWhen> {
  const day = (name: string, usual: string) => {
    const said = query(name);
    if (said === undefined || said === '') return usual;
    if (!isDay(said)) throw new Refuse(400, 'error.badRequest');
    return said;
  };
  const from = day('from', known.today);
  const to = day('to', plusDays(from, USUAL_DAYS));
  if (to < from || to > plusDays(from, DAYS_MOST)) throw new Refuse(400, 'error.badRequest');
  const words = (query('q') ?? '').replace(/\s+/g, ' ').trim().slice(0, QUERY_CHARS);
  const unit = query('unit') ? unitAt(known, query('unit')!) : null;
  if (query('unit') && !unit) throw new Refuse(404, 'error.notFound');
  return words
    ? askedWhen(known, words, { from, to, unit, open: !query('to') })
    : { from, to, unit, period: false, asks: true, about: '', question: '' };
}

calendar.get('/calendar', async (c) => {
  const known = await directoryFor(c.get('viewer'));
  const asked = await askedIn(known, (name) => c.req.query(name));
  const { from, unit } = asked;
  return c.json({
    from,
    unit: unit ? { id: unit.key, name: unit.name, path: pathOf(unit.parent) } : null,
    period: asked.period,
    ...(await calendarAsked(known, asked)),
  } satisfies CalendarPage);
});

/** The next few things, for the first page. */
calendar.get('/calendar/next', async (c) =>
  c.json({ entries: datesComing(await directoryFor(c.get('viewer'))) } satisfies { entries: CalendarEntry[] }),
);

/** The same days as a file for a calendar program. What is known by its month or week alone is on no day of one, and is left out. */
calendar.get('/calendar.ics', async (c) => {
  const known = await directoryFor(c.get('viewer'));
  const asked = await askedIn(known, (name) => (name === 'to' ? undefined : c.req.query(name)));
  const to = asked.period ? asked.to : plusDays(asked.from, FILE_DAYS);
  const { entries, weekly } = await calendarAsked(known, { ...asked, to });
  const t = c.get('t');
  const base = requestBase(c);
  const event = (e: CalendarEntry) => ({
    on: e.on,
    from: e.from,
    time: e.time,
    title: e.deadline ? t('api.calendar.by', { what: e.what }) : e.what,
    place: e.place,
    about: aboutOf(e),
    url: e.sources[0] ? `${base}/d/${e.sources[0].document_id}` : null,
  });
  const body = icsOf(t('api.calendar.name'), [
    ...entries.filter((e) => !e.only).map((e) => ({ ...event(e), id: `${e.id}-${e.on}` })),
    // One thing that comes back, and not one for each week of the year.
    ...weekly.flatMap((h) => {
      const first = onItsDay(h, asked.from, to);
      const until = asked.period ? to : undefined;
      return first ? [{ ...event(first), id: h.id, weekly: { on: h.weekdays, until } }] : [];
    }),
  ]);
  return c.body(body, 200, {
    'content-type': 'text/calendar; charset=utf-8',
    'content-disposition': 'attachment; filename="calendar.ics"',
    'cache-control': 'private, no-store',
  });
});

const aboutOf = (e: CalendarEntry): string =>
  [
    e.turns ? e.turns.map((x) => `${x.what}: ${x.who}`).join('\n') : e.who,
    e.when,
    e.to,
    e.form,
    e.sources.map((s) => s.title).join(', '),
  ]
    .filter(Boolean)
    .join('\n');
