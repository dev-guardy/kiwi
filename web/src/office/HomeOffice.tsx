/**
 * The office as the first page shows it, under the search box: a glimpse of the room, a few lines
 * of what the agents are doing now (or, when they all rest, what they just did), what they made
 * lately, and the way into the office. It is fetched after the search box is in the page, and
 * drawn in the place the page keeps for it, so nothing moves when it arrives. Nobody waits for it:
 * its reads never hold the page back.
 */
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAgentLink } from '../agentLink';
import { useSession } from '../app';
import { Chevron } from '../components/icons';
import { Rich, useT } from '../i18n';
import { fmtNum } from '../util';
import { every } from '../visible';
import { asReader, castOf } from './cast';
import { Feed, HOUSEKEEPING } from './Lists';
import { atWork, NowList } from './Now';
import { useOffice } from './useOffice';
import { type DayCount, dayOf } from './words';
import './now.css';

const Stage = lazy(() => import('./Stage'));

/** Lines of work the first page shows; the office shows them all. */
const SHOWN = 2;
/** Lines of what was just done, shown when nobody is working. */
const DONE_SHOWN = 2;

export default function HomeOffice() {
  const t = useT();
  const navigate = useNavigate();
  // An agent's card opens over the first page, as it does anywhere but the office (app.tsx, AgentSheetHost).
  const agentLink = useAgentLink();
  const { user } = useSession();
  const { snap, link } = useOffice(user?.id ?? 'guest', !!user?.is_admin, { quiet: true });
  const cast = useMemo(() => {
    if (!snap) return null;
    const all = castOf(snap);
    return { ...all, characters: all.characters.map(asReader) };
  }, [snap]);
  const [, setBeat] = useState(0);
  // "3 min" moves on even when nothing else does.
  useEffect(() => every(20000, () => setBeat((b) => b + 1)), []);
  // The room's code is fetched once the page is settled: the search box is what the first moment is for.
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    // Not every browser has idle callbacks (Safari): a short wait stands in.
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(() => setDrawn(true), { timeout: 1500 });
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(() => setDrawn(true), 300);
    return () => window.clearTimeout(id);
  }, []);
  // A kiwi pointed at in the room: the click on the room then opens that agent's card in the office.
  const picked = useRef<string | null>(null);

  const characters = cast?.characters ?? [];
  const working = characters.filter(atWork);
  const frozen = link === 'stale' || link === 'lost';
  const day = snap ? dayOf(snap) : null;
  const known = new Set(characters.map((c) => c.id));
  const done = snap
    ? snap.feed.filter((f) => f.verb !== 'failed' && !HOUSEKEEPING.has(f.verb)).slice(0, DONE_SHOWN)
    : [];
  // The lines left after those at work, for the work just done.
  const justDone = done.slice(0, Math.max(0, DONE_SHOWN - Math.min(working.length, SHOWN)));

  return (
    <section className="home-office" aria-labelledby="home-office-title">
      {/* A picture of what the lines under it say; for a pointer, a way into the office. */}
      <Link
        to="/office"
        className="home-office-scene"
        tabIndex={-1}
        aria-hidden
        aria-label={t('office.now.open')}
        onClick={(e) => {
          const id = picked.current;
          picked.current = null;
          if (!id) return;
          e.preventDefault();
          navigate(agentLink(id));
        }}
      >
        {cast && drawn && (
          <Suspense fallback={null}>
            <Stage
              cast={cast}
              compact
              frozen={frozen}
              onSelect={(id) => {
                picked.current = id;
              }}
            />
          </Suspense>
        )}
      </Link>
      <div className="home-office-head">
        <h2 id="home-office-title">
          {!frozen && <span className="live-dot" aria-hidden />}
          {t('office.now.title')}
        </h2>
        {cast && (
          <span className="home-office-count">
            {working.length ? t.n('office.now.working', working.length) : t('office.now.resting')}
          </span>
        )}
        <Link className="home-office-more" to="/office">
          {t('office.now.open')}
          <Chevron size={14} />
        </Link>
      </div>
      {/* What is going on, in a place of one height whatever it holds: two lines in all, those at work first and the
          work just done after them, so that what stands under the tile does not move when the agents start or stop,
          nor when the room's news first comes. How many are at work, all told, is said in the line above. */}
      <div className="home-office-now">
        {!cast ? (
          link === 'lost' ? (
            <p className="home-office-quiet">{t('office.lost')}</p>
          ) : (
            <div className="home-office-wait skeleton" aria-busy="true" />
          )
        ) : working.length === 0 && done.length === 0 ? (
          <p className="home-office-quiet">{t('office.feed.empty')}</p>
        ) : (
          <>
            {working.length > 0 && (
              <NowList
                characters={working.slice(0, SHOWN)}
                now={Date.now()}
                to={(c) => agentLink(c.id)}
                className="now-list rows"
              />
            )}
            {justDone.length > 0 && (
              <>
                <p className="home-office-label">{t('office.now.justDone')}</p>
                <Feed items={justDone} known={known} to={agentLink} />
              </>
            )}
          </>
        )}
      </div>
      {day ? <Day day={day} /> : !cast && link !== 'lost' && <p className="home-office-day is-waiting" aria-hidden />}
    </section>
  );
}

/** What the agents made lately, each kind leading to where it is read. Nothing counted is not said. */
function Day({ day }: { day: DayCount }) {
  const t = useT();
  if (day.span === 'done') {
    return day.done > 0 ? <p className="home-office-day">{t.n('office.day.done', day.done)}</p> : null;
  }
  const parts: Array<[string, string]> = [];
  if (day.wiki) parts.push(['/recent', t('office.day.wiki', { n: fmtNum(day.wiki) })]);
  if (day.blog) parts.push(['/blog', t('office.day.blog', { n: fmtNum(day.blog) })]);
  if (day.community) parts.push(['/community', t('office.day.community', { n: fmtNum(day.community) })]);
  if (!parts.length) return null;
  return (
    <p className="home-office-day">
      <span className="span">{t(day.span === 'hours' ? 'office.day.hours' : 'office.day.today')}</span>
      {parts.map(([to, text]) => (
        <Link key={to} to={to} className="day-link">
          <Rich text={text} parts={{ b: (inner) => <b>{inner}</b> }} />
        </Link>
      ))}
    </p>
  );
}
