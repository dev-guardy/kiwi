/**
 * The office: the agents as characters in a small pixel room, each doing what the runners working
 * as it are doing, or resting. Open to everyone; a title the viewer may not see never reaches this
 * page. Each agent has a single desk, even when several runners work as it.
 *
 * What a reader sees, in order: the room; the agents, each with its temperament, the work it reaches
 * for and what it made; beside them what is being done now and what was just done. No agent owns a
 * kind of work: any does any, as a person in an office does. The room is a picture of what the words
 * say, and what moves in it is decoration: progress is only ever the server's own count. When the
 * server is not heard from, the room stands still and the page says so.
 *
 * Administrators have a second view, the operations: queues, runners, spending, failures and the
 * controls. None of it is in the reader's view, and an agent's card offers its own controls only
 * to them.
 */
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useSession } from '../app';
import { Pause } from '../components/icons';
import { PixelMotion } from '../components/KiwiMotion';
import { Sheet } from '../components/Sheet';
import { Empty, SkeletonRows, Time } from '../components/ui';
import { Rich, type Translate, useT } from '../i18n';
import { Sliding, useLive } from '../motion';
import { CharacterCard } from '../office/Card';
import { LinkStatus, ResumeAll } from '../office/Controls';
import { asReader, type Character, castOf } from '../office/cast';
import { Feed, HOUSEKEEPING } from '../office/Lists';
import { agentPath, atWork, NowList } from '../office/Now';
import { OpsPanel } from '../office/Ops';
import { Roster } from '../office/Roster';
import Stage from '../office/Stage';
import { useOffice } from '../office/useOffice';
import { every } from '../visible';
import '../office.css';
import '../office/marks.css';
import '../office/now.css';
import '../review.css';

const FEED_SHORT = 12;
const SAID_FOR_MS = 6000;
type View = 'room' | 'ops';

/** A phone: the agent's card rises from the bottom over the page, rather than standing beside it. */
const NARROW = '(max-width: 860px)';
const watchNarrow = (f: () => void) => {
  const q = window.matchMedia(NARROW);
  q.addEventListener('change', f);
  return () => q.removeEventListener('change', f);
};
const isNarrow = () => window.matchMedia(NARROW).matches;

