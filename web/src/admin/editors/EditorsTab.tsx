/**
 * The agents tab: the lasting editors, each with a profile (docs/GLOSSARY.md). The list says who
 * they are and what each is doing; one agent opens in place (?agent=…) with its work, indicators,
 * profile, history and memory. Below the list: trials, and concepts found to be the same.
 *
 * Self-contained: it reads /api/admin/editors only, so it can move to another part of the console.
 */
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Badge } from '../../components/ui';
import { useT } from '../../i18n';
import type { Key } from '../../i18n/locales/en';
import { fmtNum } from '../../util';
import { Empty, LoadError, Pending, SectionHead, useLoad } from '../ui';
import { AddAgentDialog, ImportDialog } from './AddDialogs';
import { AgentDetail } from './AgentDetail';
import { AgentMark, AgentState, DUTY_LABEL, ROLE_LABEL } from './bits';
import { TrialsSection } from './Trials';
import { TwinsSection } from './Twins';
import type { Agent, Roster } from './types';
import './editors.css';

export function EditorsTab({ onOpen }: { onOpen: (tab: 'ai') => void }) {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const open = params.get('agent');
  const { data, error, reload } = useLoad<Roster>('/api/admin/editors');
  const [adding, setAdding] = useState<null | 'preset' | 'file'>(null);
  const [showArchived, setShowArchived] = useState(false);

  // While an agent works its state changes: keep the list current while the tab is in view.
  useEffect(() => {
    const timer = setInterval(() => document.visibilityState === 'visible' && void reload(), 10_000);
    return () => clearInterval(timer);
  }, [reload]);

  const show = (id: string | null) => setParams(id ? { tab: 'editors', agent: id } : { tab: 'editors' });

  // Focus follows the view: the agent's name when one opens, the list's heading when it closes.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    requestAnimationFrame(() =>
      document.getElementById(open ? 'agt-detail-title' : 'agt-title')?.focus({ preventScroll: false }),
    );
  }, [open]);

  if (error && !data) return <LoadError text={error} onRetry={() => void reload()} />;
  if (!data) return <Pending tiles={0} lines={6} wide onRetry={() => void reload()} />;

  if (open)
    return (
      <AgentDetail id={open} roster={data} onBack={() => show(null)} onOpen={show} onChanged={() => void reload()} />
    );

  const current = data.agents.filter((a) => a.status !== 'archived');
  const archived = data.agents.filter((a) => a.status === 'archived');
  const p = data.policy;

  return (
    <section aria-labelledby="agt-title">
      <SectionHead
        id="agt-title"
        focusable
        title={t('agents.title')}
        sub={t('agents.sub')}
        actions={
          <>
            <button type="button" className="btn" onClick={() => setAdding('file')}>
              {t('agents.import')}
            </button>
            <button type="button" className="btn primary" onClick={() => setAdding('preset')}>
              {t('agents.add')}
            </button>
          </>
        }
      />

      <div className="agt-policy">
        <h3>{t('agents.policy.title')}</h3>
        <p>
          {t('agents.policy.body', {
            publish: t(`agents.policy.publish.${p.publish}` as Key),
            important: t(`agents.policy.important.${p.important}` as Key),
            approval: t(`agents.policy.approval.${p.approval}` as Key),
            unsettled: t(`agents.policy.unsettled.${p.unsettled}` as Key),
          })}{' '}
          <button type="button" className="adm-link" onClick={() => onOpen('ai')}>
            {t('agents.policy.open')}
          </button>
        </p>
        {p.paused && <p className="adm-warn">{t('agents.policy.paused')}</p>}
      </div>

      <h3 className="adm-h3">
        {t('agents.list')}
        <span className="adm-count quiet">{fmtNum(current.length)}</span>
      </h3>
      {current.length === 1 && <p className="adm-hint agt-lead">{t('agents.one.lead')}</p>}
      {current.length === 0 ? (
        <Empty title={t('agents.empty')}>{t('agents.empty.body')}</Empty>
      ) : (
        <AgentTable agents={current} roster={data} onOpen={show} />
      )}
      {archived.length > 0 && (
        <>
          <button
            type="button"
            className="btn small quiet agt-archived-toggle"
            aria-expanded={showArchived}
            onClick={() => setShowArchived((s) => !s)}
          >
            {showArchived ? t('agents.archived.hide') : t.n('agents.archived.show', archived.length)}
          </button>
          {showArchived && <AgentTable agents={archived} roster={data} onOpen={show} />}
        </>
      )}

      <TrialsSection roster={data} />
      <TwinsSection roster={data} />

      {adding === 'preset' && (
        <AddAgentDialog
          roster={data}
          onClose={() => setAdding(null)}
          onAdded={(a) => {
            setAdding(null);
            void reload();
            show(a.id);
          }}
        />
      )}
      {adding === 'file' && (
        <ImportDialog
          onClose={() => setAdding(null)}
          onAdded={(a) => {
            setAdding(null);
            void reload();
            show(a.id);
          }}
        />
      )}
    </section>
  );
}

