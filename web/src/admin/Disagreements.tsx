import { useState } from 'react';
import { Link } from 'react-router-dom';
import { put } from '../api';
import { Badge } from '../components/ui';
import { Rich, useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { fmtDate } from '../util';
import { type Disagreement, errorText } from './api';
import { Empty, FilterTabs, LoadError, SectionHead, SkeletonRows, useLoad, useNotify } from './ui';

type Status = 'acknowledged' | 'resolved';
const STATUS_LABEL: Record<Status, Key> = {
  acknowledged: 'admin.dis.status.acknowledged',
  resolved: 'admin.dis.status.resolved',
};
const bold = { b: (s: string) => <b>{s}</b> };

/** One place where two documents disagree: both quotations side by side, and what was decided. */
function Item({ item, onSaved, state }: { item: Disagreement; onSaved: () => Promise<void>; state: boolean }) {
  const t = useT();
  const notify = useNotify();
  const [editing, setEditing] = useState(false);
  const [status, setStatus] = useState<Status>(item.review?.status ?? 'acknowledged');
  const [note, setNote] = useState(item.review?.note ?? '');
  const [busy, setBusy] = useState(false);

  const save = async (next: Status | null) => {
    setBusy(true);
    try {
      await put(`/api/admin/disagreements/${item.key}`, { status: next, note: next ? note.trim() : '' });
      await onSaved();
      setEditing(false);
      notify(next ? t('admin.dis.saved') : t('admin.dis.cleared'));
    } catch (e) {
      notify(errorText(e, t('admin.saveFailed')), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="adm-dis">
      <div className="adm-dis-head">
        <h2>{item.topic}</h2>
        {/* Among the ones not reviewed, saying so on each would only repeat the tab. */}
        {item.review ? (
          <Badge tone={item.review.status === 'resolved' ? 'ok' : null}>{t(STATUS_LABEL[item.review.status])}</Badge>
        ) : (
          state && <Badge tone="warn">{t('admin.dis.status.open')}</Badge>
        )}
      </div>
      <div className="adm-dis-sides">
        {item.sides.map((s) => (
          <Link key={s.segment_id} className="adm-dis-side" to={`/d/${s.document.id}#${s.segment_id}`}>
            <span className="q">“{s.quote}”</span>
            <span className="src">
              {s.document.title} · {s.label}
            </span>
          </Link>
        ))}
      </div>
      <p className="adm-dis-meta">
        <Rich
          text={t('admin.dis.foundIn')}
          vars={{ title: item.article.title }}
          parts={{ a: (s) => <Link to={`/a/${item.article.id}`}>{s}</Link> }}
        />
        {item.found_at ? ` · ${fmtDate(item.found_at)}` : ''}
        {item.review &&
          ` · ${t(item.review.note ? 'admin.dis.reviewedNote' : 'admin.dis.reviewed', { name: item.review.by ?? t('admin.dis.someAdmin'), date: fmtDate(item.review.at), note: item.review.note ?? '' })}`}
      </p>
      {editing ? (
        <form
          className="adm-dis-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save(status);
          }}
        >
          <fieldset className="adm-fieldset" disabled={busy}>
            <legend>{t('admin.dis.how')}</legend>
            <div className="adm-radios">
              <label className={`adm-radio${status === 'acknowledged' ? ' on' : ''}`}>
                <input
                  type="radio"
                  name={`st-${item.key}`}
                  checked={status === 'acknowledged'}
                  onChange={() => setStatus('acknowledged')}
                />
                <span>
                  <Rich text={t('admin.dis.how.acknowledged')} parts={bold} />
                </span>
              </label>
              <label className={`adm-radio${status === 'resolved' ? ' on' : ''}`}>
                <input
                  type="radio"
                  name={`st-${item.key}`}
                  checked={status === 'resolved'}
                  onChange={() => setStatus('resolved')}
                />
                <span>
                  <Rich text={t('admin.dis.how.resolved')} parts={bold} />
                </span>
              </label>
            </div>
          </fieldset>
          <div className="adm-field">
            <label htmlFor={`note-${item.key}`}>{t('admin.dis.note')}</label>
            <input
              id={`note-${item.key}`}
              value={note}
              maxLength={500}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t('admin.dis.note.placeholder')}
              disabled={busy}
            />
          </div>
          <div className="adm-dis-actions">
            <button type="submit" className="btn primary small" disabled={busy}>
              {busy ? t('admin.dis.saving') : t('common.save')}
            </button>
            <button type="button" className="btn small" onClick={() => setEditing(false)} disabled={busy}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      ) : (
        <div className="adm-dis-actions">
          <button type="button" className="btn small" onClick={() => setEditing(true)}>
            {item.review ? t('admin.dis.edit') : t('admin.dis.add')}
          </button>
          {item.review && (
            <button type="button" className="btn small ghost" onClick={() => void save(null)} disabled={busy}>
              {t('admin.dis.reopen')}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * Places where two documents say different things about the same matter, found by the
 * patrol. Nothing here changes a document: it records what someone decided, and shows
 * that decision to readers next to the two quotations.
 */
export function DisagreementsTab() {
  const t = useT();
  const { data, error, reload } = useLoad<{ disagreements: Disagreement[]; open: number }>('/api/disagreements');
  const [show, setShow] = useState<'open' | 'all'>('open');
  const list = !data ? [] : show === 'open' ? data.disagreements.filter((d) => !d.review) : data.disagreements;
  return (
    <section aria-labelledby="adm-dis-title">
      <SectionHead id="adm-dis-title" title={t('admin.tab.disagreements')} sub={t('admin.dis.sub')} />
      <div className="adm-bar">
        <FilterTabs
          label={t('admin.view')}
          value={show}
          onChange={setShow}
          options={[
            { id: 'open', label: t('admin.dis.status.open'), n: data ? data.open : null, tone: 'accent' },
            { id: 'all', label: t('admin.dis.show.everything'), n: data ? data.disagreements.length : null },
          ]}
        />
      </div>
      {error && !data ? (
        <LoadError text={error} onRetry={() => void reload()} />
      ) : !data ? (
        <SkeletonRows rows={3} lead={false} />
      ) : list.length === 0 ? (
        <Empty title={data.disagreements.length === 0 ? t('admin.dis.empty') : t('admin.dis.allReviewed')} />
      ) : (
        <ul className="adm-dis-list">
          {list.map((d) => (
            <Item key={d.key} item={d} onSaved={reload} state={show === 'all'} />
          ))}
        </ul>
      )}
      <p className="adm-hint">{t('admin.dis.hint')}</p>
    </section>
  );
}
