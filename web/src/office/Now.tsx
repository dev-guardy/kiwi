/**
 * What the agents are doing now, in words: who, at what kind of work, on which page, for how long.
 * The office page shows it under the room; the first page shows a few lines of it under its
 * glimpse of the room. Each line has the same kiwi the room draws for that work, moving while the
 * work goes on.
 */
import { Link, type To } from 'react-router-dom';
import { Lock } from '../components/icons';
import { useT } from '../i18n';
import { AgentFigure, forHowLong } from './bits';
import type { Character } from './cast';
import { moodLabel, motionOf, stopsLabel } from './words';
import './now.css';

/** Working, or finishing what it has in hand before it stops. */
export const atWork = (c: Character) => c.mood === 'working' || c.mood === 'stopping';

/** An agent's card in the office: the address opens it, from any page. */
export const agentPath = (id: string) => `/office?agent=${encodeURIComponent(id)}`;

/**
 * One line per agent at work. `to` makes the name a link (the first page leads to the office);
 * otherwise `onChoose` opens the agent's card here.
 */
export function NowList({
  characters,
  now,
  onChoose,
  to,
  className = 'now-list',
}: {
  characters: Character[];
  now: number;
  onChoose?: (id: string) => void;
  to?: (c: Character) => To;
  className?: string;
}) {
  return (
    <ul className={className}>
      {characters.map((c) => (
        <NowLine key={c.id} c={c} now={now} onChoose={onChoose} to={to} />
      ))}
    </ul>
  );
}

function NowLine({
  c,
  now,
  onChoose,
  to,
}: {
  c: Character;
  now: number;
  onChoose?: (id: string) => void;
  to?: (c: Character) => To;
}) {
  const t = useT();
  const subject = c.lead?.subject ?? null;
  const restricted = c.lead?.restricted ?? false;
  const more = c.work.length + c.rounds.length - 1;
  const stops = stopsLabel(c, t);
  return (
    <li className={`now-line m-${c.mood}`}>
      <span className="now-kiwi">
        <AgentFigure look={c.look} motion={motionOf(c)} />
      </span>
      <span className="now-body">
        <span className="now-who">
          {to ? (
            <Link className="now-name" to={to(c)}>
              {c.name}
            </Link>
          ) : (
            <button type="button" className="now-name" onClick={() => onChoose?.(c.id)}>
              {c.name}
            </button>
          )}
          {c.since && <span className="now-since">{forHowLong(c.since, now)}</span>}
        </span>
        <span className="now-what">
          <span className="now-state">{moodLabel(c, t)}</span>
          {subject?.href ? (
            <Link className="now-on" to={subject.href}>
              {t('common.titleQuoted', { title: subject.title })}
            </Link>
          ) : subject ? (
            <span className="now-on">{t('common.titleQuoted', { title: subject.title })}</span>
          ) : restricted ? (
            <span className="now-on muted" title={t('office.restricted.hint')}>
              <Lock size={12} /> {t('office.restricted')}
            </span>
          ) : c.rounds.length > 0 && !c.lead ? (
            <span className="now-on muted">{t('office.card.wholeWiki')}</span>
          ) : null}
        </span>
        {(more > 0 || stops) && (
          <span className="now-also">
            {stops}
            {stops && more > 0 && ' · '}
            {more > 0 && t.n('office.agent.more', more)}
          </span>
        )}
      </span>
    </li>
  );
}
