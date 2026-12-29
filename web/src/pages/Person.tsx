/**
 * One person (`/people/:name`): the numbers they are reached by first, for that is what most come for; then what they
 * look after, where they are and were, and the sources that say so. Several may go by one name: then the page asks which
 * is meant, and an address that carries an id (`?id=`) means one of them. Where the sources leave open whether two are
 * one person it says so, and whoever may edit settles it once.
 */
import { useEffect, useId, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ApiError,
  type CalendarEntry,
  del,
  type PersonRow,
  type Phone,
  post,
  type UnitAt,
  type UnitHeaded,
  type When,
} from '../api';
import { EntryTime, nextDay } from '../components/calendar';
import { Calendar, Chevron, Doc, Rows, Search } from '../components/icons';
import { PersonLine, PhoneReach, partOf, Reach, UnitPath, unitAddress } from '../components/people';
import { Empty, Folding } from '../components/ui';
import { type Key, useT } from '../i18n';
import { useRead } from '../reads';
import { personRead } from '../routes';
import { fmtDate, fmtNum } from '../util';
import '../social.css';

interface SourceAt {
  document_id: string;
  title: string;
  segment_id: string | null;
  date: string | null;
}
interface PlaceHeld {
  path: UnitAt[];
  post: string | null;
  rank: string | null;
  when: When;
  state: 'now' | 'past' | 'acting';
  from: string | null;
  until: string | null;
  sources: SourceAt[];
}
interface DutyRow {
  id: string;
  what: string;
  when: string | null;
  next: Pick<CalendarEntry, 'on' | 'from' | 'only'> | null;
  deadline: boolean;
  time: string | null;
  place: string | null;
  to: string | null;
  form: string | null;
  source: SourceAt | null;
}
interface PersonWhole extends PersonRow {
  names: string[];
  room: string | null;
  traits: Array<{ name: string; value: string }>;
  former: Phone[];
  reports_to: { name: string; to: string | null } | null;
  places: PlaceHeld[];
  roles: Array<{ name: string; source: SourceAt | null }>;
  duties: DutyRow[];
  sources: SourceAt[];
}
interface Page {
  several: PersonRow[] | null;
  person: PersonWhole | null;
  around: { over: UnitHeaded[]; under: UnitHeaded[] } | null;
  maybe: PersonRow[];
  others: PersonRow[];
  beside: PersonRow[];
  cases: { who: string; count: number } | null;
  settled: Array<{ id: string; same: boolean; name: string }>;
  can_settle: boolean;
}

export function PersonPage() {
  const t = useT();
  const { name = '' } = useParams();
  const [params] = useSearchParams();
  const { data, error, reload } = useRead<Page>(personRead(name, params), { keep: true });
  useEffect(() => {
    document.title = `${name} · KiWi`;
  }, [name]);
  if (error)
    return (
      <div className="wiki-home">
        <Empty title={t(error.status === 404 ? 'people.missing' : 'people.failed')} alert={error.status !== 404}>
          {error.status === 404 && t('people.missing.hint')} <Link to="/people">{t('people.toAll')}</Link>
        </Empty>
      </div>
    );
  if (!data) return <Waiting name={name} />;
  if (data.several)
    return (
      <div className="wiki-home person-page">
        <header className="place-head">
          <div className="place-title">
            <h1>{t('people.several', { name, n: data.several.length })}</h1>
          </div>
        </header>
        <section className="tile folk">
          <ol className="tile-rows">
            {data.several.map((p) => (
              <PersonLine key={p.id} of={p} placed />
            ))}
          </ol>
        </section>
      </div>
    );
  const p = data.person!;
  return (
    <div className="wiki-home person-page">
      <Head of={p} />
      <div className="wiki-body">
        <div className="wiki-main">
          {data.maybe.length > 0 && <Maybe of={p} maybe={data.maybe} canSettle={data.can_settle} onSettled={reload} />}
          <Does of={p} />
          {data.around && <Around of={p} at={data.around} />}
          {p.places.length > 1 && <Places of={p} />}
          <Told of={p} />
          {data.settled.length > 0 && <Settled of={data.settled} onUndone={reload} />}
        </div>
        <aside className="wiki-side">
          <Beside title={t('people.others', { name: p.name })} people={data.others} placed />
          <Beside title={t('people.beside', { name: p.path.at(-1)?.name ?? '' })} people={data.beside} />
          <div className="folk-ways">
            {p.duties.some((d) => d.next) && (
              <Link to={`/calendar?${new URLSearchParams({ q: p.name })}`}>
                <Calendar size={14} />
                {t('calendar.see')}
              </Link>
            )}
            {data.cases && (
              <Link to={`/cases?${new URLSearchParams({ who: data.cases.who })}`}>
                <Rows size={14} />
                {t.n('people.cases', data.cases.count)}
              </Link>
            )}
            <Link to={`/search?${new URLSearchParams({ q: p.name })}`}>
              <Search size={14} />
              {t('people.mentioned', { name: p.name })}
            </Link>
          </div>
        </aside>
      </div>
    </div>
  );
}

