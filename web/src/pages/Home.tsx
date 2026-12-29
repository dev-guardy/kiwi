/**
 * The first page: the logo, the search box, and under it the office, live: a glimpse of the room,
 * what the agents are doing now, what they made lately, and the way in. The search box is there
 * and usable from the first frame; the office is fetched after it, into a place the page keeps for
 * it, so nothing moves when it arrives (office/HomeOffice.tsx).
 */
import { lazy, Suspense, useCallback, useEffect, useId, useRef, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import type { CalendarEntry, Home, KnowledgeEvent } from '../api';
import { useSession } from '../app';
import { KiwiLogo, KiwiWriting } from '../components/brand';
import { NextLines } from '../components/calendar';
import { Chevron } from '../components/icons';
import { KnowledgeFeed } from '../components/knowledge';
import { greet, introduce } from '../components/logoMotion';
import { SearchBox } from '../components/SearchBox';
import { Empty } from '../components/ui';
import { useT } from '../i18n';
import { useRead } from '../reads';
// What changed in what KiWi knows, under the office: spelled in routes.tsx, which asks for it with the page.
import { COMING_READ, KNOWLEDGE_READ } from '../routes';

/** What the first page reads: the counts (is there anything yet?) and the collections. The server writes the same page first. */
export const HOME_READ = '/api/home';

const loadOffice = () => import('../office/HomeOffice');
const HomeOffice = lazy(loadOffice);

/**
 * The collections the reader chose as where they usually look (comma-separated ids; none: all
 * they may read). Search starts there (components/SearchBox.tsx), so it is chosen beside the box.
 */
const SCOPE_KEY = 'kiwi.scope';
const scopeListeners = new Set<() => void>();
function readScope(): string {
  try {
    return localStorage.getItem(SCOPE_KEY) ?? '';
  } catch {
    return '';
  }
}
function setScope(value: string) {
  try {
    if (value) localStorage.setItem(SCOPE_KEY, value);
    else localStorage.removeItem(SCOPE_KEY);
  } catch {
    // Storage refused: the choice lasts as long as the page.
  }
  for (const f of scopeListeners) f();
}
const watchScope = (f: () => void) => {
  scopeListeners.add(f);
  window.addEventListener('storage', f);
  return () => {
    scopeListeners.delete(f);
    window.removeEventListener('storage', f);
  };
};
const useScope = () => useSyncExternalStore(watchScope, readScope, () => '');

/** Where the reader usually searches: all sources, or one collection. Shown when there is more than one. */
function ScopeChooser({ collections }: { collections: Array<{ id: string; name: string }> }) {
  const t = useT();
  const id = useId();
  const scope = useScope();
  const chosen = scope.split(',').filter(Boolean);
  // A choice the reader can no longer read is forgotten, not shown as a blank.
  const known = chosen.filter((c) => collections.some((x) => x.id === c));
  // biome-ignore lint/correctness/useExhaustiveDependencies: known is a new array each render, a filter of chosen: its length falling below chosen's is what says a choice can no longer be read
  useEffect(() => {
    if (collections.length > 0 && chosen.length > 0 && known.length !== chosen.length) setScope(known.join(','));
  }, [collections.length, chosen.length, known.length]);
  if (collections.length < 2) return null;
  return (
    <p className="home-scope">
      <label htmlFor={id}>{t('home.scope.label')}</label>
      <select
        id={id}
        value={known.length === 1 ? known[0] : ''}
        onChange={(e) => setScope(e.target.value)}
        title={t('home.scope.hint')}
      >
        <option value="">{t('home.scope.all')}</option>
        {collections.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
    </p>
  );
}

/** Nothing has been uploaded yet: what the wiki does, and how to give it its first source. */
function FirstSource() {
  const t = useT();
  const { canHandIn } = useSession();
  return (
    <section className="home-first" aria-labelledby="home-first">
      <KiwiWriting width={196} />
      <h2 id="home-first">{t('home.empty.title')}</h2>
      <p>{t('home.empty.body')}</p>
      {canHandIn ? (
        <Link className="btn primary" to="/files">
          {t('home.empty.upload')}
        </Link>
      ) : (
        <p className="home-first-ask">{t('home.empty.ask')}</p>
      )}
    </section>
  );
}

/** The office's place while its code is on the way: the empty room, as tall as the room will be. */
function OfficePlace() {
  return (
    <div className="home-office" aria-hidden>
      <div className="home-office-scene" />
    </div>
  );
}

/** The logo, large: it says hello once a visit, and again whenever the pointer comes to it (components/logoMotion.ts).
 *  The server writes the same drawing first (server/src/api/app-markup.ts). */
function HomeLogo() {
  const box = useRef<HTMLHeadingElement>(null);
  useEffect(() => introduce(box.current?.querySelector<SVGSVGElement>('svg.kiwi-logo')), []);
  return (
    <h1 className="home-logo" ref={box} onPointerEnter={greet}>
      <KiwiLogo height={66} />
      <span className="sr-only">KiWi</span>
    </h1>
  );
}

export function HomePage() {
  const t = useT();
  const { hasDates } = useSession();
  const { data: home, error, reload } = useRead<Home>(HOME_READ, { keep: true });
  const retry = useCallback(() => void reload(), [reload]);
  // The title the server gives the first page (api/seo.ts, page.home.title), not the bare name.
  useEffect(() => {
    document.title = t('home.tabTitle');
  }, [t]);
  useEffect(() => {
    // Asked for at once, not when the first answer arrives: the office follows the search box closely.
    void loadOffice();
  }, []);
  const empty = !!home && home.documents === 0;
  return (
    <div className="home">
      <HomeLogo />
      <div className="home-search">
        <SearchBox large />
      </div>
      {home?.collections && <ScopeChooser collections={home.collections} />}
      {empty && <FirstSource />}
      {!home && error && (
        <div className="home-failed">
          <Empty
            alert
            title={t('home.failed')}
            action={
              <button type="button" className="btn" onClick={retry}>
                {t('common.retry')}
              </button>
            }
          />
        </div>
      )}
      {!empty && !(error && !home) && (
        <Suspense fallback={<OfficePlace />}>
          <HomeOffice />
        </Suspense>
      )}
      {!empty && !(error && !home) && hasDates && <Coming />}
      {!empty && !(error && !home) && <KnowledgeChanges />}
    </div>
  );
}

/** What comes next of all the reader's sources give a day for. */
function Coming() {
  const t = useT();
  const { data } = useRead<{ entries: CalendarEntry[] }>(COMING_READ, { keep: true });
  const title = useId();
  if (data?.entries.length === 0) return null;
  return (
    <section className="home-tile" aria-labelledby={title}>
      <div className="home-tile-head">
        <h2 id={title}>{t('calendar.upcoming')}</h2>
        <Link className="home-office-more" to="/calendar">
          {t('calendar.see')}
          <Chevron size={12} />
        </Link>
      </div>
      <NextLines of={data?.entries ?? null} />
    </section>
  );
}

/** What new material changed in what KiWi knows, newest first (components/knowledge.tsx). */
function KnowledgeChanges() {
  const t = useT();
  const { data } = useRead<{ events: KnowledgeEvent[] }>(KNOWLEDGE_READ, { keep: true });
  const title = useId();
  return (
    <section className="home-tile" aria-labelledby={title}>
      <div className="home-tile-head">
        <h2 id={title}>{t('knowledge.feed.title')}</h2>
        <p>{t('knowledge.feed.lead')}</p>
      </div>
      <KnowledgeFeed events={data?.events ?? null} />
    </section>
  );
}
