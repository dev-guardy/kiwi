import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Badge, Time } from '../components/ui';
import { useT } from '../i18n';
import { fmtNum } from '../util';
import type { EditedPage } from './api';
import { Empty, FilterTabs, LoadError, RowMenu, SectionHead, TableFrame, useLoad, WaitRows } from './ui';

type Show = 'all' | 'check' | 'hold';

const needsCheck = (p: EditedPage) => p.stale > 0 || p.hold;

/** Pages that hold lines written by people; the ones a person should look at come first. */
export function EditedTab() {
  const t = useT();
  const navigate = useNavigate();
  const { data, error, reload } = useLoad<{ pages: EditedPage[] }>('/api/admin/edited');
  const [show, setShow] = useState<Show>('all');

  const pages = data?.pages ?? [];
  const rows = useMemo(
    () => pages.filter((p) => show === 'all' || (show === 'check' ? needsCheck(p) : p.hold)),
    [pages, show],
  );

  return (
    <section aria-labelledby="adm-edited-title">
      <SectionHead id="adm-edited-title" title={t('admin.tab.edited')} sub={t('admin.edited.sub')} />
      <div className="adm-bar">
        <FilterTabs
          label={t('admin.view')}
          value={show}
          onChange={setShow}
          options={[
            { id: 'all', label: t('admin.edited.tab.all'), n: data ? pages.length : null },
            {
              id: 'check',
              label: t('admin.edited.tab.check'),
              n: data ? pages.filter(needsCheck).length : null,
              tone: 'accent',
            },
            { id: 'hold', label: t('admin.edited.tab.hold'), n: data ? pages.filter((p) => p.hold).length : null },
          ]}
        />
      </div>

      {error && !data ? (
        <LoadError text={error} onRetry={() => void reload()} />
      ) : data && pages.length === 0 ? (
        <Empty title={t('edit.review_none')} />
      ) : data && rows.length === 0 ? (
        <Empty title={show === 'check' ? t('admin.edited.none.check') : t('admin.edited.none.hold')} />
      ) : (
        <TableFrame label={t('admin.tab.edited')}>
          <table className="adm-table">
            <thead>
              <tr>
                <th scope="col">{t('admin.edited.col.page')}</th>
                <th scope="col">{t('admin.edited.col.edited')}</th>
                <th scope="col" className="num" title={t('admin.edited.col.lines.hint')}>
                  {t('admin.edited.col.lines')}
                </th>
                <th scope="col" className="num" title={t('admin.edited.col.stale.hint')}>
                  {t('admin.edited.col.stale')}
                </th>
                <th scope="col" title={t('admin.edited.col.hold.hint')}>
                  {t('admin.edited.col.hold')}
                </th>
                <th scope="col">
                  <span className="sr-only">{t('common.edit')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {!data ? (
                <WaitRows cols={6} rows={3} />
              ) : (
                rows.map((p) => (
                  <tr key={p.id}>
                    <th scope="row" className="name">
                      <Link to={`/a/${p.id}`}>{p.title}</Link>
                    </th>
                    <td>
                      <span className={p.edited_by ? '' : 'adm-muted'}>{p.edited_by ?? t('admin.edited.byGone')}</span>
                      {p.edited_at && (
                        <span className="adm-cell-sub">
                          <Time iso={p.edited_at} />
                          {p.edited_seq != null && <span>r{p.edited_seq}</span>}
                        </span>
                      )}
                    </td>
                    <td className="num">{fmtNum(p.lines)}</td>
                    <td className={`num${p.stale > 0 ? ' bad' : ' zero'}`}>{fmtNum(p.stale)}</td>
                    <td>{p.hold && <Badge tone="warn">{t('admin.edited.hold')}</Badge>}</td>
                    <td className="adm-cell-action">
                      <span className="adm-row-actions">
                        <Link
                          className="btn small adm-row-btn"
                          to={`/a/${p.id}/edit`}
                          aria-label={t('admin.edited.editNamed', { title: p.title })}
                        >
                          {t('common.edit')}
                        </Link>
                        <RowMenu
                          label={t('admin.moreNamed', { name: p.title })}
                          items={[
                            {
                              label: t('admin.edited.history'),
                              onSelect: () => navigate(`/a/${p.id}/history?by=people`),
                            },
                          ]}
                        />
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </TableFrame>
      )}
      {data && pages.length > 0 && <p className="adm-hint">{t('admin.edited.hint')}</p>}
    </section>
  );
}
