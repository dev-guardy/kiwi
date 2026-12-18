/**
 * The administrator's view of the agents (server/src/api/review.ts, api/editorial.ts): whether
 * they are working, every page they have work on (what waits for a person first), the decisions
 * they made across sources, and how they publish.
 *
 * A decision is a row: what was decided, the page, one sentence on why and the sources by name.
 * The model's whole reasoning, with the numbers it was shown said as names (server
 * api/decision-text.ts), opens under it. A page or source this administrator may not read is
 * counted and not named, here as anywhere.
 */
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  type AiSettings,
  ApiError,
  type EditorialDecision,
  type EditorialFolds,
  type EditorialList,
  type EditorialShow,
  patch,
  post,
  type ReasonView,
  type WorkItem,
  type WorkList,
  type WorkState,
} from '../api';
import { Reasons, rejectLabel } from '../components/ai';
import { Chevron, Lock, Pause, Play } from '../components/icons';
import { Badge, Time, type Tone } from '../components/ui';
import { Rich, type Translate, useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { Reveal } from '../motion';
import { useRead } from '../reads';
import { fmtNum, kindLabel } from '../util';
import { errorText } from './api';
import {
  Choices,
  Confirm,
  Dialog,
  Empty,
  FilterTabs,
  FormError,
  ListPages,
  LoadError,
  SectionHead,
  SettingRow,
  SkeletonRows,
  TableFrame,
  TextField,
  useEvery,
  useLoad,
  useNotify,
  useSettingIds,
  WaitRows,
} from './ui';
import '../review.css';

type OpenTab = (tab: 'agents') => void;

const WORK_SHOWS = ['all', 'proposed', 'running', 'queued', 'locked', 'rejected'] as const;
type WorkShow = (typeof WORK_SHOWS)[number];
const WORK_PER_PAGE = 40;
/** The work moves by itself; the list follows while it is in view. */
const WORK_RELOAD_MS = 20_000;

const STATE_TONE: Record<WorkState, Tone | ''> = {
  proposed: 'accent',
  running: 'ok',
  queued: '',
  locked: '',
  rejected: 'del',
};

export function AiWorkTab({ onOpen }: { onOpen: OpenTab }) {
  const t = useT();
  const settings = useLoad<AiSettings>('/api/admin/ai/settings');
  const [pausing, setPausing] = useState(false);
  const pause = settings.data?.pause?.paused ? settings.data.pause : null;

  return (
    <section aria-labelledby="adm-ai-title">
      <SectionHead
        id="adm-ai-title"
        title={t('admin.ai.title')}
        sub={t('admin.ai.sub')}
        actions={
          settings.data && !pause ? (
            <button type="button" className="btn" onClick={() => setPausing(true)}>
              <Pause size={14} /> {t('admin.ai.pause')}
            </button>
          ) : undefined
        }
      />
      {pause && <Paused pause={pause} onChanged={settings.reload} />}

      <Work />
      <Editorial />

      <section className="adm-section" aria-labelledby="adm-ai-settings">
        <div className="adm-section-head">
          <h2 id="adm-ai-settings">{t('admin.ai.settings')}</h2>
        </div>
        {settings.error && !settings.data ? (
          <LoadError text={settings.error} onRetry={() => void settings.reload()} />
        ) : !settings.data ? (
          <SkeletonRows rows={4} lead={false} />
        ) : (
          <>
            <ul className="adm-settings">
              <Choice
                field="publish"
                value={settings.data.publish}
                onSaved={settings.reload}
                title="admin.ai.publish"
                lead="admin.ai.publish.lead"
                options={[
                  ['auto', 'ai.mode.auto', 'admin.ai.publish.auto.note'],
                  ['review', 'ai.mode.review', 'admin.ai.publish.review.note'],
                ]}
                saved={(v) => (v === 'auto' ? 'admin.ai.publish.saved.auto' : 'admin.ai.publish.saved.review')}
              />
              <Choice
                field="important"
                value={settings.data.important}
                onSaved={settings.reload}
                title="admin.ai.important"
                lead="admin.ai.important.lead"
                options={[
                  ['self', 'admin.ai.important.self', 'admin.ai.important.self.note'],
                  ['other', 'admin.ai.important.other', 'admin.ai.important.other.note'],
                  ['person', 'admin.ai.important.person', 'admin.ai.important.person.note'],
                ]}
              />
              <Choice
                field="approval"
                value={settings.data.approval}
                onSaved={settings.reload}
                title="admin.ai.approval"
                lead="admin.ai.approval.lead"
                options={[
                  ['people', 'admin.ai.approval.people', 'admin.ai.approval.people.note'],
                  [
                    'other_perspective',
                    'admin.ai.approval.other_perspective',
                    'admin.ai.approval.other_perspective.note',
                  ],
                ]}
              />
              <Choice
                field="unsettled"
                value={settings.data.unsettled}
                onSaved={settings.reload}
                title="admin.ai.unsettled"
                lead="admin.ai.unsettled.lead"
                options={[
                  ['publish', 'admin.ai.unsettled.publish', 'admin.ai.unsettled.publish.note'],
                  ['person', 'admin.ai.unsettled.person', 'admin.ai.unsettled.person.note'],
                ]}
              />
              <Choice
                field="filing"
                value={settings.data.filing}
                onSaved={settings.reload}
                title="admin.ai.filing"
                lead="admin.ai.filing.lead"
                options={[
                  ['agent', 'admin.ai.filing.agent', 'admin.ai.filing.agent.note'],
                  ['person', 'admin.ai.filing.person', 'admin.ai.filing.person.note'],
                ]}
              />
              <Choice
                field="weeding"
                value={settings.data.weeding}
                onSaved={settings.reload}
                title="admin.ai.weeding"
                lead="admin.ai.weeding.lead"
                options={[
                  ['trash', 'admin.ai.weeding.trash', 'admin.ai.weeding.trash.note'],
                  ['keep', 'admin.ai.weeding.keep', 'admin.ai.weeding.keep.note'],
                ]}
              />
              <TrashDays settings={settings.data} onSaved={settings.reload} />
              <SocialPace settings={settings.data} onSaved={settings.reload} />
              <ByCollection settings={settings.data} onSaved={settings.reload} />
              <Patrol settings={settings.data} onSaved={settings.reload} />
              <Explore settings={settings.data} onSaved={settings.reload} />
            </ul>
            <p className="adm-hint">
              <Rich
                text={t('admin.ai.budget')}
                parts={{
                  a: (s) => (
                    <button type="button" className="adm-link" onClick={() => onOpen('agents')}>
                      {s}
                    </button>
                  ),
                }}
              />
            </p>
          </>
        )}
      </section>

      {pausing && <PauseDialog onClose={() => setPausing(false)} onDone={settings.reload} />}
    </section>
  );
}

// ───────── pause ─────────

/** The agents are paused: by whom, since when, why, and the way to resume. */
function Paused({ pause, onChanged }: { pause: NonNullable<AiSettings['pause']>; onChanged: () => Promise<void> }) {
  const t = useT();
  const notify = useNotify();
  const [busy, setBusy] = useState(false);
  const resume = async () => {
    setBusy(true);
    try {
      await patch('/api/admin/ai/settings', { pause: { paused: false } });
      notify(t('admin.ai.done.resumed'));
      await onChanged();
    } catch (e) {
      notify(errorText(e, t('admin.ai.saveFailed')), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="adm-paused" role="status">
      <Pause size={16} />
      <p className="adm-paused-text">
        <b>
          {pause.by_name ? (
            <Rich
              text={t('admin.ai.paused', { when: '<when></when>' })}
              vars={{ name: pause.by_name, reason: pause.reason }}
              parts={{ when: () => <Time iso={pause.at} /> }}
            />
          ) : (
            <Rich
              text={t('admin.ai.pausedNoName', { when: '<when></when>' })}
              vars={{ reason: pause.reason }}
              parts={{ when: () => <Time iso={pause.at} /> }}
            />
          )}
        </b>
        <span>{t('admin.ai.paused.what')}</span>
      </p>
      <button type="button" className="btn primary" onClick={() => void resume()} disabled={busy}>
        <Play size={14} /> {busy ? t('admin.working') : t('admin.ai.resume')}
      </button>
    </div>
  );
}

function PauseDialog({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<void> }) {
  const t = useT();
  const notify = useNotify();
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const missing = !reason.trim();
  const submit = async () => {
    setTried(true);
    if (missing) return;
    setBusy(true);
    setError('');
    try {
      await patch('/api/admin/ai/settings', { pause: { paused: true, reason: reason.trim() } });
      onClose();
      notify(t('admin.ai.done.paused'));
      await onDone();
    } catch (e) {
      setError(errorText(e, t('admin.ai.saveFailed')));
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={t('admin.ai.pauseDialog')}
      onClose={onClose}
      onSubmit={() => void submit()}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            <Pause size={14} /> {busy ? t('admin.working') : t('admin.ai.pauseDialog.confirm')}
          </button>
        </>
      }
    >
      <p className="adm-card-lead">{t('admin.ai.pauseDialog.lead')}</p>
      <TextField
        label={t('admin.ai.pauseDialog.reason')}
        value={reason}
        onChange={setReason}
        placeholder={t('admin.ai.pauseDialog.placeholder')}
        maxLength={300}
        error={tried && missing ? t('admin.ai.pauseDialog.empty') : undefined}
        required
        autoFocus
      />
      <FormError text={error} />
    </Dialog>
  );
}

// ───────── the work list ─────────

/** One row's state, in words: undone and on hold are states of their own to a person. */
function stateBadge(t: Translate, w: WorkItem) {
  if (w.state === 'rejected' && w.decision_code === 'reverted')
    return <Badge tone="del">{t('admin.ai.state.reverted')}</Badge>;
  if (w.state === 'proposed' && w.proposal?.stale) return <Badge tone="warn">{t('review.status.stale')}</Badge>;
  if (w.state === 'proposed' && w.hold) return <Badge tone="warn">{t('review.status.held')}</Badge>;
  if (w.state === 'locked' && w.page_locked === false) return <Badge>{t('admin.ai.state.sections')}</Badge>;
  return <Badge tone={STATE_TONE[w.state]}>{t(`admin.ai.state.${w.state}` as Key)}</Badge>;
}

/**
 * Why a row is there. A page written with nothing changed under it (an upkeep round's rewrite, an
 * administrator's order) has no reasons of its own: the task says why it was queued instead.
 */
function reasonsOf(w: WorkItem): ReasonView[] {
  if (w.reasons.length || w.more_reasons || w.restricted) return w.reasons;
  const said = (type: string, duty: string | null = null): ReasonView => ({
    type,
    document: null,
    restricted: false,
    label: null,
    count: null,
    name: null,
    duty,
  });
  if (w.ordered) return [said('ordered')];
  if (w.patrol) return [said('patrol', w.patrol)];
  return w.reasons;
}

function WorkRow({ w }: { w: WorkItem }) {
  const t = useT();
  const name = w.short_title ?? w.title ?? '';
  // Who works on it, what a person said, what is held: names and words, never the task's numbers.
  const sub: string[] = [];
  if (!w.restricted && w.kind !== 'concept') sub.push(kindLabel(t, w.kind));
  if (w.state === 'running' && w.agent_name) sub.push(w.agent_name);
  if (w.state === 'locked' && w.held) sub.push(t.n('admin.ai.held', w.held));
  if (w.state === 'locked' && w.sections?.length) sub.push(t.n('admin.ai.sections', w.sections.length));
  if (w.state === 'locked' && w.decided_by_name) sub.push(t('admin.ai.lockedBy', { name: w.decided_by_name }));
  if (w.state === 'proposed' && w.proposal?.note) sub.push(w.proposal.note);
  if (w.state === 'proposed' && w.hold?.note) sub.push(t('common.quoted', { text: w.hold.note }));
  const decided =
    w.state === 'rejected'
      ? [w.decision_code ? rejectLabel(t, w.decision_code) : '', w.decision_note ?? ''].filter(Boolean).join(' — ')
      : '';
  const target = w.proposal ? `/review/${w.proposal.id}` : w.article_id ? `/a/${w.article_id}` : null;
  const act = w.state === 'proposed' ? 'review' : w.proposal ? 'view' : 'open';

  return (
    <tr>
      <th scope="row" className="name">
        {w.restricted ? (
          <span className="adm-muted">
            <Lock size={12} /> {t('admin.ai.restricted')}
          </span>
        ) : w.article_id ? (
          <Link to={`/a/${w.article_id}`}>{name}</Link>
        ) : (
          <>
            {name} <Badge>{t('admin.ai.newPage')}</Badge>
          </>
        )}
        {sub.length > 0 && <span className="adm-cell-sub">{sub.join(' · ')}</span>}
      </th>
      <td>{stateBadge(t, w)}</td>
      <td className="why c-opt">
        {w.state === 'rejected' && !w.restricted ? (
          <span className="ai-reason">
            <span className="ai-reason-head">{decided || t('admin.ai.state.rejected')}</span>
            {w.decided_by_name && <span className="ai-reason-where">{w.decided_by_name}</span>}
          </span>
        ) : w.state === 'locked' && w.sections?.length && !w.restricted ? (
          <>
            {/* The sections locked on the page, each with why and by whom (server compile/section-locks.ts). */}
            <ul className="ai-reasons">
              {w.sections.map((x) => (
                <li key={x.key}>
                  <span className="ai-reason">
                    <span className="ai-reason-head">
                      <Lock size={12} aria-hidden /> {x.heading}
                    </span>
                    <span className="ai-reason-where">
                      {x.reason}
                      {x.by_name ? ` · ${x.by_name}` : ''}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
            {w.page_locked && <Reasons items={w.reasons} more={w.more_reasons} limit={2} empty={false} />}
          </>
        ) : (
          <Reasons items={reasonsOf(w)} more={w.more_reasons} limit={2} empty={!w.restricted} />
        )}
      </td>
      <td className="num c-opt2">
        <Time iso={w.at} />
      </td>
      <td className="adm-cell-action">
        {target && !w.restricted && (
          <Link
            className={`btn small${act === 'review' ? ' primary' : ''}`}
            to={target}
            aria-label={t(`admin.ai.${act}Named` as Key, { title: name })}
          >
            {t(`admin.ai.${act}` as Key)}
          </Link>
        )}
      </td>
    </tr>
  );
}

/** Every page the agents have work on, what waits for a person first. */
function Work() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const show: WorkShow = WORK_SHOWS.find((s) => s === params.get('work')) ?? 'all';
  const [page, setPage] = useState(1);
  const list = useLoad<WorkList>(`/api/admin/ai/work?show=${show}&page=${page}`);
  useEvery(WORK_RELOAD_MS, list.reload);

  const counts = list.data?.counts;
  const all = counts ? Object.values(counts).reduce((a, b) => a + b, 0) : 0;
  const total = counts ? (show === 'all' ? all : counts[show]) : 0;
  const choose = (s: WorkShow) => {
    setPage(1);
    setParams(
      (p) => {
        const q = new URLSearchParams(p);
        if (s === 'all') q.delete('work');
        else q.set('work', s);
        return q;
      },
      { replace: true },
    );
  };

  return (
    <section className="adm-section" aria-labelledby="adm-ai-work">
      <div className="adm-section-head">
        <h2 id="adm-ai-work">{t('admin.ai.work')}</h2>
      </div>
      <div className="adm-bar">
        <FilterTabs
          label={t('admin.ai.work')}
          value={show}
          onChange={choose}
          options={WORK_SHOWS.map((s) => ({
            id: s,
            label: t(`admin.ai.state.${s === 'all' ? 'all' : s}` as Key),
            n: counts ? (s === 'all' ? all : counts[s]) : null,
            tone: s === 'proposed' ? 'accent' : undefined,
          }))}
        />
      </div>
      {list.error && !list.data ? (
        <LoadError text={list.error} onRetry={() => void list.reload()} />
      ) : list.data && list.data.items.length === 0 ? (
        <Empty title={t(show === 'all' ? 'admin.ai.none' : (`admin.ai.none.${show}` as Key))} />
      ) : (
        <>
          <TableFrame label={t('admin.ai.work')} busy={list.stale} className="adm-work">
            <table className="adm-table">
              <thead>
                <tr>
                  <th scope="col">{t('admin.ai.col.page')}</th>
                  <th scope="col">{t('admin.ai.col.state')}</th>
                  <th scope="col" className="c-opt">
                    {t('admin.ai.col.why')}
                  </th>
                  <th scope="col" className="num c-opt2">
                    {t('admin.ai.col.when')}
                  </th>
                  <th scope="col">
                    <span className="sr-only">{t('admin.view')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.data ? (
                  list.data.items.map((w) => <WorkRow key={w.key} w={w} />)
                ) : (
                  <WaitRows cols={5} rows={3} classes={['', '', 'c-opt', 'c-opt2', '']} />
                )}
              </tbody>
            </table>
          </TableFrame>
          {list.data && (
            <ListPages
              page={page}
              size={WORK_PER_PAGE}
              total={total}
              shown={list.data.items.length}
              onPage={setPage}
              label={t('admin.ai.pages')}
              range="admin.ai.range"
            />
          )}
        </>
      )}
      {show === 'rejected' && <p className="adm-hint">{t('admin.ai.hint')}</p>}
    </section>
  );
}

// ───────── editorial decisions ─────────

const EDITORIAL_SHOWS: EditorialShow[] = ['all', 'proposed', 'applied', 'held', 'refused'];
const EDITORIAL_PER_PAGE = 30;
const STATUS_TONE: Record<string, Tone | ''> = {
  proposed: 'accent',
  applied: 'ok',
  accepted: 'ok',
  held: 'warn',
  refused: '',
  dismissed: '',
};

/** A decision as the server now sends it: one sentence on why, and where a decision with no page of its own started. */
type Decision = EditorialDecision & {
  brief?: string | null;
  origin?: { source?: { id: string; title: string }; page?: { article_id: string; title: string } } | null;
};

/** A page a decision names: a link when it can be read, words when it cannot. */
function PageName({ p }: { p: EditorialDecision['targets'][number] }) {
  const t = useT();
  if (p.article_id && p.title) return <Link to={`/a/${p.article_id}`}>{p.title}</Link>;
  return (
    <span className="adm-muted">
      {p.restricted ? t('admin.ai.restricted') : (p.title ?? t('admin.ai.editorial.untitled'))}
    </span>
  );
}

/** A word of the server's (an action, a status) in the console's words; one it does not know as it came. */
const said = (t: Translate, key: string, fallback: string) => {
  const text = t(key as Key);
  return text === key ? fallback : text;
};

function DecisionRow({ d, onChanged }: { d: Decision; onChanged: () => Promise<void> }) {
  const t = useT();
  const notify = useNotify();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const detailId = `ed-${d.id}-detail`;
  const [from, into] = d.targets;
  // Joining two pages and folding a section page into its source's overview wait for an administrator; the rest the agents decide.
  const structural = d.action === 'merge' || d.action === 'fold';
  const answerable = structural && d.status === 'proposed' && !!from?.article_id && !!into?.article_id;
  const dismiss = async () => {
    setBusy(true);
    try {
      await post(`/api/admin/editorial/${d.id}/${d.action}`, { accept: false });
      notify(t('admin.ai.editorial.dismissed'));
      await onChanged();
    } catch (e) {
      notify(errorText(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  // Why, in one sentence: the rule's own words when a rule refused it or it waits for a person, else the editors'.
  const brief = d.status === 'refused' || structural ? d.outcome : (d.brief ?? d.outcome);
  // The action names the decision; its state is said beside it unless it says the same ("보류" and "보류").
  const sameAsAction = d.action === 'hold' && d.status === 'held';
  const title = d.restricted ? null : d.title || d.subject || null;
  const independent = d.action === 'new_page' && !!d.independent_sources;
  const more = !d.restricted && (!!d.reason || d.why.length > 0 || independent);

  return (
    <li className={`adm-decision${open ? ' open' : ''}`} id={`ed-${d.id}`}>
      <div className="adm-decision-what">
        <Badge>{said(t, `admin.ai.editorial.action.${d.action}`, d.action)}</Badge>
      </div>
      <div className="adm-decision-main">
        <p className="adm-decision-title">
          {d.restricted ? (
            <span className="adm-muted">
              <Lock size={12} /> {t('admin.ai.editorial.restricted')}
            </span>
          ) : structural && from && into ? (
            // Which page goes, and where its text goes.
            <>
              <PageName p={from} /> <span aria-hidden="true">→</span>
              <span className="sr-only">{t('admin.ai.editorial.into')}</span> <PageName p={into} />
            </>
          ) : d.page?.article_id ? (
            <Link to={`/a/${d.page.article_id}`}>{title ?? d.page.title}</Link>
          ) : title ? (
            title
          ) : d.origin?.page ? (
            <>
              <span className="from">{t('admin.ai.editorial.from')}</span>
              <Link to={`/a/${d.origin.page.article_id}`}>{d.origin.page.title}</Link>
            </>
          ) : d.origin?.source ? (
            <>
              <span className="from">{t('admin.ai.editorial.from')}</span>
              <Link to={`/d/${d.origin.source.id}`}>{d.origin.source.title}</Link>
            </>
          ) : (
            <span className="adm-muted">{t('admin.ai.editorial.untitled')}</span>
          )}
        </p>
        {!d.restricted && <p className="adm-decision-why">{brief}</p>}
        <Reveal open={open}>
          <div className="adm-decision-detail" id={detailId}>
            {d.reason && <p>{d.reason}</p>}
            <dl>
              <dt>{t('admin.ai.editorial.outcomeLabel')}</dt>
              <dd>{d.outcome}</dd>
              {independent && (
                <>
                  <dt>{t('admin.ai.editorial.independent')}</dt>
                  <dd>{t.n('admin.ai.editorial.sources', d.independent_sources ?? 0)}</dd>
                </>
              )}
              {d.confidence !== null && (
                <>
                  <dt>{t('admin.ai.editorial.confidenceLabel')}</dt>
                  <dd>{fmtNum(Math.round(d.confidence * 100))}%</dd>
                </>
              )}
              {d.why.length > 0 && (
                <>
                  <dt>{t('admin.ai.editorial.why')}</dt>
                  <dd>{d.why.join(' · ')}</dd>
                </>
              )}
            </dl>
          </div>
        </Reveal>
        {(d.sources.length > 0 || d.restricted_sources > 0) && (
          <ul className="adm-decision-sources" aria-label={t('admin.ai.editorial.sourcesLabel')}>
            {d.sources.slice(0, 3).map((s) => (
              <li key={s.id}>
                <Link to={`/d/${s.id}`} title={s.title}>
                  {s.title}
                </Link>
              </li>
            ))}
            {d.sources.length > 3 && (
              <li>{t('admin.ai.editorial.moreSources', { n: fmtNum(d.sources.length - 3) })}</li>
            )}
            {d.restricted_sources > 0 && (
              <li>
                <Lock size={11} /> {t.n('admin.ai.editorial.restrictedSources', d.restricted_sources)}
              </li>
            )}
          </ul>
        )}
        {(answerable || more) && (
          <div className="adm-decision-foot">
            {answerable && (
              <>
                <button type="button" className="btn small primary" onClick={() => setConfirming(true)} disabled={busy}>
                  {t(d.action === 'fold' ? 'admin.ai.editorial.acceptFold' : 'admin.ai.editorial.accept')}
                </button>
                <button type="button" className="btn small" onClick={() => void dismiss()} disabled={busy}>
                  {busy ? t('admin.working') : t('admin.ai.editorial.dismiss')}
                </button>
              </>
            )}
            {more && (
              <button
                type="button"
                className="adm-toggle-more"
                aria-expanded={open}
                aria-controls={open ? detailId : undefined}
                onClick={() => setOpen((o) => !o)}
              >
                {t(open ? 'admin.ai.editorial.less' : 'admin.ai.editorial.reasonFull')}
                <Chevron size={12} />
              </button>
            )}
          </div>
        )}
      </div>
      <div className="adm-decision-side">
        {!sameAsAction && (
          <Badge tone={STATUS_TONE[d.status] ?? ''}>{said(t, `admin.ai.editorial.status.${d.status}`, d.status)}</Badge>
        )}
        <Time iso={d.at} />
      </div>
      {confirming && from && into && (
        <Confirm
          title={t(d.action === 'fold' ? 'admin.ai.editorial.acceptFoldTitle' : 'admin.ai.editorial.acceptTitle')}
          action={t(d.action === 'fold' ? 'admin.ai.editorial.acceptFold' : 'admin.ai.editorial.accept')}
          danger
          onClose={() => setConfirming(false)}
          onConfirm={async () => {
            await post(`/api/admin/editorial/${d.id}/${d.action}`, { accept: true });
            notify(t(d.action === 'fold' ? 'admin.ai.editorial.folded' : 'admin.ai.editorial.accepted'));
            await onChanged();
          }}
        >
          <p>
            {t(d.action === 'fold' ? 'admin.ai.editorial.acceptFoldBody' : 'admin.ai.editorial.acceptBody', {
              from: from.title ?? '—',
              into: into.title ?? '—',
            })}
          </p>
        </Confirm>
      )}
    </li>
  );
}

/** What the agents decided to write across sources. The part is left out where the server has no such list. */
function Editorial() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const show: EditorialShow = EDITORIAL_SHOWS.find((s) => s === params.get('decisions')) ?? 'all';
  const [page, setPage] = useState(1);
  const list = useRead<EditorialList>(`/api/admin/editorial?show=${show}&page=${page}`, { keep: true });
  // Opened from a page's reasons (#ed-…): the decision is brought into view and marked, once it is drawn.
  const loaded = !!list.data;
  useEffect(() => {
    const hash = window.location.hash;
    if (!loaded || !/^#ed-[\w-]+$/.test(hash)) return;
    const el = document.getElementById(hash.slice(1));
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    el.setAttribute('data-target', '');
  }, [loaded]);
  if (list.error?.status === 404 && !list.data) return null;
  const data = list.data;
  const counts = data?.counts;
  // Folds waiting are answered by source above the list, and not counted in it.
  const folds = counts?.folds ?? 0;
  const all = counts ? counts.proposed + counts.applied + counts.held + counts.refused - folds : 0;
  const countOf = (s: EditorialShow) =>
    !counts ? null : s === 'all' ? all : s === 'proposed' ? counts.proposed - folds : counts[s];
  const total = countOf(show) ?? 0;
  const choose = (s: EditorialShow) => {
    setPage(1);
    setParams(
      (p) => {
        const q = new URLSearchParams(p);
        if (s === 'all') q.delete('decisions');
        else q.set('decisions', s);
        return q;
      },
      { replace: true },
    );
  };
  return (
    <section className="adm-section" aria-labelledby="adm-ai-decisions">
      <div className="adm-section-head">
        <h2 id="adm-ai-decisions">{t('admin.ai.editorial')}</h2>
      </div>
      {folds > 0 && <Folds onChanged={list.reload} />}
      <div className="adm-bar">
        <FilterTabs
          label={t('admin.ai.editorial')}
          value={show}
          onChange={choose}
          options={EDITORIAL_SHOWS.map((s) => ({
            id: s,
            label: t(`admin.ai.editorial.tab.${s}` as Key),
            n: countOf(s),
            tone: s === 'proposed' ? 'accent' : undefined,
          }))}
        />
      </div>
      {list.error && !data ? (
        <LoadError
          text={list.error instanceof ApiError && list.error.message ? list.error.message : t('admin.loadFailed.text')}
          onRetry={() => void list.reload()}
        />
      ) : !data ? (
        <SkeletonRows rows={3} lead={false} />
      ) : data.items.length === 0 ? (
        <Empty title={t(show === 'all' ? 'admin.ai.editorial.none' : (`admin.ai.editorial.none.${show}` as Key))} />
      ) : (
        <>
          <ul className={`adm-decisions${list.stale ? ' adm-stale' : ''}`} aria-busy={list.stale}>
            {data.items.map((d) => (
              <DecisionRow key={d.id} d={d} onChanged={list.reload} />
            ))}
          </ul>
          <ListPages
            page={page}
            size={EDITORIAL_PER_PAGE}
            total={total}
            shown={data.items.length}
            onPage={setPage}
            label={t('admin.ai.editorial.pages')}
            range="admin.ai.editorial.range"
          />
        </>
      )}
    </section>
  );
}

/** Sources with folds waiting shown at first; the rest wait behind one button, so the decisions below stay in reach. */
const FOLDS_SHOWN = 8;

/**
 * Section pages the rule for pages would not make now, by source (compile/fold.ts). Each source's
 * are answered together: folded into its overview, which is written again once, or left as they
 * are. The answer is given under the list of its pages, so nothing is folded unseen.
 */
function Folds({ onChanged }: { onChanged: () => Promise<void> }) {
  const t = useT();
  const notify = useNotify();
  const list = useRead<EditorialFolds>('/api/admin/editorial/folds', { keep: true });
  const [shown, setShown] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [asking, setAsking] = useState<{ group: EditorialFolds['groups'][number]; accept: boolean } | null>(null);
  const data = list.data;
  if (list.error && !data) return <LoadError text={errorText(list.error)} onRetry={() => void list.reload()} />;
  if (!data || data.groups.length === 0) return null;
  const pages = data.groups.reduce((n, g) => n + g.items.length, 0);
  // A few more than the first ones are shown at once rather than behind a button.
  const cut = all || data.groups.length <= FOLDS_SHOWN + 2 ? data.groups.length : FOLDS_SHOWN;
  return (
    <section className="adm-folds" aria-labelledby="ai-folds-h">
      <div className="adm-folds-head">
        <h3 id="ai-folds-h">{t('admin.ai.folds.title')}</h3>
        <span className="adm-section-note">
          {t('admin.ai.folds.note', { pages: fmtNum(pages), sources: fmtNum(data.groups.length) })}
        </span>
      </div>
      <ul className={list.stale ? 'adm-stale' : undefined} aria-busy={list.stale}>
        {data.groups.slice(0, cut).map((g) => {
          const open = shown === g.document_id;
          const linked = g.items.reduce((n, i) => n + (i.links_in > 0 ? 1 : 0), 0);
          return (
            <li key={g.document_id} className="adm-fold">
              <div className="adm-fold-head">
                <button
                  type="button"
                  className="adm-fold-toggle"
                  aria-expanded={open}
                  aria-controls={`fold-${g.document_id}`}
                  onClick={() => setShown(open ? null : g.document_id)}
                >
                  <Chevron size={14} />
                  <span>{g.title}</span>
                </button>
                <span className="adm-fold-count">
                  {t.n('admin.ai.folds.pages', g.items.length)}
                  {linked > 0 && ` · ${t.n('admin.ai.folds.linked', linked)}`}
                </span>
              </div>
              {open && (
                <div className="adm-fold-panel" id={`fold-${g.document_id}`}>
                  <ul>
                    {g.items.map((i) => (
                      <li key={i.id}>
                        <Link to={`/a/${i.article_id}`}>{i.title}</Link>
                        <span className="adm-cell-sub">
                          {i.why}
                          {i.links_in > 0 && ` · ${t.n('admin.ai.editorial.linksIn', i.links_in)}`}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <p className="adm-fold-into">
                    {t('admin.ai.folds.into')} <Link to={`/a/${g.overview.article_id}`}>{g.overview.title}</Link>
                  </p>
                  <div className="adm-fold-actions">
                    <button
                      type="button"
                      className="btn small primary"
                      onClick={() => setAsking({ group: g, accept: true })}
                    >
                      {t('admin.ai.folds.accept')}
                    </button>
                    <button type="button" className="btn small" onClick={() => setAsking({ group: g, accept: false })}>
                      {t('admin.ai.folds.dismiss')}
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {cut < data.groups.length && (
        <button type="button" className="btn small adm-folds-more" onClick={() => setAll(true)}>
          {t.n('admin.ai.folds.more', data.groups.length - cut)}
        </button>
      )}
      {data.hidden > 0 && <p className="adm-hint adm-folds-more">{t.n('admin.ai.folds.hidden', data.hidden)}</p>}
      {asking && (
        <Confirm
          title={t(asking.accept ? 'admin.ai.folds.acceptTitle' : 'admin.ai.folds.dismissTitle', {
            n: fmtNum(asking.group.items.length),
            source: asking.group.title,
          })}
          action={t(asking.accept ? 'admin.ai.folds.accept' : 'admin.ai.folds.dismiss')}
          danger={asking.accept}
          onClose={() => setAsking(null)}
          onConfirm={async () => {
            const g = asking.group;
            // Only the proposals shown here: one that arrived since is answered when it is seen.
            const r = await post<{ accepted: number; dismissed: number; refused: number }>(
              `/api/admin/editorial/folds/${g.document_id}`,
              { accept: asking.accept, ids: g.items.map((i) => i.id) },
            );
            notify(
              asking.accept
                ? t.n('admin.ai.folds.accepted', r.accepted, { into: g.overview.title })
                : t.n('admin.ai.folds.dismissed', r.dismissed),
            );
            await list.reload();
            await onChanged();
          }}
        >
          <p>
            {t(asking.accept ? 'admin.ai.folds.acceptBody' : 'admin.ai.folds.dismissBody', {
              into: asking.group.overview.title,
            })}
          </p>
        </Confirm>
      )}
    </section>
  );
}

// ───────── how they publish ─────────

type ChoiceField = 'publish' | 'important' | 'approval' | 'unsettled' | 'filing' | 'weeding';

/** One wiki-wide choice among a few, saved as soon as it is made. */
function Choice<V extends string>({
  field,
  value,
  onSaved,
  title,
  lead,
  options,
  saved,
}: {
  field: ChoiceField;
  value: V;
  onSaved: () => Promise<void>;
  title: Key;
  lead: Key;
  options: Array<[V, Key, Key]>;
  saved?: (v: V) => Key;
}) {
  const t = useT();
  const notify = useNotify();
  const ids = useSettingIds();
  const [shown, setShown] = useState(value);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!saving) setShown(value);
  }, [value, saving]);

  const choose = async (next: V) => {
    if (next === shown || saving) return;
    const before = shown;
    setShown(next);
    setSaving(true);
    try {
      await patch('/api/admin/ai/settings', { [field]: next });
      const label = options.find(([v]) => v === next)?.[1];
      notify(saved ? t(saved(next)) : t('admin.ai.saved', { what: t(title), value: label ? t(label) : next }));
      void onSaved();
    } catch (e) {
      setShown(before);
      notify(errorText(e, t('admin.ai.saveFailed')), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingRow title={t(title)} hint={t(lead)} ids={ids}>
      <Choices
        value={shown}
        disabled={saving}
        labelledBy={ids.title}
        describedBy={ids.hint}
        onChoose={(v) => void choose(v)}
        options={options.map(([v, label, note]) => ({ value: v, label: t(label), note: t(note) }))}
      />
    </SettingRow>
  );
}

type CollectionPublish = 'auto' | 'review' | null;

/** A collection may hold what is written from it for review, whatever the wiki does. */
function ByCollection({ settings, onSaved }: { settings: AiSettings; onSaved: () => Promise<void> }) {
  const t = useT();
  const notify = useNotify();
  const ids = useSettingIds();
  const [saving, setSaving] = useState<string | null>(null);
  const [shown, setShown] = useState<Record<string, CollectionPublish>>({});
  const value = (id: string, stored: CollectionPublish) => (id in shown ? shown[id]! : stored);

  const choose = async (c: AiSettings['collections'][number], next: CollectionPublish) => {
    setShown((s) => ({ ...s, [c.id]: next }));
    setSaving(c.id);
    try {
      await patch('/api/admin/ai/settings', { collection: { id: c.id, ai_publish: next } });
      notify(t('admin.ai.collections.saved', { name: c.name }));
      await onSaved();
    } catch (e) {
      notify(errorText(e, t('admin.ai.saveFailed')), 'error');
    } finally {
      setShown((s) => {
        const { [c.id]: _, ...rest } = s;
        return rest;
      });
      setSaving(null);
    }
  };

  return (
    <SettingRow title={t('admin.ai.collections')} hint={t('admin.ai.collections.lead')} ids={ids}>
      {settings.collections.length === 0 ? (
        <p className="adm-hint">{t('admin.ai.collections.none')}</p>
      ) : (
        <ul className="adm-per">
          {settings.collections.map((c) => (
            <li key={c.id}>
              <span className="adm-per-name">
                {c.name}
                <small>{t.n('admin.ai.collections.sources', c.documents)}</small>
              </span>
              <select
                value={value(c.id, c.ai_publish) ?? ''}
                disabled={saving === c.id}
                aria-label={t('admin.ai.collections.named', { name: c.name })}
                onChange={(e) => void choose(c, e.target.value === '' ? null : (e.target.value as 'auto' | 'review'))}
              >
                <option value="">
                  {t('admin.ai.collections.follow', {
                    mode: t(settings.publish === 'auto' ? 'ai.mode.auto' : 'ai.mode.review'),
                  })}
                </option>
                <option value="auto">{t('ai.mode.auto')}</option>
                <option value="review">{t('ai.mode.review')}</option>
              </select>
            </li>
          ))}
        </ul>
      )}
    </SettingRow>
  );
}

/** How often the patrol looks over the wiki; 0 is never. */
function Patrol({ settings, onSaved }: { settings: AiSettings; onSaved: () => Promise<void> }) {
  const t = useT();
  const notify = useNotify();
  const ids = useSettingIds();
  const [text, setText] = useState(String(settings.patrol_minutes));
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!saving) setText(String(settings.patrol_minutes));
  }, [settings.patrol_minutes, saving]);
  const n = Number(text);
  const valid = /^\d+$/.test(text.trim()) && n >= 0 && n <= settings.patrol_minutes_max;
  const dirty = text.trim() !== String(settings.patrol_minutes);
  const custom = settings.patrol_minutes !== settings.patrol_minutes_default;

  const save = async (minutes: number | null) => {
    setSaving(true);
    try {
      await patch('/api/admin/ai/settings', { patrol_minutes: minutes });
      notify(t('admin.ai.patrol.saved'));
      await onSaved();
    } catch (e) {
      notify(errorText(e, t('admin.ai.saveFailed')), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingRow title={t('admin.ai.patrol')} hint={t('admin.ai.patrol.lead')} ids={ids}>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && dirty && !saving) void save(n);
        }}
      >
        <div className="adm-inline-field">
          <TextField
            label={t('admin.ai.patrol.minutes')}
            type="number"
            inputMode="numeric"
            value={text}
            onChange={setText}
            disabled={saving}
            error={valid ? undefined : t('admin.ai.patrol.bad', { max: fmtNum(settings.patrol_minutes_max) })}
          />
          <button type="submit" className="btn primary" disabled={!valid || !dirty || saving}>
            {saving ? t('common.saving') : t('common.save')}
          </button>
        </div>
        <p className="adm-hint">
          {t('admin.ai.patrol.hint', {
            max: fmtNum(settings.patrol_minutes_max),
            default: fmtNum(settings.patrol_minutes_default),
          })}
          {custom && (
            <>
              {' · '}
              <button type="button" className="adm-link" disabled={saving} onClick={() => void save(null)}>
                {t('admin.ai.patrol.reset')}
              </button>
            </>
          )}
        </p>
      </form>
    </SettingRow>
  );
}

/** How long the trash keeps a source before it is deleted for good (pages/drive). */
function TrashDays({ settings, onSaved }: { settings: AiSettings; onSaved: () => Promise<void> }) {
  const t = useT();
  const notify = useNotify();
  const ids = useSettingIds();
  const [text, setText] = useState(String(settings.trash_days));
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!saving) setText(String(settings.trash_days));
  }, [settings.trash_days, saving]);
  const n = Number(text);
  const valid = /^\d+$/.test(text.trim()) && n >= 1 && n <= 365;
  const dirty = text.trim() !== String(settings.trash_days);
  const save = async () => {
    setSaving(true);
    try {
      await patch('/api/admin/ai/settings', { trash_days: n });
      notify(t('admin.ai.trash.saved'));
      await onSaved();
    } catch (e) {
      notify(errorText(e, t('admin.ai.saveFailed')), 'error');
    } finally {
      setSaving(false);
    }
  };
  return (
    <SettingRow title={t('admin.ai.trash')} hint={t('admin.ai.trash.lead')} ids={ids}>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && dirty && !saving) void save();
        }}
      >
        <div className="adm-inline-field">
          <TextField
            label={t('admin.ai.trash.days')}
            type="number"
            inputMode="numeric"
            value={text}
            onChange={setText}
            disabled={saving}
            error={valid ? undefined : t('admin.ai.trash.bad')}
          />
          <button type="submit" className="btn primary" disabled={!valid || !dirty || saving}>
            {saving ? t('common.saving') : t('common.save')}
          </button>
        </div>
      </form>
    </SettingRow>
  );
}

/**
 * The blog's and the community's agents: whether they take turns at all, and how often each does (social/clock.ts on
 * the server). Each agent keeps its own time, a little before or after the interval, so they do not all come at once.
 */
function SocialPace({ settings, onSaved }: { settings: AiSettings; onSaved: () => Promise<void> }) {
  const t = useT();
  const notify = useNotify();
  const ids = useSettingIds();
  const s = settings.social;
  const [hours, setHours] = useState(String(s.postHours));
  const [minutes, setMinutes] = useState(String(s.visitMinutes));
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (saving) return;
    setHours(String(s.postHours));
    setMinutes(String(s.visitMinutes));
  }, [s.postHours, s.visitMinutes, saving]);
  const h = Number(hours);
  const m = Number(minutes);
  const hoursOk = /^\d+$/.test(hours.trim()) && h >= s.post_hours.min && h <= s.post_hours.max;
  const minutesOk = /^\d+$/.test(minutes.trim()) && m >= s.visit_minutes.min && m <= s.visit_minutes.max;
  const dirty = hours.trim() !== String(s.postHours) || minutes.trim() !== String(s.visitMinutes);
  const save = async (body: Record<string, unknown>, said: string) => {
    setSaving(true);
    try {
      await patch('/api/admin/ai/settings', body);
      notify(said);
      await onSaved();
    } catch (e) {
      notify(errorText(e, t('admin.ai.saveFailed')), 'error');
    } finally {
      setSaving(false);
    }
  };
  return (
    <SettingRow title={t('admin.ai.social')} hint={t('admin.ai.social.lead')} ids={ids}>
      <label className="adm-check">
        <input
          type="checkbox"
          checked={s.on}
          disabled={saving}
          onChange={(e) =>
            void save(
              { social_on: e.target.checked },
              t(e.target.checked ? 'admin.ai.social.onSaved' : 'admin.ai.social.offSaved'),
            )
          }
        />
        <span>{t('admin.ai.social.on')}</span>
      </label>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (hoursOk && minutesOk && dirty && !saving)
            void save({ post_hours: h, visit_minutes: m }, t('admin.ai.social.saved'));
        }}
      >
        <div className="adm-inline-field">
          <TextField
            label={t('admin.ai.social.postHours')}
            type="number"
            inputMode="numeric"
            value={hours}
            onChange={setHours}
            disabled={saving || !s.on}
            error={hoursOk ? undefined : t('admin.ai.social.bad', { min: s.post_hours.min, max: s.post_hours.max })}
          />
          <TextField
            label={t('admin.ai.social.visitMinutes')}
            type="number"
            inputMode="numeric"
            value={minutes}
            onChange={setMinutes}
            disabled={saving || !s.on}
            error={
              minutesOk ? undefined : t('admin.ai.social.bad', { min: s.visit_minutes.min, max: s.visit_minutes.max })
            }
          />
          <button type="submit" className="btn primary" disabled={!hoursOk || !minutesOk || !dirty || saving || !s.on}>
            {saving ? t('common.saving') : t('common.save')}
          </button>
        </div>
      </form>
    </SettingRow>
  );
}

/** Where the patrol looks for new pages: every collection, or the ones chosen. */
function Explore({ settings, onSaved }: { settings: AiSettings; onSaved: () => Promise<void> }) {
  const t = useT();
  const notify = useNotify();
  const ids = useSettingIds();
  const visible = new Set(settings.collections.map((c) => c.id));
  const stored = settings.explore ? settings.explore.filter((id) => visible.has(id)) : null;
  const [mode, setMode] = useState<'all' | 'some'>(stored ? 'some' : 'all');
  const [picked, setPicked] = useState<Set<string>>(new Set(stored ?? []));
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const key = settings.explore ? settings.explore.join(',') : '*';
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the stored list (key) changes; stored is a new array each render, and saving is only read: watching it would reset the choices after a failed save
  useEffect(() => {
    if (saving) return;
    setMode(stored ? 'some' : 'all');
    setPicked(new Set(stored ?? []));
    setTried(false);
  }, [key]);

  const same =
    mode === 'all'
      ? stored === null
      : stored !== null && stored.length === picked.size && stored.every((id) => picked.has(id));
  const empty = mode === 'some' && picked.size === 0;
  const save = async () => {
    setTried(true);
    if (empty || same) return;
    setSaving(true);
    try {
      await patch('/api/admin/ai/settings', { explore: mode === 'all' ? null : [...picked] });
      notify(t('admin.ai.explore.saved'));
      await onSaved();
    } catch (e) {
      notify(errorText(e, t('admin.ai.saveFailed')), 'error');
    } finally {
      setSaving(false);
    }
  };
  const toggle = (id: string) =>
    setPicked((p) => {
      const next = new Set(p);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <SettingRow title={t('admin.ai.explore')} hint={t('admin.ai.explore.lead')} ids={ids}>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Choices
          value={mode}
          disabled={saving}
          labelledBy={ids.title}
          describedBy={ids.hint}
          onChoose={setMode}
          options={[
            { value: 'all', label: t('admin.ai.explore.all'), note: t('admin.ai.explore.all.note') },
            { value: 'some', label: t('admin.ai.explore.some'), note: t('admin.ai.explore.some.note') },
          ]}
        />
        {mode === 'some' &&
          (settings.collections.length === 0 ? (
            <p className="adm-hint">{t('admin.ai.collections.none')}</p>
          ) : (
            <fieldset
              className="adm-checklist short adm-explore-list"
              aria-label={t('admin.ai.explore.some')}
              aria-invalid={tried && empty ? true : undefined}
            >
              {settings.collections.map((c) => (
                <label key={c.id} className="adm-check">
                  <input type="checkbox" checked={picked.has(c.id)} disabled={saving} onChange={() => toggle(c.id)} />
                  <span className="adm-check-name">{c.name}</span>
                  <span className="adm-check-meta">{t.n('admin.ai.collections.sources', c.documents)}</span>
                </label>
              ))}
            </fieldset>
          ))}
        {tried && empty && (
          <p className="adm-field-error" role="alert">
            {t('admin.ai.explore.pickOne')}
          </p>
        )}
        <div className="adm-setting-foot">
          <button type="submit" className="btn primary" disabled={same || saving}>
            {saving ? t('common.saving') : t('common.save')}
          </button>
        </div>
      </form>
    </SettingRow>
  );
}
