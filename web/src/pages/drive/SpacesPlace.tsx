/**
 * People's spaces in the drive, for whoever runs the wiki: one place that holds them all, however many there come to
 * be, apart from the collections, since nothing in one is part of the wiki. Each opens at its own files. Giving one
 * another owner and taking one away are done in the console (admin/Spaces.tsx).
 */
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Folder, Search, Users } from '../../components/icons';
import { Pager } from '../../components/Pager';
import { Empty, SkeletonRows, Time } from '../../components/ui';
import { type Key, useT } from '../../i18n';
import { Sliding } from '../../motion';
import { useRead } from '../../reads';
import type { DocumentsWant } from '../../routes';
import { spaceAddress } from '../../space';
import { TYPING_PAUSE_MS, typedSoFar } from '../../typing';
import { fmtBytes, fmtNum } from '../../util';
import { FolderGlyph } from './glyphs';

interface Directory {
  spaces: Array<{
    id: string;
    name: string;
    description: string;
    used_at: string;
    owners: Array<{ name: string }>;
    members: number;
    files: number;
    bytes: number;
  }>;
  total: number;
  page: number;
  size: number;
  may_enter: boolean;
}

type Order = 'used' | 'name' | 'size';
const ORDERS: Array<[Order, Key]> = [
  ['used', 'drive.spaces.used'],
  ['name', 'drive.spaces.name'],
  ['size', 'drive.spaces.size'],
];

export function SpacesPlace({
  want,
  go,
  openRail,
}: {
  want: DocumentsWant;
  go: (change: Partial<DocumentsWant>, replace?: boolean) => void;
  /** Shows the drive's places where they are not beside this one. */
  openRail?: () => void;
}) {
  const t = useT();
  const [order, setOrder] = useState<Order>('used');
  const ask = new URLSearchParams({ sort: order, page: String(want.page), ...(want.q ? { q: want.q } : {}) });
  const { data, error } = useRead<Directory>(`/api/admin/spaces?${ask}`, { keep: true });
  const [typed, setTyped] = useState(want.q);
  const sent = useRef(want.q);
  useEffect(() => {
    if (want.q === sent.current) return;
    sent.current = want.q;
    setTyped(want.q);
  }, [want.q]);
  useEffect(() => {
    const wanted = typedSoFar(typed);
    if (wanted === want.q) return;
    const timer = setTimeout(() => {
      sent.current = wanted;
      go({ q: wanted }, true);
    }, TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [typed, want.q, go]);
  const pages = data ? Math.ceil(data.total / data.size) : 0;

  return (
    <section className="drive-main" aria-labelledby="drive-title">
      <header className="drive-head">
        <div className="drive-title">
          <h1 id="drive-title">
            <span className="drive-title-icon" aria-hidden>
              <Users size={22} />
            </span>
            <span>{t('spaces.title')}</span>
          </h1>
          <span className="docs-n" aria-hidden>
            {data ? fmtNum(data.total) : ''}
          </span>
          <div className="drive-actions">
            <Link className="btn small" to="/admin?tab=spaces">
              {t('drive.groups.manage')}
            </Link>
          </div>
        </div>
        <p className="drive-about">{t('drive.spaces.lead')}</p>
        <div className="drive-bar">
          {openRail && (
            <button type="button" className="btn small" onClick={openRail}>
              <Folder size={15} /> {t('drive.tree.open')}
            </button>
          )}
          <label className="field docs-find drive-find">
            <Search size={15} />
            <input
              type="search"
              name="q"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={t('drive.spaces.find')}
              aria-label={t('drive.spaces.find')}
            />
          </label>
          <Sliding className="segmented" role="group" aria-label={t('docs.sort')}>
            {ORDERS.map(([id, label]) => (
              <button key={id} type="button" aria-pressed={order === id} onClick={() => setOrder(id)}>
                {t(label)}
              </button>
            ))}
          </Sliding>
        </div>
      </header>
      {!data ? (
        error ? (
          <Empty title={t('drive.failed')} alert />
        ) : (
          <SkeletonRows rows={4} lead />
        )
      ) : data.spaces.length === 0 ? (
        <Empty title={t(want.q ? 'drive.noMatch' : 'drive.spaces.none')} />
      ) : (
        <div className="drive-listing">
          <table className="drive-table">
            <thead>
              <tr>
                <th scope="col">{t('drive.col.name')}</th>
                <th scope="col">{t('drive.spaces.files')}</th>
                <th scope="col">{t('drive.spaces.used')}</th>
              </tr>
            </thead>
            <tbody>
              {data.spaces.map((s) => (
                <tr key={s.id} className="drive-row" data-kind="folder">
                  <th scope="row" className="drive-c-name">
                    <span className="drive-name">
                      <FolderGlyph kind="plain" size={22} />
                      {data.may_enter ? <a href={spaceAddress(s.id, '/docs')}>{s.name}</a> : <span>{s.name}</span>}
                    </span>
                    <span className="meta">
                      {[
                        s.owners.map((o) => o.name).join(', ') || t('drive.spaces.ownerless'),
                        t.n('spaces.members', s.members),
                        s.description,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </th>
                  <td className="drive-c-date">
                    {fmtNum(s.files)}
                    {s.bytes > 0 && <span className="meta"> · {fmtBytes(s.bytes)}</span>}
                  </td>
                  <td className="drive-c-date">
                    <Time iso={s.used_at} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && (
        <Pager page={want.page} pages={pages} onPage={(n) => go({ page: n })} label={t('drive.spaces.pager')} />
      )}
    </section>
  );
}
