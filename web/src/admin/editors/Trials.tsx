/**
 * Trials: several agents on the same sample, side by side, published nowhere (agents/trial.ts).
 * The cost is shown as an estimate before it runs and as what its calls used after; a cost no
 * provider reported is said to be unknown, never shown as nothing.
 */
import { useEffect, useId, useState } from 'react';
import { post } from '../../api';
import { Badge, Time } from '../../components/ui';
import { useT } from '../../i18n';
import type { Key } from '../../i18n/locales/en';
import { fmtNum } from '../../util';
import { errorText } from '../api';
import { Dialog, Empty, FormError, LoadError, Pending, useLoad, useNotify } from '../ui';
import { AgentMark, usd } from './bits';
import type { Estimate, Roster, Trial, TrialResult, TrialRow } from './types';

type T = ReturnType<typeof useT>;
const STATUS_TONE = { queued: '', running: 'accent', done: 'ok', failed: 'del' } as const;

const sampleLabel = (t: T, r: Pick<TrialRow, 'sample' | 'title'>) =>
  r.sample.kind === 'discovery'
    ? t('agents.trials.of.discovery')
    : r.title
      ? t('agents.trials.of.proposal', { title: r.title })
      : t('agents.trials.of.proposalHidden');

// Looking for topics, or agents none of which reviews, calls no model: nothing to estimate.
const estimateText = (t: T, e: Estimate) =>
  e.tokens === 0 && e.usd === 0
    ? t('agents.trials.est.none')
    : t('agents.trials.est', {
        tokens: fmtNum(e.tokens),
        usd: e.usd === null ? t('agents.trials.est.unknown') : t('agents.trials.est.usd', { usd: usd(e.usd) }),
      });

export function TrialsSection({ roster }: { roster: Roster }) {
  const t = useT();
  const { data, error, reload } = useLoad<{ trials: TrialRow[] }>('/api/admin/editors/trials');
  const [starting, setStarting] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const live = data?.trials.some((r) => r.status === 'queued' || r.status === 'running') ?? false;

  // A trial runs as a task: its status is asked for again while one is on its way.
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => document.visibilityState === 'visible' && void reload(), 4000);
    return () => clearInterval(timer);
  }, [live, reload]);

  return (
    <>
      <div className="agt-section-head">
        <h3 className="adm-h3">{t('agents.trials')}</h3>
        <button
          type="button"
          className="btn small"
          onClick={() => setStarting(true)}
          disabled={live || roster.agents.every((a) => a.status === 'archived')}
          title={live ? t('agents.trials.waiting') : undefined}
        >
          {t('agents.trials.start')}
        </button>
      </div>
      <p className="adm-hint agt-lead">{t('agents.trials.note')}</p>
      {error && !data ? (
        <LoadError text={error} onRetry={() => void reload()} />
      ) : !data ? (
        <Pending lines={2} onRetry={() => void reload()} />
      ) : data.trials.length === 0 ? (
        <Empty title={t('agents.trials.none')}>{t('agents.trials.none.body')}</Empty>
      ) : (
        <ul className="agt-trials">
          {data.trials.map((r) => (
            <li key={r.id}>
              <div className="agt-trial-row">
                <Badge tone={STATUS_TONE[r.status]}>{t(`agents.trials.status.${r.status}` as Key)}</Badge>
                <span className="agt-trial-what">
                  <b>{sampleLabel(t, r)}</b>
                  <span className="agt-task-sub">
                    {r.profile_ids.map((id) => roster.agents.find((a) => a.id === id)?.name ?? id).join(' · ')}
                    {r.estimate && ` · ${estimateText(t, r.estimate)}`}
                  </span>
                </span>
                <Time iso={r.created_at} />
                <button
                  type="button"
                  className="btn small"
                  aria-expanded={open === r.id}
                  onClick={() => setOpen(open === r.id ? null : r.id)}
                >
                  {t('agents.trials.open')}
                </button>
              </div>
              {open === r.id && <TrialResults id={r.id} live={r.status === 'queued' || r.status === 'running'} />}
            </li>
          ))}
        </ul>
      )}
      {starting && (
        <StartTrial
          roster={roster}
          onClose={() => setStarting(false)}
          onStarted={(id) => {
            setStarting(false);
            setOpen(id);
            void reload();
          }}
        />
      )}
    </>
  );
}

