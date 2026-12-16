import { type FormEvent, useEffect, useState } from 'react';
import { patch } from '../api';
import { activeLocale, useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { fmtNum, fmtTime } from '../util';
import { errorText } from './api';
import { Empty, FormError, LoadError, Pending, TableFrame, TextField, useEvery, useLoad, useNotify } from './ui';

/** The classes of work, soonest first, as the server orders them (server/src/tasks/schedule.ts). */
type WorkClass = 'order' | 'correct' | 'intake' | 'pulled' | 'overview' | 'plan' | 'page' | 'upkeep';

interface Line {
  class: WorkClass;
  waiting: number;
  /** Of those, how many may not start until the day's budget is whole again. */
  held: number;
  tokens: number;
  seconds: number;
}

interface Budget {
  tokens_per_day: number;
  reserve_percent: number;
  reserve_max: number;
  refresh_per_round: number;
  refresh_max: number;
  /** Sources carried least that the patrol repairs per round (server/src/compile/coverage.ts). */
  cover_per_round: number;
  cover_max: number;
  spent: number;
  /** What may still start today. */
  open: 'all' | 'corrections' | 'orders';
  resumes_at: string;
}

/** What the work waits on, in the order the server looks at them (server/src/tasks/lanes.ts). */
type Lane = 'control' | 'light' | 'intake' | 'web' | 'model';

interface LaneLine {
  lane: Lane;
  running: number;
  cap: number;
  /** Queued and free to start now; of those, how many the day's budget holds back. */
  ready: number;
  budget: number;
  /** Queued for a later moment: waiting for more mentions to arrive, or for another try after a failure. */
  settling: number;
  backoff: number;
  /** What the ready work is waiting on; null when nothing is ready or it is starting. */
  waits_on: 'lane' | 'agents' | 'budget' | null;
}

interface BacklogData {
  lines: Line[];
  lanes?: LaneLine[];
  /** Pages across documents with new mentions, held until the files have been read. */
  held_concepts?: number;
  seats: number;
  /** Agents with a task now. */
  busy: number;
  hours_at_seats: number;
  days_at_budget: number | null;
  measured: boolean;
  budget: Budget;
  patrol_minutes: number;
}

const CLASS_LABEL: Record<WorkClass, [Key, Key]> = {
  order: ['admin.backlog.class.order', 'admin.backlog.class.order.note'],
  correct: ['admin.backlog.class.correct', 'admin.backlog.class.correct.note'],
  intake: ['admin.backlog.class.intake', 'admin.backlog.class.intake.note'],
  pulled: ['admin.backlog.class.pulled', 'admin.backlog.class.pulled.note'],
  overview: ['admin.backlog.class.overview', 'admin.backlog.class.overview.note'],
  plan: ['admin.backlog.class.plan', 'admin.backlog.class.plan.note'],
  page: ['admin.backlog.class.page', 'admin.backlog.class.page.note'],
  upkeep: ['admin.backlog.class.upkeep', 'admin.backlog.class.upkeep.note'],
};

const LANE_LABEL: Record<Lane, Key> = {
  intake: 'admin.lanes.lane.intake',
  web: 'admin.lanes.lane.web',
  model: 'admin.lanes.lane.model',
  light: 'admin.lanes.lane.light',
  control: 'admin.lanes.lane.control',
};
/** The lanes as a person reads them: the work that takes longest first. */
const LANE_ORDER: Lane[] = ['intake', 'web', 'model', 'light', 'control'];
const WAITS: Record<NonNullable<LaneLine['waits_on']>, Key> = {
  lane: 'admin.lanes.waits.lane',
  agents: 'admin.lanes.waits.agents',
  budget: 'admin.lanes.waits.budget',
};

/** How often the list is read again while the tab is open: the queue moves by the minute, not the second. */
const RELOAD_MS = 30_000;

/** 1,234,567 as "1.2M", or "123만" in Korean: an estimate is not read to the last digit. */
const fmtTokens = (n: number) =>
  new Intl.NumberFormat(activeLocale(), { notation: 'compact', maximumFractionDigits: 1 }).format(n);

function useDuration() {
  const t = useT();
  return (seconds: number): string => {
    if (seconds < 90) return t('admin.backlog.time.soon');
    const minutes = seconds / 60;
    if (minutes < 90) return t('admin.backlog.time.minutes', { n: fmtNum(Math.round(minutes)) });
    const hours = minutes / 60;
    if (hours < 48) return t('admin.backlog.time.hours', { n: fmtNum(Math.round(hours * 10) / 10) });
    return t('admin.backlog.time.days', { n: fmtNum(Math.round((hours / 24) * 10) / 10) });
  };
}

/** What runs now and what could, by what the work waits on, and why the waiting work has not started. */
function Lanes({ data }: { data: BacklogData }) {
  const t = useT();
  const until = fmtTime(data.budget.resumes_at);
  // A server one version behind does not send the lanes yet: nothing is shown until it does.
  const lanes = LANE_ORDER.map((lane) => (data.lanes ?? []).find((l) => l.lane === lane)).filter(
    (l): l is LaneLine => !!l,
  );
  const held = data.held_concepts ?? 0;
  if (!lanes.some((l) => l.running + l.ready + l.settling + l.backoff > 0) && held === 0) return null;
  return (
    <section className="adm-section" aria-labelledby="adm-lanes-title">
      <div className="adm-section-head">
        <h2 id="adm-lanes-title">{t('admin.lanes.title')}</h2>
      </div>
      <TableFrame label={t('admin.lanes.title')}>
        <table className="adm-table adm-backlog">
          <thead>
            <tr>
              <th scope="col">{t('admin.lanes.col.lane')}</th>
              <th scope="col" className="num">
                {t('admin.lanes.col.running')}
              </th>
              <th scope="col" className="num">
                {t('admin.lanes.col.ready')}
              </th>
              <th scope="col" className="num">
                {t('admin.lanes.col.later')}
              </th>
            </tr>
          </thead>
          <tbody>
            {lanes.map((l) => {
              const later = [
                l.settling > 0 && t('admin.lanes.settling', { n: fmtNum(l.settling) }),
                l.backoff > 0 && t('admin.lanes.backoff', { n: fmtNum(l.backoff) }),
              ].filter(Boolean);
              return (
                <tr key={l.lane}>
                  <th scope="row" className="name">
                    {t(LANE_LABEL[l.lane])}
                    {/* Why its ready work has not started, where it waits. */}
                    {l.waits_on && <small className="waits">{t(WAITS[l.waits_on], { time: until })}</small>}
                    {later.length > 0 && <small>{later.join(', ')}</small>}
                  </th>
                  <td className={`num${l.running === 0 ? ' zero' : ' strong'}`}>
                    {fmtNum(l.running)} / {fmtNum(l.cap)}
                  </td>
                  <td className={`num${l.ready === 0 ? ' zero' : ''}`}>{l.ready === 0 ? '–' : fmtNum(l.ready)}</td>
                  <td className={`num${later.length === 0 ? ' zero' : ''}`}>
                    {later.length === 0 ? '–' : fmtNum(l.settling + l.backoff)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableFrame>
      <p className="adm-hint">
        {t('admin.lanes.agents', { busy: fmtNum(Math.min(data.busy, data.seats)), seats: fmtNum(data.seats) })}
        {held > 0 && ` ${t('admin.lanes.heldConcepts', { n: fmtNum(held) })}`}
      </p>
    </section>
  );
}

/** What is waiting, by class of work, and what it is expected to take. */
function Waiting({ data }: { data: BacklogData }) {
  const t = useT();
  const duration = useDuration();
  const lines = data.lines.filter((l) => l.waiting > 0);
  const total = lines.reduce((sum, l) => ({ waiting: sum.waiting + l.waiting, tokens: sum.tokens + l.tokens }), {
    waiting: 0,
    tokens: 0,
  });
  const until = fmtTime(data.budget.resumes_at);

  if (lines.length === 0) return <Empty title={t('admin.backlog.none')} />;
  return (
    <>
      <TableFrame label={t('admin.backlog.title')}>
        <table className="adm-table adm-backlog">
          <thead>
            <tr>
              <th scope="col">{t('admin.backlog.col.class')}</th>
              <th scope="col" className="num">
                {t('admin.backlog.col.waiting')}
              </th>
              <th scope="col" className="num">
                {t('admin.backlog.col.tokens')}
              </th>
              <th scope="col" className="num">
                {t('admin.backlog.col.time', { seats: data.seats })}
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.class}>
                <th scope="row" className="name">
                  {t(CLASS_LABEL[l.class][0])}
                  <small>
                    {l.held > 0
                      ? t('admin.backlog.held', { n: fmtNum(l.held), time: until })
                      : t(CLASS_LABEL[l.class][1])}
                  </small>
                </th>
                <td className="num strong">{fmtNum(l.waiting)}</td>
                <td className={`num${l.tokens === 0 ? ' zero' : ''}`}>{l.tokens === 0 ? '–' : fmtTokens(l.tokens)}</td>
                <td className="num">{duration(l.seconds / data.seats)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">{t('admin.backlog.total')}</th>
              <td className="num strong">{fmtNum(total.waiting)}</td>
              <td className="num">{fmtTokens(total.tokens)}</td>
              <td className="num">{duration(data.hours_at_seats * 3600)}</td>
            </tr>
          </tfoot>
        </table>
      </TableFrame>
      {data.days_at_budget !== null && data.days_at_budget > 1 && (
        <p className="adm-hint">{t('admin.backlog.atBudget', { days: fmtNum(Math.ceil(data.days_at_budget)) })}</p>
      )}
    </>
  );
}

/** Today's use against the day's budget, and the settings that bound what the agents spend. */
function BudgetCard({
  budget,
  patrolMinutes,
  onSaved,
}: {
  budget: Budget;
  patrolMinutes: number;
  onSaved: () => Promise<void>;
}) {
  const t = useT();
  const notify = useNotify();
  const [tokens, setTokens] = useState(String(budget.tokens_per_day));
  const [reserve, setReserve] = useState(String(budget.reserve_percent));
  const [refresh, setRefresh] = useState(String(budget.refresh_per_round));
  const [cover, setCover] = useState(String(budget.cover_per_round));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dirty =
    Number(tokens) !== budget.tokens_per_day ||
    Number(reserve) !== budget.reserve_percent ||
    Number(refresh) !== budget.refresh_per_round ||
    Number(cover) !== budget.cover_per_round;
  // Another administrator changed it: follow, unless something is being typed here.
  useEffect(() => {
    if (saving) return;
    setTokens(String(budget.tokens_per_day));
    setReserve(String(budget.reserve_percent));
    setRefresh(String(budget.refresh_per_round));
    setCover(String(budget.cover_per_round));
  }, [budget.tokens_per_day, budget.reserve_percent, budget.refresh_per_round, budget.cover_per_round, saving]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await patch('/api/admin/settings', {
        budget: { tokens_per_day: Number(tokens), reserve_percent: Number(reserve) },
        refresh_per_round: Number(refresh),
        cover_per_round: Number(cover),
      });
      notify(t('admin.budget.saved'));
      await onSaved();
    } catch (err) {
      setError(errorText(err, t('admin.budget.saveFailed')));
    } finally {
      setSaving(false);
    }
  };

  const limited = budget.tokens_per_day > 0;
  const share = limited ? Math.min(1, budget.spent / budget.tokens_per_day) : 0;
  const until = fmtTime(budget.resumes_at);
  return (
    <section className="adm-section" aria-labelledby="adm-budget-title">
      <div className="adm-section-head">
        <h2 id="adm-budget-title">{t('admin.budget.title')}</h2>
      </div>
      <p className="adm-hint adm-lead">{t('admin.budget.lead')}</p>
      <div className={`adm-budget-now${budget.open === 'all' ? '' : ' held'}`}>
        <p>
          <b>{fmtTokens(budget.spent)}</b>
          {limited ? ` / ${fmtTokens(budget.tokens_per_day)} ` : ' '}
          {t('admin.budget.usedToday')}
        </p>
        {limited && (
          <div
            className="adm-budget-bar"
            role="img"
            aria-label={t('admin.budget.usedShare', { percent: Math.round(share * 100) })}
          >
            <i style={{ width: `${share * 100}%` }} />
            <span
              style={{ left: `${100 - budget.reserve_percent}%` }}
              title={t('admin.budget.reserveMark', { percent: budget.reserve_percent })}
            />
          </div>
        )}
        <p className="adm-hint" role="status">
          {!limited
            ? t('admin.budget.open.unlimited')
            : budget.open === 'all'
              ? t('admin.budget.open.all')
              : budget.open === 'corrections'
                ? t('admin.budget.open.corrections', { time: until, percent: budget.reserve_percent })
                : t('admin.budget.open.orders', { time: until })}
        </p>
      </div>
      <form className="adm-budget-form" onSubmit={save}>
        <TextField
          label={t('admin.budget.tokens')}
          type="number"
          value={tokens}
          onChange={setTokens}
          hint={t('admin.budget.tokens.hint')}
          disabled={saving}
          required
        />
        <TextField
          label={t('admin.budget.reserve')}
          type="number"
          value={reserve}
          onChange={setReserve}
          hint={t('admin.budget.reserve.hint', { max: budget.reserve_max })}
          disabled={saving}
          required
        />
        <TextField
          label={t('admin.budget.refresh')}
          type="number"
          value={refresh}
          onChange={setRefresh}
          hint={
            patrolMinutes > 0
              ? t('admin.budget.refresh.hint', { minutes: patrolMinutes, max: budget.refresh_max })
              : t('admin.budget.patrolOff', { max: budget.refresh_max })
          }
          disabled={saving}
          required
        />
        <TextField
          label={t('admin.budget.cover')}
          type="number"
          value={cover}
          onChange={setCover}
          hint={
            patrolMinutes > 0
              ? t('admin.budget.cover.hint', { minutes: patrolMinutes, max: budget.cover_max })
              : t('admin.budget.patrolOff', { max: budget.cover_max })
          }
          disabled={saving}
          required
        />
        {error && <FormError text={error} />}
        <div className="adm-actions">
          <button type="submit" className="btn primary" disabled={saving || !dirty}>
            {saving ? t('common.saving') : t('common.save')}
          </button>
        </div>
      </form>
    </section>
  );
}

/** The work that is waiting and the budget it is done within. */
export function Backlog() {
  const t = useT();
  const { data, error, reload } = useLoad<BacklogData>('/api/admin/backlog');
  useEvery(RELOAD_MS, reload);
  return (
    <>
      {data && <Lanes data={data} />}
      <section className="adm-section" aria-labelledby="adm-backlog-title">
        <div className="adm-section-head">
          <h2 id="adm-backlog-title">{t('admin.backlog.title')}</h2>
          <span className="adm-section-note">{t('admin.backlog.note')}</span>
        </div>
        {error && !data ? (
          <LoadError text={error} onRetry={() => void reload()} />
        ) : !data ? (
          <Pending lines={4} wide onRetry={() => void reload()} />
        ) : (
          <Waiting data={data} />
        )}
      </section>
      {data && <BudgetCard budget={data.budget} patrolMinutes={data.patrol_minutes} onSaved={reload} />}
    </>
  );
}
