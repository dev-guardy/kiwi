/**
 * A person's spaces (`/spaces`): the wikis of their own they made or were asked into, each with where its files stand,
 * and the ones they took away while those can still be put back. A space is opened by loading its address: it is a
 * place of its own, with its own search and pages (space.ts).
 */
import { useEffect, useState } from 'react';
import { ApiError } from '../api';
import { Files as FilesIcon, Plus, Users } from '../components/icons';
import { Empty, SkeletonRows, Time } from '../components/ui';
import { type Key, useT } from '../i18n';
import { useRead } from '../reads';
import { SPACES_READ } from '../routes';
import { spaceAddress } from '../space';
import { fmtNum } from '../util';
import { every } from '../visible';
import { ConfirmDialog } from './drive/Dialogs';
import { AboutDialog } from './spaces/About';
import { endSpace, restoreSpace, type SpaceList } from './spaces/model';
import { countWords } from './spaces/words';
import '../social.css';
import '../spaces.css';

const DAY = 86_400_000;

export function SpacesPage() {
  const t = useT();
  const { data, error, reload } = useRead<SpaceList>(SPACES_READ, { keep: true });
  const [making, setMaking] = useState(false);
  useEffect(() => {
    document.title = `${t('spaces.title')} · KiWi`;
  }, [t]);
  const busy = data?.spaces.some((s) => s.count.waiting + s.count.reading > 0);
  useEffect(() => (busy ? every(5000, () => void reload()) : undefined), [busy, reload]);
  const add = data?.may_make && (
    <button type="button" className="btn primary" onClick={() => setMaking(true)}>
      <Plus size={15} /> {t('spaces.new')}
    </button>
  );
  return (
    <div className="wiki-home">
      <header className="place-head">
        <div className="place-title">
          <h1>{t('spaces.title')}</h1>
          <p className="place-sub">{t('spaces.tagline')}</p>
        </div>
        {data && data.spaces.length > 0 && add}
      </header>
      <div className="spaces-body">
        {!data ? (
          error ? (
            <Empty title={t('spaces.failed')} alert />
          ) : (
            <SkeletonRows rows={3} />
          )
        ) : data.spaces.length === 0 ? (
          <Empty title={t('spaces.none')} action={add || undefined}>
            {t(data.may_make ? 'spaces.none.make' : 'spaces.none.asked')}
          </Empty>
        ) : (
          <section className="tile" aria-label={t('spaces.title')}>
            <ul className="tile-rows">
              {data.spaces.map((s) => (
                <li key={s.id} className="space-row">
                  <div className="space-row-main">
                    <h2>
                      <a href={spaceAddress(s.id)}>{s.name}</a>
                    </h2>
                    {s.description && <p className="space-row-about">{s.description}</p>}
                  </div>
                  <ul className="space-row-facts">
                    {(s.fresh ?? 0) > 0 && <li className="space-row-fresh">{t.n('spaces.fresh', s.fresh!)}</li>}
                    <li>
                      <FilesIcon size={14} /> {countWords(t, s.count)}
                    </li>
                    <li>
                      <Users size={14} /> {t.n('spaces.members', s.members)}
                    </li>
                    <li>{t(`spaces.role.${s.role}` as Key)}</li>
                  </ul>
                </li>
              ))}
            </ul>
          </section>
        )}
        {data && data.removed.length > 0 && <Removed list={data} onChanged={() => void reload()} />}
        {data?.admins_read && data.spaces.length > 0 && <p className="spaces-note">{t('spaces.adminsRead')}</p>}
      </div>
      {making && (
        <AboutDialog
          onClose={() => setMaking(false)}
          onDone={(made) => window.location.assign(spaceAddress(made.id))}
        />
      )}
    </div>
  );
}

/** Taken away, and kept as long as the trash keeps things. */
function Removed({ list, onChanged }: { list: SpaceList; onChanged: () => void }) {
  const t = useT();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [ending, setEnding] = useState<{ id: string; name: string } | null>(null);
  // Going for good takes the server a while, file by file; to the person it is gone.
  const [ended, setEnded] = useState<ReadonlySet<string>>(new Set());
  const removed = list.removed.filter((s) => !ended.has(s.id));
  const act = async (id: string, run: () => Promise<unknown>) => {
    setBusy(id);
    setError('');
    try {
      await run();
      onChanged();
      return true;
    } catch (e) {
      setError(e instanceof ApiError && e.status ? e.message : t('spaces.error'));
      return false;
    } finally {
      setBusy(null);
    }
  };
  if (removed.length === 0) return null;
  return (
    <section className="tile" aria-labelledby="spaces-removed">
      <div className="tile-bar">
        <h2 id="spaces-removed">
          {t('spaces.removed')} <span className="count">{fmtNum(removed.length)}</span>
        </h2>
      </div>
      {error && (
        <p className="form-error space-error" role="alert">
          {error}
        </p>
      )}
      <ul className="tile-rows">
        {removed.map((s) => {
          const left = Math.max(0, Math.ceil((Date.parse(s.removed_at!) + list.trash_days * DAY - Date.now()) / DAY));
          return (
            <li key={s.id} className="space-row removed">
              <div className="space-row-main">
                <b>{s.name}</b>
                <p className="space-row-about">
                  <Time iso={s.removed_at} /> · {t.n('drive.trash.left', left)}
                </p>
              </div>
              <div className="space-row-acts">
                <button
                  type="button"
                  className="btn small"
                  disabled={busy === s.id}
                  onClick={() => void act(s.id, () => restoreSpace(s.id))}
                >
                  {t('drive.restore')}
                </button>
                <button
                  type="button"
                  className="btn small quiet danger"
                  disabled={busy === s.id}
                  onClick={() => setEnding(s)}
                >
                  {t('drive.purge')}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {ending && (
        <ConfirmDialog
          title={t('spaces.end.title')}
          body={t('spaces.end.body', { name: ending.name })}
          confirm={t('drive.purge')}
          danger
          onClose={() => setEnding(null)}
          onConfirm={() => {
            const { id } = ending;
            setEnding(null);
            void act(id, () => endSpace(id)).then((ok) => ok && setEnded((now) => new Set([...now, id])));
          }}
        />
      )}
    </section>
  );
}
