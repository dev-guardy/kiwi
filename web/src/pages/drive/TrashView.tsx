/**
 * The trash: sources taken out of the drive, each with where it was, who put it here and when it goes
 * for good. Everything written from a source went when it was put here; restoring it hands its files
 * in again where it lay, and it is read and written up anew.
 */
import { useState } from 'react';
import { ApiError } from '../../api';
import { Doc } from '../../components/icons';
import { Empty, SkeletonRows, Time } from '../../components/ui';
import { useT } from '../../i18n';
import type { Read } from '../../reads';
import { fmtBytes } from '../../util';
import { kindName } from '../source/words';
import { type DriveCollection, restore, type Trash } from './model';

const DAY = 86_400_000;

export function TrashView({
  trash,
  cols,
  onChanged,
  onNote,
  onPurge,
}: {
  trash: Read<Trash>;
  cols: DriveCollection[];
  onChanged: () => void;
  onNote: (n: { text: string; tone?: 'error' }) => void;
  onPurge: (ids: string[]) => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState<string | null>(null);
  if (!trash.data) return trash.error ? <Empty title={t('drive.failed')} alert /> : <SkeletonRows rows={4} lead />;
  const { items, days } = trash.data;
  const back = async (id: string) => {
    setBusy(id);
    try {
      await restore(id);
      onNote({ text: t('drive.restored') });
      onChanged();
    } catch (e) {
      onNote({ text: e instanceof ApiError && e.status ? e.message : t('drive.error'), tone: 'error' });
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="drive-listing drive-trash">
      <div className="drive-trash-head">
        <p className="drive-about">{t('drive.trash.lead', { days })}</p>
        {items.length > 0 && (
          <button type="button" className="btn small danger" onClick={() => onPurge(items.map((i) => i.id))}>
            {t('drive.purge.all')}
          </button>
        )}
      </div>
      {items.length === 0 ? (
        <Empty title={t('drive.empty.trash')} />
      ) : (
        <table className="drive-table">
          <tbody>
            {items.map((i) => {
              const left = Math.max(0, Math.ceil((Date.parse(i.expires_at) - Date.now()) / DAY));
              const col = cols.find((c) => c.id === i.collection_id);
              const from = [col?.name, ...i.folder_path].filter(Boolean).join(' › ') || t('drive.trash.top');
              return (
                <tr key={i.id} className="drive-row">
                  <th scope="row" className="drive-c-name">
                    <span className="drive-name">
                      <Doc size={17} />
                      <span>{i.title}</span>
                    </span>
                    <span className="meta">
                      {[
                        kindName(t, i.doc_type),
                        i.issuer,
                        t('drive.trash.from', { path: from }),
                        i.pages ? t.n('drive.trash.pagesDown', i.pages) : '',
                        fmtBytes(i.bytes),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </th>
                  <td className="drive-c-date">
                    {i.by && <span className="meta">{i.by} · </span>}
                    <Time iso={i.trashed_at} />
                  </td>
                  <td className="drive-c-left">{t.n('drive.trash.left', left)}</td>
                  <td className="drive-c-actions">
                    <button
                      type="button"
                      className="btn small"
                      disabled={busy === i.id}
                      onClick={() => void back(i.id)}
                    >
                      {busy === i.id ? t('drive.restore.busy') : t('drive.restore')}
                    </button>
                    <button type="button" className="btn small quiet danger" onClick={() => onPurge([i.id])}>
                      {t('drive.purge')}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
