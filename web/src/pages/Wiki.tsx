import { useEffect, useId, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { get } from '../api';
import { KiwiSearching } from '../components/brand';
import { SearchBox } from '../components/SearchBox';
import { Rich, useT } from '../i18n';

/** /w/<title> opens the article that answers to that name, if the reader may open one. */
export function WikiRedirect() {
  const { title = '' } = useParams();
  const t = useT();
  const searchId = useId();
  const [state, setState] = useState<{ id?: string; missing?: boolean }>({});
  useEffect(() => {
    const controller = new AbortController();
    setState({});
    get<{ id: string }>(`/api/wiki?title=${encodeURIComponent(title)}`, controller.signal)
      .then((r) => {
        if (!controller.signal.aborted) setState({ id: r.id });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ missing: true });
      });
    return () => controller.abort();
  }, [title]);
  if (state.id) return <Navigate to={`/a/${state.id}`} replace />;
  if (!state.missing) return null;
  // As a missing address is shown (NotFound.tsx): the name, what may be why, and the search for it in reach.
  return (
    <div className="page page-narrow not-found">
      <KiwiSearching width={148} />
      <h1>{t('wiki.missing.title', { title })}</h1>
      <p className="sub">
        <Rich
          text={t('wiki.missing.body')}
          parts={{ a: (s) => <Link to={`/search?q=${encodeURIComponent(title)}`}>{s}</Link> }}
        />
      </p>
      <div className="not-found-search">
        <label htmlFor={searchId}>{t('notFound.search')}</label>
        <SearchBox large inputId={searchId} initial={title} />
      </div>
    </div>
  );
}