export function OfficePage() {
  const t = useT();
  const { user } = useSession();
  const { snap, link, heardAt, setCount, retry } = useOffice(user?.id ?? 'guest', !!user?.is_admin);
  const [params, setParams] = useSearchParams();
  const [said, setSaid] = useState('');
  const [allFeed, setAllFeed] = useState(false);
  const [, setBeat] = useState(0);
  const narrow = useSyncExternalStore(watchNarrow, isNarrow, () => false);
  const feedList = useLive<HTMLOListElement>((snap?.feed.length ?? 0) > 0);
  const tabs = useRef<HTMLDivElement>(null);

  const frozen = link === 'stale' || link === 'lost';
  // Not connected: "for how long" stops at the last word, as the room does; it is not known to go on.
  const now = frozen && heardAt ? heardAt : Date.now();
  const admin = !!snap?.can_manage;
  // Controls that would fail are not offered: while the server is out of reach, or for pretend data.
  const act = admin && link !== 'lost' && link !== 'mock';
  const view: View = admin && params.get('view') === 'ops' ? 'ops' : 'room';
  const selected = params.get('agent');

  useEffect(() => {
    document.title = `${t('office.title')} · KiWi`;
  }, [t]);
  // "3 min" has to move on even when nothing else does.
  useEffect(() => every(20000, () => setBeat((b) => b + 1)), []);
  useEffect(() => {
    if (!said) return;
    const timer = window.setTimeout(() => setSaid(''), SAID_FOR_MS);
    return () => window.clearTimeout(timer);
  }, [said]);

  const cast = useMemo(() => {
    if (!snap) return null;
    const all = castOf(snap);
    // A reader is told nothing about failures or runners: such an agent is one waiting for its next task.
    return admin ? all : { ...all, characters: all.characters.map(asReader) };
  }, [snap, admin]);
  const characters = cast?.characters ?? [];
  const chosen = characters.find((c) => c.id === selected) ?? null;
  // What the card showed last, so that it leaves with its contents rather than empty.
  const shownCard = useRef<Character | null>(null);
  if (chosen) shownCard.current = chosen;

  const setParam = useCallback(
    (key: string, value: string | null) =>
      setParams(
        (p) => {
          const next = new URLSearchParams(p);
          if (value) next.set(key, value);
          else next.delete(key);
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  const close = useCallback(() => setParam('agent', null), [setParam]);
  const choose = useCallback((id: string) => setParam('agent', id === selected ? null : id), [setParam, selected]);
  const pickInRoom = useCallback((id: string | null) => setParam('agent', id), [setParam]);
  const setView = (v: View) => setParam('view', v === 'ops' ? 'ops' : null);
  // An agent asked for by an address that no longer has it is forgotten.
  useEffect(() => {
    if (selected && snap && !chosen) close();
  }, [selected, snap, chosen, close]);

  if (!snap || !cast) {
    return (
      <div className="page office">
        <OfficeHead t={t}>{link !== 'lost' && <LinkStatus link={link} heardAt={heardAt} onRetry={retry} />}</OfficeHead>
        {link === 'lost' ? (
          <Empty
            alert
            title={t('office.lost')}
            action={
              <button type="button" className="btn small" onClick={retry}>
                {t('office.link.retry')}
              </button>
            }
          />
        ) : (
          <div className="office-wait" role="status" aria-label={t('office.opening')}>
            <div className="skeleton office-wait-stage" />
            <SkeletonRows rows={3} lead />
          </div>
        )}
      </div>
    );
  }

  const working = characters.filter(atWork);
  // A reader is told what was made; the install's own rounds are for administrators.
  const told = admin ? snap.feed : snap.feed.filter((f) => !HOUSEKEEPING.has(f.verb));
  const feed = allFeed ? told : told.slice(0, FEED_SHORT);
  const known = new Set(characters.map((c) => c.id));
  // When the last task was done: what a room where everyone rests has been resting since.
  const lastDone = snap.feed.find((f) => admin || f.verb !== 'failed') ?? null;
  // Arrow keys, Home and End move along the tabs and show the view as they go (WAI-ARIA tabs).
  const onTabKey = (e: React.KeyboardEvent) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const to: View = e.key === 'Home' ? 'room' : e.key === 'End' ? 'ops' : view === 'room' ? 'ops' : 'room';
    setView(to);
    requestAnimationFrame(() => tabs.current?.querySelector<HTMLElement>(`[data-view="${to}"]`)?.focus());
  };

  return (
    <div className={`page office${frozen ? ' is-frozen' : ''}`}>
      <OfficeHead t={t}>
        <LinkStatus link={link} heardAt={heardAt} onRetry={retry} />
      </OfficeHead>

      {admin && (
        <Sliding
          className="tabs office-tabs"
          role="tablist"
          aria-label={t('office.tabs.label')}
          boxRef={tabs}
          onKeyDown={onTabKey}
        >
          {(['room', 'ops'] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="tab"
              id={`office-tab-${v}`}
              data-view={v}
              aria-selected={view === v}
              aria-controls="office-view"
              tabIndex={view === v ? 0 : -1}
              className={view === v ? 'active' : ''}
              onClick={() => setView(v)}
            >
              {t(v === 'room' ? 'office.tab.room' : 'office.tab.ops')}
            </button>
          ))}
        </Sliding>
      )}

      {snap.paused && (
        <div className="banner ai-paused office-paused" role="status">
          <Pause size={16} />
          <div>
            <p>
              <b>
                <Rich
                  text={t('office.paused', { when: '<when></when>' })}
                  vars={{ reason: snap.paused.reason }}
                  parts={{ when: () => <Time iso={snap.paused!.at} /> }}
                />
              </b>
            </p>
            <p>{t('office.paused.what')}</p>
          </div>
          {act && <ResumeAll onDone={setSaid} />}
        </div>
      )}
      <p className="office-said" role="status">
        {said}
      </p>
      {frozen && (
        <p className="office-frozen" role="status">
          <b>{t('office.lastKnown')}</b> {link === 'lost' ? t('office.frozen.lost') : t('office.frozen.stale')}
        </p>
      )}

      {/* With the tabs (administrators), the view is their panel; without, it is the page. */}
      <div
        id="office-view"
        className="office-view"
        {...(admin ? { role: 'tabpanel', 'aria-labelledby': `office-tab-${view}` } : {})}
      >
        {view === 'ops' ? (
          <OpsPanel
            snap={snap}
            cast={cast}
            act={act}
            setCount={setCount}
            onAdded={retry}
            onChoose={(id) => setParam('agent', id)}
            onSaid={setSaid}
          />
        ) : characters.length === 0 ? (
          <Empty title={t('office.none')}>{admin ? t('office.none.admin') : null}</Empty>
        ) : (
          <>
            <div className="office-stage">
              <Stage cast={cast} selected={selected} onSelect={pickInRoom} frozen={frozen} />
            </div>

            <div className="office-body">
              <div className="office-main">
                <section className="office-roster-sec" aria-labelledby="office-roster">
                  <h2 id="office-roster">
                    {t('office.agents')} <span>{characters.length}</span>
                  </h2>
                  <Roster characters={characters} now={now} admin={admin} selected={selected} onChoose={choose} />
                </section>
              </div>
              {/* What goes on in the room, as it goes: who is at work now, then what was just done. Beside the agents on
                  a wide screen; on a narrow one the work in hand comes first, under the room (office.css). */}
              <aside className="office-side">
                <section className="office-now-sec" aria-labelledby="office-now">
                  <h2 id="office-now">
                    {t('office.now.section')} {working.length > 0 && <span>{working.length}</span>}
                  </h2>
                  {working.length > 0 ? (
                    <NowList characters={working} now={now} onChoose={choose} />
                  ) : (
                    <p className="office-resting">
                      <PixelMotion name="sleep" />
                      <span>
                        <b>{t('office.now.allResting')}</b>
                        {t('office.now.allResting.note')}
                      </span>
                      {lastDone && (
                        <span className="office-resting-last">
                          <Rich
                            text={t('office.now.lastDone', { when: '<when></when>' })}
                            parts={{ when: () => <Time iso={lastDone.at} /> }}
                          />
                        </span>
                      )}
                    </p>
                  )}
                </section>
                <section className="office-feed-sec" aria-labelledby="office-feed">
                  <h2 id="office-feed">{t('office.feed.title')}</h2>
                  {told.length === 0 ? (
                    <p className="office-none">{t('office.feed.empty')}</p>
                  ) : (
                    <Feed items={feed} known={known} to={agentPath} replace listRef={feedList} admin={admin} />
                  )}
                  {told.length > FEED_SHORT && (
                    <button
                      type="button"
                      className="btn small ghost"
                      onClick={() => setAllFeed((v) => !v)}
                      aria-expanded={allFeed}
                    >
                      {allFeed ? t('office.feed.less') : t('office.feed.more', { n: told.length - FEED_SHORT })}
                    </button>
                  )}
                </section>
              </aside>
            </div>
          </>
        )}
      </div>

      <Sheet
        open={!!chosen}
        onClose={close}
        side={narrow ? 'bottom' : 'right'}
        // Beside the room on a wide screen, so another kiwi can be chosen with this one open; over it on a phone.
        modal={narrow}
        label={shownCard.current ? t('office.card.label', { name: shownCard.current.name }) : t('office.agents')}
        title={t('office.card.title')}
        className="office-sheet"
      >
        {shownCard.current && (
          <CharacterCard
            key={shownCard.current.id}
            c={shownCard.current}
            now={now}
            admin={admin}
            act={act}
            installPaused={!!snap.paused}
            onSaid={setSaid}
          />
        )}
      </Sheet>
    </div>
  );
}

/** The page's heading, as the wiki, the blog and the community have theirs: the name, a line on what it is. */
function OfficeHead({ t, children }: { t: Translate; children?: ReactNode }) {
  return (
    <header className="place-head office-head">
      <div className="place-title office-title">
        <h1>{t('office.title')}</h1>
        <p className="place-sub">{t('office.tagline')}</p>
      </div>
      {children}
    </header>
  );
}
