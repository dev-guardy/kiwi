/** Concepts an organising agent found to be one thing under two names, waiting for a person to merge or keep apart. */
import { useState } from 'react';
import { post } from '../../api';
import { Time } from '../../components/ui';
import { useT } from '../../i18n';
import { fmtNum } from '../../util';
import { errorText } from '../api';
import { Confirm, Empty, LoadError, Pending, useLoad, useNotify } from '../ui';
import type { Roster, Twin } from './types';

export function TwinsSection({ roster }: { roster: Roster }) {
  const t = useT();
  const notify = useNotify();
  const { data, error, reload } = useLoad<{ twins: Twin[]; hidden: number }>('/api/admin/editors/twins');
  const [merging, setMerging] = useState<Twin | null>(null);
  const [busy, setBusy] = useState('');
  const key = (w: Twin) => `${w.a.id}|${w.b.id}`;
  const apart = async (w: Twin) => {
    setBusy(key(w));
    try {
      await post('/api/admin/editors/twins/decide', { a: w.a.id, b: w.b.id, merge: false });
      notify(t('agents.twins.kept', { a: w.a.name, b: w.b.name }));
    } catch (e) {
      notify(errorText(e), 'error');
    } finally {
      setBusy('');
      void reload();
    }
  };
  return (
    <>
      <h3 className="adm-h3">
        {t('agents.twins')}
        {data && data.twins.length > 0 && <span className="adm-count quiet">{fmtNum(data.twins.length)}</span>}
      </h3>
      <p className="adm-hint agt-lead">{t('agents.twins.note')}</p>
      {error && !data ? (
        <LoadError text={error} onRetry={() => void reload()} />
      ) : !data ? (
        <Pending lines={2} onRetry={() => void reload()} />
      ) : data.twins.length === 0 ? (
        <Empty title={t('agents.twins.none')}>{t('agents.twins.none.body')}</Empty>
      ) : (
        <ul className="agt-trials">
          {data.twins.map((w) => (
            <li key={key(w)} className="agt-trial-row">
              <span className="agt-trial-what">
                <b>
                  {w.a.name} · {w.b.name}
                </b>
                <span className="agt-task-sub">
                  {t('agents.twins.row', { shared: fmtNum(w.shared), similarity: Math.round(w.similarity * 100) })}
                  {w.by && ` · ${roster.agents.find((a) => a.id === w.by)?.name ?? ''}`}
                </span>
              </span>
              <Time iso={w.at} />
              <span className="adm-actions">
                <button type="button" className="btn small" onClick={() => void apart(w)} disabled={!!busy}>
                  {t('agents.twins.apart')}
                </button>
                <button type="button" className="btn small" onClick={() => setMerging(w)} disabled={!!busy}>
                  {t('agents.twins.merge')}
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {data && data.hidden > 0 && <p className="adm-hint">{t.n('agents.twins.hidden', data.hidden)}</p>}
      {merging && (
        <Confirm
          title={t('agents.twins.merge.title', { a: merging.a.name, b: merging.b.name })}
          action={t('agents.twins.merge')}
          danger
          onClose={() => setMerging(null)}
          onConfirm={async () => {
            await post('/api/admin/editors/twins/decide', { a: merging.a.id, b: merging.b.id, merge: true });
            notify(t('agents.twins.merged', { a: merging.a.name, b: merging.b.name }));
            void reload();
          }}
        >
          <p>{t('agents.twins.merge.body')}</p>
        </Confirm>
      )}
    </>
  );
}
