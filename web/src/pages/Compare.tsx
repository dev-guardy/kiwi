import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { Comparison as Versions } from '../api';
import { comparePassages, differs } from '../compare-text';
import { Comparison, DiffHeads, useOneColumn } from '../components/TextDiff';
import { Empty, SkeletonRows } from '../components/ui';
import { useT } from '../i18n';
import { useRead } from '../reads';
import { fmtDate } from '../util';

/** A version as the server names it: its date and its number ("2026.09.01 제117호"), or nothing. */
const named = (v: { issued: string | null; rule_no: string | null }) =>
  [fmtDate(v.issued), v.rule_no].filter(Boolean).join(' ');

/**
 * A source's version against the one before it (an amendment's old and new text), passage by
 * passage as the server paired them and sentence by sentence within each (compare-text.ts). The
 * source's name is the title; the two versions head the columns, each a way to that version.
 */
export function ComparePage() {
  const t = useT();
  const { id = '', versionId = '' } = useParams();
  const { data: cmp, error: missing, reload } = useRead<Versions>(`/api/versions/${versionId}/compare`);
  const [onlyChanged, setOnlyChanged] = useState(true);
  const one = useOneColumn();
  const title = cmp?.document.title;
  useEffect(() => {
    if (title) document.title = `${t('compare.tabTitle', { title })} · KiWi`;
  }, [title, t]);
  const sections = useMemo(() => (cmp?.previous ? comparePassages(cmp.rows) : null), [cmp]);
  if (missing)
    return (
      <div className="page cmp">
        <Empty
          alert
          title={t('compare.missing')}
          action={
            <button type="button" className="btn" onClick={() => void reload()}>
              {t('common.retry')}
            </button>
          }
        />
      </div>
    );
  if (!cmp)
    return (
      <div className="page wide td-page" role="progressbar" aria-busy="true" aria-label={t('common.loadingLabel')}>
        <div className="skeleton cmp-wait-title" />
        <div className="skeleton td-wait-sub" />
        <SkeletonRows rows={6} />
      </div>
    );
  const counts = (
    [
      ['compare.n.modified', cmp.counts.modified],
      ['compare.n.added', cmp.counts.added],
      ['compare.n.removed', cmp.counts.removed],
    ] as const
  ).filter(([, n]) => n > 0);
  const version = (v: { id: string; issued: string | null; rule_no: string | null }, side: 'before' | 'after') => (
    <div className="td-head-line">
      <span className="td-side">{t(side === 'before' ? 'compare.before' : 'compare.after')}</span>
      <Link className="td-ed" to={`/d/${id}?version=${v.id}`}>
        {named(v) || t('doc.versions.show')}
      </Link>
    </div>
  );
  return (
    <div className="page wide td-page">
      <h1>{cmp.document.title}</h1>
      <div className="td-sub">
        <span>{t('compare.title')}</span>
        {counts.map(([key, n]) => (
          <span key={key} className={`chip ${key.split('.').at(-1)}`}>
            {t.n(key, n)}
          </span>
        ))}
        <Link className="td-all" to={`/d/${id}?view=versions`}>
          {t('compare.all')}
        </Link>
        {cmp.previous && (
          <label className="cmp-only">
            <input type="checkbox" checked={onlyChanged} onChange={(e) => setOnlyChanged(e.target.checked)} />
            {t('compare.onlyChanged')}
          </label>
        )}
      </div>
      {!cmp.previous || !sections ? (
        <Empty title={t('compare.first')} />
      ) : (
        <>
          <DiffHeads one={one} old={version(cmp.previous, 'before')} new={version(cmp.version, 'after')} />
          {!differs(sections) && <Empty title={t('compare.noChanges')} />}
          <Comparison
            key={cmp.version.id}
            sections={sections}
            fold={onlyChanged ? 'sections' : 'none'}
            one={one}
            count="passages"
          />
        </>
      )}
    </div>
  );
}
