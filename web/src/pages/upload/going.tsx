/**
 * A file on its way to the server: how much of it has gone, or why it did not go. Once the server has it, its row in
 * the list of what was uploaded (processing.tsx) says the rest; what stays here is what that list cannot say: a file
 * that was here already, one that was refused, an archive of which not everything was taken in.
 */
import { Link } from 'react-router-dom';
import type { Pipeline } from '../../api';
import { useT } from '../../i18n';
import { fmtBytes, fmtNum } from '../../util';
import { FileGlyph } from '../drive/glyphs';
import { folderOf } from './pick';
import { active, cancel, forget, retry, type Sending, type SentMember } from './sending';

type PipelineFile = Pipeline['files'][number];

/** Inside a ZIP or a mail, what was not taken in: a file refused, or one that was here already. */
const leftOut = (s: Sending): SentMember[] => (s.members ?? []).filter((m) => !m.ok || m.duplicate);

/** Whether a sent file still has something to say that its own row does not. */
export const stillTold = (s: Sending, stored: ReadonlyMap<string, PipelineFile>): boolean =>
  s.status !== 'sent' || leftOut(s).length > 0 || !s.versionId || !stored.has(s.versionId);

export const extOf = (name: string) => (name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '');

export function Meter({ share, label }: { share: number; label: string }) {
  const pct = Math.max(0, Math.min(100, Math.round(share * 100)));
  return (
    <span
      className="up-meter"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
    >
      <i style={{ transform: `scaleX(${pct / 100})` }} />
    </span>
  );
}

export function GoingRow({ s, f, onGone }: { s: Sending; f: PipelineFile | undefined; onGone: () => void }) {
  const t = useT();
  const name = s.file.name;
  const why = s.error ?? (s.errorKey ? t(s.errorKey, s.errorVars) : '');
  const members = s.members ?? [];
  const out = leftOut(s);
  // What goes over the wire is the file and the form around it, so a small file can count past its own size.
  const share = s.file.size ? Math.min(1, s.loaded / s.file.size) : 1;
  let state: string;
  if (s.status === 'sending') state = t('files.send.sending', { pct: Math.round(share * 100) });
  else if (s.status === 'sent')
    state = members.length
      ? t.n('files.send.inside', members.length, { taken: fmtNum(members.length - out.length) })
      : t('files.send.done');
  else state = t(`files.send.${s.status}`);
  return (
    <li
      className="file-row"
      data-state={s.status === 'sending' ? 'reading' : s.status === 'failed' ? 'failed' : s.status}
    >
      <FileGlyph format={extOf(name)} size={30} />
      <div className="file-row-main">
        <h3>{f?.document_id ? <Link to={`/d/${f.document_id}`}>{name}</Link> : name}</h3>
        <p className="file-row-facts">
          {[folderOf(s.path), fmtBytes(s.file.size), s.collection.name, s.shown === false ? t('drive.shown.mark') : '']
            .filter(Boolean)
            .map((fact) => (
              <span key={fact}>{fact}</span>
            ))}
        </p>
        {why && <p className="file-row-why">{why}</p>}
        {out.length > 0 && (
          <details className="up-members">
            <summary>{t.n('files.send.leftOut', out.length)}</summary>
            <ul>
              {out.map((m, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a ZIP or a mail can send two members of one name; the list is drawn whole, and a row holds no state
                <li key={`${m.filename}:${i}`}>
                  <span className="up-member-name">{m.filename}</span>
                  <span className="up-member-notes">{m.ok ? t('files.send.duplicate') : m.error}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
      <div className="file-row-side">
        {s.status === 'sending' && <Meter share={share} label={t('files.send.progressLabel', { name })} />}
        <span className="file-row-state">{state}</span>
        {active(s) ? (
          <button
            type="button"
            className="btn small ghost"
            onClick={() => cancel(s.id)}
            aria-label={t('files.send.cancelLabel', { name })}
          >
            {t('files.send.cancel')}
          </button>
        ) : (
          <>
            {(s.status === 'failed' || s.status === 'cancelled') && (
              <button
                type="button"
                className="btn small"
                onClick={() => retry(s.id)}
                aria-label={t('files.send.retryLabel', { name })}
              >
                {t('files.send.retry')}
              </button>
            )}
            <button
              type="button"
              className="btn small ghost"
              onClick={() => {
                forget(s.id);
                onGone();
              }}
              aria-label={t('files.send.forgetLabel', { name })}
            >
              {t('files.send.forget')}
            </button>
          </>
        )}
      </div>
    </li>
  );
}
