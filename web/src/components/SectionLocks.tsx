/**
 * Locks on sections of a page: the agents keep a locked section's words as they are, and what they
 * would change in it is put to a person (server compile/section-locks.ts).
 *
 * Shown to those who may edit the page, and only to them: a quiet lock beside a locked heading with
 * the reason on hover and focus, a lock to take beside any other heading on hover and focus, and the
 * list in the editor. Locking asks for a reason; the reason is what the next person reads.
 */

import { createContext, type ReactNode, useContext, useId, useRef, useState } from 'react';
import { ApiError, del, type PageAi, type PageSection, put, type SectionLock } from '../api';
import { useBackdrop } from '../gestures';
import { useT } from '../i18n';
import { useModal } from '../motion';
import { Lock } from './icons';
import { Time } from './ui';
import '../editing.css';

export interface LockApi {
  locks: Map<string, SectionLock>;
  /** Keys of sections that may be locked: their heading is not repeated on the page. */
  lockable: Set<string>;
  open: (key: string) => void;
}

const LockContext = createContext<LockApi | null>(null);
export const SectionLockProvider = ({ value, children }: { value: LockApi | null; children: ReactNode }) => (
  <LockContext.Provider value={value}>{children}</LockContext.Provider>
);
export const useSectionLock = () => useContext(LockContext);

/** The lock beside a heading of the page (ArticleBody): marked when locked, offered on hover and focus when not. */
export function HeadingLock({ id, heading }: { id: string; heading: string }) {
  const t = useT();
  const api = useSectionLock();
  const tip = useId();
  if (!api) return null;
  const lock = api.locks.get(id);
  if (!lock && !api.lockable.has(id)) return null;
  if (!lock)
    return (
      <button
        type="button"
        className="h-lock"
        aria-label={t('locks.lockNamed', { heading })}
        title={t('locks.lock')}
        onClick={() => api.open(id)}
      >
        <Lock size={13} aria-hidden />
      </button>
    );
  return (
    <span className="h-lock-wrap">
      <button
        type="button"
        className="h-lock on"
        aria-label={t('locks.lockedNamed', { heading })}
        aria-describedby={tip}
        onClick={() => api.open(id)}
      >
        <Lock size={13} aria-hidden />
      </button>
      <span role="tooltip" id={tip} className="h-lock-tip">
        <b>{t('locks.locked')}</b>
        {lock.reason}
        {lock.by_name && <small>{t('locks.by', { name: lock.by_name })}</small>}
      </span>
    </span>
  );
}

/**
 * Lock a section with a reason, or unlock it. `onDone` receives the page's AI state as it is after
 * the change (null: closed without one).
 */
export function LockDialog({
  articleId,
  section,
  lock,
  onDone,
}: {
  articleId: string;
  section: { key: string; heading: string };
  lock: SectionLock | null;
  onDone: (ai: PageAi | null) => void;
}) {
  const t = useT();
  const ref = useRef<HTMLDialogElement>(null);
  useModal(ref);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const title = useId();
  const path = `/api/articles/${articleId}/sections/${encodeURIComponent(section.key)}/lock`;
  const act = async () => {
    if (!lock && !reason.trim()) return setError(t('locks.reasonNeeded'));
    setBusy(true);
    setError('');
    try {
      const r = lock ? await del<{ ai: PageAi }>(path) : await put<{ ai: PageAi }>(path, { reason: reason.trim() });
      onDone(r.ai);
    } catch (e) {
      setError(e instanceof ApiError && e.message ? e.message : t('locks.failed'));
      setBusy(false);
    }
  };
  return (
    <dialog
      ref={ref}
      className="confirm lock-dialog"
      aria-labelledby={title}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onDone(null);
      }}
      {...useBackdrop(() => onDone(null), !busy)}
    >
      <h2 id={title}>
        <Lock size={16} aria-hidden /> {t(lock ? 'locks.unlockTitle' : 'locks.lockTitle', { heading: section.heading })}
      </h2>
      {lock ? (
        <>
          <p>{t('locks.unlockBody')}</p>
          <blockquote className="lock-reason">
            {lock.reason}
            <footer>
              {lock.by_name ? `${lock.by_name} · ` : ''}
              <Time iso={lock.at} />
            </footer>
          </blockquote>
        </>
      ) : (
        <>
          <p>{t('locks.lockBody')}</p>
          <label className="field">
            <span>{t('locks.reason')}</span>
            <input
              type="text"
              value={reason}
              maxLength={200}
              autoFocus
              placeholder={t('locks.reasonPlaceholder')}
              aria-invalid={!!error || undefined}
              onChange={(e) => {
                setReason(e.target.value);
                setError('');
              }}
              onKeyDown={(e) => e.key === 'Enter' && !busy && void act()}
            />
          </label>
        </>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button
          type="button"
          className="btn"
          onClick={() => onDone(null)}
          disabled={busy}
          // biome-ignore lint/a11y/noAutofocus: the dialog the person has just opened to unlock starts on its harmless choice
          autoFocus={!!lock}
        >
          {t('edit.cancel')}
        </button>
        <button type="button" className={`btn ${lock ? '' : 'primary'}`} onClick={() => void act()} disabled={busy}>
          {busy && <span className="spinner" />}
          {t(lock ? 'locks.unlock' : 'locks.lock')}
        </button>
      </div>
    </dialog>
  );
}

