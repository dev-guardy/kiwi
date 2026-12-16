import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Badge, Time } from '../components/ui';
import { activeLocale, Rich, useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { Sliding } from '../motion';
import { typedSoFar, useSettled } from '../typing';
import { fmtDate, fmtNum } from '../util';
import type { UsageReport, UsageRow } from './api';
import {
  Empty,
  FilterTabs,
  FindBox,
  ListPages,
  LoadError,
  PopButton,
  SectionHead,
  TableFrame,
  useLoad,
  WaitRows,
} from './ui';

const WINDOWS = [7, 30, 90] as const;

/**
 * The counts a source has, in the groups spec §18 names them by: how the wiki cites it now, how
 * the pages written from it were used, and how the source itself was used. Each is its own
 * column; nothing is added into one "uses" figure, because a page view, an AI answer and a
 * download are different events (docs/GLOSSARY.md).
 */
type Count =
  'pages' | 'citations' | 'via_views' | 'via_answers' | 'via_agent' | 'views' | 'downloads' | 'answers' | 'agent';
/** The share of a source its pages carry (server/src/compile/coverage.ts): a share, not a count, and drawn as one. */
type Share = 'carried';
type Column = 'title' | Count | Share | 'last_used';
type Group = 'cited' | 'pages' | 'source';
const GROUPS: Array<{ id: Group; label: Key; columns: Array<[Count | Share, Key, Key]> }> = [
  {
    id: 'cited',
    label: 'admin.usage.group.cited',
    columns: [
      ['pages', 'admin.usage.col.pages', 'admin.usage.col.pages.hint'],
      ['citations', 'admin.usage.col.citations', 'admin.usage.col.citations.hint'],
      ['carried', 'admin.usage.col.carried', 'admin.usage.col.carried.hint'],
    ],
  },
  {
    id: 'pages',
    label: 'admin.usage.group.pages',
    columns: [
      ['via_views', 'admin.usage.col.via_views', 'admin.usage.col.via_views.hint'],
      ['via_answers', 'admin.usage.col.via_answers', 'admin.usage.col.via_answers.hint'],
      ['via_agent', 'admin.usage.col.via_agent', 'admin.usage.col.via_agent.hint'],
    ],
  },
  {
    id: 'source',
    label: 'admin.usage.group.source',
    columns: [
      ['views', 'admin.usage.col.views', 'admin.usage.col.views.hint'],
      ['downloads', 'admin.usage.col.downloads', 'admin.usage.col.downloads.hint'],
      ['answers', 'admin.usage.col.answers', 'admin.usage.col.answers.hint'],
      ['agent', 'admin.usage.col.agent', 'admin.usage.col.agent.hint'],
    ],
  },
];
const COLUMNS: Column[] = ['title', ...GROUPS.flatMap((g) => g.columns.map(([c]) => c)), 'last_used'];
const SHOWS = ['all', 'unused', 'uncited', 'short'] as const;
type Show = (typeof SHOWS)[number];

/** No use of any kind in the period: the same test as the server's "unused" filter. */
const unused = (d: UsageRow) => d.total === 0;

/**
 * Which sources the wiki and its readers lean on, and which nobody touches. The server filters,
 * orders and cuts the page, so the table holds one page of rows however many files there are.
 * The period, filter, order and columns are in the address, so they survive a reload and the
 * back button.
 */
export function UsageTab() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const days = WINDOWS.find((d) => String(d) === params.get('days')) ?? 30;
  const show: Show = SHOWS.find((s) => s === params.get('show')) ?? 'all';
  const by: Column = COLUMNS.find((c) => c === params.get('sort')) ?? 'pages';
  // A name reads upward first, and so does the share its pages carry: the least carried on top.
  const ascending = (c: Column) => c === 'title' || c === 'carried';
  const down = params.get('dir') ? params.get('dir') === 'desc' : !ascending(by);
  const page = Math.max(1, Number(params.get('page')) || 1);
  const hidden = new Set(
    (params.get('hide') ?? '').split(',').filter((g): g is Group => GROUPS.some((x) => x.id === g)),
  );
  const [filter, setFilter] = useState(params.get('q') ?? '');
  const q = useSettled(typedSoFar(filter));

  const set = (next: Record<string, string | null>) =>
    setParams(
      (p) => {
        const out = new URLSearchParams(p);
        out.set('tab', 'usage');
        for (const [k, v] of Object.entries(next))
          if (v === null || v === '') out.delete(k);
          else out.set(k, v);
        return out;
      },
      { replace: true },
    );
  // What is typed reaches the address once it settles; any other view starts at its first page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: q is the trigger; watching the address too would put the typed words back over a change made by Back or a link, and set is a new function each render
  useEffect(() => {
    if ((params.get('q') ?? '') !== q) set({ q, page: null });
  }, [q]);

  const query = new URLSearchParams({
    days: String(days),
    q,
    show,
    sort: by,
    dir: down ? 'desc' : 'asc',
    page: String(page),
  }).toString();
  const { data, stale, error, reload } = useLoad<UsageReport>(`/api/admin/usage?${query}`);

  // A name and a share carried sort upward first; a count sorts with the largest on top first.
  const sortBy = (c: Column) =>
    set({ sort: c, dir: c === by ? (down ? 'asc' : 'desc') : ascending(c) ? 'asc' : 'desc', page: null });
  const toggleGroup = (g: Group) => {
    const next = new Set(hidden);
    if (next.has(g)) next.delete(g);
    else if (next.size < GROUPS.length - 1) next.add(g);
    set({ hide: [...next].join(',') || null });
  };
  const groups = GROUPS.filter((g) => !hidden.has(g.id));
  const rows = data?.documents ?? [];

  const sortHead = (c: Column, label: string, hint: string | null, className = '', rows = 1) => (
    <th
      scope="col"
      key={c}
      rowSpan={rows > 1 ? rows : undefined}
      className={className}
      aria-sort={by === c ? (down ? 'descending' : 'ascending') : undefined}
      title={hint ?? undefined}
    >
      <button type="button" className="adm-sort" onClick={() => sortBy(c)}>
        {label}
        <span aria-hidden className="arrow">
          {by === c ? (down ? '↓' : '↑') : ''}
        </span>
      </button>
    </th>
  );

  return (
    <section aria-labelledby="adm-usage-title">
      <SectionHead
        id="adm-usage-title"
        title={t('admin.usage.title')}
        sub={t('admin.usage.sub')}
        actions={
          <Sliding className="segmented" role="group" aria-label={t('admin.usage.window')}>
            {WINDOWS.map((d) => (
              <button
                key={d}
                type="button"
                aria-pressed={days === d}
                onClick={() => set({ days: d === 30 ? null : String(d), page: null })}
              >
                {t('admin.usage.lastDays', { n: d })}
              </button>
            ))}
          </Sliding>
        }
      />

      <div className="adm-bar">
        {/* The same counts the table lists: sources this administrator may read, in this period. */}
        <FilterTabs
          label={t('admin.view')}
          value={show}
          onChange={(id) => set({ show: id === 'all' ? null : id, page: null })}
          options={SHOWS.map((id) => ({
            id,
            label: t(`admin.usage.tab.${id}` as Key),
            n: data ? data.listed[id] : null,
          }))}
        />
        <div className="adm-tools">
          <FindBox
            value={filter}
            onChange={setFilter}
            label={t('admin.usage.filter')}
            placeholder={t('admin.usage.filter')}
          />
          <PopButton label={t('admin.usage.cols')}>
            <fieldset>
              <legend>{t('admin.usage.cols.legend')}</legend>
              {GROUPS.map((g) => (
                <label key={g.id} className="adm-check-inline">
                  <input
                    type="checkbox"
                    checked={!hidden.has(g.id)}
                    disabled={!hidden.has(g.id) && hidden.size === GROUPS.length - 1}
                    onChange={() => toggleGroup(g.id)}
                  />
                  <span>{t(g.label)}</span>
                </label>
              ))}
            </fieldset>
          </PopButton>
        </div>
      </div>

      {error && !data ? (
        <LoadError text={error} onRetry={() => void reload()} />
      ) : data && data.listed.all === 0 ? (
        <Empty title={t('admin.usage.empty')} />
      ) : data && rows.length === 0 ? (
        <Empty title={t('admin.usage.noMatch')}>
          {q
            ? t('admin.usage.noMatch.filter')
            : show === 'unused'
              ? t('admin.usage.noMatch.unused')
              : show === 'uncited'
                ? t('admin.usage.noMatch.uncited')
                : show === 'short'
                  ? t('admin.usage.noMatch.short', { percent: Math.round(data.target * 100) })
                  : t('admin.usage.noMatch.filter')}
        </Empty>
      ) : (
        <TableFrame label={t('admin.usage.table')} busy={stale}>
          <table className="adm-table adm-usage">
            <thead>
              <tr className="adm-usage-groups">
                {sortHead('title', t('admin.usage.col.title'), null, 'name', 2)}
                {groups.map((g) => (
                  <th key={g.id} scope="colgroup" colSpan={g.columns.length} className="adm-group-start">
                    {t(g.label)}
                  </th>
                ))}
                {sortHead('last_used', t('admin.usage.col.last_used'), null, 'num adm-group-start', 2)}
              </tr>
              <tr>
                {groups.flatMap((g) =>
                  g.columns.map(([c, label, hint], i) =>
                    sortHead(c, t(label), t(hint), `num${i === 0 ? ' adm-group-start' : ''}`),
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {!data ? (
                <WaitRows cols={2 + groups.reduce((n, g) => n + g.columns.length, 0)} rows={6} />
              ) : (
                rows.map((d) => (
                  <tr key={d.id} className={unused(d) && d.pages === 0 ? 'idle' : ''}>
                    <th scope="row" className="name">
                      <Link to={`/d/${d.id}`}>{d.title}</Link>
                      <div className="adm-usage-sub">
                        {[
                          d.collection,
                          d.format?.toUpperCase(),
                          d.uploaded_at ? t('admin.usage.uploaded', { date: fmtDate(d.uploaded_at) }) : '',
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                        {unused(d) && <Badge>{t('admin.usage.chip.unused')}</Badge>}
                        {d.pages === 0 && <Badge tone="warn">{t('admin.usage.chip.uncited')}</Badge>}
                      </div>
                    </th>
                    {groups.flatMap((g) =>
                      g.columns.map(([c], i) =>
                        c === 'carried' ? (
                          <Carried key={c} share={d.carried} lines={d.lines} target={data.target} />
                        ) : (
                          <td key={c} className={`num${d[c] === 0 ? ' zero' : ''}${i === 0 ? ' adm-group-start' : ''}`}>
                            {fmtNum(d[c])}
                          </td>
                        ),
                      ),
                    )}
                    <td className={`num adm-group-start${d.last_used ? '' : ' zero'}`}>
                      {d.last_used ? <Time iso={d.last_used} mode="date" /> : t('admin.usage.never')}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </TableFrame>
      )}
      {data && (
        <>
          <ListPages
            page={data.page}
            size={data.size}
            total={data.found}
            shown={rows.length}
            onPage={(p) => set({ page: p === 1 ? null : String(p) })}
            label={t('admin.usage.pager')}
            range="admin.usage.range"
          />
          <p className="adm-hint">
            {t('admin.usage.hint', { days: data.days })}{' '}
            <span className="adm-nowrap">
              <Rich
                text={t('admin.usage.countedAt', { time: '<w></w>' })}
                parts={{ w: () => <Time iso={data.counted_at} /> }}
              />
            </span>
            {data.hidden > 0 && ` ${t.n('admin.usage.hidden', data.hidden)}`}
          </p>
        </>
      )}
      <Reading />
    </section>
  );
}

/**
 * The share of a source's lines its pages carry, as a percentage to one place: under the target it is marked, and a
 * source not measured yet, or with nothing to carry, shows a dash. What the share is of is said on hover.
 */
function Carried({ share, lines, target }: { share: number | null; lines: number | null; target: number }) {
  const t = useT();
  if (share === null || !lines) return <td className="num zero">—</td>;
  const percent = Math.floor(share * 1000) / 10;
  const short = share < target;
  return (
    <td
      className={`num${short ? ' short' : ''}`}
      title={t('admin.usage.carried.of', { carried: fmtNum(Math.round(share * lines)), lines: fmtNum(lines) })}
    >
      {fmtNum(percent, 1)}%
    </td>
  );
}

const KIND_LABEL: Record<string, Key> = {
  doc: 'kind.doc',
  section: 'kind.section',
  concept: 'kind.concept',
  changes: 'kind.changes',
};

interface ReadingReport {
  /** Days after which a reader counts for half. */
  half_life_days: number;
  pages: Array<{ id: string; title: string; kind: string; readers_7d: number; readers_30d: number; score: number }>;
  queries: Array<{
    q: string;
    subject_type: 'article' | 'document';
    subject_id: string;
    title: string | null;
    score: number;
  }>;
}

/** Which pages are read most lately, and what people open after which searches. */
function Reading() {
  const t = useT();
  const { data, error, reload } = useLoad<ReadingReport>('/api/admin/popularity');
  const score = (n: number) =>
    new Intl.NumberFormat(activeLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(n);
  return (
    <>
      <section className="adm-section" aria-labelledby="adm-reading-pages">
        <div className="adm-section-head">
          <h2 id="adm-reading-pages">{t('admin.reading.pages')}</h2>
        </div>
        {error && !data ? (
          <LoadError text={error} onRetry={() => void reload()} />
        ) : data && data.pages.length === 0 ? (
          <Empty title={t('admin.reading.pages.none')} />
        ) : (
          <TableFrame label={t('admin.reading.pages')}>
            <table className="adm-table adm-reading">
              <thead>
                <tr>
                  <th scope="col">{t('admin.reading.col.page')}</th>
                  <th scope="col">{t('admin.reading.col.kind')}</th>
                  <th scope="col" className="num">
                    {t('admin.reading.col.readers', { days: 7 })}
                  </th>
                  <th scope="col" className="num">
                    {t('admin.reading.col.readers', { days: 30 })}
                  </th>
                  <th
                    scope="col"
                    className="num"
                    title={data ? t('admin.reading.col.score.hint', { days: data.half_life_days }) : undefined}
                  >
                    {t('admin.reading.col.score')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {!data ? (
                  <WaitRows cols={5} rows={4} />
                ) : (
                  data.pages.map((p) => (
                    <tr key={p.id}>
                      <th scope="row" className="name">
                        <Link to={`/a/${p.id}`}>{p.title}</Link>
                      </th>
                      <td>{KIND_LABEL[p.kind] ? t(KIND_LABEL[p.kind]!) : p.kind}</td>
                      <td className={`num${p.readers_7d ? '' : ' zero'}`}>{fmtNum(p.readers_7d)}</td>
                      <td className={`num${p.readers_30d ? '' : ' zero'}`}>{fmtNum(p.readers_30d)}</td>
                      <td className="num">{score(p.score)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </TableFrame>
        )}
        {data && data.pages.length > 0 && (
          <p className="adm-hint">{t('admin.reading.halfLife', { days: data.half_life_days })}</p>
        )}
      </section>

      <section className="adm-section" aria-labelledby="adm-reading-queries">
        <div className="adm-section-head">
          <h2 id="adm-reading-queries">{t('admin.reading.queries')}</h2>
        </div>
        {error && !data ? null : data && data.queries.length === 0 ? (
          <Empty title={t('admin.reading.queries.none')} />
        ) : (
          <TableFrame label={t('admin.reading.queries')}>
            <table className="adm-table adm-reading">
              <thead>
                <tr>
                  <th scope="col">{t('admin.reading.col.query')}</th>
                  <th scope="col">{t('admin.reading.col.opened')}</th>
                  <th scope="col" className="num" title={t('admin.reading.col.clicks.hint')}>
                    {t('admin.reading.col.score')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {!data ? (
                  <WaitRows cols={3} rows={3} />
                ) : (
                  data.queries.map((x) => (
                    <tr key={`${x.q}:${x.subject_type}:${x.subject_id}`}>
                      <th scope="row" className="name">
                        <Link to={`/search?q=${encodeURIComponent(x.q)}`}>{x.q}</Link>
                      </th>
                      <td className="wrap">
                        <Link to={x.subject_type === 'article' ? `/a/${x.subject_id}` : `/d/${x.subject_id}`}>
                          {x.title ?? t('admin.reading.gone')}
                        </Link>
                      </td>
                      <td className="num">{score(x.score)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </TableFrame>
        )}
        {data && data.queries.length > 0 && (
          <p className="adm-hint">{t('admin.reading.queries.caption', { days: data.half_life_days })}</p>
        )}
      </section>
    </>
  );
}
