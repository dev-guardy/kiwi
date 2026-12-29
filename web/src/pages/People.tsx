/**
 * Who works where (`/people`): the units as the sources lay them out on the left, and beside them everybody in the one
 * that is open, in the order their own lists have them. The field finds whoever the words are about, in whatever way they
 * are said: a name, a unit by its short name, a post, the last figures of a number. Put together by the server from the
 * reader's own sources (api/people.ts).
 */
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { get, type PersonRow, type UnitNamed, type UnitRow } from '../api';
import { FindField } from '../components/find';
import { Chevron, Download } from '../components/icons';
import { PersonLine, UnitPath, unitAddress } from '../components/people';
import { Empty } from '../components/ui';
import { useT } from '../i18n';
import { Reveal } from '../motion';
import { useRead } from '../reads';
import { peopleRead, UNITS_READ } from '../routes';
import { at } from '../space';
import { useSettled } from '../typing';
import { fmtNum } from '../util';
import '../social.css';

interface Listed {
  all: number;
  total: number;
  people: PersonRow[];
  next: number | null;
}
interface Page extends Listed {
  /** `dates`: how much is on its calendar as that opens. */
  unit: (UnitNamed & { under: UnitNamed[]; dates: number }) | null;
  asked: { units: UnitNamed[]; rest: string[]; whole: boolean; now: number; persons: number } | null;
}

export function PeoplePage() {
  const t = useT();
  const [params] = useSearchParams();
  const path = peopleRead(params);
  const { data, stale, error } = useRead<Page>(path, { keep: true });
  const tree = useRead<{ units: UnitRow[] }>(UNITS_READ).data?.units;
  const q = params.get('q') ?? '';
  const unit = q ? null : (data?.unit ?? null);
  const name = unit?.name ?? t('people.title');
  useEffect(() => {
    document.title = `${name} · KiWi`;
  }, [name]);
  if (error || data?.all === 0)
    return (
      <div className="wiki-home">
        <Head />
        <Empty title={t(error ? 'people.failed' : 'people.none')} alert={!!error}>
          {!error && t('people.none.hint')}
        </Empty>
      </div>
    );
  return (
    <div className="wiki-home people-page">
      <Head unit={unit} all={data?.all} units={tree?.length} />
      <Find q={q} unit={params.get('unit')} />
      <div className="people-body">
        <Tree units={tree} current={q ? undefined : params.get('unit')} all={data?.all} />
        <div className="wiki-main" aria-busy={stale || !data || undefined}>
          {unit && unit.under.length > 0 && <Under units={unit.under} />}
          {data?.asked && data.asked.units.length > 0 && <Under units={data.asked.units} placed />}
          {data ? (
            <Folk key={path} path={path} page={data} q={q}>
              {data.asked && !stale && <Otherwise asked={data.asked} q={q} />}
            </Folk>
          ) : (
            <Waiting />
          )}
        </div>
      </div>
    </div>
  );
}

function Head(x: { unit?: Page['unit']; all?: number | undefined; units?: number | undefined }) {
  const t = useT();
  const { unit } = x;
  return (
    <header className="place-head">
      <div className="place-title">
        <h1>{unit?.name ?? t('people.title')}</h1>
        <p className="place-sub">
          {unit ? (
            <>
              <UnitPath path={[{ id: '', name: t('people.all') }, ...unit.path]} />
              {unit.names.length > 0 && (
                <span className="unit-also">{t('people.also', { names: unit.names.join(', ') })}</span>
              )}
            </>
          ) : (
            t('people.tagline')
          )}
        </p>
      </div>
      {x.all !== undefined && (
        <dl className="stat-row">
          {unit?.head && (
            <div>
              <dt>{unit.head.post}</dt>
              <dd>
                <Link to={unit.head.to}>{unit.head.name}</Link>
              </dd>
            </div>
          )}
          <div>
            <dt>{t('people.stat.people')}</dt>
            <dd>{fmtNum(unit?.n ?? x.all)}</dd>
          </div>
          {(unit || x.units !== undefined) && (
            <div>
              <dt>{t(unit ? 'people.units' : 'people.stat.units')}</dt>
              <dd>{fmtNum(unit ? unit.under.length : x.units!)}</dd>
            </div>
          )}
          {!!unit?.dates && (
            <div>
              <dt>{t('calendar.upcoming')}</dt>
              <dd>
                <Link to={`/calendar?${new URLSearchParams({ unit: unit.id })}`}>{fmtNum(unit.dates)}</Link>
              </dd>
            </div>
          )}
        </dl>
      )}
    </header>
  );
}