/** The lock API for a page, with its dialog: for the article and the editor alike. */
export function useLocks(
  articleId: string,
  ai: PageAi | null | undefined,
  onChange: (ai: PageAi) => void,
): { api: LockApi | null; dialog: ReactNode } {
  const [opened, setOpened] = useState<string | null>(null);
  if (!ai?.can_review || !ai.sections) return { api: null, dialog: null };
  const locks = new Map((ai.locks ?? []).map((l) => [l.key, l]));
  const sections = new Map(ai.sections.map((s) => [s.key, s]));
  const api: LockApi = {
    locks,
    lockable: new Set(ai.sections.filter((s) => s.lockable).map((s) => s.key)),
    open: setOpened,
  };
  const section = opened
    ? (sections.get(opened) ?? (locks.get(opened) ? { key: opened, heading: locks.get(opened)!.heading } : null))
    : null;
  const dialog =
    opened && section ? (
      <LockDialog
        articleId={articleId}
        section={section}
        lock={locks.get(opened) ?? null}
        onDone={(next) => {
          setOpened(null);
          if (next) onChange(next);
        }}
      />
    ) : null;
  return { api, dialog };
}

/** The editor's list: every section of the page with its lock, and locks whose section the text no longer has. */
export function LocksPanel({ ai, api }: { ai: PageAi; api: LockApi }) {
  const t = useT();
  const [open, setOpen] = useState((ai.locks?.length ?? 0) > 0);
  const list = useId();
  const sections: PageSection[] = ai.sections ?? [];
  const lost = (ai.locks ?? []).filter((l) => !l.found);
  const count = ai.locks?.length ?? 0;
  return (
    <section className="editor-locks" aria-label={t('locks.panel')}>
      <button
        type="button"
        className="editor-locks-head"
        aria-expanded={open}
        aria-controls={list}
        onClick={() => setOpen(!open)}
      >
        <Lock size={13} aria-hidden />
        <b>{t('locks.panel')}</b>
        <span className="count">{count > 0 ? t.n('locks.count', count) : t('locks.none')}</span>
      </button>
      {open && (
        <div id={list}>
          <p className="editor-locks-note">{t('locks.panelNote')}</p>
          {sections.length === 0 && lost.length === 0 ? (
            <p className="editor-locks-note">{t('locks.noSections')}</p>
          ) : (
            <ul>
              {sections.map((s) => {
                const lock = api.locks.get(s.key);
                return (
                  <li key={s.key} className={`lvl-${s.level}${lock ? ' locked' : ''}`}>
                    <span className="what" title={lock?.reason}>
                      {s.heading}
                      {lock && <small>{lock.reason}</small>}
                    </span>
                    {(lock || s.lockable) && (
                      <button
                        type="button"
                        className={`btn small ${lock ? '' : 'ghost'}`}
                        aria-label={t(lock ? 'locks.unlockNamed' : 'locks.lockNamed', { heading: s.heading })}
                        onClick={() => api.open(s.key)}
                      >
                        {lock && <Lock size={12} aria-hidden />}
                        {t(lock ? 'locks.unlock' : 'locks.lock')}
                      </button>
                    )}
                  </li>
                );
              })}
              {lost.map((l) => (
                <li key={l.key} className="locked lost">
                  <span className="what">
                    {l.heading}
                    <small>{t('locks.lost')}</small>
                  </span>
                  <button
                    type="button"
                    className="btn small"
                    aria-label={t('locks.unlockNamed', { heading: l.heading })}
                    onClick={() => api.open(l.key)}
                  >
                    {t('locks.unlock')}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
