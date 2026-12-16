/**
 * The web sources of one collection: which sites and paths it may collect from, how politely,
 * what the last run did, and its pages. Self-contained: give it a collection, put it anywhere
 * in the console. Mirrors server/src/api/web-intake.ts.
 */
import { type ReactNode, useId, useMemo, useState } from 'react';
import { ApiError, del, patch, post } from '../api';
import { External, Play, Plus } from '../components/icons';
import { Badge, Time, type Tone } from '../components/ui';
import { Rich, type Translate, useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { fmtNum } from '../util';
import { errorText } from './api';
import {
  Confirm,
  Dialog,
  Empty,
  FormError,
  ListPages,
  LoadError,
  RowMenu,
  SkeletonRows,
  TableFrame,
  TextField,
  useEvery,
  useLoad,
  useNotify,
} from './ui';
import '../web-sources.css';

/** How often a source being collected is read again while its run goes on. */
const RUNNING_RELOAD_MS = 5000;

type PageState = 'queued' | 'fetched' | 'unchanged' | 'skipped' | 'failed' | 'gone';
const STATES: PageState[] = ['fetched', 'unchanged', 'skipped', 'failed', 'gone', 'queued'];
const TONE: Record<PageState, Tone | null> = {
  fetched: 'ok',
  unchanged: null,
  skipped: 'warn',
  failed: 'del',
  gone: 'warn',
  queued: null,
};

interface WebSource {
  id: string;
  name: string;
  origins: string[];
  path_prefixes: string[];
  start_urls: string[];
  mode: 'pages' | 'follow';
  max_depth: number;
  max_pages: number;
  max_bytes: number;
  per_minute: number;
  recheck_hours: number | null;
  enabled: boolean;
  last_run_at: string | null;
  next_run_at: string | null;
  pages: number;
  states: Partial<Record<PageState, number>>;
  last_run: {
    at: string;
    checked: number;
    waiting: number;
    states: Partial<Record<PageState, number>>;
    reasons: Array<{ state: PageState; reason: string; detail: string | null; n: number }>;
  } | null;
  running: boolean;
  full: boolean;
}

interface SourcesAnswer {
  sources: WebSource[];
  limits: {
    origins: number;
    prefixes: number;
    startUrls: number;
    maxDepth: number;
    maxPages: number;
    perMinute: number;
    recheckHours: number;
    max_mb: number;
  };
  defaults: { max_depth: number; max_pages: number; max_mb: number; per_minute: number };
  user_agent: string;
  private_networks: boolean;
}

interface PageRow {
  id: string;
  url: string;
  depth: number;
  state: PageState;
  reason: string | null;
  detail: string | null;
  added_by: string | null;
  last_checked_at: string | null;
  last_changed_at: string | null;
}

interface PreviewAnswer {
  items: Array<{
    url: string;
    canonical?: string;
    outcome: 'fetch' | 'refused' | 'robots';
    reason?: string;
    address?: string;
  }>;
  follow: { max_depth: number; max_pages: number } | null;
  robots: Array<{ origin: string; state: 'rules' | 'allow_all' | 'unavailable'; kept: boolean }>;
}

/** The reasons the server gives (server/src/web/fetch.ts and intake.ts), each with words of its own. */
const REASONS = new Set([
  'returned',
  'robots',
  'robots_unavailable',
  'not_allowed',
  'port',
  'redirect_not_allowed',
  'redirects',
  'dns',
  'private',
  'loopback',
  'link_local',
  'reserved',
  'mapped',
  'multicast',
  'unspecified',
  'too_large',
  'connect_timeout',
  'timeout',
  'network',
  'encoding',
  'http',
  'type',
  'format',
  'container',
  'noindex',
  'alias',
  'removed',
  'duplicate',
  'no_source',
  'invalid',
  'scheme',
  'credentials',
  'odd_address',
]);

/** A reason the server gave, in the reader's words; one it does not know is shown as it came. */
function reasonText(t: Translate, reason: string | null, detail?: string | null): string {
  if (!reason) return '';
  return REASONS.has(reason) ? t(`webIntake.reason.${reason}` as Key, { detail: detail ?? '' }) : reason;
}

/** Re-check intervals offered, in hours. */
const RECHECK: number[] = [6, 24, 72, 168];
const recheckLabel = (t: Translate, h: number) =>
  h % 24 === 0 ? t.n('webIntake.form.recheck.days', h / 24) : t.n('webIntake.form.recheck.hours', h);

// ───────── the form ─────────

/** Lines of text, one item per line: sites, paths, start addresses. */
function LinesField({
  label,
  value,
  onChange,
  hint,
  error,
  rows = 3,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: ReactNode;
  error?: string;
  rows?: number;
}) {
  const id = useId();
  return (
    <div className="adm-field">
      <label htmlFor={id}>{label}</label>
      <textarea
        id={id}
        className="web-lines"
        rows={rows}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        aria-invalid={error ? true : undefined}
        aria-describedby={`${hint ? `${id}-hint ` : ''}${error ? `${id}-error` : ''}`.trim() || undefined}
      />
      {error && (
        <p className="adm-field-error" id={`${id}-error`}>
          {error}
        </p>
      )}
      {hint && (
        <p className="adm-hint" id={`${id}-hint`}>
          {hint}
        </p>
      )}
    </div>
  );
}

type Field =
  | 'name'
  | 'origins'
  | 'path_prefixes'
  | 'start_urls'
  | 'mode'
  | 'max_depth'
  | 'max_pages'
  | 'max_mb'
  | 'per_minute'
  | 'recheck_hours';

function SourceDialog({
  collectionId,
  source,
  info,
  onClose,
  onSaved,
}: {
  collectionId: string;
  source: WebSource | null;
  info: SourcesAnswer;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useT();
  const notify = useNotify();
  const [name, setName] = useState(source?.name ?? '');
  const [origins, setOrigins] = useState(source?.origins.join('\n') ?? '');
  const [prefixes, setPrefixes] = useState(source?.path_prefixes.join('\n') ?? '/');
  const [starts, setStarts] = useState(source?.start_urls.join('\n') ?? '');
  const [mode, setMode] = useState<'pages' | 'follow'>(source?.mode ?? 'pages');
  const [depth, setDepth] = useState(String(source?.max_depth ?? info.defaults.max_depth));
  const [maxPages, setMaxPages] = useState(String(source?.max_pages ?? info.defaults.max_pages));
  const [maxMb, setMaxMb] = useState(String(source ? Math.round(source.max_bytes / 1048576) : info.defaults.max_mb));
  const [perMinute, setPerMinute] = useState(String(source?.per_minute ?? info.defaults.per_minute));
  const [recheck, setRecheck] = useState<number | null>(source?.recheck_hours ?? null);
  const [enabled, setEnabled] = useState(source?.enabled ?? true);
  const [busy, setBusy] = useState<'' | 'save' | 'preview'>('');
  const [error, setError] = useState('');
  const [problems, setProblems] = useState<Partial<Record<Field, string>>>({});
  const [shown, setShown] = useState<PreviewAnswer | null>(null);
  const modeName = useId();
  const recheckId = useId();

  const bodyOf = () => ({
    name: name.trim(),
    origins: origins.split('\n'),
    path_prefixes: prefixes.split('\n'),
    start_urls: starts.split('\n'),
    mode,
    max_depth: Number(depth),
    max_pages: Number(maxPages),
    max_mb: Number(maxMb),
    per_minute: Number(perMinute),
    recheck_hours: recheck,
    enabled,
  });

  /** The server's reasons, under the fields they belong to; the first one also on top. */
  const refused = (e: unknown) => {
    const list =
      e instanceof ApiError && Array.isArray(e.data?.problems)
        ? (e.data.problems as Array<{ field: Field; text: string }>)
        : [];
    const byField: Partial<Record<Field, string>> = {};
    for (const p of list) byField[p.field] = byField[p.field] ? `${byField[p.field]} ${p.text}` : p.text;
    setProblems(byField);
    setError(errorText(e));
  };

  const save = async () => {
    setBusy('save');
    setError('');
    try {
      if (source) await patch(`/api/admin/web/sources/${source.id}`, bodyOf());
      else await post(`/api/admin/web/collections/${collectionId}/sources`, bodyOf());
      notify(source ? t('admin.saved') : t('webIntake.form.created', { name: name.trim() }));
      onSaved();
      onClose();
    } catch (e) {
      refused(e);
      setBusy('');
    }
  };

  const check = async () => {
    setBusy('preview');
    setError('');
    setShown(null);
    try {
      setShown(await post<PreviewAnswer>(`/api/admin/web/collections/${collectionId}/preview`, bodyOf()));
      setProblems({});
    } catch (e) {
      refused(e);
    } finally {
      setBusy('');
    }
  };

  const choices =
    recheck !== null && !RECHECK.includes(recheck) ? [...RECHECK, recheck].sort((a, b) => a - b) : RECHECK;

  return (
    <Dialog
      title={source ? t('webIntake.form.editTitle') : t('webIntake.form.addTitle')}
      onClose={onClose}
      onSubmit={() => void save()}
      busy={!!busy}
      wide
      footer={
        <>
          <button type="button" className="btn" onClick={() => void check()} disabled={!!busy}>
            {busy === 'preview' ? t('webIntake.form.previewing') : t('webIntake.form.preview')}
          </button>
          <span className="web-foot-gap" />
          <button type="button" className="btn" onClick={onClose} disabled={!!busy}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={!!busy}>
            {busy === 'save' ? t('common.saving') : source ? t('webIntake.form.save') : t('webIntake.form.create')}
          </button>
        </>
      }
    >
      <FormError text={error} />
      <TextField
        label={t('webIntake.form.name')}
        value={name}
        onChange={setName}
        error={problems.name}
        maxLength={120}
        autoFocus
      />
      <LinesField
        label={t('webIntake.form.origins')}
        value={origins}
        onChange={setOrigins}
        hint={t('webIntake.form.origins.hint')}
        error={problems.origins}
        rows={2}
      />
      <LinesField
        label={t('webIntake.form.prefixes')}
        value={prefixes}
        onChange={setPrefixes}
        hint={t('webIntake.form.prefixes.hint')}
        error={problems.path_prefixes}
        rows={2}
      />
      <LinesField
        label={t('webIntake.form.starts')}
        value={starts}
        onChange={setStarts}
        hint={t('webIntake.form.starts.hint')}
        error={problems.start_urls}
        rows={3}
      />
      <fieldset className="adm-fieldset">
        <legend>{t('webIntake.form.mode')}</legend>
        <div className="adm-radios">
          {(['pages', 'follow'] as const).map((m) => (
            <label key={m} className={`adm-radio${mode === m ? ' on' : ''}`}>
              <input type="radio" name={modeName} checked={mode === m} onChange={() => setMode(m)} />
              <span>
                <b>{t(`webIntake.form.mode.${m}`)}</b>
                <small>{t(`webIntake.form.mode.${m}.note`)}</small>
              </span>
            </label>
          ))}
        </div>
        {problems.mode && <p className="adm-field-error">{problems.mode}</p>}
      </fieldset>
      <fieldset className="adm-fieldset">
        <legend>{t('webIntake.form.limits')}</legend>
        <div className="web-limits">
          {mode === 'follow' && (
            <TextField
              label={t('webIntake.form.depth')}
              type="number"
              value={depth}
              onChange={setDepth}
              error={problems.max_depth}
            />
          )}
          <TextField
            label={t('webIntake.form.maxPages')}
            type="number"
            value={maxPages}
            onChange={setMaxPages}
            error={problems.max_pages}
          />
          <TextField
            label={t('webIntake.form.maxMb')}
            type="number"
            value={maxMb}
            onChange={setMaxMb}
            error={problems.max_mb}
          />
          <TextField
            label={t('webIntake.form.perMinute')}
            type="number"
            value={perMinute}
            onChange={setPerMinute}
            error={problems.per_minute}
          />
        </div>
      </fieldset>
      <div className="adm-field">
        <label htmlFor={recheckId}>{t('webIntake.form.recheck')}</label>
        <select
          id={recheckId}
          value={recheck ?? ''}
          onChange={(e) => setRecheck(e.target.value ? Number(e.target.value) : null)}
          aria-describedby={`${recheckId}-hint`}
        >
          <option value="">{t('webIntake.form.recheck.off')}</option>
          {choices.map((h) => (
            <option key={h} value={h}>
              {recheckLabel(t, h)}
            </option>
          ))}
        </select>
        <p className="adm-hint" id={`${recheckId}-hint`}>
          {problems.recheck_hours ?? t('webIntake.form.recheck.hint')}
        </p>
      </div>
      <label className="adm-toggle">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        {t('webIntake.form.enabled')}
      </label>
      <p className="adm-hint">
        {t('webIntake.form.agent', { agent: info.user_agent })}
        {info.private_networks && <> {t('webIntake.form.private')}</>}
      </p>
      {shown && <PreviewList preview={shown} />}
    </Dialog>
  );
}

function PreviewList({ preview }: { preview: PreviewAnswer }) {
  const t = useT();
  const tone = { fetch: 'ok', refused: 'del', robots: 'warn' } as const;
  return (
    <section className="web-preview" aria-live="polite" aria-labelledby="web-preview-title">
      <h3 id="web-preview-title" className="adm-h3">
        {t('webIntake.preview.title')}
      </h3>
      <ul className="web-preview-list">
        {preview.items.map((i, n) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: one row for each address as typed, and the same address can be typed twice; each preview is drawn whole and its rows hold no state
          <li key={n}>
            <Badge tone={tone[i.outcome]}>{t(`webIntake.preview.${i.outcome}`)}</Badge>
            <span className="web-url">{i.canonical ?? i.url}</span>
            {i.reason && (
              <span className="web-why">
                {reasonText(t, i.reason)}
                {i.address ? ` (${i.address})` : ''}
              </span>
            )}
          </li>
        ))}
      </ul>
      {preview.robots.map((r) => (
        <p key={r.origin} className="adm-hint">
          {t(r.kept ? 'webIntake.preview.robots.kept' : 'webIntake.preview.robots.read', {
            origin: r.origin,
            state: t(`webIntake.preview.robotsState.${r.state}`),
          })}
        </p>
      ))}
      {preview.follow && (
        <p className="adm-hint">
          {t('webIntake.preview.follow', { depth: preview.follow.max_depth, pages: fmtNum(preview.follow.max_pages) })}
        </p>
      )}
      <p className="adm-hint">{t('webIntake.preview.note')}</p>
    </section>
  );
}

// ───────── a source's pages ─────────

const PAGE_SIZE = 20;

function SourcePages({ source, id }: { source: WebSource; id: string }) {
  const t = useT();
  const [state, setState] = useState<PageState | ''>('');
  const [page, setPage] = useState(1);
  const filterId = useId();
  const list = useLoad<{ pages: PageRow[]; total: number }>(
    `/api/admin/web/sources/${source.id}/pages?limit=${PAGE_SIZE}&offset=${(page - 1) * PAGE_SIZE}${state ? `&state=${state}` : ''}`,
  );
  return (
    <section className="web-pages" id={id} aria-label={t('webIntake.pages.label', { name: source.name })}>
      <div className="web-pages-bar">
        <label htmlFor={filterId}>{t('webIntake.pages.filter')}</label>
        <select
          id={filterId}
          value={state}
          onChange={(e) => {
            setState(e.target.value as PageState | '');
            setPage(1);
          }}
        >
          <option value="">{t('webIntake.pages.all')}</option>
          {STATES.map((s) => (
            <option key={s} value={s}>
              {t(`webIntake.state.${s}`)}
              {source.states[s] ? ` (${fmtNum(source.states[s]!)})` : ''}
            </option>
          ))}
        </select>
      </div>
      {list.error && !list.data ? (
        <LoadError text={list.error} onRetry={() => void list.reload()} />
      ) : !list.data ? (
        <SkeletonRows rows={3} />
      ) : list.data.pages.length === 0 ? (
        <p className="adm-hint">{t('webIntake.pages.empty')}</p>
      ) : (
        <>
          <TableFrame label={t('webIntake.pages.label', { name: source.name })} busy={list.stale}>
            <table className="adm-table web-table">
              <thead>
                <tr>
                  <th scope="col">{t('webIntake.pages.address')}</th>
                  <th scope="col">{t('webIntake.pages.state')}</th>
                  <th scope="col" className="num">
                    {t('webIntake.pages.checked')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.data.pages.map((p) => (
                  <tr key={p.id}>
                    <th scope="row" className="name">
                      <a className="web-url" href={p.url} target="_blank" rel="noreferrer noopener">
                        {p.url}
                        <External size={12} />
                      </a>
                      {p.added_by && <span className="adm-cell-sub">{t('webIntake.pages.byHand')}</span>}
                    </th>
                    <td>
                      <Badge tone={TONE[p.state]}>{t(`webIntake.state.${p.state}`)}</Badge>
                      {p.reason && <span className="adm-cell-sub">{reasonText(t, p.reason, p.detail)}</span>}
                    </td>
                    <td className="num">
                      <Time iso={p.last_checked_at} />
                      {p.last_changed_at && (
                        <span className="adm-cell-sub">
                          <Rich
                            text={t('webIntake.pages.changed')}
                            parts={{ w: () => <Time iso={p.last_changed_at} /> }}
                          />
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableFrame>
          <ListPages
            page={page}
            size={PAGE_SIZE}
            total={list.data.total}
            shown={list.data.pages.length}
            onPage={setPage}
            label={t('webIntake.pages.pager')}
            range="webIntake.pages.range"
          />
        </>
      )}
    </section>
  );
}

// ───────── the section ─────────

function RunSummary({ source }: { source: WebSource }) {
  const t = useT();
  const run = source.last_run;
  if (!run) return <p className="web-run">{t('webIntake.neverRun')}</p>;
  const shown = STATES.filter((s) => run.states[s]);
  return (
    <div className="web-run">
      <p>
        <span>
          <Rich text={t('webIntake.lastRun')} parts={{ w: () => <Time iso={run.at} /> }} />
        </span>{' '}
        {shown.map((s) => (
          <Badge key={s} tone={TONE[s]}>
            {t('webIntake.stateCount', { state: t(`webIntake.state.${s}`), n: fmtNum(run.states[s]!) })}
          </Badge>
        ))}{' '}
        {run.waiting > 0 && <Badge>{t.n('webIntake.waiting', run.waiting)}</Badge>}
      </p>
      {run.reasons.length > 0 && (
        <ul className="web-reasons">
          {run.reasons.map((r) => (
            <li key={`${r.state}:${r.reason}:${r.detail ?? ''}`}>
              {t('webIntake.reasonCount', {
                state: t(`webIntake.state.${r.state}`),
                reason: reasonText(t, r.reason, r.detail),
                n: fmtNum(r.n),
              })}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function WebSources({ collection }: { collection: { id: string; name: string } }) {
  const t = useT();
  const notify = useNotify();
  const data = useLoad<SourcesAnswer>(`/api/admin/web/collections/${collection.id}/sources`);
  const [editing, setEditing] = useState<WebSource | 'new' | null>(null);
  const [removing, setRemoving] = useState<WebSource | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [acting, setActing] = useState('');
  const titleId = useId();
  const running = useMemo(() => !!data.data?.sources.some((s) => s.running), [data.data]);
  const reload = data.reload;

  // While a run is going, what it has done so far is read again now and then (not while the window is hidden).
  useEvery(running ? RUNNING_RELOAD_MS : null, reload);

  const act = async (s: WebSource, what: 'run' | 'retry') => {
    setActing(`${what}:${s.id}`);
    try {
      const r = await post<{ queued: boolean | number }>(`/api/admin/web/sources/${s.id}/${what}`);
      notify(
        what === 'run' ? t('webIntake.run.done', { name: s.name }) : t.n('webIntake.retry.done', Number(r.queued) || 0),
      );
      void data.reload();
    } catch (e) {
      notify(errorText(e), 'error');
    } finally {
      setActing('');
    }
  };

  const info = data.data;
  return (
    <section className="web-sources" aria-labelledby={titleId}>
      <div className="web-head">
        <div>
          <h3 id={titleId}>{t('webIntake.title')}</h3>
          <p className="adm-hint">{t('webIntake.sub')}</p>
        </div>
        <button type="button" className="btn small" onClick={() => setEditing('new')} disabled={!info}>
          <Plus size={13} /> {t('webIntake.add')}
        </button>
      </div>
      {data.error && !info ? (
        <LoadError text={data.error} onRetry={() => void data.reload()} />
      ) : !info ? (
        <SkeletonRows rows={2} lead={false} />
      ) : info.sources.length === 0 ? (
        <Empty title={t('webIntake.empty')}>{t('webIntake.empty.body')}</Empty>
      ) : (
        <ul className="adm-list web-list">
          {info.sources.map((s) => {
            const pagesId = `web-pages-${s.id}`;
            return (
              <li key={s.id} className={`web-source${s.enabled ? '' : ' off'}`}>
                <div className="web-source-main">
                  <div className="adm-title">
                    <b>{s.name}</b>
                    <Badge>{t(s.mode === 'follow' ? 'webIntake.mode.follow' : 'webIntake.mode.pages')}</Badge>
                    {!s.enabled && <Badge tone="warn">{t('webIntake.off')}</Badge>}
                    {s.running && <Badge tone="accent">{t('webIntake.running')}</Badge>}
                    {s.full && <Badge tone="warn">{t('webIntake.full')}</Badge>}
                  </div>
                  <p className="web-meta">
                    <span className="web-url">{s.origins.join(' · ')}</span>
                  </p>
                  <p className="web-meta">
                    {[
                      t('webIntake.paths', { paths: s.path_prefixes.join(' ') }),
                      t('webIntake.pagesOf', { n: fmtNum(s.pages), max: fmtNum(s.max_pages) }),
                      t('webIntake.rate', { n: s.per_minute }),
                      s.recheck_hours ? t('webIntake.recheck', { n: s.recheck_hours }) : t('webIntake.noRecheck'),
                    ].join(' · ')}
                    {s.next_run_at && s.enabled && (
                      <>
                        {' · '}
                        <Rich
                          text={t('webIntake.nextRun')}
                          parts={{ w: () => <Time iso={s.next_run_at} mode="datetime" /> }}
                        />
                      </>
                    )}
                  </p>
                  <RunSummary source={s} />
                </div>
                <div className="adm-row-actions">
                  <button
                    type="button"
                    className="btn small adm-row-btn"
                    onClick={() => void act(s, 'run')}
                    disabled={!s.enabled || !!acting}
                  >
                    <Play size={12} /> {t('webIntake.run')}
                  </button>
                  <RowMenu
                    label={t('admin.moreNamed', { name: s.name })}
                    items={[
                      s.pages > 0 && {
                        label: open === s.id ? t('webIntake.pages.hide') : t('webIntake.pages'),
                        onSelect: () => setOpen(open === s.id ? null : s.id),
                      },
                      (s.states.failed ?? 0) > 0 && {
                        label: t('webIntake.retry'),
                        disabled: !s.enabled || !!acting,
                        onSelect: () => void act(s, 'retry'),
                      },
                      { label: t('common.edit'), onSelect: () => setEditing(s) },
                      { label: t('webIntake.delete'), danger: true, onSelect: () => setRemoving(s) },
                    ]}
                  />
                </div>
                {open === s.id && <SourcePages source={s} id={pagesId} />}
              </li>
            );
          })}
        </ul>
      )}
      {editing && info && (
        <SourceDialog
          collectionId={collection.id}
          source={editing === 'new' ? null : editing}
          info={info}
          onClose={() => setEditing(null)}
          onSaved={() => void data.reload()}
        />
      )}
      {removing && (
        <Confirm
          title={t('webIntake.delete.title')}
          action={t('webIntake.delete')}
          danger
          onClose={() => setRemoving(null)}
          onConfirm={async () => {
            await del(`/api/admin/web/sources/${removing.id}`);
            notify(t('webIntake.delete.done'));
            void data.reload();
          }}
        >
          <p>{t('webIntake.delete.body', { name: removing.name })}</p>
        </Confirm>
      )}
    </section>
  );
}
