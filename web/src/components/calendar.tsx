/**
 * Something with a day, as it stands in a list wherever it is shown (pages/Calendar.tsx, pages/Home.tsx, over the
 * results of a search): when in the day, what, whose, and the source that says so.
 */
import { Link } from 'react-router-dom';
import type { CalendarEntry, DatesNamed as Named } from '../api';
import { type Translate, useT } from '../i18n';
import { fmtDays, fmtMonth, fmtMonthDay, fmtNear, fmtNum, localDay, plusDays } from '../util';
import '../calendar.css';

const inSource = (s: CalendarEntry['sources'][number]) =>
  `/d/${s.document_id}${s.segment_id ? `#${s.segment_id}` : ''}`;

/** The hour, or that it is the last day for it; `last` where that is another day than the one it stands under. */
export function EntryTime({ of: e, last }: { of: Pick<CalendarEntry, 'time' | 'deadline'>; last?: string }) {
  const t = useT();
  const by = last ? fmtMonthDay(last) : e.time;
  return (
    <span className="entry-time" data-deadline={e.deadline || undefined}>
      {e.deadline ? (by ? t('calendar.deadline.at', { time: by }) : t('calendar.deadline')) : e.time}
    </span>
  );
}

/** Whoever does it, each a way to them where the directory knows them; by their own words where it does not. */
function Whose({ of: e }: { of: Pick<CalendarEntry, 'who' | 'by'> }) {
  if (!e.who) return null;
  const one = e.by.length === 1 ? e.by[0]! : null;
  return one ? <Link to={one.to}>{e.who}</Link> : <span>{e.who}</span>;
}

/** The day something is next, as it is told where no day stands over it. */
export function nextDay(
  t: Translate,
  e: Pick<CalendarEntry, 'on' | 'from' | 'only' | 'deadline'>,
  today = localDay(),
): string {
  if (e.only === 'month') return t('calendar.sometime', { month: fmtMonth(e.on) });
  // Of days that have begun, and of those it is due in, the last is the one that matters.
  if (e.from && (e.deadline || e.from <= today)) return t('calendar.till', { day: fmtNear(e.on, today) });
  if (e.from) return fmtDays(e.from, e.on);
  if (e.on === today) return t('calendar.today');
  return e.on === plusDays(today, 1) ? t('calendar.tomorrow') : fmtNear(e.on, today);
}

/** As many as the server gives (people/ask-when.ts, COMING_MOST); held a place while they are on the way. */
const COMING = 5;
/** What comes next, each with its day in front of it. */
export function NextLines({ of, sourced = false }: { of: readonly CalendarEntry[] | null; sourced?: boolean }) {
  const t = useT();
  if (!of)
    return (
      <ol className="tile-rows" aria-hidden>
        {Array.from({ length: COMING }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed set of placeholders, never reordered
          <li key={i} className="entry next skeleton">
            <span className="blog-skel" />
            <span className="blog-skel" />
          </li>
        ))}
      </ol>
    );
  return (
    <ol className="tile-rows">
      {of.map((e) => (
        <li key={`${e.id} ${e.on}`} className="entry next">
          <span className="next-on">{nextDay(t, e)}</span>
          <EntryWhat of={e} sourced={sourced} />
          <EntryTime of={e} />
        </li>
      ))}
    </ol>
  );
}

/** What a search is about that has a day, over its results. */
export function DatesNamed({ of: x, q }: { of: Named; q: string }) {
  const t = useT();
  return (
    <section className="tile dates-named" aria-label={t('calendar.title')}>
      <NextLines of={x.entries} sourced />
      {x.total > x.entries.length && (
        <Link className="tile-all" to={`/calendar?${new URLSearchParams({ q })}`}>
          {t('calendar.named.more', { n: fmtNum(x.total) })}
        </Link>
      )}
    </section>
  );
}

/** `day` is the one it stands under, where it stands under one. */
export function EntryLine({ of: e, day }: { of: CalendarEntry; day?: string }) {
  const t = useT();
  const [source, ...others] = e.sources;
  return (
    <li className="entry">
      <EntryTime of={e} last={day === e.on || e.only ? undefined : e.on} />
      <EntryWhat of={e} days />
      {source && (
        <Link className="entry-source" to={inSource(source)} title={e.sources.map((s) => s.title).join('\n')}>
          {others.length ? t('calendar.sources', { title: source.title, n: others.length }) : source.title}
        </Link>
      )}
    </li>
  );
}

/** What it is, a way to where it is said, and under it whose it is and where: `days` where it takes several, `sourced` with its source. */
function EntryWhat({ of: e, days = false, sourced = false }: { of: CalendarEntry; days?: boolean; sourced?: boolean }) {
  const t = useT();
  const [source] = e.sources;
  const several = days && e.from && e.only !== 'month' ? fmtDays(e.from, e.on) : null;
  const unsaid = (words: string | null) => !!words && !e.what.includes(words);
  return (
    <div className="entry-what">
      {e.turns ? (
        <>
          {source && <Link to={inSource(source)} aria-label={source.title} />}
          <span className="entry-turns">
            {e.turns.map((x) => (
              <span key={x.what}>
                <span>{x.what}</span> {x.to ? <Link to={x.to}>{x.who}</Link> : x.who}
              </span>
            ))}
          </span>
        </>
      ) : source ? (
        <Link className="entry-name" to={inSource(source)}>
          {e.what}
        </Link>
      ) : (
        <span className="entry-name">{e.what}</span>
      )}
      <span className="entry-more">
        {several && <span>{e.only === 'week' ? t('calendar.within', { days: several }) : several}</span>}
        {!e.turns && <Whose of={e} />}
        {unsaid(e.place) && <span>{e.place}</span>}
        {unsaid(e.to) && <span>{t('calendar.to', { name: e.to! })}</span>}
        {unsaid(e.form) && <span>{e.form}</span>}
        {e.round && e.when && <span>{e.when}</span>}
        {sourced && source && <span>{source.title}</span>}
      </span>
    </div>
  );
}
