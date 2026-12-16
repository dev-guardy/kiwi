/**
 * The parts of an agent's page that are read, not edited: what it is doing and why, how its work
 * has gone, how its profile changed, and what it remembers.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { del } from '../../api';
import { Badge, Time } from '../../components/ui';
import { useT } from '../../i18n';
import type { Key } from '../../i18n/locales/en';
import { fmtNum } from '../../util';
import { Confirm, Empty, LoadError, Pending, useLoad, useNotify } from '../ui';
import { usd } from './bits';
import { choiceLabel } from './Effects';
import type { Agent, Detail, Fields, HistoryEntry, Indicators, MemoryEntry, Work, WorkTask } from './types';

const EDITORIAL = new Set(['write', 'review', 'discover', 'organise', 'trial']);

function TaskLine({ task, showWhy = false }: { task: WorkTask; showWhy?: boolean }) {
  const t = useT();
  const kind = EDITORIAL.has(task.kind)
    ? t(`agents.kind.${task.kind}` as Key)
    : t('agents.kind.other', { kind: task.kind });
  const why = task.chosen
    ? task.chosen.by === 'preference'
      ? t('agents.now.why.preference', { window: t(`agents.fx.window.${task.chosen.window}` as Key) })
      : t(task.chosen.by === 'order' ? 'agents.now.why.order' : 'agents.now.why.queue')
    : null;
  const tone =
    task.status === 'failed' ? 'del' : task.status === 'running' ? 'accent' : task.status === 'done' ? 'ok' : '';
  return (
    <li className="agt-task">
      <span className="agt-task-head">
        <Badge tone={tone}>{t(`agents.status.${task.status}` as Key)}</Badge>
        <b>{kind}</b>
        {task.title ? (
          <span className="agt-task-title">{task.title}</span>
        ) : task.kind === 'write' || task.kind === 'review' ? (
          <span className="agt-muted">{t('agents.now.restricted')}</span>
        ) : null}
      </span>
      <span className="agt-task-sub">
        {showWhy && why && <span>{why}</span>}
        <Time iso={task.finished_at ?? task.started_at} />
      </span>
      {task.error && <span className="agt-task-error">{task.error}</span>}
    </li>
  );
}

/** Its task now and why it took it, its last steps, what failed, and what of its work waits for a person. For the office, too (api/editors.ts /work). */
export function WorkSection({ agent }: { agent: Agent }) {
  const t = useT();
  const { data, error, reload } = useLoad<Work>(`/api/admin/editors/${agent.id}/work`);
  if (error && !data) return <LoadError text={error} onRetry={() => void reload()} />;
  if (!data) return <Pending lines={4} onRetry={() => void reload()} />;
  return (
    <div className="agt-work">
      <div>
        {data.current.length ? (
          <ul className="agt-tasks">
            {data.current.map((task) => (
              <TaskLine key={task.id} task={task} showWhy />
            ))}
          </ul>
        ) : (
          <p className="agt-muted">{t('agents.now.none')}</p>
        )}
        <h4 className="agt-h4">{t('agents.now.holds')}</h4>
        {data.holds.length ? (
          <ul className="agt-tasks">
            {data.holds.map((h) => (
              <li key={h.id} className="agt-task">
                <span className="agt-task-head">
                  <Badge tone={h.stage === 'held' ? 'warn' : ''}>{t(`agents.now.stage.${h.stage}` as Key)}</Badge>
                  {h.title ? (
                    <Link to={`/review/${h.id}`}>{h.title}</Link>
                  ) : (
                    <span className="agt-muted">{t('agents.now.restricted')}</span>
                  )}
                </span>
                <span className="agt-task-sub">
                  <Time iso={h.at} />
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="agt-muted">{t('agents.now.holds.none')}</p>
        )}
        {data.failures.length > 0 && (
          <>
            <h4 className="agt-h4">{t('agents.now.failures')}</h4>
            <ul className="agt-tasks">
              {data.failures.map((task) => (
                <TaskLine key={task.id} task={task} />
              ))}
            </ul>
          </>
        )}
      </div>
      <div>
        <h4 className="agt-h4 first">{t('agents.now.steps')}</h4>
        {data.steps.length ? (
          <ol className="agt-steps">
            {data.steps.slice(0, 12).map((s, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: steps have no id and several can share a time; the list is drawn whole as read and its rows hold no state
              <li key={`${s.at}-${i}`}>
                <span>
                  {t(`agents.verb.${s.verb}` as Key)}
                  {s.title && <span className="agt-task-title"> · {s.title}</span>}
                </span>
                <Time iso={s.at} />
              </li>
            ))}
          </ol>
        ) : (
          <p className="agt-muted">{t('agents.now.steps.none')}</p>
        )}
        <h4 className="agt-h4">{t('agents.now.recent')}</h4>
        {data.recent.length ? (
          <ul className="agt-tasks">
            {data.recent.slice(0, 8).map((task) => (
              <TaskLine key={task.id} task={task} showWhy />
            ))}
          </ul>
        ) : (
          <p className="agt-muted">{t('agents.now.recent.none')}</p>
        )}
      </div>
    </div>
  );
}

/** Tiles, each counted on its own over the same days. Never folded into one number. */
export function IndicatorsSection({ ind }: { ind: Indicators }) {
  const t = useT();
  const w = ind.work ?? { done: 0, failed: 0, limited: 0 };
  const a = ind.authored ?? { proposed: 0, approved: 0, rejected: 0, waiting: 0, by_agent: 0 };
  const r = ind.reviews ?? { reviews: 0, passed: 0, changed: 0, held: 0, person: 0, independent: 0, with_counter: 0 };
  const rounds = r.passed + r.changed + r.held + r.person;
  const s = ind.spend;
  const n = (v: Record<string, number>) => Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fmtNum(x)]));
  return (
    <>
      <p className="adm-hint agt-lead">{t('agents.ind.note', { days: ind.days })}</p>
      <div className="agt-tiles">
        <div className="adm-tile">
          <span className="adm-tile-label">{t('agents.ind.tasks')}</span>
          <span className="agt-tile-value">{t('agents.ind.tasks.value', n(w))}</span>
          {w.limited > 0 && <span className="adm-tile-note">{t.n('agents.ind.tasks.limited', w.limited)}</span>}
        </div>
        <div className="adm-tile">
          <span className="adm-tile-label">{t('agents.ind.authored')}</span>
          <span className="agt-tile-value">{t('agents.ind.authored.value', n(a))}</span>
          <span className="adm-tile-note">{t('agents.ind.authored.note', n(a))}</span>
        </div>
        <div className="adm-tile">
          <span className="adm-tile-label">{t('agents.ind.reviews')}</span>
          <span className="agt-tile-value">{t.n('agents.ind.reviews.value', r.reviews)}</span>
          <span className="adm-tile-note">{t('agents.ind.reviews.note', n(r))}</span>
        </div>
        <div className="adm-tile">
          <span className="adm-tile-label">{t('agents.ind.independent')}</span>
          <span className="agt-tile-value">
            {t('agents.ind.independent.value', { independent: fmtNum(r.independent), total: fmtNum(rounds) })}
          </span>
          <span className="adm-tile-note">
            {t('agents.ind.independent.note', { with_counter: fmtNum(r.with_counter) })}
          </span>
        </div>
        <div className="adm-tile">
          <span className="adm-tile-label">{t('agents.ind.spend', { days: s.days })}</span>
          <span className="agt-tile-value">{t('agents.ind.spend.value', { tokens: fmtNum(s.tokens) })}</span>
          <span className="adm-tile-note">
            {s.usd === null && s.calls > 0
              ? t('agents.ind.spend.unknown', { calls: fmtNum(s.calls) })
              : t(s.unpriced > 0 ? 'agents.ind.spend.usdAtLeast' : 'agents.ind.spend.usd', {
                  calls: fmtNum(s.calls),
                  usd: usd(s.usd ?? 0),
                })}
          </span>
          {s.unpriced > 0 && s.usd !== null && (
            <span className="adm-tile-note">{t.n('agents.ind.spend.unpriced', s.unpriced)}</span>
          )}
          {s.estimated > 0 && <span className="adm-tile-note">{t.n('agents.ind.spend.estimated', s.estimated)}</span>}
        </div>
      </div>
    </>
  );
}

