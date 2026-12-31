/**
 * The work, task by task (spec §10): what runs now and why, what waits and what it waits for,
 * what failed and how, what finished and what it cost. One task opens with its reason, the
 * versions it works from, the agent and profile version, its attempts, its result and its model
 * calls, and the way to run it again or take back an order where the server allows it.
 *
 * The state is in the address (?status=, ?lane=, ?page=, ?task=), so a reload or the back button
 * lands on the same list and the same task. A task about something this administrator may not
 * read keeps its kind, state, times and cost and loses its subject, its error and its result.
 */
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { del, post } from '../api';
import { Lock, Refresh } from '../components/icons';
import { Badge, Time, type Tone } from '../components/ui';
import { type Key, type Translate, useT } from '../i18n';
import { fmtNum, taskLabel } from '../util';
import {
  errorText,
  type LaneId,
  type OpsTask,
  type OpsTaskDetail,
  type OpsTaskList,
  type TaskState,
  type WorkClass,
} from './api';
import { Cost, Tokens, useDuration } from './figures';
import {
  Confirm,
  Dialog,
  Empty,
  FilterTabs,
  ListPages,
  LoadError,
  SectionHead,
  SkeletonRows,
  TableFrame,
  Updated,
  useEvery,
  useLoad,
  useNotify,
  WaitRows,
} from './ui';

const STATES: TaskState[] = ['running', 'queued', 'failed', 'done'];
const STATE_LABEL: Record<TaskState, Key> = {
  running: 'admin.tasks.status.running',
  queued: 'admin.tasks.status.queued',
  failed: 'admin.tasks.status.failed',
  done: 'admin.tasks.status.done',
};
const LANES: LaneId[] = ['intake', 'web', 'model', 'light', 'control'];
const LANE_LABEL: Record<LaneId, Key> = {
  intake: 'admin.lanes.lane.intake',
  web: 'admin.lanes.lane.web',
  model: 'admin.lanes.lane.model',
  light: 'admin.lanes.lane.light',
  control: 'admin.lanes.lane.control',
};
const CLASS_LABEL: Record<WorkClass, Key> = {
  order: 'admin.backlog.class.order',
  correct: 'admin.backlog.class.correct',
  intake: 'admin.backlog.class.intake',
  pulled: 'admin.backlog.class.pulled',
  overview: 'admin.backlog.class.overview',
  plan: 'admin.backlog.class.plan',
  page: 'admin.backlog.class.page',
  upkeep: 'admin.backlog.class.upkeep',
};
const WAIT_LABEL: Record<NonNullable<OpsTask['waiting']>, Key> = {
  ready: 'admin.task.wait.ready',
  paused: 'admin.task.wait.paused',
  budget: 'admin.task.wait.budget',
  retry: 'admin.task.wait.retry',
  settling: 'admin.task.wait.settling',
  scheduled: 'admin.task.wait.scheduled',
};
/** A runner's step while it works (server agents/current.ts); a step this build does not know is left out. */
const STEPS = new Set([
  'reading',
  'looking',
  'linking',
  'planning',
  'researching',
  'writing',
  'amending',
  'verifying',
  'publishing',
  'indexing',
  'patrolling',
  'filing',
]);

/** What the list is read again after, while it is in view: the running list moves by the second, the rest by the minute. */
const RELOAD_RUNNING_MS = 5000;
const RELOAD_MS = 20_000;

/** The state of a task in words, with a mark; never by colour alone. */
function StateBadge({ task }: { task: OpsTask }) {
  const t = useT();
  const tone: Tone | null =
    task.status === 'running'
      ? 'ok'
      : task.status === 'failed'
        ? 'del'
        : task.status === 'queued' && (task.waiting === 'paused' || task.waiting === 'budget')
          ? 'warn'
          : null;
  const label =
    task.status === 'queued' && task.waiting
      ? t(WAIT_LABEL[task.waiting])
      : task.status === 'cancelled'
        ? t('admin.task.cancelled')
        : t(STATE_LABEL[task.status as TaskState]);
  return <Badge tone={tone}>{label}</Badge>;
}