function TrialResults({ id, live }: { id: string; live: boolean }) {
  const t = useT();
  const { data, error, reload } = useLoad<Trial>(`/api/admin/editors/trials/${id}`);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => void reload(), 4000);
    return () => clearInterval(timer);
  }, [live, reload]);
  // The list says it ended before this view does: read once more.
  useEffect(() => {
    if (!live && data && (data.status === 'queued' || data.status === 'running')) void reload();
  }, [live, data, reload]);
  if (error && !data) return <LoadError text={error} onRetry={() => void reload()} />;
  if (!data) return <Pending lines={3} />;
  const u = data.used;
  return (
    <div className="agt-trial">
      {data.status === 'failed' && data.error && <p className="adm-warn">{data.error}</p>}
      {(data.status === 'queued' || data.status === 'running') && (
        <p className="agt-muted">{t('agents.trials.waiting')}</p>
      )}
      {u.calls > 0 && (
        <p className="adm-hint">
          {t('agents.trials.used', {
            tokens: fmtNum(u.tokens),
            calls: fmtNum(u.calls),
            usd: u.usd === null ? t('agents.trials.used.unknown') : t('agents.trials.used.usd', { usd: usd(u.usd) }),
          })}
          {u.usd !== null && u.unreported > 0 && ` ${t.n('agents.trials.used.partial', u.unreported)}`}
        </p>
      )}
      {data.results.length > 0 && (
        <div className="agt-compare">
          {data.results.map((r) => (
            <ResultColumn key={r.profile_id} r={r} />
          ))}
        </div>
      )}
    </div>
  );
}