function Head({ of: p }: { of: PersonWhole }) {
  const t = useT();
  const part = partOf(p);
  return (
    <header className="place-head">
      <div className="place-title">
        <h1>
          {p.name}
          {part && <span className="person-as">{part}</span>}
        </h1>
        <p className="place-sub">
          <UnitPath path={p.path} />
          {p.when !== 'now' && (
            <span className="folk-when">{t(p.when === 'past' ? 'people.when.past' : 'people.when.next')}</span>
          )}
          {p.names.length > 0 && <span className="unit-also">{t('people.also', { names: p.names.join(', ') })}</span>}
        </p>
      </div>
      {(p.phones.length > 0 || p.email) && (
        <dl className="stat-row person-reach">
          {p.phones.map((x) => (
            <div key={x.number}>
              <dt>{x.name ?? t('people.phone')}</dt>
              <dd>
                <PhoneReach of={x} />
                {x.full?.[0] && <span className="reach-full">{x.full[0]}</span>}
              </dd>
            </div>
          ))}
          {p.email && (
            <div>
              <dt>{t('people.email')}</dt>
              <dd>
                <Reach value={p.email} label={t('people.email')} href={`mailto:${p.email}`} />
              </dd>
            </div>
          )}
        </dl>
      )}
    </header>
  );
}

const inSource = (at: SourceAt) => `/d/${at.document_id}${at.segment_id ? `#${at.segment_id}` : ''}`;

/** What they look after: in a line, by role, and what falls to them, what comes next first. */
function Does({ of: p }: { of: PersonWhole }) {
  const t = useT();
  if (!p.about && !p.roles.length && !p.duties.length) return null;
  return (
    <section className="tile" aria-labelledby="person-does">
      <div className="tile-bar">
        <h2 id="person-does">{t('people.does')}</h2>
      </div>
      {p.about && <p className="person-about">{p.about}</p>}
      {p.roles.length > 0 && (
        <ul className="tile-rows person-roles">
          {p.roles.map((r) => (
            <li key={r.name}>
              <span>{r.name}</span>
              {r.source && <Link to={inSource(r.source)}>{r.source.title}</Link>}
            </li>
          ))}
        </ul>
      )}
      {p.duties.length > 0 && <Duties key={p.id} of={p.duties} />}
    </section>
  );
}

/** Rows a card shows of what falls to somebody before the rest is asked for. */
const DUTIES_SHOWN = 8;
/**
 * A few stand in one list. Whoever the rules lay a hundred things on has the next days first, and what is on no day by
 * the source that lays it down, each folded: so it is seen what there is, and one rule is read at a time.
 */
