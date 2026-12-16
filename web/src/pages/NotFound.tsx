import { useEffect, useId } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useSession } from '../app';
import { KiwiSearching } from '../components/brand';
import { SearchBox } from '../components/SearchBox';
import { Rich, useT } from '../i18n';

/**
 * An address the app has no page for. It says so, names what was asked for, and offers the
 * ways on: a search, the list of documents, what changed lately. (Until the server answers
 * such addresses with a 404 itself, search engines are told not to keep the page.)
 */
export function NotFoundPage() {
  const t = useT();
  const { user } = useSession();
  const { pathname } = useLocation();
  const searchId = useId();
  useEffect(() => {
    document.title = `${t('notFound.title')} · KiWi`;
    const robots = document.createElement('meta');
    robots.name = 'robots';
    robots.content = 'noindex';
    document.head.append(robots);
    return () => robots.remove();
  }, [t]);
  let asked = pathname;
  try {
    asked = decodeURIComponent(pathname);
  } catch {
    /* not a well-formed address: shown as typed */
  }
  return (
    <div className="page page-narrow not-found">
      <KiwiSearching width={148} />
      <h1>{t('notFound.title')}</h1>
      <p className="sub">
        <Rich
          text={t('notFound.body')}
          vars={{ path: asked.length > 80 ? `${asked.slice(0, 80)}…` : asked }}
          parts={{ b: (s) => <b>{s}</b> }}
        />
      </p>
      <div className="not-found-search">
        <label htmlFor={searchId}>{t('notFound.search')}</label>
        <SearchBox large inputId={searchId} />
      </div>
      <nav className="not-found-links" aria-label={t('notFound.links')}>
        {user?.is_admin && <Link to="/docs">{t('notFound.docs')}</Link>}
        <Link to="/recent">{t('notFound.recent')}</Link>
        <Link to="/">{t('notFound.home')}</Link>
      </nav>
    </div>
  );
}
