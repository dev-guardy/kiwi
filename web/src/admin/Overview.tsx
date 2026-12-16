/**
 * The console's first page answers two questions: is everything all right, and what needs me?
 * What needs a person comes first, then how the work and the services it depends on are doing,
 * then what the agents changed lately, then what it cost. A new installation is shown how to
 * start instead of a page of zeros.
 *
 * Everything is read from one answer (GET /api/admin/ops/status), counted at one moment, and that
 * moment is shown. Things this administrator may not read are counted, never named.
 */
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Check, Chevron, Lock, Pause } from '../components/icons';
import { Badge, Empty, Time, type Tone } from '../components/ui';
import { Rich, useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { fmtNum } from '../util';
import type { LaneId, OpsStatus } from './api';
import { Cost, Tokens, tokens } from './figures';
import {
  type AdminTab,
  LoadError,
  Pending,
  SectionHead,
  SkeletonRows,
  TableFrame,
  Updated,
  useAdminPlace,
  useEvery,
  useLoad,
} from './ui';

/** The overview follows the work while it is in view; a minute is as often as anything here changes for a person. */
const RELOAD_MS = 30_000;

const LANE_LABEL: Record<LaneId, Key> = {
  intake: 'admin.lanes.lane.intake',
  web: 'admin.lanes.lane.web',
  model: 'admin.lanes.lane.model',
  light: 'admin.lanes.lane.light',
  control: 'admin.lanes.lane.control',
};
const LANE_ORDER: LaneId[] = ['intake', 'web', 'model', 'light', 'control'];

interface Item {
  key: string;
  tone: Tone;
  text: ReactNode;
  note?: ReactNode;
  /** Where it is dealt with: a place in the console, or another page. */
  go?: { tab: AdminTab; extra?: Record<string, string> } | { href: string };
  label?: string;
}

/** What needs a person now, most pressing first. Nothing: everything is in order, and it says so. */
function attention(t: ReturnType<typeof useT>, s: OpsStatus): Item[] {
  const a = s.attention;
  const out: Item[] = [];
  if (s.runners.enabled > 0 && s.runners.live === 0)
    out.push({
      key: 'workers',
      tone: 'del',
      text: t('admin.att.noWorker'),
      note: s.runners.last_beat ? (
        <Rich
          text={t('admin.att.lastBeat', { when: '<w></w>' })}
          parts={{ w: () => <Time iso={s.runners.last_beat} /> }}
        />
      ) : (
        t('admin.att.neverBeat')
      ),
      go: { tab: 'agents' },
      label: t('admin.att.go.runners'),
    });
  else if (s.runners.live < s.runners.enabled)
    out.push({
      key: 'runners',
      tone: 'warn',
      text: t('admin.att.runnersShort', { live: fmtNum(s.runners.live), enabled: fmtNum(s.runners.enabled) }),
      go: { tab: 'agents' },
      label: t('admin.att.go.runners'),
    });
  if (s.search.state === 'unreachable')
    out.push({ key: 'search', tone: 'del', text: t('admin.att.search'), note: t('admin.att.search.note') });
  for (const m of s.models.filter((x) => x.state === 'failing'))
    out.push({
      key: `model-${m.model}`,
      tone: 'del',
      text: t('admin.att.model', { model: m.model }),
      note: (
        <Rich text={t('admin.att.model.note', { when: '<w></w>' })} parts={{ w: () => <Time iso={m.last_failed} /> }} />
      ),
    });
  if (s.pause)
    out.push({
      key: 'pause',
      tone: 'warn',
      text: t('admin.att.paused'),
      note: [s.pause.by_name, s.pause.reason && `“${s.pause.reason}”`].filter(Boolean).join(' · '),
      go: { tab: 'ai' },
      label: t('admin.att.go.ai'),
    });
  if (a.failed.total > 0)
    out.push({
      key: 'failed',
      tone: 'del',
      text: t.n('admin.att.failed', a.failed.total),
      note: a.failed.day > 0 ? t.n('admin.att.failed.day', a.failed.day) : undefined,
      go: { tab: 'tasks', extra: { status: 'failed' } },
      label: t('admin.att.go.failed'),
    });
  if (s.budget.open !== 'all')
    out.push({
      key: 'budget',
      tone: 'warn',
      text: t(s.budget.open === 'orders' ? 'admin.att.budget.orders' : 'admin.att.budget.corrections'),
      note: (
        <Rich
          text={t('admin.att.budget.until', { when: '<w></w>' })}
          parts={{ w: () => <Time iso={s.budget.resumes_at} mode="datetime" /> }}
        />
      ),
      go: { tab: 'agents' },
      label: t('admin.att.go.budget'),
    });
  else if (s.budget.tokens_per_day > 0 && s.budget.spent >= s.budget.tokens_per_day * 0.8)
    out.push({
      key: 'budget-near',
      tone: 'warn',
      text: t('admin.att.budget.near', {
        percent: fmtNum(Math.floor((s.budget.spent / s.budget.tokens_per_day) * 100)),
      }),
      go: { tab: 'agents' },
      label: t('admin.att.go.budget'),
    });
  if (a.proposals.readable > 0)
    out.push({
      key: 'proposals',
      tone: 'accent',
      text: t.n('admin.att.proposals', a.proposals.readable),
      note: a.proposals.held > 0 ? t.n('admin.att.proposals.held', a.proposals.held) : undefined,
      go: { tab: 'ai' },
      label: t('admin.att.go.review'),
    });
  if (a.edited.stale + a.edited.hold > 0)
    out.push({
      key: 'edited',
      tone: 'accent',
      text: t.n('admin.att.edited', a.edited.stale + a.edited.hold),
      note: a.edited.hold > 0 ? t.n('admin.att.edited.hold', a.edited.hold) : undefined,
      go: { tab: 'edited' },
      label: t('admin.att.go.check'),
    });
  if (a.disagreements)
    out.push({
      key: 'disagreements',
      tone: 'accent',
      text: t.n('admin.att.disagreements', a.disagreements),
      go: { tab: 'disagreements' },
      label: t('admin.att.go.check'),
    });
  if (a.extraction.readable > 0)
    out.push({
      key: 'extraction',
      tone: a.extraction.failed > 0 ? 'warn' : 'accent',
      text: t.n('admin.att.extraction', a.extraction.readable),
      note: a.extraction.failed > 0 ? t.n('admin.att.extraction.failed', a.extraction.failed) : undefined,
      go: { href: '/files' },
      label: t('admin.att.go.files'),
    });
  if (a.relations.readable > 0)
    out.push({
      key: 'relations',
      tone: 'accent',
      text: t.n('admin.att.relations', a.relations.readable),
      go: { tab: 'relations' },
      label: t('admin.att.go.check'),
    });
  // Sources the patrol has repaired as often as it does and still under the target: a person looks at what their pages leave out.
  if (s.coverage.stuck.readable > 0)
    out.push({
      key: 'coverage',
      tone: 'warn',
      text: t.n('admin.att.coverage', s.coverage.stuck.readable, { percent: Math.round(s.coverage.target * 100) }),
      note: t('admin.att.coverage.note'),
      go: { tab: 'usage', extra: { show: 'short', sort: 'carried', dir: 'asc' } },
      label: t('admin.att.go.sources'),
    });
  return out;
}

/** Work about things this administrator may not read: counted here, and named only to those who may. */
function restrictedNote(t: ReturnType<typeof useT>, s: OpsStatus): string | null {
  const a = s.attention;
  const n =
    a.proposals.restricted +
    a.edited.restricted +
    a.extraction.restricted +
    a.relations.restricted +
    s.coverage.stuck.restricted;
  return n > 0 ? t.n('admin.att.restricted', n) : null;
}

function Attention({ status }: { status: OpsStatus }) {
  const t = useT();
  const { open } = useAdminPlace();
  const items = attention(t, status);
  const hidden = restrictedNote(t, status);
  return (
    <section className="adm-section" aria-labelledby="adm-att-title">
      <div className="adm-section-head">
        <h2 id="adm-att-title">
          {t('admin.att.title')}
          {items.length > 0 && <span className="adm-head-n">{fmtNum(items.length)}</span>}
        </h2>
      </div>
      {items.length === 0 ? (
        <p className="adm-allgood">
          <span className="adm-att-mark" aria-hidden="true">
            <Check size={15} />
          </span>
          <span>{t('admin.att.none')}</span>
        </p>
      ) : (
        <ul className="adm-att">
          {items.map((i) => (
            <li key={i.key} className={`adm-att-item ${i.tone}`}>
              <span className="adm-att-mark" aria-hidden="true">
                {i.key === 'pause' ? (
                  <Pause size={15} />
                ) : i.tone === 'del' || i.tone === 'warn' ? (
                  <Alert size={15} />
                ) : (
                  <Chevron size={15} />
                )}
              </span>
              <span className="adm-att-text">
                <b>{i.text}</b>
                {i.note && <small>{i.note}</small>}
              </span>
              {i.go &&
                ('href' in i.go ? (
                  <Link className="btn small adm-row-btn" to={i.go.href}>
                    {i.label}
                  </Link>
                ) : (
                  <button
                    type="button"
                    className="btn small adm-row-btn"
                    onClick={() =>
                      open((i.go as { tab: AdminTab }).tab, (i.go as { extra?: Record<string, string> }).extra)
                    }
                  >
                    {i.label}
                  </button>
                ))}
            </li>
          ))}
        </ul>
      )}
      {hidden && (
        <p className="adm-hint adm-restricted-note">
          <Lock size={12} /> {hidden}
        </p>
      )}
    </section>
  );
}

/** What runs, what waits and what finished in the last hour, by what the work waits on. */
function Queue({ status }: { status: OpsStatus }) {
  const t = useT();
  const { open } = useAdminPlace();
  const lanes = LANE_ORDER.map((l) => status.lanes.find((x) => x.lane === l)).filter(
    (l): l is OpsStatus['lanes'][number] => !!l,
  );
  const busy = lanes.reduce((a, l) => a + l.running, 0);
  const waiting = lanes.reduce((a, l) => a + l.ready + l.later, 0);
  return (
    <div className="adm-health-card">
      <div className="adm-subhead">
        <h3>{t('admin.health.queue')}</h3>
        <button type="button" className="adm-link" onClick={() => open('tasks')}>
          {t('admin.health.queue.open')}
        </button>
      </div>
      <TableFrame label={t('admin.health.queue')}>
        <table className="adm-table">
          <thead>
            <tr>
              <th scope="col">{t('admin.lanes.col.lane')}</th>
              <th scope="col" className="num">
                {t('admin.lanes.col.running')}
              </th>
              <th scope="col" className="num">
                {t('admin.lanes.col.waiting')}
              </th>
              <th scope="col" className="num">
                {t('admin.lanes.col.doneHour')}
              </th>
            </tr>
          </thead>
          <tbody>
            {lanes.map((l) => (
              <tr key={l.lane}>
                <th scope="row" className="name">
                  {t(LANE_LABEL[l.lane])}
                  {l.paused && l.ready + l.later > 0 && (
                    <Badge tone="warn" className="adm-inline-badge">
                      {t('admin.health.paused')}
                    </Badge>
                  )}
                </th>
                <td className={`num${l.running === 0 ? ' zero' : ' strong'}`}>
                  {fmtNum(l.running)} / {fmtNum(l.cap)}
                </td>
                <td className={`num${l.ready + l.later === 0 ? ' zero' : ''}`}>{fmtNum(l.ready + l.later)}</td>
                <td className={`num${l.done_hour === 0 ? ' zero' : ''}`}>
                  {fmtNum(l.done_hour)}
                  {l.failed_hour > 0 && (
                    <small className="adm-bad-note">{t('admin.health.failedHour', { n: fmtNum(l.failed_hour) })}</small>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableFrame>
      <p className="adm-hint">
        {busy === 0 && waiting === 0
          ? t('admin.health.queue.idle')
          : status.eta.measured && status.eta.hours !== null && status.eta.waiting > 0
            ? t('admin.health.eta', { n: fmtNum(status.eta.waiting), time: hoursText(t, status.eta.hours) })
            : status.eta.waiting > 0
              ? t('admin.health.eta.unmeasured', { n: fmtNum(status.eta.waiting) })
              : t('admin.health.queue.running', { n: fmtNum(busy) })}
      </p>
    </div>
  );
}

const hoursText = (t: ReturnType<typeof useT>, hours: number) =>
  hours * 60 < 2
    ? t('admin.backlog.time.soon')
    : hours < 1.5
      ? t('admin.backlog.time.minutes', { n: fmtNum(Math.round(hours * 60)) })
      : hours < 48
        ? t('admin.backlog.time.hours', { n: fmtNum(Math.round(hours * 10) / 10) })
        : t('admin.backlog.time.days', { n: fmtNum(Math.round((hours / 24) * 10) / 10) });

/** One service the work depends on: its state in words and a mark, and what it was found from. */
function Service({
  name,
  ok,
  state,
  children,
}: {
  name: string;
  ok: boolean | null;
  state: string;
  children?: ReactNode;
}) {
  return (
    <li className="adm-service">
      <span className="adm-service-name">{name}</span>
      <Badge tone={ok === null ? null : ok ? 'ok' : 'del'}>
        {ok === false ? <Alert size={11} /> : ok ? <Check size={11} /> : null} {state}
      </Badge>
      {children && <small>{children}</small>}
    </li>
  );
}

function Services({ status }: { status: OpsStatus }) {
  const t = useT();
  const s = status;
  const runnersOk = s.runners.enabled === 0 ? null : s.runners.live >= s.runners.enabled;
  return (
    <div className="adm-health-card">
      <div className="adm-subhead">
        <h3>{t('admin.health.services')}</h3>
      </div>
      <ul className="adm-services">
        <Service
          name={t('admin.health.runners')}
          ok={runnersOk}
          state={t('admin.health.runners.state', { live: fmtNum(s.runners.live), enabled: fmtNum(s.runners.enabled) })}
        >
          {s.runners.last_beat ? (
            <Rich
              text={t('admin.health.beat', { when: '<w></w>' })}
              parts={{ w: () => <Time iso={s.runners.last_beat} /> }}
            />
          ) : (
            t('admin.health.beat.never')
          )}
        </Service>
        <Service
          name={t('admin.health.editing')}
          ok={!s.pause}
          state={t(s.pause ? 'admin.health.editing.paused' : 'admin.health.editing.on')}
        >
          {s.pause && (
            <Rich
              text={t('admin.health.editing.since', { when: '<w></w>' })}
              parts={{ w: () => <Time iso={s.pause!.at} /> }}
            />
          )}
        </Service>
        <Service
          name={t('admin.health.search')}
          ok={s.search.state === 'answering' ? s.search.status !== 'red' : false}
          state={
            s.search.state === 'unreachable'
              ? t('admin.health.search.down')
              : s.search.status === 'red'
                ? t('admin.health.search.red')
                : t('admin.health.search.up')
          }
        >
          {s.search.state === 'answering' &&
            t('admin.health.search.docs', {
              pages: fmtNum(s.search.indices.find((i) => i.name === 'pages')?.docs ?? 0),
              passages: fmtNum(s.search.indices.find((i) => i.name === 'passages')?.docs ?? 0),
            })}
        </Service>
        {s.models.length === 0 ? (
          <Service name={t('admin.health.models')} ok={null} state={t('admin.health.models.none')} />
        ) : (
          s.models.slice(0, 4).map((m) => (
            <Service
              key={m.model}
              name={m.model}
              ok={m.state === 'answering'}
              state={t(m.state === 'answering' ? 'admin.health.model.ok' : 'admin.health.model.failing')}
            >
              {t('admin.health.model.hour', { calls: fmtNum(m.hour_calls), failed: fmtNum(m.hour_failed) })}
              {m.last_ok && (
                <>
                  {' · '}
                  <Rich
                    text={t('admin.health.model.lastOk', { when: '<w></w>' })}
                    parts={{ w: () => <Time iso={m.last_ok} /> }}
                  />
                </>
              )}
            </Service>
          ))
        )}
      </ul>
    </div>
  );
}

function Recent({ status }: { status: OpsStatus }) {
  const t = useT();
  return (
    <section className="adm-section" aria-labelledby="adm-recent-title">
      <div className="adm-section-head">
        <h2 id="adm-recent-title">{t('admin.recent.title')}</h2>
        <span className="adm-section-note">{t.n('admin.recent.day', status.recent.day)}</span>
      </div>
      {status.recent.items.length === 0 ? (
        <Empty title={t('admin.recent.none')} />
      ) : (
        <ul className="adm-recent">
          {status.recent.items.map((r) => (
            <li key={`${r.article_id}-${r.seq}`}>
              <Link to={`/a/${r.article_id}`}>{r.title}</Link>
              <span className="adm-recent-meta">
                <span>{t('admin.recent.rev', { n: r.seq })}</span>
                {r.agent && <span>{r.agent}</span>}
                <Time iso={r.created_at} />
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="adm-hint">
        <Link to="/recent">{t('admin.recent.all')}</Link>
      </p>
    </section>
  );
}

function Spending({ status }: { status: OpsStatus }) {
  const t = useT();
  const { open } = useAdminPlace();
  const b = status.budget;
  return (
    <section className="adm-section" aria-labelledby="adm-cost-title">
      <div className="adm-section-head">
        <h2 id="adm-cost-title">{t('admin.spend.title')}</h2>
        <button type="button" className="adm-link" onClick={() => open('agents')}>
          {t('admin.spend.budget.open')}
        </button>
      </div>
      <TableFrame label={t('admin.spend.title')}>
        <table className="adm-table">
          <thead>
            <tr>
              <th scope="col">{t('admin.spend.period')}</th>
              <th scope="col" className="num">
                {t('admin.spend.calls')}
              </th>
              <th scope="col" className="num">
                {t('admin.spend.failed')}
              </th>
              <th scope="col" className="num">
                {t('admin.spend.tokens')}
              </th>
              <th scope="col" className="num">
                {t('admin.spend.cost')}
              </th>
            </tr>
          </thead>
          <tbody>
            {(
              [
                ['today', t('admin.spend.today'), status.spend.today],
                ['week', t('admin.spend.week'), status.spend.week],
              ] as const
            ).map(([key, label, s]) => (
              <tr key={key}>
                <th scope="row">{label}</th>
                <td className="num">{fmtNum(s.calls)}</td>
                <td className={`num${s.failed === 0 ? ' zero' : ' bad'}`}>{fmtNum(s.failed)}</td>
                <td className="num">
                  <Tokens spend={s} />
                </td>
                <td className="num">
                  <Cost spend={s} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableFrame>
      <p className="adm-hint">
        {b.tokens_per_day > 0
          ? t('admin.spend.budget', { spent: tokens(b.spent), limit: tokens(b.tokens_per_day) })
          : t('admin.spend.noBudget', { spent: tokens(b.spent) })}
      </p>
    </section>
  );
}

/** How much there is: each figure opens its place. Sources this administrator may not read are counted and said apart. */
function Inventory({ status }: { status: OpsStatus }) {
  const t = useT();
  const { open } = useAdminPlace();
  const c = status.counts;
  const tiles: Array<{ label: string; value: number; note?: string; go?: () => void }> = [
    { label: t('admin.tile.users'), value: c.users, note: t.n('admin.tile.admins', c.admins), go: () => open('users') },
    { label: t('admin.tile.groups'), value: c.groups, go: () => open('groups') },
    { label: t('admin.tile.collections'), value: c.collections, go: () => open('collections') },
    {
      label: t('admin.tile.sources'),
      value: c.sources,
      note: c.sources_restricted > 0 ? t.n('admin.tile.sources.restricted', c.sources_restricted) : undefined,
      go: () => open('usage'),
    },
    {
      label: t('admin.tile.pages'),
      value: c.pages,
      note: c.pages_review > 0 ? t.n('admin.tile.review', c.pages_review) : undefined,
    },
    { label: t('admin.tile.agents'), value: c.agents, go: () => open('editors') },
  ];
  return (
    <section className="adm-section" aria-labelledby="adm-inv-title">
      <div className="adm-section-head">
        <h2 id="adm-inv-title">{t('admin.inv.title')}</h2>
      </div>
      <div className="adm-stats">
        {tiles.map((x) => {
          const body = (
            <>
              <span className="adm-stat-label">{x.label}</span>
              <span className="adm-stat-value">{fmtNum(x.value)}</span>
              {x.note && <span className="adm-stat-note">{x.note}</span>}
            </>
          );
          return x.go ? (
            <button type="button" className="adm-stat" onClick={x.go} key={x.label}>
              {body}
            </button>
          ) : (
            <div className="adm-stat" key={x.label}>
              {body}
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** A share as a percentage to one place, rounded down: 99.96% is not shown as all. */
const share = (n: number, of: number): string => `${fmtNum(Math.floor((n / of) * 1000) / 10, 1)}%`;

/**
 * What the pages carry of the sources (server/src/compile/coverage.ts): of their lines, table rows and figures, and how
 * much of it only by showing a passage whole. Shown once something has been measured; the sources under the target are
 * listed in Usage, the least carried first.
 */
function Coverage({ status }: { status: OpsStatus }) {
  const t = useT();
  const { open } = useAdminPlace();
  const c = status.coverage;
  if (c.lines === 0) return null;
  const percent = Math.round(c.target * 100);
  const tiles: Array<{ label: string; value: string; note: string }> = [
    {
      label: t('admin.cov.lines'),
      value: share(c.carried, c.lines),
      note: t('admin.cov.of', { n: fmtNum(c.carried), of: fmtNum(c.lines) }),
    },
    ...(c.rows > 0
      ? [
          {
            label: t('admin.cov.rows'),
            value: share(c.rows_carried, c.rows),
            note: t('admin.cov.of', { n: fmtNum(c.rows_carried), of: fmtNum(c.rows) }),
          },
        ]
      : []),
    ...(c.figures > 0
      ? [
          {
            label: t('admin.cov.figures'),
            value: share(c.figures_carried, c.figures),
            note: t('admin.cov.of', { n: fmtNum(c.figures_carried), of: fmtNum(c.figures) }),
          },
        ]
      : []),
    { label: t('admin.cov.shown'), value: share(c.shown, c.lines), note: t('admin.cov.shown.note') },
  ];
  return (
    <section className="adm-section" aria-labelledby="adm-cov-title">
      <div className="adm-section-head">
        <h2 id="adm-cov-title">{t('admin.cov.title')}</h2>
        <span className="adm-section-note">{t.n('admin.cov.measured', c.measured)}</span>
      </div>
      <div className="adm-stats">
        {tiles.map((x) => (
          <div className="adm-stat" key={x.label}>
            <span className="adm-stat-label">{x.label}</span>
            <span className="adm-stat-value">{x.value}</span>
            <span className="adm-stat-note">{x.note}</span>
          </div>
        ))}
      </div>
      <p className="adm-hint">
        {c.under > 0 ? t.n('admin.cov.under', c.under, { percent }) : t('admin.cov.allAt', { percent })}{' '}
        <button
          type="button"
          className="adm-link"
          onClick={() =>
            open(
              'usage',
              c.under > 0 ? { show: 'short', sort: 'carried', dir: 'asc' } : { sort: 'carried', dir: 'asc' },
            )
          }
        >
          {t('admin.cov.go')}
        </button>
      </p>
    </section>
  );
}

/** A new installation: what to do first, each step marked once it is done. */
function FirstSteps({ status }: { status: OpsStatus }) {
  const t = useT();
  const { open } = useAdminPlace();
  const c = status.counts;
  const steps: Array<{ key: string; done: boolean; title: string; body: string; action: ReactNode }> = [
    {
      key: 'collection',
      done: false,
      title: t('admin.first.collection'),
      body: t('admin.first.collection.body'),
      action: (
        <button type="button" className="btn small" onClick={() => open('collections')}>
          {t('admin.first.collection.go')}
        </button>
      ),
    },
    {
      key: 'upload',
      done: c.sources > 0,
      title: t('admin.first.upload'),
      body: t('admin.first.upload.body'),
      action: (
        <Link className="btn small primary" to="/files">
          {t('admin.first.upload.go')}
        </Link>
      ),
    },
    {
      key: 'people',
      done: c.users > 1,
      title: t('admin.first.people'),
      body: t('admin.first.people.body'),
      action: (
        <button type="button" className="btn small" onClick={() => open('users')}>
          {t('admin.first.people.go')}
        </button>
      ),
    },
    {
      key: 'agents',
      done: false,
      title: t('admin.first.agents'),
      body: t('admin.first.agents.body'),
      action: (
        <button type="button" className="btn small" onClick={() => open('editors')}>
          {t('admin.first.agents.go')}
        </button>
      ),
    },
  ];
  return (
    <section className="adm-first" aria-labelledby="adm-first-title">
      <h2 id="adm-first-title">{t('admin.first.title')}</h2>
      <p className="adm-hint">{t('admin.first.lead')}</p>
      <ol>
        {steps.map((s, i) => (
          <li key={s.key} className={s.done ? 'done' : undefined}>
            <span className="adm-first-mark" aria-hidden="true">
              {s.done ? <Check size={13} /> : i + 1}
            </span>
            <span className="adm-first-text">
              <b>
                {s.title}
                {s.done && <span className="sr-only"> ({t('admin.first.done')})</span>}
              </b>
              <small>{s.body}</small>
            </span>
            {!s.done && s.action}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** The overview on its way: its parts' headings at once, rows and figures where theirs will be. */
function OverviewWait({ onRetry }: { onRetry: () => void }) {
  const t = useT();
  return (
    <>
      <section className="adm-section" aria-busy="true">
        <div className="adm-section-head">
          <h2>{t('admin.att.title')}</h2>
        </div>
        <SkeletonRows rows={2} lead />
      </section>
      <section className="adm-section" aria-busy="true">
        <div className="adm-section-head">
          <h2>{t('admin.health.title')}</h2>
        </div>
        <Pending lines={5} wide onRetry={onRetry} />
      </section>
    </>
  );
}

export function OverviewTab() {
  const t = useT();
  const { data, error, stale, reload } = useLoad<OpsStatus>('/api/admin/ops/status');
  useEvery(RELOAD_MS, reload);
  // One line on the whole: what needs a person, what runs, what waits.
  const line = data
    ? [
        attention(t, data).length > 0 ? t.n('admin.overview.waiting', attention(t, data).length) : t('admin.att.none'),
        t('admin.overview.running', { n: fmtNum(data.lanes.reduce((n, l) => n + l.running, 0)) }),
        t('admin.overview.queued', { n: fmtNum(data.lanes.reduce((n, l) => n + l.ready + l.later, 0)) }),
      ].join(' · ')
    : '\u00a0';

  return (
    <section aria-labelledby="adm-overview-title" className="adm-overview">
      <SectionHead
        id="adm-overview-title"
        title={t('admin.tab.overview')}
        sub={line}
        actions={<Updated at={data?.at} busy={stale} failed={!!error && !!data} onRefresh={reload} />}
      />
      {error && !data ? (
        <LoadError text={error} onRetry={() => void reload()} />
      ) : !data ? (
        <OverviewWait onRetry={() => void reload()} />
      ) : (
        <>
          {data.counts.sources === 0 && <FirstSteps status={data} />}
          <Attention status={data} />
          <section className="adm-section" aria-labelledby="adm-health-title">
            <div className="adm-section-head">
              <h2 id="adm-health-title">{t('admin.health.title')}</h2>
            </div>
            <div className="adm-health">
              <Queue status={data} />
              <Services status={data} />
            </div>
          </section>
          <Coverage status={data} />
          <div className="adm-cols">
            <Recent status={data} />
            <Spending status={data} />
          </div>
          <Inventory status={data} />
        </>
      )}
    </section>
  );
}
