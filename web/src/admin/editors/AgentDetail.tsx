/**
 * One agent: who it is and what it is doing, how its work has gone, its profile (edited in
 * place), how the profile changed, and what it remembers. Its address keeps it open on reload.
 */
import { useState } from 'react';
import { ApiError, get, post } from '../../api';
import { Badge } from '../../components/ui';
import { useT } from '../../i18n';
import { LeaningSignature } from '../../office/Leanings';
import { useRead } from '../../reads';
import { fmtNum } from '../../util';
import { errorText } from '../api';
import { Confirm, Dialog, Empty, FormError, LoadError, Pending, useNotify } from '../ui';
import { AgentMark, AgentState, ROLE_LABEL } from './bits';
import { ProfileForm } from './ProfileForm';
import { HistorySection, IndicatorsSection, MemorySection, WorkSection } from './Sections';
import type { Agent, Detail, Roster } from './types';

type Ask = null | 'pause' | 'archive' | 'defaults';

export function AgentDetail({
  id,
  roster,
  onBack,
  onOpen,
  onChanged,
}: {
  id: string;
  roster: Roster;
  onBack: () => void;
  onOpen: (id: string) => void;
  onChanged: () => void;
}) {
  const t = useT();
  const notify = useNotify();
  // Read directly, not through useLoad: a 404 (no such agent) is said differently from a failure.
  const read = useRead<Detail>(`/api/admin/editors/${id}`);
  const { data, reload } = read;
  const gone = read.error?.status === 404;
  const error = read.error ? errorText(read.error) : '';
  const [ask, setAsk] = useState<Ask>(null);
  const [busy, setBusy] = useState('');

  const back = (
    <button type="button" className="adm-link agt-back" onClick={onBack}>
      ← {t('agents.back')}
    </button>
  );
  if (error && !data) {
    return (
      <section aria-labelledby="agt-detail-title">
        {back}
        {gone ? (
          <Empty title={t('agents.missing')}>{t('agents.missing.body')}</Empty>
        ) : (
          <LoadError text={error} onRetry={() => void reload()} />
        )}
      </section>
    );
  }
  if (!data) {
    return (
      <section aria-busy="true">
        {back}
        <Pending tiles={4} lines={6} onRetry={() => void reload()} />
      </section>
    );
  }

  const a = data.agent;
  const after = async () => {
    await reload();
    onChanged();
  };
  // An action from the header: one at a time; what went wrong is said where it was asked.
  const act = async (name: string, run: () => Promise<void>) => {
    setBusy(name);
    try {
      await run();
    } catch (e) {
      notify(errorText(e), 'error');
    } finally {
      setBusy('');
    }
  };
  const resume = () =>
    act('resume', async () => {
      await post(`/api/admin/editors/${a.id}/status`, { status: 'active' });
      notify(t('agents.resumed', { name: a.name }));
      await after();
    });
  const duplicate = () =>
    act('clone', async () => {
      const made = await post<Agent>('/api/admin/editors', { clone: a.id });
      notify(t('agents.cloned', { name: made.name }));
      onChanged();
      onOpen(made.id);
    });
  const exportFile = () =>
    act('export', async () => {
      const file = await get<unknown>(`/api/admin/editors/${a.id}/export`);
      const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
      const link = Object.assign(document.createElement('a'), {
        href: url,
        download: `agent-${a.name.replace(/[^\p{L}\p{N}_-]+/gu, '-')}.json`,
      });
      link.click();
      URL.revokeObjectURL(url);
    });
  const makeDefault = () =>
    act('default', async () => {
      await post(`/api/admin/editors/${a.id}/default`);
      notify(t('agents.makeDefault.done', { name: a.name }));
      await after();
    });
  const preset = roster.presets.find((p) => p.key === a.preset) ?? roster.presets.find((p) => p.key === 'general');
  const archived = a.status === 'archived';

  return (
    <section aria-labelledby="agt-detail-title" className="agt-detail">
      {back}
      <header className="agt-detail-head">
        <AgentMark icon={a.icon} muted={a.status !== 'active'} large />
        <div className="agt-detail-name">
          <h2 id="agt-detail-title" tabIndex={-1}>
            {a.name}
          </h2>
          {a.intro && <p>{a.intro}</p>}
          <p className="agt-badges">
            <AgentState agent={a} install={roster.policy} />
            {a.is_default && (
              <Badge tone="accent" title={t('agents.default.note')}>
                {t('agents.default')}
              </Badge>
            )}
            <Badge>{t('agents.version', { n: a.version })}</Badge>
            {a.roles.map((r) => (
              <Badge key={r}>{t(ROLE_LABEL[r])}</Badge>
            ))}
            <LeaningSignature dispositions={a.dispositions} roles={a.roles} kind={a.kind} />
          </p>
          <p className="adm-hint">
            {`${t('agents.today.label')}: `}
            {a.state.today.calls > 0
              ? t.n('agents.today', a.state.today.calls, { tokens: fmtNum(a.state.today.tokens) })
              : t('agents.today.none')}
            {a.state.waiting_for_it > 0 && ` · ${t.n('agents.state.waiting', a.state.waiting_for_it)}`}
          </p>
        </div>
        {!archived && (
          <div className="agt-detail-actions">
            {a.status === 'active' ? (
              <button type="button" className="btn small" onClick={() => setAsk('pause')} disabled={!!busy}>
                {t('agents.action.pause')}
              </button>
            ) : (
              <button type="button" className="btn small primary" onClick={() => void resume()} disabled={!!busy}>
                {busy === 'resume' ? t('admin.working') : t('agents.action.resume')}
              </button>
            )}
            <button type="button" className="btn small" onClick={() => void duplicate()} disabled={!!busy}>
              {busy === 'clone' ? t('admin.working') : t('agents.action.clone')}
            </button>
            <button type="button" className="btn small" onClick={() => void exportFile()} disabled={!!busy}>
              {t('agents.action.export')}
            </button>
            {!a.is_default && (
              <button
                type="button"
                className="btn small"
                onClick={() => void makeDefault()}
                disabled={!!busy}
                title={t('agents.default.note')}
              >
                {busy === 'default' ? t('admin.working') : t('agents.action.makeDefault')}
              </button>
            )}
            <button type="button" className="btn small" onClick={() => setAsk('defaults')} disabled={!!busy}>
              {t('agents.action.defaults')}
            </button>
            {!a.is_default && (
              <button
                type="button"
                className="btn small adm-danger-ghost"
                onClick={() => setAsk('archive')}
                disabled={!!busy}
              >
                {t('agents.action.archive')}
              </button>
            )}
          </div>
        )}
        {archived && (
          <div className="agt-detail-actions">
            <button type="button" className="btn small" onClick={() => void duplicate()} disabled={!!busy}>
              {t('agents.action.clone')}
            </button>
            <button type="button" className="btn small" onClick={() => void exportFile()} disabled={!!busy}>
              {t('agents.action.export')}
            </button>
          </div>
        )}
      </header>

      <h3 className="adm-h3">{t('agents.section.now')}</h3>
      <WorkSection agent={a} />

      <h3 className="adm-h3">{t('agents.section.indicators')}</h3>
      <IndicatorsSection ind={data.indicators} />

      <h3 className="adm-h3">{t('agents.section.settings')}</h3>
      <ProfileForm agent={a} roster={roster} onSaved={() => void after()} onReload={() => void reload()} />

      <h3 className="adm-h3">{t('agents.section.history')}</h3>
      <HistorySection history={data.history} collections={roster.collections} />

      <h3 className="adm-h3">{t('agents.section.memory')}</h3>
      <MemorySection detail={data} onReset={() => void reload()} />

      {ask === 'pause' && <PauseDialog agent={a} onClose={() => setAsk(null)} onDone={after} />}
      {ask === 'archive' && (
        <Confirm
          title={t('agents.archive.title', { name: a.name })}
          action={t('agents.action.archive')}
          danger
          onClose={() => setAsk(null)}
          onConfirm={async () => {
            await post(`/api/admin/editors/${a.id}/status`, { status: 'archived' });
            notify(t('agents.archived', { name: a.name }));
            await after();
          }}
        >
          <p>{t('agents.archive.body')}</p>
        </Confirm>
      )}
      {ask === 'defaults' && (
        <Confirm
          title={t('agents.defaults.title', { name: a.name })}
          action={t('agents.action.defaults')}
          onClose={() => setAsk(null)}
          onConfirm={async () => {
            await post(`/api/admin/editors/${a.id}/defaults`, { version: a.version });
            notify(t('agents.defaults.done', { name: a.name }));
            await after();
          }}
        >
          <p>{t('agents.defaults.body', { preset: preset?.name ?? '' })}</p>
        </Confirm>
      )}
    </section>
  );
}