/** One row per agent: who, what work, what now, how much today. The name opens it. */
function AgentTable({ agents, roster, onOpen }: { agents: Agent[]; roster: Roster; onOpen: (id: string) => void }) {
  const t = useT();
  return (
    <div className="adm-table-wrap">
      <table className="adm-table adm-rows agt-table">
        <thead>
          <tr>
            <th scope="col">{t('agents.col.agent')}</th>
            <th scope="col">{t('agents.col.work')}</th>
            <th scope="col">{t('agents.col.now')}</th>
            <th scope="col" className="num">
              {t('agents.col.today')}
            </th>
          </tr>
        </thead>
        <tbody>
          {agents.map((a) => (
            <tr key={a.id} className={a.status === 'active' ? '' : 'idle'}>
              <th scope="row">
                <span className="agt-who">
                  <AgentMark icon={a.icon} muted={a.status !== 'active'} />
                  <span>
                    <button
                      type="button"
                      className="adm-link agt-name"
                      onClick={() => onOpen(a.id)}
                      aria-label={t('agents.open', { name: a.name })}
                    >
                      {a.name}
                    </button>
                    <span className="agt-version">{t('agents.version', { n: a.version })}</span>
                    {a.is_default && (
                      <Badge tone="accent" title={t('agents.default.note')}>
                        {t('agents.default')}
                      </Badge>
                    )}
                    {a.intro && <span className="adm-cell-sub">{a.intro}</span>}
                  </span>
                </span>
              </th>
              <td>
                {/* Any work, in its temperament's order: what it reaches for first; else, an older agent's fixed roles. */}
                <span className="agt-badges">
                  {a.kind === 'any' ? (
                    <>
                      {(a.state.leans_to ?? []).map((d) => (
                        <Badge key={d}>{t(DUTY_LABEL[d])}</Badge>
                      ))}
                      <span className="adm-cell-sub">{t('agents.kind.any')}</span>
                    </>
                  ) : (
                    a.roles.map((r) => <Badge key={r}>{t(ROLE_LABEL[r])}</Badge>)
                  )}
                </span>
              </td>
              <td>
                <AgentState agent={a} install={roster.policy} />
                {a.state.waiting_for_it > 0 && (
                  <span className="adm-cell-sub">{t.n('agents.state.waiting', a.state.waiting_for_it)}</span>
                )}
              </td>
              <td className={`num${a.state.today.calls === 0 ? ' zero' : ''}`}>
                <span className="agt-narrow-label">{`${t('agents.today.label')}: `}</span>
                {a.state.today.calls > 0
                  ? t.n('agents.today', a.state.today.calls, { tokens: fmtNum(a.state.today.tokens) })
                  : t('agents.today.none')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