/** A field's value as a person reads it, for the history's before and after. */
function shown(t: ReturnType<typeof useT>, field: keyof Fields, v: unknown, collections: Map<string, string>): string {
  if (v === null || v === undefined || v === '') return '—';
  if (field === 'roles') return (v as string[]).map((r) => t(`agents.role.${r}` as Key)).join(', ');
  if (field === 'dispositions')
    return Object.entries(v as Record<string, string>)
      .map(([k, x]) => `${t(`agents.d.${k}` as Key)}: ${t(choiceLabel(k, x))}`)
      .join(' · ');
  if (field === 'limits')
    return Object.entries(v as Record<string, number>)
      .map(([k, x]) => `${t(`agents.limit.${k}` as Key)} ${fmtNum(x)}`)
      .join(' · ');
  if (field === 'memory')
    return Object.entries(v as Record<string, number>)
      .map(([k, x]) => `${t(`agents.memory.${k}` as Key)} ${fmtNum(x)}`)
      .join(' · ');
  if (field === 'tools') {
    const tools = v as Fields['tools'];
    return `${t(`agents.field.publish.${tools.publish}`)} · ${t(`agents.field.merge.${tools.merge}`)}`;
  }
  if (field === 'hours') {
    const h = v as NonNullable<Fields['hours']>;
    return `${h.from}–${h.to}${h.days.length ? ` (${h.days.map((d) => t(`agents.day.${d}` as Key)).join(', ')})` : ''}`;
  }
  if (field === 'scope') {
    const s = v as Fields['scope'];
    // A collection this administrator may not read is counted, never named (the list holds only those they may).
    const hidden = s.collections?.filter((c) => !collections.has(c)).length ?? 0;
    const named = s.collections
      ? [
          ...s.collections.flatMap((c) => collections.get(c) ?? []),
          ...(hidden ? [t.n('agents.field.collections.hidden', hidden)] : []),
        ].join(', ')
      : t('agents.field.collections.all');
    return `${named} · ${s.languages ? s.languages.join(', ') : t('agents.field.languages.all')}`;
  }
  if (field === 'icon') return t(`agents.icon.${String(v)}` as Key);
  return String(v);
}