function Duties({ of }: { of: DutyRow[] }) {
  const t = useT();
  const [all, setAll] = useState(false);
  if (of.length <= DUTIES_SHOWN) return <DutyRows of={of} sourced />;
  const dated = of.filter((d) => d.next);
  const by = new Map<string, DutyRow[]>();
  for (const d of of)
    if (!d.next) by.set(d.source?.document_id ?? '', [...(by.get(d.source?.document_id ?? '') ?? []), d]);
  const groups = [...by.values()].sort((a, b) => b.length - a.length);
  const days = all ? dated : dated.slice(0, DUTIES_SHOWN);
  const shown = all ? groups : groups.slice(0, DUTIES_SHOWN);
  return (
    <>
      {days.length > 0 && <DutyRows of={days} sourced />}
      <ul className="tile-rows duty-groups">
        {shown.map((g) => (
          <DutyGroup key={g[0]!.id} of={g} />
        ))}
      </ul>
      {(dated.length > DUTIES_SHOWN || groups.length > DUTIES_SHOWN) && (
        <button type="button" className="tile-all" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t('people.duties.fewer') : t('people.duties.all', { n: fmtNum(of.length) })}
        </button>
      )}
    </>
  );
}
function DutyGroup({ of }: { of: DutyRow[] }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <li>
      <button
        type="button"
        className="duty-group"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <Chevron size={14} />
        <span>{of[0]!.source?.title ?? t('people.duties.others')}</span>
        <span className="count">{fmtNum(of.length)}</span>
      </button>
      <div id={id}>
        <Folding open={open}>
          <DutyRows of={of} />
        </Folding>
      </div>
    </li>
  );
}
/** `sourced`: with the source of each named, where nothing over them does. */
function DutyRows({ of, sourced = false }: { of: DutyRow[]; sourced?: boolean }) {
  const t = useT();
  return (
    <ol className="tile-rows person-duties">
      {of.map((d) => (
        <li key={d.id}>
          <span className="duty-on">{d.next ? nextDay(t, { ...d.next, deadline: d.deadline }) : (d.when ?? '')}</span>
          <span className="duty-what">
            {d.source ? <Link to={inSource(d.source)}>{d.what}</Link> : d.what}
            <DutyMore of={d} sourced={sourced} />
          </span>
          <EntryTime of={d} />
        </li>
      ))}
    </ol>
  );
}
function DutyMore({ of: d, sourced }: { of: DutyRow; sourced: boolean }) {
  const t = useT();
  const to = d.to && !d.what.includes(d.to) && t('people.duty.to', { name: d.to });
  const more = [d.next && d.when, d.place, to, d.form, sourced && d.source?.title].filter(Boolean);
  return more.length ? <span className="duty-more">{more.join(' · ')}</span> : null;
}

