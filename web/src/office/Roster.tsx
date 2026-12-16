/**
 * The agents as characters: who each is (its temperament, said in words), what it is doing now,
 * the work it reaches for (no agent owns a kind of work: any does any), how much it did lately, and
 * the last things it made, each leading to the page. Its name opens its card, with everything else.
 */
import { Link } from 'react-router-dom';
import { Lock } from '../components/icons';
import { type Translate, useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { AgentFace, AgentFigure, forHowLong } from './bits';
import { type Character, habitOf } from './cast';
import { DidLine, RESULT_VERBS } from './Lists';
import { atWork } from './Now';
import { DUTIES, type Duty, type FeedItem } from './types';
import { dutyLabel, moodLabel, motionOf, traitsOf } from './words';

/** The last things an agent made that a card lists. */
const MADE_SHOWN = 2;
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
    <ul className="roster">
      {characters.map((c) => (
        <AgentCard key={c.id} c={c} now={now} admin={admin} on={c.id === selected} onChoose={onChoose} />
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

function AgentCard({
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
  const traits = traitsOf(e, t);
  const lately = e.lately ? LATELY_KINDS.filter((k) => (e.lately?.[k] ?? 0) > 0) : null;
  // What it made: from the feed, which has the latest with their revisions; then what the server keeps of its last
  // work (agents/view.ts, recent), for an agent whose latest work the feed's lines have already scrolled past.
  const fromFeed = c.steps.filter((f) => RESULT_VERBS.has(f.verb) && !f.restricted);
  const seen = new Set(fromFeed.map((f) => f.subject?.id));
  const kept: FeedItem[] = (e.recent ?? [])
    .filter((r) => !seen.has(r.subject.id))
    .map((r, i) => ({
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
  const made = [...fromFeed, ...kept].sort((a, b) => b.at.localeCompare(a.at)).slice(0, MADE_SHOWN);
  const working = atWork(c);
  const subject = working ? (c.lead?.subject ?? null) : null;
  const away = c.mood === 'paused' || (c.mood === 'noRunner' && admin);
  return (
    <li className={`agent-card m-${c.mood}${on ? ' on' : ''}${working ? ' busy' : ''}`}>
      <div className="agent-card-head">
        <AgentFace look={c.look} scale={2} away={away} />
        <h3>
          <button type="button" className="agent-card-name" onClick={() => onChoose(c.id)} aria-haspopup="dialog">
            {c.name}
            <span className="sr-only">, {t('office.card.label', { name: c.name })}</span>
          </button>
        </h3>
      </div>
      {e.intro && <p className="agent-card-intro">{e.intro}</p>}
      <ul className="traits" aria-label={t('office.card.traits')}>
        {traits.length ? (
          traits.map((x) => (
            <li key={x.d} className="chip">
              {x.word}
            </li>
          ))
        ) : (
          <li className="chip">{t('office.trait.none')}</li>
        )}
      </ul>
      {/* What it is doing now, with the kiwi the room shows for it. */}
      <div className="agent-card-now">
        <span className="agent-card-kiwi">
          <AgentFigure look={c.look} motion={motionOf(c)} />
        </span>
        <p>
          <span className="sr-only">{t('office.card.now')}: </span>
          <span className="state">{standing(c, t, admin)}</span>
          {working && c.since && <span className="since">{forHowLong(c.since, now)}</span>}
          {subject?.href ? (
            <Link className="on" to={subject.href}>
              {t('common.titleQuoted', { title: subject.title })}
            </Link>
          ) : working && c.lead?.restricted ? (
            <span className="on muted">
              <Lock size={12} /> {t('office.restricted')}
            </span>
          ) : working && !c.lead ? (
            <span className="on muted">{t('office.card.wholeWiki')}</span>
          ) : null}
        </p>
      </div>
      <dl className="agent-card-facts">
        <div>
          {/* Not a job: any agent does any work. What its temperament reaches for first when several wait. */}
          <dt>{t('office.card.leansTo')}</dt>
          <dd>
            {e.leans_to?.length ? (
              <span className="duty-chips">
                {e.leans_to.map((d) => (
                  <span key={d} className="chip">
                    {dutyLabel(d, t)}
                  </span>
                ))}
              </span>
            ) : (
              e.roles.map((r) => t(`agents.role.${r}` as Key)).join(' · ')
            )}
          </dd>
        </div>
        {lately && (
          <div>
            <dt>{t('office.card.lately')}</dt>
            <dd>
              {lately.length ? (
                lately.map((k) => t('office.count', { what: dutyLabel(k, t), n: e.lately?.[k] ?? 0 })).join(' · ')
              ) : (
                <span className="muted">{t('office.card.lately.none')}</span>
              )}
            </dd>
          </div>
        )}
      </dl>
      {made.length > 0 && (
        <div className="agent-card-made">
          <h4>{t('office.card.latest')}</h4>
          <ul className="office-steps">
            {made.map((f) => (
              <DidLine key={f.id} f={f} />
            ))}
          </ul>
        </div>
      )}
    </li>
  );
}
