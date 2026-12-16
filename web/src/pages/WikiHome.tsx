/**
 * The wiki's front door, laid out as the blog's front page is (pages/Blog.tsx), so that the two read as one site.
 * Across the top, the pages written across sources, as cards. Then the sources, a row each, the one an agent wrote
 * last first: what kind of source it is and who issued it, its name, a line of what it says, and the agent who wrote
 * its page last with when. Down the right side the kinds of source (each narrows the list, `?kind=`), the concepts,
 * what is read most and what changed lately. The server writes the same page first (server/src/api/app-markup.ts,
 * wikiFrontHtml).
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { articlePath, postPath } from '../address';
import { useAgentLink } from '../agentLink';
import type { EventRow } from '../api';
import { AgentAvatar } from '../components/social';
import { KeepJoined, Time } from '../components/ui';
import { useT } from '../i18n';
import { useRead } from '../reads';
import { DOC_TYPES, fmtNum, pageKindLabel } from '../util';
import '../social.css';

interface WikiFront {
  sources: Array<{
    id: string;
    title: string;
    document_id: string;
    issuer: string | null;
    rule_no: string | null;
    kinds: string[];
    pages: number;
    updated_at: string;
    summary: string | null;
    editor: { id: string; name: string } | null;
    edited_at: string;
  }>;
  concepts: Array<{ id: string; title: string; inlinks: number }>;
  across: Array<{
    id: string;
    title: string;
    page_kind: string | null;
    sources: number;
    updated_at: string;
    summary: string | null;
  }>;
  counts: { sources: number; pages: number; concepts: number };
}
type Source = WikiFront['sources'][number];

export const WIKI_READ = '/api/wiki/front';
/** What changed lately, each page once: a page changed twice in a row is one line (server views.ts, latestChanges). */
export const WIKI_CHANGES = '/api/events?show=changes&limit=8&distinct=1';

/** Kinds named in the side at most; the smallest, and kinds with no word of their own, are "other" together. */
const GROUPS_SHOWN = 6;
/** Sources listed before the rest are asked for: a page's worth, not all of a large library. */
const ROWS_SHOWN = 12;
/** Concepts beside the list: enough to see what the wiki is about, not a wall of them. */
const CONCEPTS_SHOWN = 18;

/** The sources by the kind their reading gave them, the largest groups first (server app-markup.ts, wikiGroups). */
function groupsOf(sources: Source[]): Array<[string, Source[]]> {
  const by = new Map<string, Source[]>();
  for (const s of sources) {
    // A kind the vocabulary has no word for (one a model named itself) is listed with the others.
    const named = s.kinds[0] ?? 'document';
    const kind = DOC_TYPES[named] && named !== 'document' && named !== 'other' ? named : 'other';
    by.set(kind, [...(by.get(kind) ?? []), s]);
  }
  const other = by.get('other') ?? [];
  by.delete('other');
  const sorted = [...by.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const room = other.length ? GROUPS_SHOWN - 1 : GROUPS_SHOWN;
  const named = sorted.length > room ? sorted.slice(0, room - (other.length ? 0 : 1)) : sorted;
  const rest = [...sorted.slice(named.length).flatMap(([, list]) => list), ...other];
  return rest.length ? [...named, ['other', rest] as [string, Source[]]] : named;
}

export function WikiHomePage() {
  const t = useT();
  const [params] = useSearchParams();
  const read = useRead<WikiFront>(WIKI_READ);
  const changes = useRead<{ events: EventRow[] }>(WIKI_CHANGES);
  const popular = useRead<{ pages: Array<{ id: string; title: string; short_title: string; context: string | null }> }>(
    '/api/popular?limit=8&of=wiki',
  );
  const front = read.data;
  const groups = useMemo(() => groupsOf(front?.sources ?? []), [front]);
  const kindWord = (k: string) => (k === 'other' ? t('wiki.other') : DOC_TYPES[k] ? t(DOC_TYPES[k]!) : k);
  // A kind nobody has (an old address) is the whole list.
  const kind = groups.some(([k]) => k === params.get('kind')) ? params.get('kind')! : '';
  const [all, setAll] = useState(false);
  const heading = kind ? kindWord(kind) : t('wiki.title');
  useEffect(() => {
    document.title = `${heading} · KiWi`;
  }, [heading]);
  const list = kind ? (groups.find(([k]) => k === kind)?.[1] ?? []) : (front?.sources ?? []);
  const shown = kind || all ? list : list.slice(0, ROWS_SHOWN);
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
          <Kinds across groups={groups} kind={kind} total={front?.sources.length} />
          <section className="wiki-list" aria-labelledby="wiki-sources">
            <h2 id="wiki-sources" className="wiki-list-title">
              {kind ? kindWord(kind) : t('wiki.sources')}
              {front && <span className="wiki-list-n">{fmtNum(list.length)}</span>}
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
            ) : list.length === 0 ? (
              <p className="tile-empty">{t('wiki.empty')}</p>
            ) : (
              <ol className="wiki-rows" key={kind}>
                {shown.map((s) => (
                  <SourceRow key={s.id} source={s} kind={kindWord} />
                ))}
              </ol>
            )}
          </section>
          {shown.length < list.length && (
            <div className="wiki-more">
              <button type="button" className="btn" onClick={() => setAll(true)}>
                {t('wiki.showAll', { n: fmtNum(list.length) })}
              </button>
            </div>
          )}
        </div>

        <aside className="wiki-side">
          <Kinds groups={groups} kind={kind} total={front?.sources.length} />
          {front && front.concepts.length > 0 && (
            <section className="wiki-side-box" aria-labelledby="wiki-concepts">
              <h2 id="wiki-concepts" className="wiki-side-title">
                {t('wiki.concepts')}
              </h2>
              <ul className="tag-cloud">
                {front.concepts.slice(0, CONCEPTS_SHOWN).map((c) => (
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
                {kind && <span className="across-card-kind">{kind}</span>}
                <b>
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
function SourceRow({ source: s, kind }: { source: Source; kind: (k: string) => string }) {
  const t = useT();
  const agentLink = useAgentLink();
  const what = [kind(groupKind(s)), s.issuer, s.rule_no].filter(Boolean).join(' · ');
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
          <Link to={agentLink(s.editor.id)} className="wiki-row-by">
            <AgentAvatar id={s.editor.id} size={20} />
            <span>{s.editor.name}</span>
          </Link>
        )}
        <Time iso={s.edited_at} />
        <span>{t.n('wiki.pages', s.pages)}</span>
      </div>
    </li>
  );
}

/** The kind a source is listed under: its first, when the vocabulary has a word for it. */
function groupKind(s: Source): string {
  const named = s.kinds[0] ?? 'document';
  return DOC_TYPES[named] && named !== 'document' && named !== 'other' ? named : 'other';
}

/** The kinds of source, each narrowing the list to it; the one chosen is marked. On a wide screen down the side; on a
 *  narrow one (`across`), a line across the top of the list. */
function Kinds({
  groups,
  kind,
  total,
  across = false,
}: {
  groups: Array<[string, Source[]]>;
  kind: string;
  total: number | undefined;
  across?: boolean;
}) {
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
        {item('/wiki', t('wiki.all'), total, !kind)}
        {groups.map(([k, list]) =>
          item(
            `/wiki?kind=${encodeURIComponent(k)}`,
            k === 'other' ? t('wiki.other') : DOC_TYPES[k] ? t(DOC_TYPES[k]!) : k,
            list.length,
            kind === k,
          ),
        )}
      </ul>
    </nav>
  );
}
