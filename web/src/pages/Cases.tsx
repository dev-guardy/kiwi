/**
 * What the reader's sources report one by one (`/cases`): questions and their answers, complaints, findings, incidents.
 * Read from the sources by the agents and counted from the reader's own (server: api/cases.ts), so the page is as long,
 * and its figures are as large, as what they may read. The list is narrowed by who raised a case, what it was about, who
 * dealt with it and when; every part of that is in the address. A case opens where it stands, with what was enclosed
 * and the passages it was read from.
 */
import { type FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { get } from '../api';
import { Chevron, Doc, Download, Rows, Search, X } from '../components/icons';
import { Empty } from '../components/ui';
import { type Key, useT } from '../i18n';
import { useRead } from '../reads';
import { CASES_BY, casesRead } from '../routes';
import { saysMore } from '../says-more';
import { fmtDate, fmtNum } from '../util';
import '../social.css';
import '../cases.css';
import { at } from '../space';

interface Tally {
  name: string;
  count: number;
}
interface Material {
  name: string;
  as: 'table' | 'picture' | 'file' | 'text';
  document_id: string;
  segment_id: string | null;
  picture: boolean;
}
interface Case {
  id: string;
  kind: string;
  title: string;
  who: string | null;
  raised_by: string | null;
  role: string | null;
  raised_on: string | null;
  asked: string | null;
  outcome: string | null;
  outcome_on: string | null;
  handled_by: string | null;
  state: 'open' | 'done' | null;
  theme: string | null;
  area: string | null;
  fields: Array<{ name: string; value: string }>;
  materials: Material[];
  sources: Array<{ document_id: string; title: string; segment_id: string | null }>;
}
interface More {
  cases: Case[];
  next: number | null;
}
interface Listed extends More {
  all: number;
  total: number;
  open: number;
  who: string | null;
  facets: {
    people: Array<Tally & { who: string }>;
    areas: Tally[];
    themes: Tally[];
    offices: Tally[];
    kinds: Tally[];
  };
  periods: Array<{ period: string; count: number }>;
}

type Narrow = (typeof CASES_BY)[number];

/** The address with one part of it changed; the same value again takes it away. */
function addressWith(params: URLSearchParams, key: Narrow, value: string | null): string {
  const out = new URLSearchParams(params);
  if (!value || out.get(key) === value) out.delete(key);
  else out.set(key, value);
  return `/cases${out.size ? `?${out}` : ''}`;
}

export function CasesPage() {
  const t = useT();
  const [params] = useSearchParams();
  const path = casesRead(params);
  const { data, stale, error } = useRead<Listed>(path, { keep: true });
  const more = useMore(path, data);
  const again = (theme: string | null) => !!data?.facets.themes.some((x) => x.name === theme && x.count > 1);
  useEffect(() => {
    document.title = `${data?.who ?? params.get('theme') ?? params.get('area') ?? t('cases.title')} · KiWi`;
  }, [data?.who, params, t]);
  if (error || data?.all === 0)
    return (
      <div className="wiki-home">
        <Head />
        <Empty title={t(error ? 'cases.failed' : 'cases.none')} alert={!!error}>
          {!error && t('cases.none.hint')}
        </Empty>
      </div>
    );
  return (
    <div className="wiki-home">
      <Head listed={data} />
      <div className="wiki-body">
        <div className="wiki-main">
          <Narrowed params={params} listed={data} />
          {data && data.periods.length > 1 && <Periods params={params} periods={data.periods} />}
          <section className="tile" aria-labelledby="cases-list" aria-busy={stale || !data || undefined}>
            <div className="tile-bar">
              <h2 id="cases-list">
                {t('cases.list')}
                {data && <span className="count">{fmtNum(data.total)}</span>}
              </h2>
              <a
                className="btn soft small"
                href={at(`/api/cases.csv?${new URLSearchParams(path.split('?')[1])}`)}
                download
              >
                <Download size={14} />
                {t('cases.download')}
              </a>
            </div>
            {!data ? (
              <ol className="tile-rows">
                {Array.from({ length: 6 }, (_, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a fixed set of placeholders, never reordered
                  <li key={i} className="case skeleton" aria-hidden>
                    <span className="blog-skel kicker" />
                    <span className="blog-skel title" />
                    <span className="blog-skel" />
                  </li>
                ))}
              </ol>
            ) : data.total === 0 ? (
              <p className="tile-empty">{t('cases.fits')}</p>
            ) : (
              <ol className="tile-rows">
                {more.cases.map((c) => (
                  <CaseRow key={c.id} of={c} params={params} again={again(c.theme)} />
                ))}
              </ol>
            )}
          </section>
          {more.next !== null && (
            <div className="wiki-more">
              <button type="button" className="btn" onClick={more.load} disabled={more.loading}>
                {t('cases.more')}
              </button>
            </div>
          )}
        </div>
        <aside className="wiki-side">{data && <Facets params={params} facets={data.facets} />}</aside>
      </div>
    </div>
  );
}

function Head({ listed }: { listed?: Listed | undefined }) {
  const t = useT();
  return (
    <header className="place-head">
      <div className="place-title">
        <h1>{t('cases.title')}</h1>
        <p className="place-sub">{t('cases.tagline')}</p>
      </div>
      {listed && (
        <dl className="stat-row">
          <div>
            <dt>{t('cases.stat.all')}</dt>
            <dd>{fmtNum(listed.all)}</dd>
          </div>
          <div>
            <dt>{t('cases.stat.open')}</dt>
            <dd>{fmtNum(listed.open)}</dd>
          </div>
          <div>
            <dt>{t('cases.stat.people')}</dt>
            <dd>{fmtNum(listed.facets.people.length)}</dd>
          </div>
        </dl>
      )}
    </header>
  );
}

/** The list as far as it has been asked for. What was added belongs to the list it was added to. */
function useMore(path: string, listed: Listed | undefined) {
  const [added, setAdded] = useState<(More & { to: Listed }) | null>(null);
  const [loading, setLoading] = useState(false);
  const own = added && added.to === listed ? added : null;
  const next = own ? own.next : (listed?.next ?? null);
  const load = async () => {
    if (!listed || next === null) return;
    setLoading(true);
    try {
      const page = await get<More>(`${path}${path.includes('?') ? '&' : '?'}offset=${next}`);
      setAdded({ to: listed, cases: [...(own?.cases ?? []), ...page.cases], next: page.next });
    } catch {
      // The button stays, to be pressed again.
    } finally {
      setLoading(false);
    }
  };
  return { cases: [...(listed?.cases ?? []), ...(own?.cases ?? [])], next, loading, load };
}

const STATE: Record<string, Key> = { open: 'cases.state.open', done: 'cases.state.done' };

/** What the list is narrowed to, each to be taken away, and the field that looks for words in it. */
function Narrowed({ params, listed }: { params: URLSearchParams; listed: Listed | undefined }) {
  const t = useT();
  const navigate = useNavigate();
  const asked = params.get('q') ?? '';
  const [q, setQ] = useState(asked);
  useEffect(() => setQ(asked), [asked]);
  const find = (e: FormEvent) => {
    e.preventDefault();
    if (q.trim() !== asked) navigate(addressWith(params, 'q', q.trim() || null));
  };
  const said = (k: Narrow, value: string): string =>
    k === 'who'
      ? (listed?.who ?? value)
      : k === 'state'
        ? t(STATE[value] ?? 'cases.state.done')
        : k === 'on'
          ? fmtDate(value)
          : value;
  const chosen = CASES_BY.flatMap((k) => (k !== 'q' && params.get(k) ? [[k, params.get(k)!] as const] : []));
  return (
    <div className="cases-narrow">
      <search>
        <form onSubmit={find}>
          <label className="field docs-find">
            <Search size={15} />
            <input
              type="search"
              name="q"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={t('cases.find')}
              aria-label={t('cases.find')}
            />
          </label>
        </form>
      </search>
      {!!listed?.open && params.get('state') !== 'open' && (
        <Link className="chip" to={addressWith(params, 'state', 'open')}>
          {t('cases.state.open')} {fmtNum(listed.open)}
        </Link>
      )}
      {chosen.map(([k, value]) => (
        <Link
          key={k}
          className="chip on"
          to={addressWith(params, k, null)}
          aria-label={t('cases.without', { name: said(k, value) })}
        >
          {said(k, value)}
          <X size={12} />
        </Link>
      ))}
      {chosen.length > 1 && (
        <Link className="cases-clear" to="/cases">
          {t('cases.clear')}
        </Link>
      )}
    </div>
  );
}

/** How many in each month or year. A bar narrows the list to its own; pressed again it lets go. */
function Periods({ params, periods }: { params: URLSearchParams; periods: Listed['periods'] }) {
  const t = useT();
  const most = Math.max(...periods.map((p) => p.count));
  const on = params.get('on');
  const monthly = periods[0]!.period.length > 4;
  // As many names under the bars as there is room for, the first of each year always among them.
  const step = Math.ceil(periods.length / 13);
  const name = (p: string, i: number): string | null => {
    if (!monthly) return i % step === 0 ? p : null;
    if (i === 0 || p.endsWith('-01')) return p.slice(0, 4);
    return i % step === 0 ? t('cases.month', { n: Number(p.slice(5)) }) : null;
  };
  return (
    <section className="tile cases-when" aria-label={t(monthly ? 'cases.byMonth' : 'cases.byYear')}>
      <div className="tile-bar">
        <h2>{t(monthly ? 'cases.byMonth' : 'cases.byYear')}</h2>
        {/* What the tallest bar comes to: the height of the others is read against it. */}
        <span className="cases-most">{t('cases.most', { n: fmtNum(most) })}</span>
      </div>
      <ol className="cases-bars">
        {periods.map((p, i) => (
          <li key={p.period}>
            <Link
              to={addressWith(params, 'on', p.period)}
              className={on && on.length >= p.period.length && on !== p.period ? 'off' : undefined}
              aria-current={on === p.period || undefined}
              aria-label={t('cases.inPeriod', { period: fmtDate(p.period), n: p.count })}
            >
              <span className="cases-tip" aria-hidden>
                <b>{fmtNum(p.count)}</b> {fmtDate(p.period)}
              </span>
              <span className="cases-bar" style={{ blockSize: `${(p.count / most) * 100}%` }} />
            </Link>
            <span className="cases-tick" aria-hidden>
              {name(p.period, i)}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

const FACET_SHOWN = 8;

function Facets({ params, facets }: { params: URLSearchParams; facets: Listed['facets'] }) {
  // Themes of one case each say no more than the list does: beside their areas only what came up again is told.
  const sorted = facets.areas.length > 1;
  const themes = sorted ? facets.themes.filter((x) => x.count > 1) : facets.themes;
  return (
    <>
      <Facet of="area" name="cases.areas" params={params} items={facets.areas.map((x) => ({ ...x, value: x.name }))} />
      <Facet of="who" name="cases.people" params={params} items={facets.people.map((p) => ({ ...p, value: p.who }))} />
      <Facet
        of="theme"
        name={sorted ? 'cases.again' : 'cases.themes'}
        params={params}
        items={themes.map((x) => ({ ...x, value: x.name }))}
      />
      <Facet
        of="office"
        name="cases.offices"
        params={params}
        items={facets.offices.map((x) => ({ ...x, value: x.name }))}
      />
      <Facet of="kind" name="cases.kinds" params={params} items={facets.kinds.map((x) => ({ ...x, value: x.name }))} />
    </>
  );
}

function Facet(x: { of: Narrow; name: Key; params: URLSearchParams; items: Array<Tally & { value: string }> }) {
  const t = useT();
  const [all, setAll] = useState(false);
  // One name to choose from narrows nothing.
  if (x.items.length < 2 && !x.params.get(x.of)) return null;
  const shown = all ? x.items : x.items.filter((i, k) => k < FACET_SHOWN || i.value === x.params.get(x.of));
  return (
    <nav className="wiki-kinds cases-facet" aria-label={t(x.name)}>
      <h2 className="wiki-side-title">{t(x.name)}</h2>
      <ul>
        {shown.map((i) => {
          const on = x.params.get(x.of) === i.value;
          return (
            <li key={i.value}>
              <Link
                to={addressWith(x.params, x.of, i.value)}
                className={on ? 'on' : undefined}
                aria-current={on || undefined}
              >
                <span className="wiki-kind-name" title={i.name}>
                  {i.name}
                </span>
                <span className="wiki-kind-n">{fmtNum(i.count)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
      {x.items.length > FACET_SHOWN && (
        <button type="button" className="cases-clear" onClick={() => setAll(!all)} aria-expanded={all}>
          {t(all ? 'cases.fewer' : 'cases.all', { n: x.items.length })}
        </button>
      )}
    </nav>
  );
}

const inSource = (at: { document_id: string; segment_id: string | null }) =>
  `/d/${at.document_id}${at.segment_id ? `#${at.segment_id}` : ''}`;

/** A case in the list: when, who, what about; opened, all that is known of it and where it stands. */
function CaseRow({ of: c, params, again }: { of: Case; params: URLSearchParams; again: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const pictures = c.materials.filter((m) => m.picture && m.segment_id);
  const others = c.materials.filter((m) => !(m.picture && m.segment_id));
  // The question; its answer, where the title has asked it already.
  const dek = c.asked && saysMore(c.asked, c.title) ? c.asked : c.outcome;
  const facts = [
    ...(c.role ? [[t('cases.role'), c.role] as const] : []),
    ...(c.handled_by ? [[t('cases.by'), c.handled_by] as const] : []),
    ...(c.outcome_on ? [[t('cases.settled'), fmtDate(c.outcome_on)] as const] : []),
    ...c.fields.map((f) => [f.name, f.value] as const),
  ];
  return (
    <li className="case" data-open={open || undefined}>
      <button type="button" className="case-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="case-line">
          <span className="case-when">{c.raised_on ? fmtDate(c.raised_on) : t('cases.undated')}</span>
          {c.raised_by && <span className="case-who">{c.raised_by}</span>}
          {c.state === 'open' && <span className="case-open">{t('cases.state.open')}</span>}
          {c.materials.length > 0 && <span className="case-came">{t.n('cases.came', c.materials.length)}</span>}
        </span>
        <span className="case-title">{c.title}</span>
        {!open && dek && <span className="case-dek">{dek}</span>}
        <Chevron size={16} />
      </button>
      {open && (
        <div className="case-body">
          {c.asked && (
            <div className="case-told">
              <h3>{t('cases.asked')}</h3>
              <p>{c.asked}</p>
            </div>
          )}
          <div className="case-told">
            <h3>{t('cases.outcome')}</h3>
            <p className={c.outcome ? undefined : 'none'}>{c.outcome ?? t('cases.noOutcome')}</p>
          </div>
          {pictures.length > 0 && (
            <ul className="case-pictures">
              {pictures.map((m) => (
                <li key={m.segment_id}>
                  <Link to={inSource(m)}>
                    <img src={at(`/api/media/${m.segment_id}?w=360`)} alt="" loading="lazy" decoding="async" />
                    <span>{m.name}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {others.length > 0 && (
            <div className="case-told">
              <h3>{t('cases.materials')}</h3>
              <ul className="case-links">
                {others.map((m) => (
                  <li key={`${m.document_id} ${m.name}`}>
                    {m.as === 'table' ? <Rows size={14} /> : <Doc size={14} />}
                    {m.segment_id ? <Link to={inSource(m)}>{m.name}</Link> : <span>{m.name}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {facts.length > 0 && (
            <dl className="case-facts">
              {facts.map(([name, value]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          )}
          {/* None where the source it is from is worked from and not shown. */}
          {c.sources.length > 0 && (
            <div className="case-told">
              <h3>{t('cases.sources')}</h3>
              <ul className="case-links">
                {c.sources.map((s) => (
                  <li key={s.document_id}>
                    <Doc size={14} />
                    <Link to={inSource(s)}>{s.title}</Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {((c.theme && again) || c.area || c.who) && (
            <div className="case-same">
              {c.who && c.raised_by && params.get('who') !== c.who && (
                <Link className="chip" to={`/cases?who=${encodeURIComponent(c.who)}`}>
                  {t('cases.ofPerson', { name: c.raised_by })}
                </Link>
              )}
              {c.theme && again && params.get('theme') !== c.theme && (
                <Link className="chip" to={`/cases?theme=${encodeURIComponent(c.theme)}`}>
                  {t('cases.ofTheme', { name: c.theme })}
                </Link>
              )}
              {c.area && params.get('area') !== c.area && (
                <Link className="chip" to={`/cases?area=${encodeURIComponent(c.area)}`}>
                  {t('cases.ofTheme', { name: c.area })}
                </Link>
              )}
            </div>
          )}
        </div>
      )}
    </li>
  );
}
