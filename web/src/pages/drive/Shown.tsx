/**
 * Whether originals are shown, in the drive: asked before files dropped here are sent, and changed later for sources
 * that are here (pages/upload/shown.tsx holds the choice itself and what it means).
 */
import { type FormEvent, useState } from 'react';
import { Upload } from '../../components/icons';
import { useT } from '../../i18n';
import { fmtBytes } from '../../util';
import type { Picking } from '../upload/pick';
import { ShownChoice, useShown } from '../upload/shown';
import { Frame, message } from './Dialogs';
import type { Target } from './dnd';
import { show } from './model';

const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/**
 * Files dropped or chosen, before they are sent: what they are, where they go, and whether they may be shown. It opens on
 * that choice: Space changes it, Enter sends.
 */
export function SendDialog({
  picking,
  target,
  onClose,
  onSend,
}: {
  picking: Picking;
  target: Target;
  onClose: () => void;
  onSend: (shown: boolean) => void;
}) {
  const t = useT();
  const [shown, setShown] = useShown();
  const n = picking.picked.length;
  const bytes = picking.picked.reduce((a, p) => a + p.file.size, 0);
  return (
    <Frame
      id="drive-send-title"
      // Into the top of the agents' tree means handed in: it waits among the unsorted until they file it.
      title={t('drive.send.title', {
        place: target.area === 'tree' && !target.folder ? t('drive.inbox') : target.name,
      })}
      busy={false}
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        onSend(shown);
      }}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary">
            <Upload size={15} /> {t.n('drive.send.go', n)}
          </button>
        </>
      }
    >
      <p className="drive-dialog-lead drive-send-what">
        <b>{nameOf(picking.picked[0]!.path)}</b>
        <span>{[n > 1 ? t.n('drive.send.more', n - 1) : '', fmtBytes(bytes)].filter(Boolean).join(' · ')}</span>
      </p>
      <ShownChoice shown={shown} onChange={setShown} />
    </Frame>
  );
}

/** Sources whose being shown is changed, and whether each is now. */
export interface Showing {
  ids: string[];
  titles: string[];
  now: boolean[];
}

export function ShownDialog({
  what,
  onClose,
  onDone,
}: {
  what: Showing;
  onClose: () => void;
  onDone: (shown: boolean, result: { changed: number; articles: number }) => void;
}) {
  const t = useT();
  const mixed = what.now.some((s) => s !== what.now[0]);
  const start = what.now.every(Boolean);
  const [shown, setShown] = useState(start);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      onDone(shown, await show(what.ids, shown));
    } catch (err) {
      setError(message(err, t('drive.error')));
      setBusy(false);
    }
  };
  return (
    <Frame
      id="drive-shown-title"
      title={what.titles.length === 1 ? what.titles[0]! : t.n('drive.security.sources', what.titles.length)}
      busy={busy}
      onClose={onClose}
      onSubmit={(e) => void submit(e)}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={busy || (!mixed && shown === start)}>
            {busy ? t('drive.security.busy') : t('drive.security.apply')}
          </button>
        </>
      }
    >
      {mixed && <p className="drive-dialog-note">{t('drive.shown.mixed')}</p>}
      <ShownChoice shown={shown} onChange={setShown} disabled={busy} />
      <p className="drive-dialog-note" data-tone="quiet" role="note" aria-live="polite">
        {t(shown ? 'drive.shown.opening' : 'drive.shown.closing')}
      </p>
      {error && (
        <div className="banner" role="alert">
          {error}
        </div>
      )}
    </Frame>
  );
}