/** Pause now or after the task in hand: what happens to its work either way. */
function PauseDialog({ agent, onClose, onDone }: { agent: Agent; onClose: () => void; onDone: () => Promise<void> }) {
  const t = useT();
  const notify = useNotify();
  const [mode, setMode] = useState<'after_task' | 'now'>('after_task');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async () => {
    setBusy(true);
    setError('');
    try {
      await post(`/api/admin/editors/${agent.id}/status`, { status: 'paused', pause_mode: mode });
      notify(t('agents.paused', { name: agent.name }));
      await onDone();
      onClose();
    } catch (e) {
      setError(e instanceof ApiError && e.data?.why === 'lastWriter' ? t('agents.pause.lastWriter') : errorText(e));
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={t('agents.pause.title', { name: agent.name })}
      onClose={onClose}
      onSubmit={() => void run()}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? t('admin.working') : t('agents.action.pause')}
          </button>
        </>
      }
    >
      <div className="adm-radios" role="radiogroup" aria-label={t('agents.pause.title', { name: agent.name })}>
        {(['after_task', 'now'] as const).map((m) => (
          <label key={m} className={`adm-radio${mode === m ? ' on' : ''}`}>
            <input
              type="radio"
              name="pause-mode"
              checked={mode === m}
              onChange={() => setMode(m)}
              {...(m === 'after_task' ? { 'data-autofocus': true } : {})}
            />
            <span>
              <b>{t(m === 'now' ? 'agents.pause.now' : 'agents.pause.after')}</b>
              <small>{t(m === 'now' ? 'agents.pause.now.note' : 'agents.pause.after.note')}</small>
            </span>
          </label>
        ))}
      </div>
      <FormError text={error} />
    </Dialog>
  );
}
