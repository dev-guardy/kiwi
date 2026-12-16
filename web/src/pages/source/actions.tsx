/**
 * What a person can change about a source from its page, each with what it will do said
 * before it is done: the title (administrators), a relation to another source
 * (administrators), reading the stored original again (its uploader or an administrator),
 * and removing it (the same), kept apart from everything else on the page.
 */
import { type FormEvent, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, type DocumentView, del, post, put, type RelationKind, type SourceRelation } from '../../api';
import { Pencil, Refresh, Trash } from '../../components/icons';
import { useT } from '../../i18n';
import type { Key } from '../../i18n/locales/en';
import { Reveal, useModal } from '../../motion';
import { fmtDate } from '../../util';
import { DIRECTED, RELATION_KINDS } from './words';

const message = (e: unknown, fallback: string) => (e instanceof ApiError && e.status ? e.message : fallback);

/**
 * Under the title: who set it, if a person did; the candidates, when it was not read with
 * confidence; and for an administrator the way to set it, saying first that the pages named
 * after the source are renamed with it, for everyone.
 */
export function TitleNotes({ doc, admin }: { doc: DocumentView; admin: boolean }) {
  const t = useT();
  const title = doc.identity?.title;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(doc.title);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; failed?: boolean } | null>(null);
  if (!title) return null;
  const byPerson = title.by === 'person';
  const unsure = title.uncertain && !byPerson;
  const candidates = title.candidates.filter((c) => c.title.trim() && c.title !== title.value);

  const send = async (change: () => Promise<{ renamed: { pages: number } | null }>) => {
    setBusy(true);
    setSaid(null);
    try {
      const r = await change();
      setEditing(false);
      setSaid({ text: r.renamed?.pages ? t.n('doc.title.renamed', r.renamed.pages) : t('doc.title.saved') });
    } catch (e) {
      setSaid({ text: message(e, t('doc.title.failed')), failed: true });
    } finally {
      setBusy(false);
    }
  };
  const set = (v: string, n = '') =>
    send(() => put(`/api/admin/sources/${doc.id}/fields/title`, { value: v, note: n }));
  const revert = () => send(() => del(`/api/admin/sources/${doc.id}/fields/title`));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (value.trim() && value.trim() !== title.value) void set(value.trim(), note.trim());
  };

  return (
    <div className="doc-title-notes">
      {(byPerson || unsure || admin) && (
        <p className="doc-title-line">
          {byPerson && (
            <span title={title.note || undefined}>
              {title.set_by_name
                ? t('doc.title.setBy', { who: title.set_by_name, date: fmtDate(title.set_at) })
                : t('doc.title.setBySomeone', { date: fmtDate(title.set_at) })}
            </span>
          )}
          {unsure && <span className="chip warn">{t('doc.title.uncertain')}</span>}
          {admin && byPerson && title.extracted && (
            <button type="button" className="doc-linkish" onClick={() => void revert()} disabled={busy}>
              {t('doc.title.revert')}
            </button>
          )}
          {admin && !editing && (
            <button
              type="button"
              className="doc-linkish"
              onClick={() => {
                setEditing(true);
                setValue(title.value ?? doc.title);
                setSaid(null);
              }}
            >
              <Pencil size={12} /> {t('doc.title.edit')}
            </button>
          )}
        </p>
      )}
      {unsure && candidates.length > 0 && (
        <div className="doc-candidates">
          <p>{t('doc.title.uncertainHint')}</p>
          <ul aria-label={t('doc.title.candidates')}>
            {candidates.map((c) => (
              <li key={`${c.from}:${c.title}`}>
                <span className="doc-candidate">{c.title}</span>
                <span className="meta">{t(`doc.title.from.${c.from}` as Key)}</span>
                {admin && (
                  <button type="button" className="btn small" onClick={() => void set(c.title)} disabled={busy}>
                    {t('doc.title.use')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      <Reveal open={editing}>
        <form className="doc-title-form" onSubmit={submit}>
          <label className="field">
            <span>{t('doc.title.field')}</span>
            <input
              value={value}
              onChange={(e) => setValue(e.target.value)}
              maxLength={200}
              required
              // biome-ignore lint/a11y/noAutofocus: focus goes into the title field the person has just opened to edit
              autoFocus
            />
          </label>
          <label className="field">
            <span>{t('doc.title.note')}</span>
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
          </label>
          <p className="doc-impact">{t('doc.title.impact')}</p>
          <div className="doc-form-actions">
            <button
              type="submit"
              className="btn primary"
              disabled={busy || !value.trim() || value.trim() === title.value}
            >
              {t('doc.title.save')}
            </button>
            <button type="button" className="btn" onClick={() => setEditing(false)} disabled={busy}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      </Reveal>
      {said && (
        <p className={`doc-said${said.failed ? ' failed' : ''}`} role={said.failed ? 'alert' : 'status'}>
          {said.text}
        </p>
      )}
    </div>
  );
}

/** An administrator's decision on a relation: so it is, it is not, it is another kind, it runs the other way. */
export function RelationDecide({ docId, r, onDecided }: { docId: string; r: SourceRelation; onDecided?: () => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; failed?: boolean } | null>(null);
  const decide = async (body: { status: 'confirmed' | 'rejected'; kind?: RelationKind; from?: string }) => {
    setBusy(true);
    setSaid(null);
    try {
      await post(`/api/admin/sources/relations/${r.id}`, body);
      setSaid({ text: t('doc.relations.saved') });
      onDecided?.();
    } catch (e) {
      setSaid({ text: message(e, t('doc.relations.failed')), failed: true });
    } finally {
      setBusy(false);
    }
  };
  // The source the relation is said of: swapping makes it the other one.
  const swapped = r.side === 'from' ? r.other.document_id : docId;
  return (
    <div className="rel-actions">
      {r.status !== 'confirmed' && (
        <button
          type="button"
          className="btn small"
          onClick={() => void decide({ status: 'confirmed' })}
          disabled={busy}
        >
          {t('doc.relations.confirm')}
        </button>
      )}
      {r.status !== 'rejected' && (
        <button type="button" className="btn small" onClick={() => void decide({ status: 'rejected' })} disabled={busy}>
          {t('doc.relations.reject')}
        </button>
      )}
      <label className="rel-kind">
        <span className="sr-only">{t('doc.relations.change')}</span>
        <select
          value={r.kind}
          disabled={busy}
          onChange={(e) => void decide({ status: 'confirmed', kind: e.target.value as RelationKind })}
          aria-label={t('doc.relations.change')}
        >
          {RELATION_KINDS.map((k) => (
            <option key={k} value={k}>
              {t(`relkind.${k}` as Key)}
            </option>
          ))}
        </select>
      </label>
      {DIRECTED.has(r.kind) && (
        <button
          type="button"
          className="btn small ghost"
          onClick={() => void decide({ status: 'confirmed', kind: r.kind, from: swapped })}
          disabled={busy}
        >
          {t('doc.relations.swap')}
        </button>
      )}
      {said && (
        <span className={`doc-said${said.failed ? ' failed' : ''}`} role={said.failed ? 'alert' : 'status'}>
          {said.text}
        </span>
      )}
    </div>
  );
}

/** Reading the stored original again, with what it touches said first. */
export function Reread({ versionId, citing, allowed }: { versionId: string; citing: number; allowed: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; failed?: boolean } | null>(null);
  if (!allowed) return <p className="doc-note">{t('doc.proc.reread.denied')}</p>;
  const go = async () => {
    setBusy(true);
    setSaid(null);
    try {
      await post(`/api/versions/${versionId}/reparse`);
      setOpen(false);
      setSaid({ text: t('doc.proc.reread.queued') });
    } catch (e) {
      setSaid({ text: message(e, t('doc.proc.reread.failed')), failed: true });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="doc-reread">
      <button
        type="button"
        className="btn"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          setSaid(null);
        }}
      >
        <Refresh size={14} /> {t('doc.proc.reread.title')}
      </button>
      <Reveal open={open}>
        <div className="doc-impact-box">
          <p>{citing > 0 ? t.n('doc.proc.reread.impact', citing) : t('doc.proc.reread.impactNone')}</p>
          <p>{t('doc.proc.reread.keep')}</p>
          <div className="doc-form-actions">
            <button type="button" className="btn primary" onClick={() => void go()} disabled={busy}>
              {t('doc.proc.reread.go')}
            </button>
            <button type="button" className="btn" onClick={() => setOpen(false)} disabled={busy}>
              {t('common.cancel')}
            </button>
          </div>
        </div>
      </Reveal>
      {said && (
        <p className={`doc-said${said.failed ? ' failed' : ''}`} role={said.failed ? 'alert' : 'status'}>
          {said.text}
        </p>
      )}
    </div>
  );
}

/**
 * Removing a source, away from everything read on the page: its own section at the foot of
 * the processing view, and a dialog that says what goes with it before anything is done.
 */
export function RemoveSource({ doc, citing }: { doc: DocumentView; citing: number }) {
  const t = useT();
  const [asking, setAsking] = useState(false);
  return (
    <section className="doc-danger" aria-labelledby="doc-danger-title">
      <h2 id="doc-danger-title">{t('doc.remove.zone')}</h2>
      <p>{t('doc.remove.zoneHint')}</p>
      <button type="button" className="btn danger" onClick={() => setAsking(true)}>
        <Trash size={14} /> {t('doc.remove.button')}
      </button>
      {asking && <RemoveDialog doc={doc} citing={citing} onClose={() => setAsking(false)} />}
    </section>
  );
}

function RemoveDialog({ doc, citing, onClose }: { doc: DocumentView; citing: number; onClose: () => void }) {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  useModal(dialog);
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const versions = doc.versions.filter((v) => v.version_seq !== null).length;
  // Pages that cite it without being written from it are written again from what remains.
  const others = Math.max(0, citing - doc.articles.length);
  const remove = async () => {
    setBusy(true);
    setError('');
    try {
      await del(`/api/documents/${doc.id}`);
      navigate('/docs', { replace: true });
    } catch (e) {
      setError(message(e, t('doc.remove.failed')));
      setBusy(false);
    }
  };
  return (
    <dialog
      ref={dialog}
      className="confirm"
      aria-labelledby="doc-remove-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <h2 id="doc-remove-title">{t('doc.remove.title')}</h2>
      <p>
        <b>{doc.title}</b>
      </p>
      <ul>
        <li>
          {versions > 1
            ? t.n('doc.remove.takesVersions', doc.articles.length, { versions })
            : t.n('doc.remove.takes', doc.articles.length)}
        </li>
        {others > 0 ? <li>{t.n('doc.remove.citing', others)}</li> : <li>{t('doc.remove.concepts')}</li>}
        <li>{t('doc.remove.final')}</li>
      </ul>
      {error && (
        <div className="banner" role="alert">
          {error}
        </div>
      )}
      <div className="actions">
        <button
          type="button"
          className="btn"
          onClick={onClose}
          disabled={busy}
          // biome-ignore lint/a11y/noAutofocus: the dialog the person has just opened starts on its harmless choice
          autoFocus
        >
          {t('common.cancel')}
        </button>
        <button type="button" className="btn danger-solid" onClick={() => void remove()} disabled={busy}>
          {busy ? t('doc.remove.busy') : t('doc.remove.confirm')}
        </button>
      </div>
    </dialog>
  );
}
