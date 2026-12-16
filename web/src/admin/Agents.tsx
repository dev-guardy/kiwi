import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { del, patch } from '../api';
import { useSession } from '../app';
import { Alert } from '../components/icons';
import { useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { AgentFace, forHowLong } from '../office/bits';
import { lookFor } from '../office/cast';
import { AgentName, OrderForm } from '../office/Manage';
import { type AgentView, isWorking, STATE_LABEL } from '../office/types';
import { useOffice } from '../office/useOffice';
import '../office/marks.css';
import { Badge, Time } from '../components/ui';
import { fmtNum } from '../util';
import { type AdminOrder, errorText } from './api';
import { Backlog } from './Backlog';
import { Dialog, Empty, LoadError, Pending, SectionHead, TableFrame, useLoad, useNotify } from './ui';

/** enabled: seats switched on. live: seats a worker process is sitting at right now. */
interface Seats {
  enabled: number;
  live: number;
  max: number;
}

/** How many agents work at once. A change is sent once the number has stopped moving. */
function AgentCount({ seats }: { seats: Seats }) {
  const t = useT();
  const notify = useNotify();
  const id = useId();
  // What the server has, and what is shown. They differ while a change is on its way.
  const [saved, setSavedState] = useState(seats.enabled);
  const [count, setCount] = useState(seats.enabled);
  const [saving, setSaving] = useState(false);
  // Workers sit down at new seats a few seconds after a change; until then empty seats are not a problem to report.
  const [settling, setSettling] = useState(false);
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const wanted = useRef(seats.enabled);
  // Read from a timer, which would otherwise see the value of the render it was set in.
  const savedRef = useRef(seats.enabled);
  const setSaved = (n: number) => {
    savedRef.current = n;
    setSavedState(n);
  };

  // Someone else changed it (another administrator, the office page): follow, unless a change of ours is in flight.
  const seen = useRef(seats.enabled);
  // biome-ignore lint/correctness/useExhaustiveDependencies: setSaved writes only a ref and a state setter; it is a new function each render, and listing it would run this after every render
  useEffect(() => {
    if (seats.enabled === seen.current) return;
    seen.current = seats.enabled;
    if (saving || timer.current) return;
    setSaved(seats.enabled);
    setCount(seats.enabled);
    wanted.current = seats.enabled;
  }, [seats.enabled, saving]);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      clearTimeout(settle.current);
    },
    [],
  );

  const send = async () => {
    timer.current = undefined;
    const target = wanted.current;
    if (target === savedRef.current) return;
    setSaving(true);
    try {
      const r = await patch<{ enabled: number }>('/api/admin/agents', { count: target });
      setSaved(r.enabled);
      setSettling(true);
      clearTimeout(settle.current);
      settle.current = setTimeout(() => setSettling(false), 12_000);
      // The number moved again while this was being saved: that one goes out next.
      if (wanted.current === target) {
        setCount(r.enabled);
        wanted.current = r.enabled;
        notify(t.n('admin.agents.count.saved', r.enabled));
      } else timer.current = setTimeout(() => void send(), 0);
    } catch (e) {
      setCount(savedRef.current);
      wanted.current = savedRef.current;
      notify(errorText(e, t('office.seats.failed')), 'error');
    } finally {
      setSaving(false);
    }
  };

  const change = (next: number) => {
    const n = Math.max(1, Math.min(seats.max, Math.round(next)));
    setCount(n);
    wanted.current = n;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void send(), 600);
  };

  const pending = count !== saved;
  const short = !pending && !saving && !settling && seats.live < seats.enabled;
  return (
    <section className="adm-section" aria-labelledby={`${id}-t`}>
      <div className="adm-section-head">
        <h2 id={`${id}-t`}>{t('admin.agents.count.title')}</h2>
        <Link to="/office">{t('office.strip.open')}</Link>
      </div>
      <div className="adm-count-now">
        <div className="adm-count-figure" aria-live="polite">
          <b>{count}</b>
          <span>
            {t.n('admin.agents.count.unit', count)}
            {pending || saving ? ` · ${t('admin.agents.count.applying')}` : ''}
          </span>
        </div>
        <fieldset className="adm-stepper" aria-labelledby={`${id}-t`}>
          <button
            type="button"
            className="btn"
            onClick={() => change(wanted.current - 1)}
            disabled={count <= 1}
            aria-label={t('office.seats.fewer')}
          >
            −
          </button>
          <input
            type="range"
            min={1}
            max={seats.max}
            step={1}
            value={count}
            onChange={(e) => change(Number(e.target.value))}
            aria-label={t('admin.agents.count.title')}
            aria-valuetext={t.n('admin.agents.count.value', count)}
          />
          <button
            type="button"
            className="btn"
            onClick={() => change(wanted.current + 1)}
            disabled={count >= seats.max}
            aria-label={t('office.seats.more')}
          >
            +
          </button>
        </fieldset>
      </div>
      <p className="adm-hint">
        {t('admin.agents.count.seated', { live: seats.live, max: seats.max })} · {t('admin.agents.count.lead')}
      </p>
      {short && (
        <p className="adm-warn" role="status">
          <Alert size={15} />
          <span>
            {t.n('admin.agents.count.short', seats.enabled - seats.live, { live: seats.live, enabled: seats.enabled })}
          </span>
        </p>
      )}
    </section>
  );
}

