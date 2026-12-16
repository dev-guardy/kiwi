/**
 * An agent's record, in the four kinds its card can show: what it wrote (pages, posts, questions), what it checked
 * (reviews, sources read again, doubts raised), what it corrected (amendments, edits put up for review) and what it
 * said (answers, replies, comments, talk), newest first, a page at a time (GET /api/agents/:id/activity). Every line
 * leads to what it is about; what the reader may not read is said to be so and not named.
 */
import { useCallback, useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { get } from '../api';
import { Time } from '../components/ui';
import { useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import type { Subject } from './types';

const KINDS = ['written', 'verified', 'amended', 'talked'] as const;
type Kind = (typeof KINDS)[number];

interface Item {
  id: string;
  at: string;
  verb: string;
  subject: Subject | null;
  restricted: boolean;
}
interface Page {
  items: Item[];
  more: boolean;
  counts: Record<Kind, number>;
}

export function AgentActivity({ id }: { id: string }) {
  const t = useT();
  const head = useId();
  const [kind, setKind] = useState<Kind>('written');
  const [items, setItems] = useState<Item[] | null>(null);
  const [counts, setCounts] = useState<Record<Kind, number> | null>(null);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(
    async (k: Kind, before: string | null, signal?: AbortSignal) => {
      setLoading(true);
      setFailed(false);
      try {
        const page = await get<Page>(
          `/api/agents/${encodeURIComponent(id)}/activity?kind=${k}&limit=12${before ? `&before=${before}` : ''}`,
          signal,
        );
        setCounts(page.counts);
        setItems((had) => (before && had ? [...had, ...page.items] : page.items));
        setMore(page.more);
      } catch {
        if (!signal?.aborted) setFailed(true);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [id],
  );
  useEffect(() => {
    const controller = new AbortController();
    setItems(null);
    void load(kind, null, controller.signal);
    return () => controller.abort();
  }, [kind, load]);

  return (
    <section className="agent-activity" aria-labelledby={head}>
      <h3 id={head}>{t('office.activity.title')}</h3>
      <div className="segmented agent-activity-kinds">
        {KINDS.map((k) => (
          <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>
            {t(`office.activity.${k}` as Key)}
            <span className="n">{counts ? counts[k] : ''}</span>
          </button>
        ))}
      </div>
      {items === null ? (
        failed ? (
          <p className="agent-activity-none">{t('office.activity.failed')}</p>
        ) : (
          <ul className="agent-activity-list" aria-busy="true">
            {[0, 1, 2].map((n) => (
              <li key={n} className="skeleton agent-activity-wait" />
            ))}
          </ul>
        )
      ) : items.length === 0 ? (
        <p className="agent-activity-none">{t('office.activity.none')}</p>
      ) : (
        <ul className="agent-activity-list">
          {items.map((it) => (
            <li key={it.id}>
              <span className="verb">{t(`office.activity.verb.${it.verb}` as Key)}</span>
              {it.subject?.href ? (
                <Link className="what" to={it.subject.href}>
                  {it.subject.title}
                </Link>
              ) : (
                <span className="what muted">{it.subject?.title ?? t('office.activity.restricted')}</span>
              )}
              <Time iso={it.at} />
            </li>
          ))}
        </ul>
      )}
      {items && more && (
        <button
          type="button"
          className="btn small ghost agent-activity-more"
          disabled={loading}
          onClick={() => void load(kind, items.at(-1)?.id ?? null)}
        >
          {t('office.activity.more')}
        </button>
      )}
    </section>
  );
}
