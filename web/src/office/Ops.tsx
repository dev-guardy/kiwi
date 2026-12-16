/**
 * The office's operations, for administrators only: what waits and of which kind, the runners the
 * work runs on, what each agent spent today against its limits, what failed lately, and the
 * controls that change any of it (orders, pausing everything, the number of runners, a new agent).
 * Readers never see any of this; the server refuses them all of it anyway.
 */
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Agent, Roster } from '../admin/editors/types';
import { get } from '../api';
import { Chevron } from '../components/icons';
import { TableWrap, Time } from '../components/ui';
import { useT } from '../i18n';
import { fmtNum } from '../util';
import { every } from '../visible';
import { AddAgent } from './AddAgent';
import { AgentFace } from './bits';
import { PauseAll, RequestReview, ResumeAll, RunnersControl } from './Controls';
import type { Cast } from './cast';
import { RunnerList } from './Lists';
import { type OrderReview, OrderWork } from './Manage';
import { atWork } from './Now';
import { DUTIES, type OfficeSnapshot } from './types';
import { dutyLabel } from './words';

/** How often the day's spending is asked for again while the panel is in view. */
const SPEND_MS = 30_000;
const FAILURES_SHOWN = 8;

export function OpsPanel({
  snap,
  cast,
  act,
  setCount,
  onAdded,
  onChoose,
  onSaid,
}: {
  snap: OfficeSnapshot;
  cast: Cast;
  /** Connected: controls that change something are offered. */
  act: boolean;
  setCount: (n: number) => Promise<number>;
  onAdded: () => void;
  onChoose: (id: string) => void;
  onSaid: (text: string) => void;
}) {
  const t = useT();
  const runners = useMemo(() => snap.agents.slice().sort((a, b) => a.seat - b.seat), [snap.agents]);
  const failures = snap.feed.filter((f) => f.verb === 'failed');
  const working = cast.characters.filter(atWork).length;
  const queue = snap.queue;
  const most = Math.max(1, ...(queue?.by_kind.map((k) => k.waiting) ?? []));
  const review = useMemo<OrderReview>(
    () => (draft, send, back, busy) => (
      <RequestReview
        draft={draft}
        editors={snap.editors ?? []}
        paused={!!snap.paused}
        busy={busy}
        onSend={send}
        onBack={back}
      />
    ),
    [snap.editors, snap.paused],
  );

  return (
    <div className="ops">
      <div className="ops-bar">
        {act && (
          <div className="ops-tools">
            <OrderWork agent={null} review={review} onOrdered={onSaid} />
            {snap.paused ? <ResumeAll onDone={onSaid} /> : <PauseAll onDone={onSaid} />}
            <AddAgent editors={snap.editors ?? []} onAdded={onAdded} onOpen={onChoose} onSaid={onSaid} />
          </div>
        )}
        <nav className="ops-links" aria-label={t('office.ops.links')}>
          <Link to="/admin?tab=ai">
            {t('office.ops.toAi')} <Chevron size={14} />
          </Link>
          <Link to="/admin?tab=editors">
            {t('office.ops.toEditors')} <Chevron size={14} />
          </Link>
        </nav>
      </div>

      <dl className="ops-tiles">
        <div>
          <dt>{t('office.stat.working')}</dt>
          <dd>
            {fmtNum(working)}
            <small>/{fmtNum(cast.characters.length)}</small>
          </dd>
        </div>
        <div>
          <dt>{t('office.stat.waiting')}</dt>
          <dd>{queue ? fmtNum(queue.waiting) : '–'}</dd>
        </div>
        <div>
          <dt>{t('office.runners')}</dt>
          <dd>
            {fmtNum(cast.runners.busy)}
            <small>
              /{fmtNum(cast.runners.enabled)} {t('office.ops.inUse')}
            </small>
          </dd>
        </div>
        <div className={failures.length ? 'bad' : undefined}>
          <dt>{t('office.ops.failed')}</dt>
          <dd>{fmtNum(failures.length)}</dd>
        </div>
      </dl>

      <div className="ops-grid">
        <section className="ops-sec" aria-labelledby="ops-queue">
          <h2 id="ops-queue">{t('office.ops.queue')}</h2>
          {!queue || queue.by_kind.length === 0 ? (
            <p className="ops-none">{t('office.queue.empty')}</p>
          ) : (
            <ul className="ops-bars">
              {queue.by_kind.map((k) => (
                <li key={k.kind}>
                  <span className="name">{k.label}</span>
                  <span className="bar" aria-hidden>
                    <span style={{ width: `${(100 * k.waiting) / most}%` }} />
                  </span>
                  <b>{fmtNum(k.waiting)}</b>
                </li>
              ))}
            </ul>
          )}
          {queue && queue.running > 0 && (
            <p className="ops-note">{t('office.ops.running', { n: fmtNum(queue.running) })}</p>
          )}
        </section>

        <section className="ops-sec" aria-labelledby="ops-failed">
          <h2 id="ops-failed">{t('office.ops.failed')}</h2>
          {failures.length === 0 ? (
            <p className="ops-none">{t('office.ops.failedNone')}</p>
          ) : (
            <ul className="ops-failures">
              {failures.slice(0, FAILURES_SHOWN).map((f) => (
                <li key={f.id}>
                  <b>{f.editor_name ?? f.agent_name}</b>
                  <span>{f.subject?.href ? <Link to={f.subject.href}>{f.text}</Link> : f.text}</span>
                  <Time iso={f.at} />
                </li>
              ))}
            </ul>
          )}
          <Link className="ops-more" to="/admin?tab=ai">
            {t('office.ops.failedMore')}
          </Link>
        </section>

        <Spending snap={snap} cast={cast} onChoose={onChoose} />

        <section className="ops-sec wide" aria-labelledby="ops-runners">
          <h2 id="ops-runners">
            {t('office.runners')}{' '}
            <span>{t('office.runners.count', { busy: cast.runners.busy, n: runners.length })}</span>
          </h2>
          {act && <RunnersControl enabled={snap.capacity.enabled} max={snap.capacity.max} setCount={setCount} />}
          <RunnerList runners={runners} editors={snap.editors ?? []} />
        </section>
      </div>
    </div>
  );
}

