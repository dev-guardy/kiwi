/**
 * How a source stands to the others by what they say of one another: the sources it cites, those that cite it, and what
 * it cites that the wiki does not hold (server: search/linked.ts). In a reader's source page under a button, in the
 * administrators' beside the relations.
 */
import { Link } from 'react-router-dom';
import type { SourceCitations } from '../../api';
import { Files } from '../../components/icons';
import { useT } from '../../i18n';

/** Sources named in a list before the rest are counted. */
const NAMED = 12;

export const citationCount = (c: SourceCitations | undefined) =>
  c ? c.cites.length + c.cited_by.length + c.elsewhere.length : 0;

export function CitationLists({ of: c, onOpen }: { of: SourceCitations; onOpen?: () => void }) {
  const t = useT();
  const held = [
    ['doc.cites.to', c.cites],
    ['doc.cites.from', c.cited_by],
  ] as const;
  return (
    <div className="cites">
      {held.map(
        ([name, list]) =>
          list.length > 0 && (
            <section key={name}>
              <h3>{t(name)}</h3>
              <ul>
                {list.map((s) => (
                  <li key={s.document_id}>
                    <Link to={`/d/${s.document_id}`} onClick={onOpen}>
                      <Files size={14} />
                      <span className="cites-name">{s.title}</span>
                      <span className="cites-n">{t.n('doc.cites.places', s.passages)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ),
      )}
      {c.elsewhere.length > 0 && (
        <section>
          <h3>{t('doc.cites.elsewhere')}</h3>
          <ul className="cites-missing">
            {c.elsewhere.slice(0, NAMED).map((s) => (
              <li key={s.name}>
                <span className="cites-name">{s.name}</span>
                <span className="cites-n">{t.n('doc.cites.places', s.passages)}</span>
              </li>
            ))}
          </ul>
          {c.elsewhere.length > NAMED && (
            <p className="cites-rest">{t('search.more.rest', { n: c.elsewhere.length - NAMED })}</p>
          )}
        </section>
      )}
    </div>
  );
}