/** The units they are in, the outermost first, and those under theirs, each with whoever heads it. */
function Around({ of: p, at }: { of: PersonWhole; at: NonNullable<Page['around']> }) {
  const t = useT();
  const own = at.over.length - 1;
  const units = [
    ...at.over.map((u, depth) => ({ ...u, depth })),
    ...at.under.map((u) => ({ ...u, depth: at.over.length })),
  ];
  return (
    <section className="tile" aria-labelledby="person-around">
      <div className="tile-bar">
        <h2 id="person-around">{t('people.around')}</h2>
      </div>
      <ol className="tile-rows org">
        {units.map((u, i) => (
          <li
            key={u.id}
            data-own={i === own || undefined}
            style={{ '--depth': Math.min(u.depth, 6) } as React.CSSProperties}
          >
            <span className="org-unit">
              <Link to={unitAddress(u.id)}>{u.name}</Link>
            </span>
            <span className="org-head">
              {u.head && (
                <>
                  {u.head.id === p.id ? <strong>{u.head.name}</strong> : <Link to={u.head.to}>{u.head.name}</Link>}
                  <span>{u.head.post}</span>
                </>
              )}
            </span>
            <span className="org-n">{t.n('people.n', u.n, { n: fmtNum(u.n) })}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

const WHEN: Record<When, Key> = { now: 'people.when.now', next: 'people.when.next', past: 'people.when.past' };

/** Every place the sources have them in, what is to come first and what was last. */
function Places({ of: p }: { of: PersonWhole }) {
  const t = useT();
  const order: Record<When, number> = { next: 0, now: 1, past: 2 };
  const places = [...p.places].sort((a, b) => order[a.when] - order[b.when]);
  return (
    <section className="tile" aria-labelledby="person-places">
      <div className="tile-bar">
        <h2 id="person-places">{t(places.some((x) => x.when === 'past') ? 'people.places' : 'people.places.now')}</h2>
      </div>
      <ol className="tile-rows person-places">
        {places.map((x, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the places of one person, in a fixed order
          <li key={i} data-when={x.when}>
            <span className="place-when">{t(x.state === 'acting' ? 'people.acting' : WHEN[x.when])}</span>
            <span>
              <UnitPath path={x.path} />
              <span className="place-as">{partOf(x)}</span>
            </span>
            <span className="place-told">{since(t, x)}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
function since(t: ReturnType<typeof useT>, x: PlaceHeld): string {
  if (x.from) return t('people.from', { date: fmtDate(x.from) });
  if (x.until) return t('people.until', { date: fmtDate(x.until) });
  const date = x.sources[0]?.date;
  return date ? t('people.asOf', { date: fmtDate(date) }) : '';
}

/** What else the sources say of them, and which sources those are. */
function Told({ of: p }: { of: PersonWhole }) {
  const t = useT();
  const facts: Array<{ name: string; value: React.ReactNode }> = [
    ...(p.room ? [{ name: t('people.room'), value: p.room }] : []),
    ...(p.reports_to
      ? [
          {
            name: t('people.reports'),
            value: p.reports_to.to ? <Link to={p.reports_to.to}>{p.reports_to.name}</Link> : p.reports_to.name,
          },
        ]
      : []),
    ...p.traits.map((x) => ({ name: x.name, value: x.value })),
    ...(p.former.length ? [{ name: t('people.former'), value: p.former.map((x) => x.number).join(', ') }] : []),
  ];
  // What they were read in is not shown to this reader: what it says of them still is, without where.
  if (facts.length === 0 && p.sources.length === 0) return null;
  return (
    <section className="tile" aria-labelledby="person-told">
      <div className="tile-bar">
        <h2 id="person-told">{t(p.sources.length ? 'people.sources' : 'people.facts')}</h2>
      </div>
      {facts.length > 0 && (
        <dl className="person-facts">
          {facts.map((f) => (
            <div key={f.name}>
              <dt>{f.name}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {p.sources.length > 0 && (
        <ul className="tile-rows person-sources">
          {p.sources.map((s) => (
            <li key={s.document_id}>
              <Doc size={14} />
              <Link to={inSource(s)}>{s.title}</Link>
              {s.date && <time dateTime={s.date}>{fmtDate(s.date)}</time>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Others who may be this very person, each to be settled by whoever may. */
function Maybe(x: { of: PersonRow; maybe: PersonRow[]; canSettle: boolean; onSettled: () => Promise<void> }) {
  const t = useT();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const settle = async (other: PersonRow, same: boolean) => {
    setBusy(true);
    setFailed(false);
    try {
      await post('/api/people/settle', { a: x.of.id, b: other.id, same });
      await x.onSettled();
      // Two of one name became one: its address needs no id any more, but this one still means them.
      if (same) navigate(`/people/${encodeURIComponent(x.of.name)}?id=${x.of.id}`, { replace: true });
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="tile folk person-maybe" aria-labelledby="person-maybe">
      <div className="tile-bar">
        <h2 id="person-maybe">{t('people.maybe')}</h2>
        <span className="tile-more">{t(failed ? 'people.settle.failed' : 'people.maybe.hint')}</span>
      </div>
      <ol className="tile-rows">
        {x.maybe.map((p) => (
          <li key={p.id} className="maybe-row">
            <span>
              <Link to={p.to}>{p.name}</Link> <span className="folk-as">{partOf(p)}</span>
              <UnitPath path={p.path} link={false} />
            </span>
            {x.canSettle && (
              <span className="maybe-ask">
                <button type="button" className="btn soft small" disabled={busy} onClick={() => settle(p, true)}>
                  {t('people.maybe.same')}
                </button>
                <button type="button" className="btn soft small" disabled={busy} onClick={() => settle(p, false)}>
                  {t('people.maybe.other')}
                </button>
              </span>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

function Settled({ of, onUndone }: { of: Page['settled']; onUndone: () => Promise<void> }) {
  const t = useT();
  const undo = async (id: string) => {
    await del(`/api/people/settle/${id}`);
    await onUndone();
  };
  return (
    <ul className="person-settled">
      {of.map((s) => (
        <li key={s.id}>
          {t(s.same ? 'people.settled.same' : 'people.settled.other', { name: s.name })}
          <button type="button" className="btn quiet small" onClick={() => undo(s.id)}>
            {t('people.settled.undo')}
          </button>
        </li>
      ))}
    </ul>
  );
}

function Beside({ title, people, placed = false }: { title: string; people: PersonRow[]; placed?: boolean }) {
  if (!people.length) return null;
  return (
    <nav className="wiki-side-box" aria-label={title}>
      <h2 className="wiki-side-title">{title}</h2>
      <ul className="folk-side">
        {people.map((p) => (
          <li key={p.id}>
            <Link to={p.to}>
              <span>{p.name}</span>
              <span>{placed ? (p.path.at(-1)?.name ?? partOf(p)) : partOf(p)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function Waiting({ name }: { name: string }) {
  return (
    <div className="wiki-home person-page" aria-busy>
      <header className="place-head">
        <div className="place-title">
          <h1>{name}</h1>
          <p className="place-sub">
            <span className="blog-skel kicker" />
          </p>
        </div>
      </header>
    </div>
  );
}
