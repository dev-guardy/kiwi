/**
 * The agents, a row each: the kiwi doing what the agent does, who it is, what it has in hand or made last, and how much
 * it did in a day. Rows and not cards: ten agents are read down one column and compared. A row opens the agent's card,
 * with its temperament, the work it reaches for and the record of what it did.
 */
import { Link } from 'react-router-dom';
import { Lock } from '../components/icons';
import { Time } from '../components/ui';
import { type Key, type Translate, useT } from '../i18n';
import { fmtNum } from '../util';
import { AgentFigure, forHowLong } from './bits';
import { type Character, habitOf } from './cast';
import { Did, RESULT_VERBS } from './Lists';
import { atWork } from './Now';
import { DUTIES, type Duty, type FeedItem } from './types';
import { dutyLabel, moodLabel, motionOf } from './words';

const LATELY_KINDS: ReadonlyArray<Duty | 'reply'> = [...DUTIES, 'reply'];

export function Roster({
  characters,
  now,
  admin,
  selected,
  onChoose,
}: {
  characters: Character[];
  now: number;
  admin: boolean;
  selected: string | null;
  onChoose: (id: string) => void;
}) {
  return (
    <ul className="roster tile-rows">
      {characters.map((c) => (
        <AgentRow key={c.id} c={c} now={now} admin={admin} on={c.id === selected} onChoose={onChoose} />
      ))}
    </ul>
  );
}

/** What it is doing, or how it rests, in a few words: the lounge habit the room shows it at. */
export function standing(c: Character, t: Translate, admin: boolean): string {
  if (atWork(c)) return moodLabel(c, t);
  // A daily limit is counted in tokens: for a reader it is the day's share of work, done.
  if (c.mood === 'resting' && !admin && (c.editor.resting === 'tokens' || c.editor.resting === 'calls'))
    return t('office.mood.doneForToday');
  if (c.mood === 'waiting')
    return c.queued ? t('office.mood.queued') : t('office.rest', { how: t(`office.habit.${habitOf(c.seat)}` as Key) });
  return moodLabel(c, t);
}

/**
 * What an agent made last: from the feed, which has the latest with their revisions; then what the server keeps of its
 * last work (agents/view.ts, recent), for an agent whose latest work the feed's lines have already scrolled past.
 */
function lastMade(c: Character): FeedItem | null {
  const e = c.editor;
  const fromFeed = c.steps.filter((f) => RESULT_VERBS.has(f.verb) && !f.restricted);
  const kept: FeedItem[] = (e.recent ?? []).map((r, i) => ({
    id: `${e.id}:made:${i}`,
    at: r.at,
    agent_id: '',
    agent_name: '',
    editor_id: e.id,
    editor_name: e.name,
    verb: r.verb,
    text: '',
    subject: r.subject,
    restricted: false,
  }));
  return [...fromFeed, ...kept].sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
}

function AgentRow({
  c,
  now,
  admin,
  on,
  onChoose,
}: {
  c: Character;
  now: number;
  admin: boolean;
  on: boolean;
  onChoose: (id: string) => void;
}) {
  const t = useT();
  const e = c.editor;
  const working = atWork(c);
  const made = working ? null : lastMade(c);
  const subject = working ? (c.lead?.subject ?? null) : null;
  const did = LATELY_KINDS.filter((k) => (e.lately?.[k] ?? 0) > 0);
  const total = did.reduce((n, k) => n + (e.lately?.[k] ?? 0), 0);
  return (
    <li className={`agent-row m-${c.mood}${on ? ' on' : ''}${working ? ' busy' : ''}`}>
      <span className="agent-row-kiwi">
        <AgentFigure look={c.look} motion={motionOf(c)} />
      </span>
      <div className="agent-row-who">
        <h3>
          <button type="button" className="agent-row-name" onClick={() => onChoose(c.id)} aria-haspopup="dialog">
            {c.name}
            <span className="sr-only">, {t('office.card.label', { name: c.name })}</span>
          </button>
        </h3>
        {e.intro && <p title={e.intro}>{e.intro}</p>}
      </div>
      <div className="agent-row-now">
        <p className="state">
          <span className="sr-only">{t('office.card.now')}: </span>
          {standing(c, t, admin)}
          {working && c.since && <span className="since">{forHowLong(c.since, now)}</span>}
        </p>
        <p className="on">
          {subject?.href ? (
            <Link to={subject.href}>{t('common.titleQuoted', { title: subject.title })}</Link>
          ) : working && c.lead?.restricted ? (
            <span title={t('office.restricted.hint')}>
              <Lock size={12} /> {t('office.restricted')}
            </span>
          ) : working && !c.lead ? (
            t('office.card.wholeWiki')
          ) : made ? (
            <>
              <Time iso={made.at} /> · <Did f={made} />
            </>
          ) : null}
        </p>
      </div>
      {e.lately && (
        <p
          className="agent-row-day"
          title={did.map((k) => t('office.count', { what: dutyLabel(k, t), n: e.lately?.[k] ?? 0 })).join(' · ')}
        >
          <span className="sr-only">{t('office.card.lately')}: </span>
          {fmtNum(total)}
        </p>
      )}
    </li>
  );
}