/**
 * What each agent spent today against its daily limits: from the office's own snapshot, which carries it for an
 * administrator (server: agents/view.ts, ops); from the Agents console's read for a server that does not.
 */
function Spending({ snap, cast, onChoose }: { snap: OfficeSnapshot; cast: Cast; onChoose: (id: string) => void }) {
  const t = useT();
  const fromSnap = (snap.editors ?? []).filter((e) => e.ops);
  const live = fromSnap.length > 0;
  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (live) return;
    let alive = true;
    const load = () =>
      get<Roster>('/api/admin/editors')
        .then((r) => {
          if (!alive) return;
          setAgents(r.agents.filter((a) => a.status !== 'archived'));
          setFailed(false);
        })
        .catch(() => alive && setFailed(true));
    void load();
    const stop = every(SPEND_MS, () => void load());
    return () => {
      alive = false;
      stop();
    };
  }, [live]);
  const rows = live
    ? fromSnap.map((e) => ({
        id: e.id,
        name: e.name,
        tokens: e.ops!.tokens,
        calls: e.ops!.calls,
        tokensPerDay: e.ops!.tokens_per_day,
        callsPerDay: e.ops!.calls_per_day,
      }))
    : (agents?.map((a) => ({
        id: a.id,
        name: a.name,
        tokens: a.state.today.tokens,
        calls: a.state.today.calls,
        tokensPerDay: a.limits.tokensPerDay,
        callsPerDay: a.limits.callsPerDay,
      })) ?? null);
  const byId = new Map(cast.characters.map((c) => [c.id, c]));
  return (
    <section className="ops-sec wide" aria-labelledby="ops-spend">
      <h2 id="ops-spend">{t('office.ops.spend')}</h2>
      {failed && !rows ? (
        <p className="ops-none">{t('office.ops.spendFailed')}</p>
      ) : !rows ? (
        <p className="ops-none">{t('common.loading')}</p>
      ) : (
        <TableWrap>
          <table className="ops-table">
            <thead>
              <tr>
                <th scope="col">{t('office.agents')}</th>
                <th scope="col">{t('office.card.lately')}</th>
                <th scope="col" className="num">
                  {t('office.ops.tokens')}
                </th>
                <th scope="col" className="num">
                  {t('office.ops.calls')}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => {
                const c = byId.get(a.id);
                // What it spent them on: the work it did in the last day, most first.
                const did = (c ? [...DUTIES, 'reply' as const] : [])
                  .map((k) => [k, c?.editor.lately?.[k] ?? 0] as const)
                  .filter(([, n]) => n > 0)
                  .sort((x, y) => y[1] - x[1]);
                return (
                  <tr key={a.id}>
                    <th scope="row">
                      <button type="button" className="ops-agent" onClick={() => onChoose(a.id)} aria-haspopup="dialog">
                        {c && <AgentFace look={c.look} scale={1} />}
                        {a.name}
                      </button>
                    </th>
                    <td>
                      {did.length
                        ? did.map(([k, n]) => t('office.count', { what: dutyLabel(k, t), n })).join(' · ')
                        : '–'}
                    </td>
                    <td className="num">
                      <Use spent={a.tokens} limit={a.tokensPerDay} />
                    </td>
                    <td className="num">
                      <Use spent={a.calls} limit={a.callsPerDay} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      )}
    </section>
  );
}

/** A day's use against its limit: the count, and how full the day is; no limit, the count alone. */
function Use({ spent, limit }: { spent: number; limit: number }) {
  const t = useT();
  const share = limit > 0 ? Math.min(1, spent / limit) : 0;
  return (
    <span className={`ops-use${share >= 0.9 ? ' full' : ''}`}>
      <span>
        {fmtNum(spent)}
        {limit > 0 && <small> / {fmtNum(limit)}</small>}
      </span>
      {limit > 0 && (
        <span className="bar" role="img" aria-label={t('office.ops.share', { n: Math.round(share * 100) })}>
          <span style={{ width: `${share * 100}%` }} />
        </span>
      )}
    </span>
  );
}
