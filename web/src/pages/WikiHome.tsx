/**
 * The wiki's front door, laid out as the blog's front page is (pages/Blog.tsx), so that the two read as one site.
 * Across the top, the pages written across sources, as cards. Then the sources, a row each, the one an agent wrote
 * last first: what kind of source it is and who issued it, its name, a line of what it says, and the agent who wrote
 * its page last with when. Down the right side the kinds of source (each narrows the list, `?kind=`), the concepts,
 * what is read most and what changed lately. The server writes the same page first (server/src/api/app-markup.ts,
 * wikiFrontHtml).
 */
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { articlePath, postPath } from '../address';
import { AgentLink } from '../agentLink';
import { type EventRow, get } from '../api';
import { AgentAvatar } from '../components/social';
import { KeepJoined, Restricted, Time } from '../components/ui';
import { useT } from '../i18n';
import { useRead } from '../reads';
import { wikiRead } from '../routes';
import { DOC_TYPES, fmtNum, pageKindLabel } from '../util';
import { kindName } from './source/words';
import '../social.css';

interface Source {
  id: string;
  title: string;
  /** Null where the source is not shown: the page is the wiki's own. */
  document_id: string | null;
  issuer: string | null;
  rule_no: string | null;
  kinds: string[];
  pages: number;
  updated_at: string;
  summary: string | null;
  editor: { id: string; name: string } | null;
  edited_at: string;
  restricted?: boolean;
}
/** Some of the sources, and where the next ones begin; null at the end. */
interface Sources {
  sources: Source[];
  next: number | null;
}
interface WikiFront extends Sources {
  /** The kind the list is narrowed to; null for all, also where the address names a kind nobody has. */
  kind: string | null;
  /** How many the list holds. */
  total: number;
  kinds: Array<{ kind: string; n: number }>;
  concepts: Array<{ id: string; title: string; inlinks: number }>;
  across: Array<{
    id: string;
    title: string;
    page_kind: string | null;
    sources: number;
    updated_at: string;
    summary: string | null;
    restricted?: boolean;
  }>;
  counts: { sources: number; pages: number; concepts: number };
}

/** What changed lately, each page once: a page changed twice in a row is one line (server views.ts, latestChanges). */
export const WIKI_CHANGES = '/api/events?show=changes&limit=8&distinct=1';