/** One agent's column: what it found and what it would do, as a reviewer or as a looker for topics. */
function ResultColumn({ r }: { r: TrialResult }) {
  const t = useT();
  return (
    <section className="agt-col" aria-label={r.name}>
      <h4>
        {r.name} <span className="agt-muted">{t('agents.version', { n: r.version })}</span>
      </h4>
      {r.skipped ? (
        <p className="agt-muted">{t(`agents.trials.skipped.${r.skipped}` as Key)}</p>
      ) : r.items ? (
        <>
          <p className="agt-badges">
            <Badge tone={r.outcome === 'passed' ? 'ok' : r.outcome === 'changes_applied' ? 'accent' : 'warn'}>
              {t(`review.reviews.outcome.${r.outcome}` as Key)}
            </Badge>
            <span className="agt-muted">{t.n('agents.trials.rounds', r.rounds ?? 0)}</span>
          </p>
          {r.totals && (
            <p className="adm-hint">
              {t('agents.trials.searched', { searched: fmtNum(r.totals.searched), found: fmtNum(r.totals.found) })}
            </p>
          )}
          {r.items.length === 0 ? (
            <p className="agt-muted">{t('agents.trials.items.none')}</p>
          ) : (
            <ul className="agt-items">
              {r.items.map((i, n) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a trial's findings have no id, and they do not change once its result is in
                <li key={n}>
                  <span className="agt-badges">
                    <Badge tone={i.resolved ? 'ok' : 'warn'}>
                      {i.outcome
                        ? t(`agents.item.${i.outcome}` as Key)
                        : t(i.resolved ? 'review.reviews.resolved' : 'review.reviews.open')}
                    </Badge>
                    <span>{t(`agents.issue.${i.issue}` as Key)}</span>
                    {i.counter.length > 0 && <Badge>{t('agents.trials.counter')}</Badge>}
                  </span>
                  <q>{i.claim}</q>
                  {i.why && <span className="agt-task-sub">{i.why}</span>}
                  {i.fix && (
                    <span className="agt-task-sub">
                      {t('agents.trials.fix')}: <q>{i.fix}</q>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <>
          <p className="adm-hint">
            {t('agents.trials.looked', { n: fmtNum(r.looked ?? 0), total: fmtNum(r.total ?? 0) })}
          </p>
          {(r.candidates ?? []).length === 0 ? (
            <p className="agt-muted">{t('agents.trials.candidates.none')}</p>
          ) : (
            <ul className="agt-items">
              {r.candidates!.map((c) => (
                <li key={c.key}>
                  <span className="agt-badges">
                    {c.starts.map((s) => (
                      <Badge key={s}>{t(`agents.start.${s}` as Key)}</Badge>
                    ))}
                  </span>
                  <span>{c.documents.join(' · ')}</span>
                  {c.hidden > 0 && <span className="agt-task-sub">{t.n('agents.trials.hidden', c.hidden)}</span>}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {r.tokens > 0 && <p className="agt-task-sub">{t('agents.trials.tokens', { n: fmtNum(r.tokens) })}</p>}
    </section>
  );
}

function StartTrial({
  roster,
  onClose,
  onStarted,
}: {
  roster: Roster;
  onClose: () => void;
  onStarted: (id: string) => void;
}) {
  const t = useT();
  const notify = useNotify();
  const id = useId();
  const [kind, setKind] = useState<'proposal' | 'discovery'>('proposal');
  const samples = useLoad<{
    proposals: Array<{ id: string; title: string; created_at: string; important: string[]; author: string | null }>;
  }>('/api/admin/editors/trials/samples');
  const [proposal, setProposal] = useState('');
  const active = roster.agents.filter((a) => a.status !== 'archived');
  const [picked, setPicked] = useState<string[]>(() =>
    active
      .filter((a) => a.roles.includes('review'))
      .slice(0, roster.trial_max)
      .map((a) => a.id),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const options = samples.data?.proposals ?? [];
  const chosenProposal = proposal || options[0]?.id || '';
  const full = picked.length >= roster.trial_max;

  const start = async () => {
    if (picked.length === 0) {
      setError(t('agents.trials.pick'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const r = await post<{ id: string; estimate: Estimate }>('/api/admin/editors/trials', {
        sample: kind === 'proposal' ? { kind, proposal_id: chosenProposal } : { kind },
        profiles: picked,
      });
      notify(`${t('agents.trials.started')} ${estimateText(t, r.estimate)}`);
      onStarted(r.id);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={t('agents.trials.title')}
      wide
      onClose={onClose}
      onSubmit={() => void start()}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={busy || (kind === 'proposal' && !chosenProposal)}>
            {busy ? t('admin.working') : t('agents.trials.start')}
          </button>
        </>
      }
    >
      <fieldset className="agt-group">
        <legend>{t('agents.trials.sample')}</legend>
        <div className="adm-radios" role="radiogroup" aria-label={t('agents.trials.sample')}>
          {(['proposal', 'discovery'] as const).map((k) => (
            <label key={k} className={`adm-radio${kind === k ? ' on' : ''}`}>
              <input
                type="radio"
                name={`${id}-kind`}
                checked={kind === k}
                onChange={() => setKind(k)}
                {...(k === 'proposal' ? { 'data-autofocus': true } : {})}
              />
              <span>
                <b>{t(`agents.trials.sample.${k}`)}</b>
                <small>{t(`agents.trials.sample.${k}.note`)}</small>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {kind === 'proposal' && (
        <div className="adm-field">
          <label htmlFor={`${id}-p`}>{t('agents.trials.proposal')}</label>
          {samples.error && !samples.data ? (
            <FormError text={samples.error} />
          ) : !samples.data ? (
            <Pending lines={1} />
          ) : options.length === 0 ? (
            <p className="adm-hint">{t('agents.trials.proposal.none')}</p>
          ) : (
            <select id={`${id}-p`} value={chosenProposal} onChange={(e) => setProposal(e.target.value)}>
              {options.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                  {p.author ? ` (${t('agents.trials.proposal.by', { name: p.author })})` : ''}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      <fieldset className="agt-group">
        <legend>{t('agents.trials.agents')}</legend>
        <p className="agt-group-note">{t.n('agents.trials.agents.hint', roster.trial_max)}</p>
        <div className="agt-checks">
          {active.map((a) => {
            const on = picked.includes(a.id);
            return (
              <label key={a.id} className={`adm-radio${on ? ' on' : ''}`}>
                <input
                  type="checkbox"
                  checked={on}
                  disabled={!on && full}
                  onChange={() => setPicked(on ? picked.filter((x) => x !== a.id) : [...picked, a.id])}
                />
                <AgentMark icon={a.icon} muted={a.status !== 'active'} />
                <span>
                  <b>{a.name}</b>
                  {a.intro && <small>{a.intro}</small>}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
      <p className="adm-hint">{t('agents.trials.estimate.after')}</p>
      <FormError text={error} />
    </Dialog>
  );
}