/** One row per seat: who sits there, what they are doing, how much they have done and what waits for them. */
function Seating({ agents, now, onOrder }: { agents: AgentView[]; now: number; onOrder: (agent: AgentView) => void }) {
  const t = useT();
  return (
    <TableFrame label={t('admin.agents.list')}>
      <table className="adm-table adm-seats">
        <thead>
          <tr>
            <th scope="col">{t('admin.agents.col.agent')}</th>
            <th scope="col">{t('admin.agents.col.now')}</th>
            <th scope="col" className="num">
              {t('admin.agents.col.since')}
            </th>
            <th scope="col" className="num">
              {t('admin.agents.col.doneToday')}
            </th>
            <th scope="col" className="num">
              {t('admin.agents.col.waiting')}
            </th>
            <th scope="col">
              <span className="sr-only">{t('office.order.button')}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {agents.map((a) => {
            const off = a.state === 'offline';
            const waiting = a.orders_waiting ?? 0;
            return (
              <tr key={a.id} className={off ? 'idle' : ''}>
                <th scope="row" className="name">
                  <span className="adm-seat">
                    <AgentFace look={lookFor(a.id)} scale={1} away={off} />
                    <span>
                      <AgentName agent={a} canManage />
                      {/* The seat, under a name an administrator gave; a runner never named goes by it already. */}
                      {a.name !== t('office.card.seat', { n: a.seat }) && (
                        <span className="adm-cell-sub">{t('office.card.seat', { n: a.seat })}</span>
                      )}
                    </span>
                  </span>
                </th>
                <td className={`adm-seat-now${isWorking(a.state) ? '' : ' zero'}`}>
                  <span className="adm-seat-state">
                    {t(STATE_LABEL[a.state])}
                    {a.ordered && <Badge tone="accent">{t('admin.agents.ordered')}</Badge>}
                  </span>
                  {a.subject ? (
                    <Link className="adm-cell-sub" to={a.subject.href}>
                      {a.subject.title}
                    </Link>
                  ) : a.restricted ? (
                    <span className="adm-cell-sub" title={t('office.restricted.note')}>
                      {t('office.restricted')}
                    </span>
                  ) : null}
                </td>
                <td className={`num${isWorking(a.state) ? '' : ' zero'}`}>{off ? '' : forHowLong(a.since, now)}</td>
                <td className={`num${(a.done_today ?? 0) === 0 ? ' zero' : ''}`}>{fmtNum(a.done_today ?? 0)}</td>
                <td className={`num${waiting === 0 ? ' zero' : ' strong'}`}>{fmtNum(waiting)}</td>
                <td className="adm-cell-action">
                  <button
                    type="button"
                    className="btn small adm-row-btn"
                    onClick={() => onOrder(a)}
                    disabled={off}
                    title={off ? t('office.order.away') : undefined}
                    aria-label={t('office.order.to', { name: a.name })}
                  >
                    {t('office.order.button')}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </TableFrame>
  );
}

const ORDER_LABEL: Record<AdminOrder['kind'], Key> = {
  patrol: 'office.order.patrol',
  rewrite: 'office.order.rewrite',
  reread: 'office.order.reread',
};

/** Orders no agent has started on. Until one does, an order can be taken back. */
function Orders({ orders, onChanged }: { orders: AdminOrder[]; onChanged: () => Promise<void> }) {
  const t = useT();
  const notify = useNotify();
  const [busy, setBusy] = useState('');

  const cancel = async (o: AdminOrder) => {
    setBusy(o.id);
    try {
      await del(`/api/admin/orders/${o.id}`);
      notify(t('admin.orders.cancelled'));
    } catch (e) {
      // Usually an agent started on it a moment ago; the list below then shows that it is gone.
      notify(errorText(e, t('admin.orders.cancelFailed')), 'error');
    } finally {
      await onChanged();
      setBusy('');
    }
  };

  if (orders.length === 0) return <Empty title={t('admin.orders.empty')}>{t('admin.orders.empty.body')}</Empty>;
  return (
    <TableFrame label={t('admin.orders.title')} className="adm-orders">
      <table className="adm-table">
        <thead>
          <tr>
            <th scope="col">{t('admin.orders.col.what')}</th>
            <th scope="col">{t('admin.orders.col.agent')}</th>
            <th scope="col">{t('admin.orders.col.by')}</th>
            <th scope="col" className="num">
              {t('admin.orders.col.when')}
            </th>
            <th scope="col">
              <span className="sr-only">{t('admin.orders.cancel')}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {orders.map((o) => {
            const kind = t(ORDER_LABEL[o.kind]);
            const what = o.target ? `${kind} · ${o.target.title}` : kind;
            return (
              <tr key={o.id}>
                <th scope="row" className="name">
                  {o.target ? (
                    o.target.id ? (
                      <Link to={o.target.type === 'article' ? `/a/${o.target.id}` : `/d/${o.target.id}`}>
                        {o.target.title}
                      </Link>
                    ) : (
                      o.target.title
                    )
                  ) : o.restricted ? (
                    <span title={t('office.restricted.note')}>{t('office.restricted')}</span>
                  ) : (
                    kind
                  )}
                  {(o.target || o.restricted || o.discard_human) && (
                    <div className="adm-cell-sub">
                      {(o.target || o.restricted) && kind}
                      {o.discard_human && <Badge tone="warn">{t('admin.orders.discard')}</Badge>}
                    </div>
                  )}
                </th>
                <td className={o.agent ? '' : 'zero'}>{o.agent ? o.agent.name : t('admin.orders.any')}</td>
                <td className={o.ordered_by ? '' : 'zero'}>{o.ordered_by ?? t('admin.edited.byGone')}</td>
                <td className="num">
                  <Time iso={o.ordered_at} />
                </td>
                <td className="adm-cell-action">
                  <button
                    type="button"
                    className="btn small adm-danger-ghost"
                    onClick={() => void cancel(o)}
                    disabled={busy !== ''}
                    aria-label={t('admin.orders.cancelNamed', { what })}
                  >
                    {busy === o.id ? t('admin.working') : t('admin.orders.cancel')}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </TableFrame>
  );
}

/** The agents in one place: how many, who is doing what, and the work an administrator has put in front of them. */
export function AgentsTab() {
  const t = useT();
  const notify = useNotify();
  const { user } = useSession();
  const { snap, link } = useOffice(user?.id ?? 'guest', true);
  const { data, error, reload } = useLoad<{ orders: AdminOrder[] }>('/api/admin/orders');
  /** undefined: closed. null: for whichever agent is free first. */
  const [orderFor, setOrderFor] = useState<AgentView | null | undefined>(undefined);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  // An order leaves the list when an agent starts on it. The office says so before this list would know.
  const moved = snap
    ? `${snap.queue?.waiting ?? 0}.${snap.queue?.running ?? 0}.${snap.agents.map((a) => `${a.orders_waiting ?? 0}${a.ordered ? '!' : ''}`).join('.')}`
    : '';
  const first = useRef(true);
  useEffect(() => {
    if (!moved) return;
    if (first.current) first.current = false;
    else void reload();
  }, [moved, reload]);

  const agents = snap?.agents ?? [];
  const away = agents.filter((a) => a.state === 'offline').length;
  const working = agents.filter((a) => isWorking(a.state)).length;
  const counts = { working, resting: agents.length - working - away, away };

  return (
    <section aria-labelledby="adm-agents-title">
      <SectionHead
        id="adm-agents-title"
        title={t('admin.agents.title')}
        sub={t('admin.agents.sub')}
        actions={
          <button type="button" className="btn primary" onClick={() => setOrderFor(null)} disabled={!snap}>
            {t('office.order.button')}
          </button>
        }
      />

      {!snap ? (
        link === 'lost' ? (
          <Empty title={t('admin.loadFailed')}>{t('admin.agents.lost')}</Empty>
        ) : (
          <Pending lines={6} wide />
        )
      ) : (
        <>
          <AgentCount seats={{ enabled: snap.capacity.enabled, max: snap.capacity.max, live: agents.length - away }} />
          <section className="adm-section" aria-labelledby="adm-seats-title">
            <div className="adm-section-head">
              <h2 id="adm-seats-title">{t('admin.agents.list')}</h2>
              <span className="adm-section-note">
                {t(away > 0 ? 'admin.agents.list.noteAway' : 'admin.agents.list.note', counts)}
              </span>
            </div>
            <Seating agents={agents} now={now} onOrder={setOrderFor} />
          </section>
        </>
      )}

      <section className="adm-section" aria-labelledby="adm-orders-title">
        <div className="adm-section-head">
          <h2 id="adm-orders-title">
            {t('admin.orders.title')}
            {data && data.orders.length > 0 && <span className="adm-head-n">{fmtNum(data.orders.length)}</span>}
          </h2>
        </div>
        {error && !data ? (
          <LoadError text={error} onRetry={() => void reload()} />
        ) : !data ? (
          <Pending lines={2} wide onRetry={() => void reload()} />
        ) : (
          <Orders orders={data.orders} onChanged={reload} />
        )}
      </section>

      <Backlog />
      <p className="adm-hint">{t('admin.agents.hint')}</p>

      {orderFor !== undefined && (
        <Dialog
          title={orderFor ? t('office.order.to', { name: orderFor.name }) : t('office.order.button')}
          onClose={() => setOrderFor(undefined)}
          footer={
            <button type="button" className="btn" onClick={() => setOrderFor(undefined)}>
              {t('common.cancel')}
            </button>
          }
        >
          <OrderForm
            agent={orderFor}
            onDone={(text) => {
              setOrderFor(undefined);
              notify(text);
              void reload();
            }}
          />
        </Dialog>
      )}
    </section>
  );
}