/** What a running task is doing now: its runner's step, and how far, when the runner says. */
function Step({ task }: { task: OpsTask }) {
  const t = useT();
  const r = task.runner;
  if (!r) return null;
  const step = STEPS.has(r.state) ? t(`office.state.${r.state}` as Key) : null;
  const of =
    r.progress_total && r.progress_done !== null
      ? t('admin.task.progress', { done: fmtNum(r.progress_done), total: fmtNum(r.progress_total) })
      : null;
  if (!step && !of) return null;
  return <span className="adm-cell-sub">{[step, of].filter(Boolean).join(' · ')}</span>;
}

/** The subject of a task: a link to the page or source when readable, "restricted" when not, the whole wiki for a round. */
function Subject({ task, link = true }: { task: OpsTask; link?: boolean }) {
  const t = useT();
  if (task.round) return <span className="adm-muted">{t('admin.task.round')}</span>;
  if (task.restricted)
    return (
      <span className="adm-muted" title={t('admin.task.restricted.hint')}>
        <Lock size={12} /> {t('admin.task.restricted')}
      </span>
    );
  const x = task.target;
  if (!x) return <span className="adm-muted">{t('admin.task.noSubject')}</span>;
  const href =
    x.type === 'page' && x.id
      ? `/a/${x.id}`
      : x.type === 'source' && x.id
        ? `/d/${x.id}`
        : x.type === 'proposal' && x.id
          ? `/review/${x.id}`
          : x.type === 'trial'
            ? '/admin?tab=editors'
            : null;
  const title = x.title || t(`admin.task.target.${x.type}` as Key);
  return (
    <>
      {link && href ? <Link to={href}>{title}</Link> : <span>{title}</span>}
      {x.unborn && <Badge className="adm-inline-badge">{t('admin.task.unborn')}</Badge>}
    </>
  );
}

/** Why the task exists: a person's order, or the class of work the system queued it as. */
function reasonOf(t: Translate, task: OpsTask): string {
  const parts = [
    task.ordered
      ? task.ordered.by
        ? t('admin.task.orderedBy', { name: task.ordered.by })
        : t('admin.task.ordered')
      : t(CLASS_LABEL[task.class]),
  ];
  if (task.patrol) parts.push(t('admin.task.byPatrol'));
  if (task.forced) parts.push(t('admin.task.forced'));
  return parts.join(' · ');
}

function TaskRow({ task, onOpen, state }: { task: OpsTask; onOpen: (id: string) => void; state: boolean }) {
  const t = useT();
  const duration = useDuration();
  const [now] = useState(() => Date.now());
  const when =
    task.status === 'running' && task.started_at ? (
      <>
        <Time iso={task.started_at} />
        <span className="adm-cell-sub">
          {t('admin.task.for', { time: duration(now - Date.parse(task.started_at)) })}
        </span>
      </>
    ) : task.status === 'queued' ? (
      task.waiting === 'retry' || task.waiting === 'scheduled' || task.waiting === 'settling' ? (
        <>
          <span className="adm-cell-sub">{t('admin.task.notBefore')}</span>
          <Time iso={task.run_after} />
        </>
      ) : (
        <Time iso={task.created_at} />
      )
    ) : (
      <>
        <Time iso={task.finished_at ?? task.created_at} />
        {task.started_at && task.finished_at && (
          <span className="adm-cell-sub">
            {t('admin.task.took', { time: duration(Date.parse(task.finished_at) - Date.parse(task.started_at)) })}
          </span>
        )}
      </>
    );
  return (
    <tr>
      <th scope="row" className="name">
        <span className="adm-task-subject">
          <Subject task={task} />
          {/* Among finished work only a cancelled task is said to be other than done. */}
          {!state && task.status === 'cancelled' && (
            <Badge className="adm-inline-badge">{t('admin.task.cancelled')}</Badge>
          )}
        </span>
        <span className="adm-cell-sub">
          {taskLabel(t, task.kind)} · {reasonOf(t, task)}
        </span>
      </th>
      {state && (
        <td className="wrap">
          <StateBadge task={task} />
          <Step task={task} />
          {task.status === 'failed' && task.error && (
            <span className="adm-cell-sub adm-task-error-line">{task.error}</span>
          )}
        </td>
      )}
      <td className={`c-opt${task.agent ? '' : ' zero'}`}>
        {task.agent ? (
          <>
            {task.agent.name}
            {task.agent.version !== null && (
              <span className="adm-cell-sub">{t('agents.version', { n: task.agent.version })}</span>
            )}
          </>
        ) : (
          '–'
        )}
      </td>
      <td className={`num c-opt${task.attempts === 0 ? ' zero' : ''}`}>
        {fmtNum(task.attempts)} / {fmtNum(task.max_attempts)}
      </td>
      <td className="num">{when}</td>
      <td className="num c-opt2">
        <Tokens spend={task.cost} />
        {task.cost.calls > 0 && (
          <span className="adm-cell-sub">
            <Cost spend={task.cost} detail={false} />
          </span>
        )}
      </td>
      <td className="adm-cell-action">
        <button
          type="button"
          className="btn small"
          onClick={() => onOpen(task.id)}
          aria-label={t('admin.task.openNamed', { kind: taskLabel(t, task.kind), id: task.id })}
          title={`#${task.id}`}
        >
          {t('admin.task.open')}
        </button>
      </td>
    </tr>
  );
}

