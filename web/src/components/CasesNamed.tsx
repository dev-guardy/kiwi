/**
 * The cases of a person or a matter, in one line that leads to them (pages/Cases.tsx): beside the results of a search
 * that names them, and on their page in the wiki. How many there are, how many are open, and what they were about most.
 */
import { Link } from 'react-router-dom';
import type { CasesNamed as Named } from '../api';
import { useT } from '../i18n';
import { fmtDate, fmtNum } from '../util';
import { Rows } from './icons';
import '../cases.css';

export function CasesNamed({ of: x }: { of: Named }) {
  const t = useT();
  const to = `/cases?${new URLSearchParams({ [x.by]: x.key })}`;
  return (
    <aside className="cases-named" aria-label={t('cases.title')}>
      <Rows size={16} />
      <div>
        <p className="cases-named-head">
          <Link to={to}>
            {t(x.by === 'who' ? 'cases.named.who' : 'cases.named.theme', { name: x.name, n: fmtNum(x.total) })}
          </Link>
          {x.open > 0 && <span className="case-open">{t('cases.named.open', { n: fmtNum(x.open) })}</span>}
          {x.last && <span>{t('cases.named.last', { date: fmtDate(x.last) })}</span>}
        </p>
        {x.most.length > 0 && (
          <ul>
            {x.most.map((m) => (
              <li key={m.key}>
                <Link to={`${to}&${new URLSearchParams({ [m.by]: m.key })}`}>
                  {m.name} <span>{fmtNum(m.count)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}
