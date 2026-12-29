/**
 * Files on their way to the server, in a corner of the drive: each line where it is going, how far
 * it has got, and whether it arrived, was there already or was refused. Sending ends when the server
 * has the file; reading and filing it come after, and show in the drive itself.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from '../../api';
import { Chevron, X } from '../../components/icons';
import { useT } from '../../i18n';
import { usePresence } from '../../motion';
import { active, cancel, clearDone, retry, type Sending, useSending } from '../upload/sending';
import type { Skipped } from './check';
import { restore } from './model';

export function Tray({
  open,
  onClose,
  capped,
  checking,
  skipped,
  onRestored,
}: {
  open: boolean;
  onClose: () => void;
  capped: number;
  checking: { done: number; total: number } | null;
  skipped: Skipped[];
  onRestored: (text: string) => void;
}) {
  const t = useT();
  const items = useSending();
  const [folded, setFolded] = useState(false);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [restored, setRestored] = useState<ReadonlySet<string>>(new Set());
  const has = items.length > 0 || skipped.length > 0 || !!checking;
  const { shown, leaving } = usePresence(open && has, 2);
  if (!shown) return null;
  const back = async (trashId: string) => {
    setRestoring(trashId);
    try {
      await restore(trashId);
      setRestored((r) => new Set([...r, trashId]));
      onRestored(t('drive.restored'));
    } catch (e) {
      onRestored(e instanceof ApiError && e.status ? e.message : t('drive.error'));
    } finally {
      setRestoring(null);
    }
  };
  const done = items.filter((i) => i.status === 'sent' || i.status === 'duplicate').length;
  const going = items.some(active);
  const label = (i: Sending) =>
    i.status === 'sending'
      ? `${Math.round((i.loaded / Math.max(1, i.file.size)) * 100)}%`
      : t(
          i.status === 'sent'
            ? 'drive.tray.sent'
            : i.status === 'duplicate'
              ? 'drive.tray.duplicate'
              : i.status === 'failed'
                ? 'drive.tray.failed'
                : i.status === 'cancelled'
                  ? 'drive.tray.cancelled'
                  : 'drive.tray.waiting',
        );
  return (
    <section
      className="drive-tray"
      aria-label={t('drive.tray.title')}
      data-folded={folded ? '' : undefined}
      data-leaving={leaving || undefined}
    >
      <header>
        <b>{t('drive.tray.title')}</b>
        <span className="meta" aria-live="polite">
          {checking
            ? t('drive.tray.checking', { done: checking.done, n: checking.total })
            : items.length
              ? t('drive.tray.progress', { done, n: items.length })
              : t.n('drive.tray.skippedCount', skipped.length)}
        </span>
        <button
          type="button"
          className="drive-icon-btn"
          aria-expanded={!folded}
          aria-label={t(folded ? 'drive.tray.expand' : 'drive.tray.collapse')}
          onClick={() => setFolded((f) => !f)}
        >
          <Chevron size={14} />
        </button>
        {!going && !checking && (
          <button
            type="button"
            className="drive-icon-btn"
            aria-label={t('common.close')}
            onClick={() => {
              clearDone();
              onClose();
            }}
          >
            <X size={14} />
          </button>
        )}
      </header>
      {!folded && (
        <>
          {checking && (
            <span
              className="drive-meter drive-tray-check"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={checking.total}
              aria-valuenow={checking.done}
            >
              <i style={{ transform: `scaleX(${checking.done / Math.max(1, checking.total)})` }} />
            </span>
          )}
          <ul>
            {skipped.map((s) => (
              <li key={`skip:${s.path}`} data-status={s.kind}>
                <span className="drive-tray-name" title={s.path}>
                  {s.path}
                </span>
                <span className="drive-tray-state">
                  {s.kind === 'duplicate' || s.kind === 'kept' ? (
                    s.sourceId ? (
                      <Link to={`/d/${s.sourceId}`} title={s.title ?? undefined}>
                        {t(s.kind === 'kept' ? 'drive.tray.kept' : 'drive.tray.already')}
                      </Link>
                    ) : (
                      t('drive.tray.already')
                    )
                  ) : s.kind === 'trash' ? (
                    t('drive.tray.inTrash')
                  ) : s.kind === 'repeated' ? (
                    t('drive.tray.repeated')
                  ) : (
                    t('drive.tray.unsupported')
                  )}
                </span>
                {s.kind === 'trash' && s.trashId && !restored.has(s.trashId) ? (
                  <button
                    type="button"
                    className="btn small quiet"
                    disabled={restoring === s.trashId}
                    onClick={() => void back(s.trashId!)}
                  >
                    {t('drive.restore')}
                  </button>
                ) : (
                  <span />
                )}
              </li>
            ))}
            {items.map((i) => (
              <li key={i.id} data-status={i.status}>
                <span className="drive-tray-name" title={i.path}>
                  {i.path}
                </span>
                <span className="drive-tray-state">{label(i)}</span>
                {i.status === 'sending' && (
                  <span
                    className="drive-meter"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round((i.loaded / Math.max(1, i.file.size)) * 100)}
                  >
                    <i style={{ transform: `scaleX(${i.loaded / Math.max(1, i.file.size)})` }} />
                  </span>
                )}
                {active(i) ? (
                  <button type="button" className="btn small quiet" onClick={() => cancel(i.id)}>
                    {t('drive.tray.cancel')}
                  </button>
                ) : (
                  i.status === 'failed' && (
                    <button type="button" className="btn small quiet" onClick={() => retry(i.id)}>
                      {t('drive.tray.retry')}
                    </button>
                  )
                )}
                {i.status === 'failed' && (i.error || i.errorKey) && (
                  <span className="drive-tray-why">{i.error ?? t(i.errorKey!, i.errorVars)}</span>
                )}
              </li>
            ))}
          </ul>
          <footer className="meta">
            {capped > 0 && <span>{t('drive.tray.capped', { n: capped })} </span>}
            {t('drive.tray.next')}
            {!going && done > 0 && (
              <button type="button" className="btn small quiet" onClick={clearDone}>
                {t('drive.tray.clear')}
              </button>
            )}
          </footer>
        </>
      )}
    </section>
  );
}