// ───────── one task ─────────

const PURPOSE: Array<[prefix: string, label: Key]> = [
  ['compile.verify', 'admin.purpose.verify'],
  ['compile.write', 'admin.purpose.write'],
  ['compile.patch', 'admin.purpose.amend'],
  ['compile.amend', 'admin.purpose.amend'],
  ['compile.lead', 'admin.purpose.lead'],
  ['compile.outline', 'admin.purpose.plan'],
  ['compile.attach', 'admin.purpose.plan'],
  ['compile.memo', 'admin.purpose.plan'],
  ['compile.resolve', 'admin.purpose.concepts'],
  ['compile.own_name', 'admin.purpose.concepts'],
  ['ingest.profile', 'admin.purpose.profile'],
  ['ingest.relate', 'admin.purpose.relate'],
  ['ingest.records', 'admin.purpose.records'],
  ['ingest.columns', 'admin.purpose.columns'],
  ['ingest.people', 'admin.purpose.people'],
  ['ingest.card', 'admin.purpose.profile'],
  ['vision', 'admin.purpose.vision'],
  ['patrol.conflicts', 'admin.purpose.conflicts'],
  ['review', 'admin.purpose.review'],
  ['answer', 'admin.purpose.answer'],
  ['read.ahead', 'admin.purpose.ahead'],
  ['compile.mention', 'admin.purpose.concepts'],
  ['compile.unname', 'admin.purpose.concepts'],
  ['compile.aside', 'admin.purpose.profile'],
  ['compile.editorial', 'admin.purpose.plan'],
  ['knowledge.extract', 'admin.purpose.claims'],
  ['knowledge.verify', 'admin.purpose.verify'],
  ['knowledge', 'admin.purpose.conflicts'],
  ['social', 'admin.purpose.check'],
  ['blog', 'admin.purpose.blog'],
  ['community', 'admin.purpose.community'],
  ['comments', 'admin.purpose.comments'],
  ['search', 'admin.purpose.search'],
  ['drive', 'admin.purpose.drive'],
];
const purposeLabel = (t: Translate, p: string) => {
  const hit = PURPOSE.find(([prefix]) => p === prefix || p.startsWith(`${prefix}.`));
  return hit ? t(hit[1]) : p;
};

const RESULT_LABEL: Record<string, Key> = {
  segments: 'admin.result.segments',
  tokens: 'admin.result.tokens',
  figures_read: 'admin.result.figures_read',
  figures_failed: 'admin.result.figures_failed',
  indexed: 'admin.result.indexed',
  removed: 'admin.result.removed',
  queued: 'admin.result.queued',
  placed: 'admin.result.placed',
  dropped: 'admin.result.dropped',
  asked: 'admin.result.asked',
  candidates: 'admin.result.candidates',
  created: 'admin.result.created',
};

