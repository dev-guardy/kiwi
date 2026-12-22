/**
 * A new installation, on the console's first page: what to do first, each step marked once it is done, and a finished
 * wiki to look round in meanwhile, which goes in with one button and out with another (server/src/sample/).
 */
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router-dom';
import { del, post } from '../api';
import { Check } from '../components/icons';
import { useT } from '../i18n';
import { fmtBytes } from '../util';
import type { OpsStatus, SampleState } from './api';
import { errorText } from './api';
import { Confirm, FormError, useAdminPlace, useLoad, useNotify } from './ui';

/** Whether the wiki is still to be started: it holds nothing, or only the sample. */
export const starting = (s: OpsStatus): boolean => s.counts.sources === 0 || !!s.sample?.alone;

function Sample({ status, onChanged }: { status: OpsStatus; onChanged: () => void }) {
  const t = useT();
  const notify = useNotify();
  const { data, reload } = useLoad<SampleState>('/api/admin/sample');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [clearing, setClearing] = useState(false);
  const loaded = status.sample;
  // The one in the reader's language first.
  const offered = [...(data?.samples ?? [])].sort((a, b) => Number(b.lang === t.locale) - Number(a.lang === t.locale));
  const changed = () => {
    void reload();
    onChanged();
  };
  const load = async (lang: string) => {
    setBusy(true);
    setError('');
    try {
      await post('/api/admin/sample', { lang });
      notify(t('admin.sample.loaded'));
      changed();
    } catch (e) {
      setError(errorText(e, t('admin.sample.failed')));
    } finally {
      setBusy(false);
    }
  };
  if (loaded)
    return (
      <div className="adm-sample">
        <div className="adm-sample-text">
          <h3>{t('admin.sample.in')}</h3>
          <p>{t('admin.sample.in.body', { sources: loaded.documents, pages: loaded.pages })}</p>
        </div>
        <div className="adm-sample-actions">
          <Link className="btn small primary" to="/">
            {t('admin.sample.open')}
          </Link>
          <button type="button" className="btn small" onClick={() => setClearing(true)}>
            {t('admin.sample.clear')}
          </button>
        </div>
        {clearing && (
          <Confirm
            title={t('admin.sample.clear.title')}
            action={t('admin.sample.clear')}
            danger
            onClose={() => setClearing(false)}
            onConfirm={async () => {
              await del('/api/admin/sample');
              notify(t('admin.sample.cleared'));
              changed();
            }}
          >
            <p>{t('admin.sample.clear.body')}</p>
          </Confirm>
        )}
      </div>
    );
  const [sample, ...others] = offered;
  if (!data?.can_load || !sample) return null;
  return (
    <div className="adm-sample">
      <div className="adm-sample-text">
        <h3>{t('admin.sample.title')}</h3>
        <p>
          {sample.about}. {t('admin.sample.body', { pages: sample.pages, size: fmtBytes(sample.bytes) })}
        </p>
        <FormError text={error} />
      </div>
      <div className="adm-sample-actions">
        <button type="button" className="btn small" disabled={busy} onClick={() => void load(sample.lang)}>
          {t(busy ? 'admin.sample.loading' : 'admin.sample.load')}
        </button>
        {others.map((o) => (
          <button
            key={o.lang}
            type="button"
            className="adm-link"
            disabled={busy}
            lang={o.lang}
            onClick={() => void load(o.lang)}
          >
            {t(o.lang === 'ko' ? 'admin.sample.ko' : 'admin.sample.en')}
          </button>
        ))}
      </div>
    </div>
  );
}

export function FirstSteps({ status, onChanged }: { status: OpsStatus; onChanged: () => void }) {
  const t = useT();
  const { open } = useAdminPlace();
  const steps: Array<{ key: string; done: boolean; title: string; body: string; action: ReactNode }> = [
    {
      key: 'model',
      done: status.writer,
      title: t('admin.first.model'),
      body: t('admin.first.model.body'),
      action: (
        <button type="button" className="btn small primary" onClick={() => open('models')}>
          {t('admin.first.model.go')}
        </button>
      ),
    },
    {
      key: 'upload',
      done: false,
      title: t('admin.first.upload'),
      body: t('admin.first.upload.body'),
      action: (
        <Link className={`btn small${status.writer ? ' primary' : ''}`} to="/files">
          {t('admin.first.upload.go')}
        </Link>
      ),
    },
    {
      key: 'people',
      done: status.counts.users > 1,
      title: t('admin.first.people'),
      body: t('admin.first.people.body'),
      action: (
        <button type="button" className="btn small" onClick={() => open('users')}>
          {t('admin.first.people.go')}
        </button>
      ),
    },
    {
      key: 'agents',
      done: false,
      title: t('admin.first.agents'),
      body: t('admin.first.agents.body'),
      action: (
        <button type="button" className="btn small" onClick={() => open('editors')}>
          {t('admin.first.agents.go')}
        </button>
      ),
    },
  ];
  return (
    <section className="adm-first" aria-labelledby="adm-first-title">
      <h2 id="adm-first-title">{t('admin.first.title')}</h2>
      <Sample status={status} onChanged={onChanged} />
      <ol>
        {steps.map((s, i) => (
          <li key={s.key} className={s.done ? 'done' : undefined}>
            <span className="adm-first-mark" aria-hidden="true">
              {s.done ? <Check size={13} /> : i + 1}
            </span>
            <span className="adm-first-text">
              <b>
                {s.title}
                {s.done && <span className="sr-only"> ({t('admin.first.done')})</span>}
              </b>
              <small>{s.body}</small>
            </span>
            {!s.done && s.action}
          </li>
        ))}
      </ol>
    </section>
  );
}