export function WikiHomePage() {
  const t = useT();
  const [params] = useSearchParams();
  // Another kind keeps the page as it is until its own list is here.
  const { data: front, stale } = useRead<WikiFront>(wikiRead(params), { keep: true });
  const changes = useRead<{ events: EventRow[] }>(WIKI_CHANGES);
  const popular = useRead<{ pages: Array<{ id: string; title: string; short_title: string; context: string | null }> }>(
    '/api/popular?limit=8&of=wiki',
  );
  const kindWord = (k: string) => (k === 'other' ? t('wiki.other') : DOC_TYPES[k] ? t(DOC_TYPES[k]!) : k);
  const kind = front?.kind ?? '';
  const more = useMore(front);
  const heading = kind ? kindWord(kind) : t('wiki.title');
  useEffect(() => {
    document.title = `${heading} · KiWi`;
  }, [heading]);
  return (
    <div className="wiki-home">
      <header className="place-head">
        <div className="place-title">
          <h1>{t('wiki.title')}</h1>
          <p className="place-sub">{t('wiki.tagline')}</p>
        </div>
        {front && (
          <dl className="stat-row" aria-label={t('wiki.counts', front.counts)}>
            <div>
              <dt>{t('wiki.stat.sources')}</dt>
              <dd>{fmtNum(front.counts.sources)}</dd>
            </div>
            <div>
              <dt>{t('wiki.stat.pages')}</dt>
              <dd>{fmtNum(front.counts.pages)}</dd>
            </div>
            <div>
              <dt>{t('wiki.stat.concepts')}</dt>
              <dd>{fmtNum(front.counts.concepts)}</dd>
            </div>
          </dl>
        )}
      </header>

      {front && front.across.length > 0 && <Across pages={front.across} />}

      <div className="wiki-body">
        <div className="wiki-main">
          <Kinds across front={front} />
          <section className="wiki-list" aria-labelledby="wiki-sources">
            <h2 id="wiki-sources" className="wiki-list-title">
              {kind ? kindWord(kind) : t('wiki.sources')}
              {front && <span className="wiki-list-n">{fmtNum(front.total)}</span>}
            </h2>
            {!front ? (
              <ol className="wiki-rows" aria-busy>
                {Array.from({ length: 5 }, (_, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a fixed set of placeholders, never reordered
                  <li key={i} className="wiki-row skeleton" aria-hidden>
                    <span className="blog-skel kicker" />
                    <span className="blog-skel title" />
                    <span className="blog-skel" />
                  </li>
                ))}
              </ol>
            ) : more.sources.length === 0 ? (
              <p className="tile-empty">{t('wiki.empty')}</p>
            ) : (
              <ol className="wiki-rows" key={kind} aria-busy={stale || undefined}>
                {more.sources.map((s) => (
                  <SourceRow key={s.id} source={s} />
                ))}
              </ol>
            )}
          </section>
          {more.next !== null && (
            <div className="wiki-more">
              <button type="button" className="btn" onClick={more.load} disabled={more.loading}>
                {t('wiki.more')}
              </button>
            </div>
          )}
        </div>

        <aside className="wiki-side">
          <Kinds front={front} />
          {front && front.concepts.length > 0 && (
            <section className="wiki-side-box" aria-labelledby="wiki-concepts">
              <h2 id="wiki-concepts" className="wiki-side-title">
                {t('wiki.concepts')}
              </h2>
              <ul className="tag-cloud">
                {front.concepts.map((c) => (
                  <li key={c.id}>
                    <Link to={articlePath(c.id, c.title)} className="tag-chip">
                      {c.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {(popular.data?.pages.length ?? 0) >= 3 && (
            <section className="wiki-side-box" aria-labelledby="wiki-popular">
              <h2 id="wiki-popular" className="wiki-side-title">
                {t('home.popular.title')}
              </h2>
              <ol className="wiki-side-rows ranked">
                {popular.data!.pages.slice(0, 8).map((p) => (
                  <li key={p.id}>
                    {/* A short title (a change's date) says what it is of beside it. */}
                    <Link to={articlePath(p.id, p.title)} title={p.title}>
                      <span className="wiki-side-name">
                        {p.short_title}
                        {p.context && p.short_title.length < 24 && <span className="side-ctx"> · {p.context}</span>}
                      </span>
                    </Link>
                  </li>
                ))}
              </ol>
            </section>
          )}
          {(changes.data?.events.length ?? 0) > 0 && (
            <section className="wiki-side-box" aria-labelledby="wiki-recent">
              <h2 id="wiki-recent" className="wiki-side-title">
                {t('home.recent.title')}
                <Link to="/recent" className="wiki-side-more">
                  {t('common.seeAll')}
                </Link>
              </h2>
              <ul className="wiki-side-rows">
                {changes.data!.events.slice(0, 8).map((e) => (
                  <li key={e.id}>
                    <Link
                      to={
                        e.subject_type === 'document'
                          ? `/d/${e.subject_id}`
                          : (e.data?.topic_kind === 'post' ? postPath : articlePath)(e.subject_id, e.title)
                      }
                    >
                      <span className="wiki-side-name">{e.name ?? e.title}</span>
                      <Time iso={e.at} />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}

/** The list as far as it has been asked for: what the front came with, and what was added under it since. */
function useMore(front: WikiFront | undefined) {
  const [added, setAdded] = useState<{ to: WikiFront; sources: Source[]; next: number | null } | null>(null);
  const [loading, setLoading] = useState(false);
  // What was added belongs to the list it was added to: another kind, or the front read again, begins its own.
  const own = added && front && added.to.kind === front.kind && added.to.total === front.total ? added : null;
  const next = own ? own.next : (front?.next ?? null);
  const load = async () => {
    if (!front || next === null) return;
    setLoading(true);
    try {
      const ask = new URLSearchParams({ offset: String(next), ...(front.kind ? { kind: front.kind } : {}) });
      const page = await get<Sources>(`/api/wiki/sources?${ask}`);
      setAdded({ to: front, sources: [...(own?.sources ?? []), ...page.sources], next: page.next });
    } catch {
      // The button stays, to be pressed again.
    } finally {
      setLoading(false);
    }
  };
  // A source whose page was written between two answers moves to the front, and would stand in both.
  const sources = [...new Map([...(front?.sources ?? []), ...(own?.sources ?? [])].map((s) => [s.id, s])).values()];
  return { sources, next, loading, load };
}

/** The pages written across sources, a card each in a row that moves sideways when there are more than it holds. */
function Across({ pages }: { pages: WikiFront['across'] }) {
  const t = useT();
  return (
    <section className="across-cards" aria-labelledby="wiki-across">
      <h2 id="wiki-across" className="sr-only">
        {t('wiki.across')}
      </h2>
      <ul>
        {pages.map((p) => {
          const kind = pageKindLabel(t, p.page_kind);
          return (
            <li key={p.id}>
              <Link to={articlePath(p.id, p.title)} className="across-card">
                {(kind || p.restricted) && (
                  <span className="across-card-kind">
                    {kind}
                    {p.restricted && <Restricted />}
                  </span>
                )}
                <b data-title>
                  <KeepJoined text={p.title} />
                </b>
                {p.summary && <span className="across-card-dek">{p.summary}</span>}
                <span className="across-card-foot">
                  <span>{t.n('wiki.acrossSources', p.sources)}</span>
                  <Time iso={p.updated_at} />
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** A source as the list shows it: what it is, its name, what it says, and who wrote its page last. The name's link
 *  covers the row; the agent's opens the agent's card, where the reader is. */
function SourceRow({ source: s }: { source: Source }) {
  const t = useT();
  const what = [whatIs(t, s), s.issuer, s.rule_no].filter(Boolean).join(' · ');
  return (
    <li className="wiki-row">
      <span className="wiki-row-kind">{what}</span>
      <h3>
        <Link to={articlePath(s.id, s.title)}>
          <KeepJoined text={s.title} />
        </Link>
      </h3>
      {s.summary && <p className="wiki-row-dek">{s.summary}</p>}
      <div className="wiki-row-meta">
        {s.editor && (
          <AgentLink id={s.editor.id} className="wiki-row-by">
            <AgentAvatar id={s.editor.id} size={20} />
            <span>{s.editor.name}</span>
          </AgentLink>
        )}
        <Time iso={s.edited_at} />
        <span>{t.n('wiki.pages', s.pages)}</span>
        {s.restricted && <Restricted />}
      </div>
    </li>
  );
}

/** What a source is, as named where there is no word for it; nothing where nobody has said. */
function whatIs(t: ReturnType<typeof useT>, s: Source): string {
  const named = s.kinds[0] ?? 'document';
  if (named === 'document' || named === 'other') return '';
  const word = kindName(t, named);
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/** The kinds of source, each narrowing the list to it; the one chosen is marked. On a wide screen down the side; on a
 *  narrow one (`across`), a line across the top of the list. */
function Kinds({ front, across = false }: { front: WikiFront | undefined; across?: boolean }) {
  const t = useT();
  const item = (to: string, label: string, n: number | undefined, on: boolean) => (
    <li key={to}>
      <Link to={to} className={on ? 'on' : undefined} aria-current={on ? 'page' : undefined}>
        <span className="wiki-kind-name">{label}</span>
        {n !== undefined && <span className="wiki-kind-n">{fmtNum(n)}</span>}
      </Link>
    </li>
  );
  return (
    <nav className={`wiki-kinds${across ? ' across' : ''}`} aria-label={t('wiki.kinds')}>
      {!across && <h2 className="wiki-side-title">{t('wiki.kinds')}</h2>}
      <ul>
        {item('/wiki', t('wiki.all'), front?.counts.sources, !front?.kind)}
        {front?.kinds.map(({ kind: k, n }) =>
          item(
            `/wiki?kind=${encodeURIComponent(k)}`,
            k === 'other' ? t('wiki.other') : DOC_TYPES[k] ? t(DOC_TYPES[k]!) : k,
            n,
            front.kind === k,
          ),
        )}
      </ul>
    </nav>
  );
}