function Result({ task }: { task: OpsTaskDetail }) {
  const t = useT();
  const r = task.result;
  if (task.restricted) return <p className="adm-muted">{t('admin.task.restricted.result')}</p>;
  if (task.status !== 'done')
    return (
      <p className="adm-muted">
        {t(task.status === 'failed' ? 'admin.task.result.failed' : 'admin.task.result.notYet')}
      </p>
    );
  if (!r) return <p className="adm-muted">{t('admin.task.result.none')}</p>;
  if (Array.isArray(r))
    return (
      <ul className="adm-task-variants">
        {r.map((v, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a finished task's results are records without an id, and they do not change once the task is done
          <li key={i}>
            {v.held ? (
              <Badge tone="accent">{t('admin.task.result.held')}</Badge>
            ) : typeof v.seq === 'number' && typeof v.article === 'string' ? (
              <Link to={`/a/${v.article}`}>{t('admin.task.result.published', { n: v.seq })}</Link>
            ) : (
              <span>{t('admin.task.result.unchanged')}</span>
            )}
            <span className="adm-cell-sub">
              {[
                typeof v.checked === 'number' &&
                  t('admin.task.result.checked', {
                    checked: fmtNum(v.checked),
                    supported: fmtNum(Number(v.supported ?? 0)),
                  }),
                typeof v.unsupported === 'number' &&
                  v.unsupported > 0 &&
                  t('admin.task.result.unsupported', { n: fmtNum(v.unsupported) }),
                typeof v.dropped === 'number' &&
                  v.dropped > 0 &&
                  t('admin.task.result.dropped', { n: fmtNum(v.dropped) }),
                typeof v.cited === 'number' && t('admin.task.result.cited', { n: fmtNum(v.cited) }),
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </li>
        ))}
      </ul>
    );
  const entries = Object.entries(r).filter(([k, v]) => RESULT_LABEL[k] && v !== null);
  if (entries.length === 0) return <p className="adm-muted">{t('admin.task.result.none')}</p>;
  return (
    <dl className="adm-kv">
      {entries.map(([k, v]) => (
        <div key={k}>
          <dt>{t(RESULT_LABEL[k]!)}</dt>
          <dd>{typeof v === 'boolean' ? t(v ? 'admin.yes' : 'admin.no') : fmtNum(Number(v))}</dd>
        </div>
      ))}
    </dl>
  );
}

function Inputs({ task }: { task: OpsTaskDetail }) {
  const t = useT();
  const x = task.inputs;
  if (task.restricted) return <p className="adm-muted">{t('admin.task.restricted.inputs')}</p>;
  if (!x) return <p className="adm-muted">{t(task.round ? 'admin.task.inputs.round' : 'admin.task.inputs.none')}</p>;
  if ('version' in x)
    return (
      <p>
        {x.version.document_id ? (
          <Link to={`/d/${x.version.document_id}`}>{x.version.filename}</Link>
        ) : (
          x.version.filename
        )}
        <span className="adm-cell-sub">
          {[
            x.version.seq !== null && t('admin.task.inputs.version', { n: x.version.seq }),
            x.version.format?.toUpperCase(),
            t('admin.task.inputs.received'),
          ]
            .filter(Boolean)
            .join(' · ')}{' '}
          <Time iso={x.version.received_at} mode="datetime" />
        </span>
      </p>
    );
  if ('source' in x) return <p>{t.n('admin.task.inputs.sourceVersions', x.source.versions)}</p>;
  return (
    <div className="adm-task-inputs">
      <p className="adm-cell-sub">{t('admin.task.inputs.pages')}</p>
      {x.pages.length === 0 ? (
        <p className="adm-muted">{t('admin.task.inputs.noPage')}</p>
      ) : (
        <ul>
          {x.pages.map((p) => (
            <li key={p.id}>
              <Link to={`/a/${p.id}`}>{p.title}</Link>{' '}
              {p.seq !== null && <span className="adm-cell-sub">{t('admin.recent.rev', { n: p.seq })}</span>}
            </li>
          ))}
        </ul>
      )}
      <p className="adm-cell-sub">{t('admin.task.inputs.sources')}</p>
      <ul>
        {x.sources.map((s) => (
          <li key={s.id}>
            <Link to={`/d/${s.id}`}>{s.title}</Link>{' '}
            <span className="adm-cell-sub">{t.n('admin.task.inputs.versions', s.versions)}</span>
          </li>
        ))}
      </ul>
      {(x.sources_more > 0 || x.sources_restricted > 0 || x.pages_restricted > 0) && (
        <p className="adm-hint">
          {[
            x.sources_more > 0 && t.n('admin.task.inputs.more', x.sources_more),
            x.sources_restricted + x.pages_restricted > 0 &&
              t.n('admin.task.inputs.restricted', x.sources_restricted + x.pages_restricted),
          ]
            .filter(Boolean)
            .join(' ')}
        </p>
      )}
    </div>
  );
}

function TaskDetail({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => Promise<void> }) {
  const t = useT();
  const notify = useNotify();
  const duration = useDuration();
  const { data, error, reload } = useLoad<{ at: string; task: OpsTaskDetail }>(`/api/admin/ops/tasks/${id}`);
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const task = data?.task;

  const retry = async () => {
    setBusy(true);
    try {
      const r = await post<{ queued: boolean; already_queued: boolean }>(`/api/admin/tasks/${id}/retry`);
      notify(r.already_queued ? t('admin.tasks.alreadyQueued') : t('admin.tasks.requeued'));
      await Promise.all([reload(), onChanged()]);
    } catch (e) {
      notify(errorText(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      wide
      title={task ? t('admin.task.title', { kind: taskLabel(t, task.kind), id }) : t('admin.task.titleShort', { id })}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          {task?.cancellable && (
            <button type="button" className="btn adm-danger-ghost" onClick={() => setCancelling(true)} disabled={busy}>
              {t('admin.task.cancelOrder')}
            </button>
          )}
          {task?.retryable && (
            <button type="button" className="btn primary" onClick={() => void retry()} disabled={busy}>
              <Refresh size={14} /> {busy ? t('admin.tasks.retrying') : t('admin.tasks.retry')}
            </button>
          )}
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {t('common.close')}
          </button>
        </>
      }
    >
      {error && !data ? (
        <LoadError text={error} onRetry={() => void reload()} />
      ) : !task ? (
        <SkeletonRows rows={5} />
      ) : (
        <div className="adm-task-detail">
          <dl className="adm-kv">
            <div>
              <dt>{t('admin.tasks.col.state')}</dt>
              <dd>
                <StateBadge task={task} />
                <Step task={task} />
                {task.status === 'queued' && task.waiting && (
                  <span className="adm-cell-sub">{t(`${WAIT_LABEL[task.waiting]}.note` as Key)}</span>
                )}
              </dd>
            </div>
            <div>
              <dt>{t('admin.task.subject')}</dt>
              <dd>
                <Subject task={task} />
                {task.restricted && <span className="adm-cell-sub">{t('admin.task.restricted.hint')}</span>}
              </dd>
            </div>
            <div>
              <dt>{t('admin.task.reason')}</dt>
              <dd>
                {reasonOf(t, task)}
                <span className="adm-cell-sub">
                  {task.ordered ? (
                    <>
                      {t('admin.task.orderedAt')} <Time iso={task.ordered.at} mode="datetime" />
                    </>
                  ) : (
                    t(`${CLASS_LABEL[task.class]}.note` as Key)
                  )}
                </span>
                {task.discard_human && (
                  <Badge tone="warn" className="adm-inline-badge">
                    {t('admin.orders.discard')}
                  </Badge>
                )}
              </dd>
            </div>
            <div>
              <dt>{t('admin.tasks.col.agent')}</dt>
              <dd>
                {task.agent ? (
                  <>
                    <Link to={`/admin?tab=editors&agent=${encodeURIComponent(task.agent.id)}`}>{task.agent.name}</Link>
                    {task.agent.version !== null && (
                      <span className="adm-cell-sub">{t('admin.task.profileVersion', { n: task.agent.version })}</span>
                    )}
                  </>
                ) : (
                  <span className="adm-muted">{t('admin.task.noAgent')}</span>
                )}
                {task.chosen && <span className="adm-cell-sub">{t(`admin.task.chosen.${task.chosen}` as Key)}</span>}
                {task.runner && (
                  <span className="adm-cell-sub">{t('admin.task.runner', { name: task.runner.name })}</span>
                )}
              </dd>
            </div>
            <div>
              <dt>{t('admin.task.number')}</dt>
              <dd className="adm-muted">#{task.id}</dd>
            </div>
            <div>
              <dt>{t('admin.tasks.col.attempts')}</dt>
              <dd>
                {t('admin.task.attempts', { n: fmtNum(task.attempts), max: fmtNum(task.max_attempts) })}
                <span className="adm-cell-sub">
                  {t(
                    task.retryable
                      ? 'admin.task.retryable'
                      : task.status === 'failed'
                        ? 'admin.task.notRetryable'
                        : 'admin.task.retryOnlyFailed',
                  )}
                </span>
              </dd>
            </div>
            <div>
              <dt>{t('admin.task.times')}</dt>
              <dd className="adm-task-times">
                <span>
                  {t('admin.task.created')} <Time iso={task.created_at} mode="datetime" />
                </span>
                {task.started_at && (
                  <span>
                    {t('admin.task.started')} <Time iso={task.started_at} mode="datetime" />
                  </span>
                )}
                {task.finished_at && (
                  <span>
                    {t('admin.task.finished')} <Time iso={task.finished_at} mode="datetime" />
                    {task.started_at && ` (${duration(Date.parse(task.finished_at) - Date.parse(task.started_at))})`}
                  </span>
                )}
                {task.status === 'queued' && Date.parse(task.run_after) > Date.parse(data.at) && (
                  <span>
                    {t('admin.task.notBefore')} <Time iso={task.run_after} mode="datetime" />
                  </span>
                )}
              </dd>
            </div>
          </dl>

          <div className="adm-subhead">
            <h3>{t('admin.task.inputs')}</h3>
          </div>
          <Inputs task={task} />

          <div className="adm-subhead">
            <h3>{t('admin.task.result')}</h3>
          </div>
          <Result task={task} />

          {task.status === 'failed' && (
            <>
              <div className="adm-subhead">
                <h3>{t('admin.task.error')}</h3>
              </div>
              {task.restricted ? (
                <p className="adm-muted">{t('admin.task.restricted.error')}</p>
              ) : (
                <pre className="adm-task-error">{task.error || t('admin.tasks.noError')}</pre>
              )}
            </>
          )}

          <div className="adm-subhead">
            <h3>{t('admin.task.calls')}</h3>
            <span className="adm-section-note">
              <Cost spend={task.cost} />
            </span>
          </div>
          {task.calls.length === 0 ? (
            <p className="adm-muted">{t('admin.task.calls.none')}</p>
          ) : (
            <TableFrame label={t('admin.task.calls')}>
              <table className="adm-table">
                <thead>
                  <tr>
                    <th scope="col">{t('admin.task.calls.purpose')}</th>
                    <th scope="col" className="num">
                      {t('admin.spend.calls')}
                    </th>
                    <th scope="col" className="num">
                      {t('admin.spend.tokens')}
                    </th>
                    <th scope="col" className="num">
                      {t('admin.task.calls.time')}
                    </th>
                    <th scope="col" className="num">
                      {t('admin.spend.cost')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {task.calls.map((c) => (
                    <tr key={`${c.purpose}-${c.model}`}>
                      <th scope="row" title={c.purpose}>
                        {purposeLabel(t, c.purpose)}
                        <span className="adm-cell-sub">{c.model}</span>
                      </th>
                      <td className="num">
                        {fmtNum(c.calls)}
                        {c.failed > 0 && (
                          <small className="adm-bad-note">
                            {t('admin.health.failedHour', { n: fmtNum(c.failed) })}
                          </small>
                        )}
                      </td>
                      <td className="num">
                        <Tokens spend={c} />
                      </td>
                      <td className="num">{duration(c.ms)}</td>
                      <td className="num">
                        <Cost spend={c} detail={false} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableFrame>
          )}
          {task.cost.unpriced > 0 && <p className="adm-hint">{t('admin.cost.unpriced.hint')}</p>}
        </div>
      )}
      {cancelling && task && (
        <Confirm
          title={t('admin.task.cancelOrder.title')}
          action={t('admin.task.cancelOrder')}
          danger
          onClose={() => setCancelling(false)}
          onConfirm={async () => {
            await del(`/api/admin/orders/${task.id}`);
            notify(t('admin.orders.cancelled'));
            await Promise.all([reload(), onChanged()]);
          }}
        >
          <p>{t('admin.task.cancelOrder.body')}</p>
        </Confirm>
      )}
    </Dialog>
  );
}

// ───────── the list ─────────

export function TasksTab() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const status = STATES.find((s) => s === params.get('status')) ?? 'running';
  const lane = LANES.find((l) => l === params.get('lane')) ?? null;
  const page = Math.max(1, Number(params.get('page')) || 1);
  const openId = /^\d{1,18}$/.test(params.get('task') ?? '') ? params.get('task') : null;
  const set = (next: Record<string, string | null>) =>
    setParams(
      (p) => {
        const q = new URLSearchParams(p);
        q.set('tab', 'tasks');
        for (const [k, v] of Object.entries(next))
          if (v === null) q.delete(k);
          else q.set(k, v);
        return q;
      },
      { replace: !('task' in next) },
    );
  const { data, error, stale, reload } = useLoad<OpsTaskList>(
    `/api/admin/ops/tasks?status=${status}${lane ? `&lane=${lane}` : ''}&page=${page}`,
  );
  // What runs moves by the second, and only then is it read that often.
  useEvery(status === 'running' && (data?.counts.running ?? 0) > 0 ? RELOAD_RUNNING_MS : RELOAD_MS, reload);

  const empty: Record<TaskState, [Key, Key | null]> = {
    running: ['admin.tasks.empty.running', 'admin.tasks.empty.running.body'],
    queued: ['admin.tasks.empty.queued', 'admin.tasks.empty.queued.body'],
    failed: ['admin.tasks.failed.none', null],
    done: ['admin.tasks.empty.done', null],
  };
  const emptyBody = lane
    ? t('admin.tasks.empty.lane', { lane: t(LANE_LABEL[lane]) })
    : empty[status][1] && t(empty[status][1]!);

  return (
    <section aria-labelledby="adm-tasks-title">
      <SectionHead
        id="adm-tasks-title"
        title={t('admin.tasks.title')}
        sub={t('admin.tasks.sub')}
        actions={<Updated at={data?.at} busy={stale} failed={!!error && !!data} onRefresh={reload} />}
      />

      <div className="adm-bar">
        <FilterTabs
          label={t('admin.tasks.filter.state')}
          value={status}
          onChange={(s) => set({ status: s === 'running' ? null : s, page: null })}
          options={STATES.map((s) => ({
            id: s,
            label: t(STATE_LABEL[s]),
            n: data ? data.counts[s] : null,
            tone: s === 'failed' ? 'del' : undefined,
          }))}
        />
        <div className="adm-tools">
          <label className="adm-select">
            <span className="sr-only">{t('admin.tasks.filter.lane')}</span>
            <select value={lane ?? ''} onChange={(e) => set({ lane: e.target.value || null, page: null })}>
              <option value="">{t('admin.tasks.filter.allLanes')}</option>
              {LANES.map((l) => (
                <option key={l} value={l}>
                  {t(LANE_LABEL[l])}
                  {data ? ` (${fmtNum(data.lanes[l])})` : ''}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {error && !data ? (
        <LoadError text={error} onRetry={() => void reload()} />
      ) : data && data.tasks.length === 0 ? (
        <Empty title={t(empty[status][0])}>{emptyBody}</Empty>
      ) : (
        <>
          <TableFrame label={t('admin.tasks.title')} busy={stale} className="adm-tasks">
            <table className="adm-table">
              <thead>
                <tr>
                  <th scope="col">{t('admin.tasks.col')}</th>
                  {status !== 'done' && <th scope="col">{t('admin.tasks.col.state')}</th>}
                  <th scope="col" className="c-opt">
                    {t('admin.tasks.col.agent')}
                  </th>
                  <th scope="col" className="num c-opt">
                    {t('admin.tasks.col.attempts')}
                  </th>
                  <th scope="col" className="num">
                    {t('admin.tasks.col.when')}
                  </th>
                  <th scope="col" className="num c-opt2">
                    {t('admin.tasks.col.cost')}
                  </th>
                  <th scope="col">
                    <span className="sr-only">{t('admin.task.open')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data ? (
                  data.tasks.map((task) => (
                    <TaskRow key={task.id} task={task} state={status !== 'done'} onOpen={(id) => set({ task: id })} />
                  ))
                ) : (
                  <WaitRows
                    cols={status === 'done' ? 6 : 7}
                    rows={5}
                    classes={
                      status === 'done'
                        ? ['', 'c-opt', 'c-opt', '', 'c-opt2', '']
                        : ['', '', 'c-opt', 'c-opt', '', 'c-opt2', '']
                    }
                  />
                )}
              </tbody>
            </table>
          </TableFrame>
          {data && (
            <ListPages
              page={page}
              size={data.size}
              total={data.total}
              shown={data.tasks.length}
              onPage={(p) => set({ page: p === 1 ? null : String(p) })}
              label={t('admin.tasks.pager')}
              range="admin.tasks.range"
            />
          )}
        </>
      )}
      <p className="adm-hint">{t(status === 'done' ? 'admin.tasks.hint.done' : 'admin.tasks.hint')}</p>

      {openId && <TaskDetail id={openId} onClose={() => set({ task: null })} onChanged={reload} />}
    </section>
  );
}
