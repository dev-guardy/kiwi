/**
 * The chosen agent, in full: who it is (its temperament, its leanings with the number each sets),
 * what it is doing now, on what and why, how far it is when the server counts it, the work its
 * temperament reaches for and what it did lately, and what failed or waits for a person.
 * Administrators also change its name, introduction and leanings here (Profile.tsx), read the
 * failure reasons they may read, and pause or resume it; nobody else is shown a control the server
 * would refuse. It opens in a sheet beside the page (a phone: over it).
 */
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, get, post } from '../api';
import { Lock, Pause, Play } from '../components/icons';
import { Badge, Time } from '../components/ui';
import { useEveryLocale, useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { fmtNum } from '../util';
import { AgentActivity } from './Activity';
import { AgentFigure, forHowLong } from './bits';
import type { Character } from './cast';
import { DidLine } from './Lists';
import { AgentProfile } from './Profile';
import { standing } from './Roster';
import {
  type AgentView,
  DUTIES,
  type Duty,
  type FeedItem,
  STATE_LABEL,
  STATE_PLACE,
  type Subject,
  type TaskView,
} from './types';
import { dutyLabel, kindLabel, moodSaid, motionOf, runnerSaid, stopsLabel, whyLabel } from './words';

/** What /api/admin/editors/:id/work answers (api/editors.ts). Names only of what this administrator may read. */
interface WorkTask {
  id: string;
  kind: string;
  status: 'running' | 'done' | 'failed' | 'queued' | string;
  started_at: string | null;
  finished_at: string | null;
  title: string | null;
  error: string | null;
}
interface Work {
  current: WorkTask[];
  recent: WorkTask[];
  failures: WorkTask[];
  holds: Array<{ id: string; title: string | null; stage: string; at: string }>;
}

const STEPS_SHOWN = 6;
const LATELY_KINDS: ReadonlyArray<Duty | 'reply'> = [...DUTIES, 'reply'];

/** `admin` reads what administrators may; `act` also offers pausing (not while the server is out of reach). */
export function CharacterCard({
  c,
  now,
  admin,
  act,
  installPaused,
  onSaid,
}: {
  c: Character;
  now: number;
  admin: boolean;
  act: boolean;
  installPaused: boolean;
  onSaid: (text: string) => void;
}) {
  const t = useT();
  // runnerSaid() recognises a label the server worded in either language.
  useEveryLocale();
  const id = useId();
  const stops = stopsLabel(c, t);
  const lately = c.editor.lately ? LATELY_KINDS.filter((k) => (c.editor.lately?.[k] ?? 0) > 0) : null;
  return (
    <section className="office-card" aria-labelledby={`${id}-n`}>
      {/* Who it is, then what it is doing and did, then how it leans: the long sheet of leanings comes last. */}
      <AgentProfile key={c.id} c={c} nameId={`${id}-n`} edit={act} onSaid={onSaid}>
        <h3>{t('office.card.now')}</h3>
        <div className="office-card-now">
          <span className="now-kiwi">
            <AgentFigure look={c.look} motion={motionOf(c)} />
          </span>
          {c.work.length === 0 && c.rounds.length === 0 ? (
            <p className="what">
              <b>{standing(c, t, admin)}</b>
              <br />
              {moodSaid(c, t)}
              {c.since && (
                <span className="when">
                  {' · '}
                  <Time iso={c.since} />
                </span>
              )}
            </p>
          ) : (
            <ul className="office-now">
              {c.work.map((a) => (
                <RunnerWork key={a.id} a={a} now={now} admin={admin} />
              ))}
              {c.rounds.map((r, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: rounds have no id (several of a kind can lack a start); a round's row holds no state, so one drawn in another's place only changes its words
                <RoundWork key={`${r.kind}-${i}`} r={r} now={now} />
              ))}
            </ul>
          )}
        </div>
        {stops && <p className="note stops">{stops}</p>}

        {(c.editor.leans_to?.length ?? 0) > 0 && (
          <>
            {/* Not a job: any agent does any work. What its temperament reaches for first when several wait. */}
            <h3>{t('office.card.leansTo')}</h3>
            <p className="what">{c.editor.leans_to!.map((d) => dutyLabel(d, t)).join(' · ')}</p>
          </>
        )}
        {lately && (
          <>
            <h3>{t('office.card.lately')}</h3>
            <p className="what">
              {lately.length
                ? lately
                    .map((k) => t('office.count', { what: dutyLabel(k, t), n: c.editor.lately?.[k] ?? 0 }))
                    .join(' · ')
                : t('office.card.lately.none')}
            </p>
          </>
        )}
        <Steps steps={c.steps} admin={admin} />
        <AgentActivity id={c.id} />
      </AgentProfile>

      {admin && <AdminWork c={c} />}
      {act && <AgentPause c={c} installPaused={installPaused} onSaid={onSaid} />}
    </section>
  );
}

/** One runner's work as this agent: what, on what, why, since when, and how far when counted. The runner is named to administrators. */
function RunnerWork({ a, now, admin }: { a: AgentView; now: number; admin: boolean }) {
  const t = useT();
  const why = a.task ? whyLabel(a.task, t) : null;
  return (
    <li>
      <p className={`state s-${a.state}`}>
        {t(STATE_LABEL[a.state])}
        <span>{t(STATE_PLACE[a.state])}</span>
        {admin && <span>{t('office.card.seat', { n: a.seat })}</span>}
      </p>
      <p className="what">
        {a.restricted && <Lock size={13} />}
        {runnerSaid(a, t)}
      </p>
      <dl className="facts">
        <div>
          <dt>{t('office.card.target')}</dt>
          <dd>
            <Target subject={a.subject} restricted={a.restricted} whole={!a.subject && !a.restricted} />
          </dd>
        </div>
        {a.task && (
          <div>
            <dt>{t('office.card.task')}</dt>
            <dd>{kindLabel(a.task.kind, t)}</dd>
          </div>
        )}
        {why && (
          <div>
            <dt>{t('office.card.why')}</dt>
            <dd>{why}</dd>
          </div>
        )}
        <div>
          <dt>{t('office.card.started')}</dt>
          <dd>
            <Time iso={a.task?.started_at ?? a.since} mode="time" /> · {forHowLong(a.task?.started_at ?? a.since, now)}
          </dd>
        </div>
        {a.progress && a.progress.total > 0 && (
          <div>
            <dt>{t('office.card.progress')}</dt>
            <dd>{t('office.progress', { done: fmtNum(a.progress.done), total: fmtNum(a.progress.total) })}</dd>
          </div>
        )}
      </dl>
      {a.restricted && <p className="note">{t('office.restricted.note')}</p>}
      {a.ordered && <p className="note ordered">{t('office.card.ordered')}</p>}
    </li>
  );
}

/** A round over the whole wiki that no runner reports: looking for topics, organising concepts. */
function RoundWork({ r, now }: { r: TaskView; now: number }) {
  const t = useT();
  const why = whyLabel(r, t);
  return (
    <li>
      <p className={`state s-${r.kind === 'organise' ? 'indexing' : 'researching'}`}>{kindLabel(r.kind, t)}</p>
      <dl className="facts">
        <div>
          <dt>{t('office.card.target')}</dt>
          <dd>{t('office.card.wholeWiki')}</dd>
        </div>
        {why && (
          <div>
            <dt>{t('office.card.why')}</dt>
            <dd>{why}</dd>
          </div>
        )}
        {r.started_at && (
          <div>
            <dt>{t('office.card.started')}</dt>
            <dd>
              <Time iso={r.started_at} mode="time" /> · {forHowLong(r.started_at, now)}
            </dd>
          </div>
        )}
      </dl>
    </li>
  );
}

function Target({ subject, restricted, whole }: { subject: Subject | null; restricted: boolean; whole: boolean }) {
  const t = useT();
  if (subject) return <Link to={subject.href}>{subject.title}</Link>;
  if (restricted)
    return (
      <span className="muted">
        <Lock size={12} /> {t('office.restricted.hint')}
      </span>
    );
  return whole ? <span className="muted">{t('office.card.wholeWiki')}</span> : null;
}

/**
 * Its recent lines in the feed, each with where it leads: the page, and the change when there was
 * one before. What failed is an administrator's to read, with its reason (below).
 */
function Steps({ steps, admin }: { steps: FeedItem[]; admin: boolean }) {
  const t = useT();
  const shown = (admin ? steps : steps.filter((f) => f.verb !== 'failed')).slice(0, STEPS_SHOWN);
  return (
    <>
      <h3>{t('office.card.steps')}</h3>
      {shown.length === 0 ? (
        <p className="muted">{t('agents.now.steps.none')}</p>
      ) : (
        <ol className="office-steps">
          {shown.map((f) => (
            <DidLine key={f.id} f={f}>
              {f.verb === 'failed' && <span className="sr-only">{t('office.mood.failed')}</span>}
            </DidLine>
          ))}
        </ol>
      )}
    </>
  );
}

/** For administrators: failures with their reasons (for what they may read), and what waits for a person. */
function AdminWork({ c }: { c: Character }) {
  const t = useT();
  const [work, setWork] = useState<Work | null>(null);
  const [failed, setFailed] = useState(false);
  // Asked again when what it is doing changes, not on every snapshot.
  const key = `${c.id}|${c.mood}|${c.work.map((a) => a.id).join(',')}|${c.steps[0]?.id ?? ''}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: key is what the agent is doing, c.id included: asked again when that changes, not on every snapshot
  useEffect(() => {
    const asked = new AbortController();
    get<Work>(`/api/admin/editors/${encodeURIComponent(c.id)}/work`, asked.signal)
      .then((w) => {
        setWork(w);
        setFailed(false);
      })
      .catch(() => {
        if (!asked.signal.aborted) setFailed(true);
      });
    return () => asked.abort();
  }, [key]);
  const console = `/admin?tab=editors&agent=${encodeURIComponent(c.id)}`;
  if (failed && !work) {
    return (
      <>
        <p className="note">{t('office.card.loadFailed')}</p>
        <Link className="more" to={console}>
          {t('office.card.console')}
        </Link>
      </>
    );
  }
  if (!work) return null;
  return (
    <>
      {work.failures.length > 0 && (
        <>
          <h3>{t('agents.now.failures')}</h3>
          <ul className="office-tasks">
            {work.failures.slice(0, 3).map((task) => (
              <li key={task.id}>
                <span className="head">
                  <Badge tone="del">{t('agents.status.failed')}</Badge>
                  <b>{kindLabel(task.kind, t)}</b>
                  <Time iso={task.finished_at ?? task.started_at} />
                </span>
                {task.title ? (
                  <span className="title">{task.title}</span>
                ) : (
                  (task.kind === 'write' || task.kind === 'review') && (
                    <span className="muted">{t('agents.now.restricted')}</span>
                  )
                )}
                {task.error && <span className="error">{task.error}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      <h3>{t('agents.now.holds')}</h3>
      {work.holds.length === 0 ? (
        <p className="muted">{t('agents.now.holds.none')}</p>
      ) : (
        <ul className="office-tasks">
          {work.holds.slice(0, 4).map((h) => (
            <li key={h.id}>
              <span className="head">
                <Badge tone={h.stage === 'held' ? 'warn' : ''}>{t(`agents.now.stage.${h.stage}` as Key)}</Badge>
                {h.title ? (
                  <Link to={`/review/${h.id}`}>{h.title}</Link>
                ) : (
                  <span className="muted">{t('agents.now.restricted')}</span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      <Link className="more" to={console}>
        {t('office.card.console')}
      </Link>
    </>
  );
}

/**
 * Pause this agent (after its task, or at its next model call) or let it work again. The server
 * refuses to pause the last agent that writes; then pausing all AI work is what is meant.
 */
function AgentPause({
  c,
  installPaused,
  onSaid,
}: {
  c: Character;
  installPaused: boolean;
  onSaid: (text: string) => void;
}) {
  const t = useT();
  const id = useId();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; lastWriter: boolean } | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const choices = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    // The choices open under the button, at the foot of a card that may scroll: bring them all into view.
    if (asking) choices.current?.scrollIntoView({ block: 'nearest' });
  }, [asking]);
  const cancel = () => {
    setAsking(false);
    // Back to where the person was.
    requestAnimationFrame(() => opener.current?.focus());
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: c.id is the trigger: another agent's card starts with no question open and no old error
  useEffect(() => {
    setAsking(false);
    setError(null);
  }, [c.id]);
  const paused = c.editor.status === 'paused';

  const set = async (status: 'active' | 'paused', mode: 'now' | 'after_task') => {
    setBusy(true);
    setError(null);
    try {
      await post(`/api/admin/editors/${encodeURIComponent(c.id)}/status`, { status, pause_mode: mode });
      setAsking(false);
      onSaid(
        status === 'active'
          ? t('office.pause.done.resumed', { name: c.name })
          : mode === 'now'
            ? t('office.pause.done.now', { name: c.name })
            : t('office.pause.done.after', { name: c.name }),
      );
    } catch (e) {
      const lastWriter = e instanceof ApiError && (e.data as { why?: string } | undefined)?.why === 'lastWriter';
      setError({
        text: lastWriter
          ? t('agents.pause.lastWriter')
          : e instanceof ApiError && e.message
            ? e.message
            : t(status === 'active' ? 'office.resume.failed' : 'office.pause.failed'),
        lastWriter,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="office-agent-pause">
      {paused ? (
        <button type="button" className="btn small" onClick={() => void set('active', 'after_task')} disabled={busy}>
          <Play size={13} /> {busy ? t('admin.working') : t('agents.action.resume')}
        </button>
      ) : !asking ? (
        <button ref={opener} type="button" className="btn small" onClick={() => setAsking(true)} disabled={busy}>
          <Pause size={13} /> {t('agents.pause.title', { name: c.name })}
        </button>
      ) : (
        <fieldset className="choices" aria-labelledby={`${id}-g`} ref={choices}>
          <p id={`${id}-g`} className="ask">
            {t('agents.pause.title', { name: c.name })}
          </p>
          <button
            type="button"
            onClick={() => void set('paused', 'after_task')}
            disabled={busy}
            // biome-ignore lint/a11y/noAutofocus: focus moves to the choices the person has just asked for with Pause
            autoFocus
          >
            <b>{t('agents.pause.after')}</b>
            <span>{t('agents.pause.after.note')}</span>
          </button>
          <button type="button" onClick={() => void set('paused', 'now')} disabled={busy}>
            <b>{t('agents.pause.now')}</b>
            <span>{t('agents.pause.now.note')}</span>
          </button>
          <button type="button" className="btn small ghost" onClick={cancel} disabled={busy}>
            {t('common.cancel')}
          </button>
        </fieldset>
      )}
      {installPaused && !paused && <p className="note">{t('agents.policy.paused')}</p>}
      {error && (
        <p className="office-error" role="alert">
          {error.text}
          {error.lastWriter && !installPaused && <> {t('office.pause.lastWriter.all')}</>}
        </p>
      )}
    </div>
  );
}