const FIELD_LABEL: Partial<Record<string, Key>> = {
  name: 'agents.field.name',
  icon: 'agents.field.icon',
  intro: 'agents.field.intro',
  roles: 'agents.group.roles',
  dispositions: 'agents.group.dispositions',
  scope: 'agents.group.scope',
  model: 'agents.field.model',
  tools: 'agents.group.tools',
  limits: 'agents.group.limits',
  memory: 'agents.group.memory',
  hours: 'agents.group.hours',
  style_note: 'agents.field.style',
};

/** Every version: who made it and what changed, with the values before and after for an edit. */
export function HistorySection({
  history,
  collections,
}: {
  history: HistoryEntry[];
  collections: Array<{ id: string; name: string }>;
}) {
  const t = useT();
  const names = new Map(collections.map((c) => [c.id, c.name]));
  if (history.length === 0) return <p className="agt-muted">{t('agents.history.none')}</p>;
  return (
    <ol className="agt-history">
      {history.map((h, i) => {
        const before = history[i + 1]?.snapshot ?? null;
        const fields = h.changed.filter((f) => f in FIELD_LABEL) as Array<keyof Fields>;
        return (
          <li key={`${h.version}-${h.at}`}>
            <div className="agt-history-head">
              <b>{t('agents.version', { n: h.version })}</b>
              <span>{t(`agents.history.action.${h.action}` as Key)}</span>
              <span className="agt-muted">
                {h.by_name ? t('agents.history.by', { name: h.by_name }) : t('agents.history.bySystem')}
              </span>
              <Time iso={h.at} />
            </div>
            {fields.length > 0 && (
              <details className="agt-history-diff">
                <summary>
                  {t('agents.history.changed', { list: fields.map((f) => t(FIELD_LABEL[f]!)).join(', ') })}
                </summary>
                <dl>
                  {fields.map((f) => (
                    <div key={f}>
                      <dt>{t(FIELD_LABEL[f]!)}</dt>
                      {before && (
                        <dd>
                          <span className="agt-muted">{t('agents.history.was')}</span> {shown(t, f, before[f], names)}
                        </dd>
                      )}
                      <dd>
                        <span className="agt-muted">{t('agents.history.now')}</span>{' '}
                        {shown(t, f, h.snapshot?.[f], names)}
                      </dd>
                    </div>
                  ))}
                </dl>
              </details>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** What it remembers, counted, the entries on request, and the way to make it forget. */
export function MemorySection({ detail, onReset }: { detail: Detail; onReset: () => void }) {
  const t = useT();
  const notify = useNotify();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const a = detail.agent;
  const m = detail.memory;
  const checked = m.checked ?? 0;
  const rejected = m.rejected ?? 0;
  const other = Object.values(m).reduce((x, y) => x + y, 0) - checked - rejected;
  const total = checked + rejected + other;
  return (
    <div className="agt-memory">
      <p>{t('agents.memory.counts', { checked: fmtNum(checked), rejected: fmtNum(rejected), other: fmtNum(other) })}</p>
      <p className="adm-hint">
        {t.n('agents.memory.policy', a.memory.retainDays, { max: fmtNum(a.memory.maxEntries) })}
      </p>
      <div className="adm-actions agt-row-actions">
        <button
          type="button"
          className="btn small"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          disabled={total === 0}
        >
          {t('agents.memory.show')}
        </button>
        <button
          type="button"
          className="btn small adm-danger-ghost"
          onClick={() => setConfirm(true)}
          disabled={total === 0}
        >
          {t('agents.memory.reset')}
        </button>
      </div>
      {open && <MemoryEntries id={a.id} />}
      {confirm && (
        <Confirm
          title={t('agents.memory.reset.title', { name: a.name })}
          action={t('agents.memory.reset')}
          danger
          onClose={() => setConfirm(false)}
          onConfirm={async () => {
            const r = await del<{ deleted: number }>(`/api/admin/editors/${a.id}/memory`);
            notify(t.n('agents.memory.reset.done', r.deleted, { name: a.name }));
            setOpen(false);
            onReset();
          }}
        >
          <p>{t('agents.memory.reset.body')}</p>
        </Confirm>
      )}
    </div>
  );
}

function MemoryEntries({ id }: { id: string }) {
  const t = useT();
  const { data, error, reload } = useLoad<{ entries: MemoryEntry[]; hidden: number }>(
    `/api/admin/editors/${id}/memory`,
  );
  if (error && !data) return <LoadError text={error} onRetry={() => void reload()} />;
  if (!data) return <Pending lines={3} />;
  return (
    <>
      {data.entries.length === 0 ? (
        <Empty title={t('agents.memory.empty')} />
      ) : (
        <ul className="agt-tasks">
          {data.entries.map((e) => (
            <li key={e.id} className="agt-task">
              <span className="agt-task-head">
                <Badge tone={e.kind === 'rejected' ? 'warn' : ''}>{t(`agents.memory.kind.${e.kind}` as Key)}</Badge>
                {e.claim && <span className="agt-task-title">{e.claim}</span>}
                {e.resolved_at && <Badge tone="ok">{t('agents.memory.resolved')}</Badge>}
              </span>
              {e.note && <span className="agt-task-sub">{e.note}</span>}
              <span className="agt-task-sub">
                <Time iso={e.created_at} />
              </span>
            </li>
          ))}
        </ul>
      )}
      {data.hidden > 0 && <p className="adm-hint">{t.n('agents.memory.hidden', data.hidden)}</p>}
    </>
  );
}