/** Whoever the words are about; the unit that was open is let go. Down goes on into the list, and Enter to the first of it. */
function Find({ q, unit }: { q: string; unit: string | null }) {
  const t = useT();
  const navigate = useNavigate();
  const down = (e: KeyboardEvent<HTMLInputElement>, typed: string) => {
    const first = document.querySelector<HTMLAnchorElement>('.folk a[data-person]');
    if (e.nativeEvent.isComposing || !first) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      first.focus();
    } else if (e.key === 'Enter' && typed && typed === q)
      navigate(new URL(first.href).pathname + new URL(first.href).search);
  };
  return (
    <FindField
      q={q}
      label={t('people.find')}
      address={(words) =>
        words ? `/people?${new URLSearchParams({ q: words })}` : unit ? unitAddress(unit) : '/people'
      }
      onKeyDown={down}
    />
  );
}

// ───────────────────────── the units ─────────────────────────

/** The units, one in another, drawn as the drive draws its folders. The way to the open one is unfolded. */
function Tree({
  units,
  current,
  all,
}: {
  units: UnitRow[] | undefined;
  /** The open one, null for everybody, undefined for neither. */
  current: string | null | undefined;
  all: number | undefined;
}) {
  const t = useT();
  const { kids, up } = useMemo(() => {
    const kids = new Map<string | null, UnitRow[]>();
    const up = new Map<string, string | null>();
    for (const u of units ?? []) {
      kids.set(u.up, [...(kids.get(u.up) ?? []), u]);
      up.set(u.id, u.up);
    }
    return { kids, up };
  }, [units]);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  // One body over everything is no choice: what lies in it is shown at once.
  const roots = kids.get(null) ?? [];
  const first = roots.length === 1 ? roots[0]!.id : null;
  useEffect(() => {
    const way = [...(first ? [first] : [])];
    for (let x = current; x; x = up.get(x) ?? null) way.push(x);
    setOpen((now) => (way.every((id) => now.has(id)) ? now : new Set([...now, ...way])));
  }, [current, first, up]);
  const toggle = (id: string) =>
    setOpen((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const line = (u: UnitRow, depth: number) => {
    const below = kids.get(u.id) ?? [];
    return (
      <li key={u.id}>
        <div className="drive-node" style={{ '--depth': depth } as React.CSSProperties}>
          {below.length ? (
            <button
              type="button"
              className="drive-twist"
              aria-label={t('people.unfold', { name: u.name })}
              aria-expanded={open.has(u.id)}
              onClick={() => toggle(u.id)}
            >
              <Chevron size={12} />
            </button>
          ) : (
            <span className="drive-twist" />
          )}
          <Link to={unitAddress(u.id)} aria-current={u.id === current ? 'page' : undefined}>
            <span className="drive-node-name" title={u.name}>
              {u.name}
            </span>
            {u.n > 0 && <span className="drive-node-n">{fmtNum(u.n)}</span>}
          </Link>
        </div>
        {below.length > 0 && (
          <Reveal open={open.has(u.id)}>
            <ul>{below.map((x) => line(x, depth + 1))}</ul>
          </Reveal>
        )}
      </li>
    );
  };
  return (
    <nav
      className="people-tree drive-tree"
      aria-label={t('people.tree')}
      data-aside={current === undefined || undefined}
    >
      <ul>
        <li>
          <div className="drive-node">
            <span className="drive-twist" />
            <Link to="/people" aria-current={current === null ? 'page' : undefined}>
              <span className="drive-node-name">{t('people.all')}</span>
              {all !== undefined && <span className="drive-node-n">{fmtNum(all)}</span>}
            </Link>
          </div>
        </li>
        {roots.map((u) => line(u, 0))}
      </ul>
    </nav>
  );
}

/** The units in the open one, or those the words name: who heads each, and how many are in it. */
function Under({ units, placed = false }: { units: UnitNamed[]; placed?: boolean }) {
  const t = useT();
  return (
    <section className="tile" aria-label={t(placed ? 'people.stat.units' : 'people.units')}>
      <UnitTiles units={units} placed={placed} />
    </section>
  );
}
function UnitTiles({ units, placed }: { units: UnitNamed[]; placed: boolean }) {
  return (
    <ul className="under">
      {units.map((u) => (
        <li key={u.id}>
          <Link className="under-name" to={unitAddress(u.id)}>
            {u.name}
          </Link>
          <span className="under-n">{fmtNum(u.n)}</span>
          {placed && u.path?.length > 0 && <UnitPath path={u.path} link={false} />}
          {u.head && (
            <span className="under-head">
              <Link to={u.head.to}>{u.head.name}</Link> {u.head.post}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** How long typing rests before a model is asked what the words go by here. */
const OTHERWISE_PAUSE_MS = 700;

/** What words nobody answers to go by here: the finance directors, where a "CFO" is looked for. It comes a moment after the list. */
function Otherwise({ asked, q }: { asked: NonNullable<Page['asked']>; q: string }) {
  const t = useT();
  const unknown = !asked.whole || asked.rest.length > 0;
  const rested = useSettled(q, OTHERWISE_PAUSE_MS) === q;
  const { data } = useRead<{ same: boolean | null; units: UnitNamed[]; people: PersonRow[] }>(
    unknown && rested ? `/api/otherwise?${new URLSearchParams({ q })}` : null,
  );
  const found = data && data.same !== null ? data : null;
  return (
    <Reveal open={!!found} className="folk-other">
      {found && (
        <section className="tile folk" aria-labelledby="folk-other">
          <div className="tile-bar">
            <h2 id="folk-other">{t(found.same ? 'people.other.same' : 'people.other.near')}</h2>
          </div>
          {found.units.length > 0 && <UnitTiles units={found.units} placed />}
          {found.people.length > 0 && (
            <ol className="tile-rows">
              {found.people.map((p) => (
                <PersonLine key={p.id} of={p} placed />
              ))}
            </ol>
          )}
        </section>
      )}
    </Reveal>
  );
}

// ───────────────────────── the people ─────────────────────────

/** Up and down go through the people from the first one the field leads to. */
function step(e: KeyboardEvent<HTMLElement>) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const all = [...e.currentTarget.querySelectorAll<HTMLAnchorElement>('a[data-person]')];
  const at = all.indexOf(document.activeElement as HTMLAnchorElement);
  if (at < 0) return;
  e.preventDefault();
  if (at === 0 && e.key === 'ArrowUp') document.querySelector<HTMLInputElement>('.place-find input')?.focus();
  else all[at + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
}

/** `children`: what the words go by here, before those who fit a part of them and after "nobody". */
function Folk({ path, page, q, children }: { path: string; page: Page; q: string; children?: ReactNode }) {
  const t = useT();
  const { people, next, load, loading } = useMore(path, page);
  const { asked, unit, total } = page;
  const end = useNear(next === null ? null : load);
  if (!total) {
    // Units were found by it, or the unit is open and has nobody's name in it.
    if (asked?.units.length) return children;
    return (
      <>
        <section className="tile">
          <p className="tile-empty">
            {q ? t('people.fits', { q }) : t('people.empty')}
            {asked && asked.rest.length > 0 && asked.rest.join(' ') !== q && (
              <span>{t('people.fits.rest', { words: asked.rest.join(', ') })}</span>
            )}
          </p>
        </section>
        {children}
      </>
    );
  }
  const now = asked ? people.slice(0, asked.now) : people;
  const earlier = asked ? people.slice(asked.now) : [];
  // Words that name nothing but units are answered as those units are shown.
  const byUnit = !asked || (asked.whole && asked.units.length > 0);
  return (
    <>
      {children}
      <section className="tile folk" aria-labelledby="folk-list" onKeyDown={step}>
        <div className="tile-bar">
          <h2 id="folk-list">
            {t(asked ? 'people.found' : 'people.title')}
            <span className="count">{fmtNum(asked ? asked.persons : (unit?.n ?? page.all))}</span>
          </h2>
          <a className="btn soft small" href={at(`/api/people.csv${path.slice('/api/people'.length)}`)} download>
            <Download size={14} />
            {t('people.download')}
          </a>
        </div>
        {asked && (!asked.whole || asked.rest.length > 0) && (
          <p className="folk-note">
            {asked.rest.length > 0 ? t('people.fits.rest', { words: asked.rest.join(', ') }) : t('people.partly')}
          </p>
        )}
        {byUnit ? (
          <Groups people={now} within={unit} />
        ) : (
          <ol className="tile-rows">
            {now.map((p) => (
              <PersonLine key={p.id} of={p} placed />
            ))}
          </ol>
        )}
        {earlier.length > 0 && (
          <>
            <h3 className="folk-unit">{t(asked?.whole ? 'people.earlier' : 'people.partly')}</h3>
            <ol className="tile-rows">
              {earlier.map((p) => (
                <PersonLine key={p.id} of={p} placed />
              ))}
            </ol>
          </>
        )}
        {next !== null && (
          <div className="folk-more" ref={end}>
            <button type="button" className="btn soft small" onClick={load} disabled={loading}>
              {t('people.more')}
            </button>
          </div>
        )}
      </section>
    </>
  );
}

/** Unit by unit, each under its name; whoever sits in the open unit itself needs none. */
function Groups({ people, within }: { people: PersonRow[]; within: Page['unit'] }) {
  const t = useT();
  const groups: Array<{ key: string; path: PersonRow['path']; people: PersonRow[] }> = [];
  for (const p of people) {
    const key = p.path.map((u) => u.id ?? u.name).join('>');
    if (groups.at(-1)?.key === key) groups.at(-1)!.people.push(p);
    else groups.push({ key, path: p.path, people: [p] });
  }
  return groups.map((g, i) => {
    const own = g.path.at(-1);
    const from = within ? g.path.findIndex((u) => u.id === within.id) + 1 : 0;
    const over = g.path.slice(from, -1);
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: a unit may come up twice in a list, and groups are only ever added at the end
      <section key={`${g.key} ${i}`} className="folk-group">
        {!(within && own?.id === within.id) && (
          <h3 className="folk-unit">
            {over.length > 0 && <UnitPath path={over} />}
            {over.length > 0 && <Chevron size={10} />}
            {own?.id ? <Link to={unitAddress(own.id)}>{own.name}</Link> : (own?.name ?? t('people.nowhere'))}
          </h3>
        )}
        <ol className="tile-rows">
          {g.people.map((p) => (
            <PersonLine key={p.id} of={p} />
          ))}
        </ol>
      </section>
    );
  });
}

function Waiting() {
  return (
    <section className="tile folk" aria-hidden>
      <div className="tile-bar">
        <span className="blog-skel kicker" />
      </div>
      <ol className="tile-rows">
        {Array.from({ length: 12 }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed set of placeholders, never reordered
          <li key={i} className="folk-row skeleton">
            <span className="blog-skel" />
            <span className="blog-skel" />
          </li>
        ))}
      </ol>
    </section>
  );
}

/** The list as far as it has been asked for. What was added belongs to the list it was added to. */
function useMore(path: string, page: Page) {
  const [added, setAdded] = useState<{ to: Page; people: PersonRow[]; next: number | null } | null>(null);
  const [loading, setLoading] = useState(false);
  const own = added?.to === page ? added : null;
  const next = own ? own.next : page.next;
  const load = async () => {
    if (next === null || loading) return;
    setLoading(true);
    try {
      const more = await get<Listed>(`${path}${path.includes('?') ? '&' : '?'}offset=${next}`);
      setAdded({ to: page, people: [...(own?.people ?? []), ...more.people], next: more.next });
    } catch {
      // The button stays, to be pressed again.
    } finally {
      setLoading(false);
    }
  };
  return { people: own ? [...page.people, ...own.people] : page.people, next, loading, load };
}

/** Asks for more before the end of the list comes into view. */
function useNear(load: (() => void) | null) {
  const latest = useRef(load);
  latest.current = load;
  const watch = useRef<IntersectionObserver | null>(null);
  return (el: HTMLElement | null) => {
    watch.current?.disconnect();
    if (!el) return;
    watch.current = new IntersectionObserver((seen) => seen.some((s) => s.isIntersecting) && latest.current?.(), {
      rootMargin: '800px',
    });
    watch.current.observe(el);
  };
}
