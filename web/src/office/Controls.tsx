/**
 * The office's controls that are not about one agent: how fresh the picture is, pausing and
 * resuming all AI work, how many runners there are, and the check an administrator reads before
 * a task is assigned. Only administrators are shown the ones that change anything; the server
 * refuses everyone else, so nobody is offered a control that fails when pressed.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { ApiError, get, patch } from '../api';
import { Pause, Play, Refresh } from '../components/icons';
import { Time } from '../components/ui';
import { Rich, useT } from '../i18n';
import { fmtNum } from '../util';
import type { OrderDraft } from './Manage';
import type { EditorView } from './types';
import type { OfficeLink } from './useOffice';

const errorText = (e: unknown, fallback: string) => (e instanceof ApiError && e.message ? e.message : fallback);

/** Live, every few seconds, checking, or disconnected; with the time of the last word when that matters. */
export function LinkStatus({
  link,
  heardAt,
  onRetry,
}: {
  link: OfficeLink;
  heardAt: number | null;
  onRetry: () => void;
}) {
  const t = useT();
  if (link === 'mock') return null;
  const off = link === 'stale' || link === 'lost';
  // Before the first word too: the heading keeps its height (on a phone the line is a row of its own), and says what it is doing.
  const shown = link === 'loading' ? 'connecting' : link;
  const label =
    shown === 'connecting'
      ? t('office.link.connecting')
      : shown === 'live'
        ? t('office.link.live')
        : shown === 'polling'
          ? t('office.link.polling')
          : shown === 'stale'
            ? t('office.link.stale')
            : t('office.link.lost');
  return (
    <div className={`office-link l-${shown}`}>
      <span role="status" className="what">
        <i aria-hidden className="dot" />
        {label}
        {off && heardAt && (
          <span className="as-of">
            {' · '}
            <Rich
              text={t('office.link.asOf', { time: '<when></when>' })}
              parts={{ when: () => <Time iso={new Date(heardAt).toISOString()} mode="time" /> }}
            />
          </span>
        )}
      </span>
      {off && (
        <button type="button" className="btn small ghost" onClick={onRetry}>
          <Refresh size={13} /> {t('office.link.retry')}
        </button>
      )}
    </div>
  );
}

/** Stop all AI work, with a reason everyone who finds the agents idle will read. */
export function PauseAll({ onDone }: { onDone: (text: string) => void }) {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const id = useId();
  const missing = !reason.trim();

  const open = () => {
    setReason('');
    setTried(false);
    setError('');
    dialog.current?.showModal();
  };
  const send = async () => {
    setTried(true);
    if (missing) return;
    setBusy(true);
    setError('');
    try {
      await patch('/api/admin/ai/settings', { pause: { paused: true, reason: reason.trim() } });
      dialog.current?.close();
      onDone(t('admin.ai.done.paused'));
    } catch (e) {
      setError(errorText(e, t('office.pauseAll.failed')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button ref={opener} type="button" className="btn small" onClick={open}>
        <Pause size={13} /> {t('office.pauseAll')}
      </button>
      <dialog ref={dialog} className="confirm" aria-labelledby={`${id}-h`} onClose={() => opener.current?.focus()}>
        <form
          method="dialog"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <h2 id={`${id}-h`}>{t('admin.ai.pauseDialog')}</h2>
          <p>{t('admin.ai.pauseDialog.lead')}</p>
          <label className="field">
            <span>{t('admin.ai.pauseDialog.reason')}</span>
            <input
              value={reason}
              maxLength={300}
              placeholder={t('admin.ai.pauseDialog.placeholder')}
              onChange={(e) => setReason(e.target.value)}
              aria-invalid={tried && missing}
              aria-describedby={tried && missing ? `${id}-e` : undefined}
              autoFocus
            />
          </label>
          {tried && missing && (
            <p className="form-error" id={`${id}-e`}>
              {t('admin.ai.pauseDialog.empty')}
            </p>
          )}
          {error && (
            <p className="office-error" role="alert">
              {error}
            </p>
          )}
          <div className="actions">
            <button type="button" className="btn" onClick={() => dialog.current?.close()} disabled={busy}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="btn primary" disabled={busy}>
              <Pause size={13} /> {busy ? t('admin.working') : t('admin.ai.pauseDialog.confirm')}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}

/** Let all AI work go on again, from the banner that says it is paused. */
export function ResumeAll({ onDone }: { onDone: (text: string) => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <>
      <button
        type="button"
        className="btn small"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setError('');
          patch('/api/admin/ai/settings', { pause: { paused: false } })
            .then(() => onDone(t('admin.ai.done.resumed')))
            .catch((e) => setError(errorText(e, t('office.resumeAll.failed'))))
            .finally(() => setBusy(false));
        }}
      >
        <Play size={13} /> {busy ? t('admin.working') : t('office.resumeAll')}
      </button>
      {error && (
        <p className="office-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** How many runners: the number shows at once and goes to the server a moment later. */
export function RunnersControl({
  enabled,
  max,
  setCount,
}: {
  enabled: number;
  max: number;
  setCount: (n: number) => Promise<number>;
}) {
  const t = useT();
  const [want, setWant] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(0);
  useEffect(() => {
    if (want !== null && want === enabled) setWant(null);
  }, [want, enabled]);
  useEffect(() => () => window.clearTimeout(sending.current), []);
  const change = (n: number) => {
    setWant(n);
    setError(null);
    window.clearTimeout(sending.current);
    sending.current = window.setTimeout(() => {
      setCount(n)
        .then(() => {
          // The list follows with the next snapshot; if it never does, stop pretending.
          sending.current = window.setTimeout(() => setWant(null), 6000);
        })
        .catch(() => {
          setWant(null);
          setError(t('office.seats.failed'));
        });
    }, 350);
  };
  const n = want ?? enabled;
  return (
    <>
      <fieldset className="office-seats" aria-label={t('office.seats.label')}>
        <button
          type="button"
          className="btn small"
          onClick={() => change(n - 1)}
          disabled={n <= 1}
          aria-label={t('office.seats.fewer')}
        >
          −
        </button>
        <output aria-live="polite">
          <b>{n}</b>
        </output>
        <button
          type="button"
          className="btn small"
          onClick={() => change(n + 1)}
          disabled={n >= max}
          aria-label={t('office.seats.more')}
        >
          +
        </button>
        <span className="max">{t('office.seats.max', { n: max })}</span>
      </fieldset>
      {error && (
        <p className="office-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

interface Limits {
  taskTokens: number;
  taskMinutes: number;
}
interface Known {
  limits: Map<string, Limits>;
  day: { total: number; spent: number } | null;
  waiting: number | null;
}

/**
 * What a task about to be assigned is: what for, on what, who will do it, when, and what it may
 * spend. Read before it is sent; nothing here is a guess. Who will do it follows the server's rule:
 * reading a file and the patrol are the wiki's own work; writing is done by whichever agent that
 * may write now takes it first.
 */
export function RequestReview({
  draft,
  editors,
  paused,
  busy,
  onSend,
  onBack,
}: {
  draft: OrderDraft;
  editors: EditorView[];
  paused: boolean;
  busy: boolean;
  onSend: () => void;
  onBack: () => void;
}) {
  const t = useT();
  const [known, setKnown] = useState<Known | null>(null);
  const [failed, setFailed] = useState(false);
  const send = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    send.current?.focus();
    const asked = new AbortController();
    Promise.all([
      get<{ agents: Array<{ id: string; limits: Limits }> }>('/api/admin/editors', asked.signal),
      get<{ budget: { tokens_per_day: number; spent: number } }>('/api/admin/backlog', asked.signal),
      get<{ orders: unknown[] }>('/api/admin/orders', asked.signal),
    ])
      .then(([ed, bl, ord]) =>
        setKnown({
          limits: new Map(ed.agents.map((a) => [a.id, a.limits])),
          day: bl.budget.tokens_per_day > 0 ? { total: bl.budget.tokens_per_day, spent: bl.budget.spent } : null,
          waiting: ord.orders.length,
        }),
      )
      .catch(() => {
        if (!asked.signal.aborted) setFailed(true);
      });
    return () => asked.abort();
  }, []);

  const writes = draft.kind === 'rewrite' || draft.kind === 'rewrite_document';
  const writers = editors.filter((e) => e.roles.includes('write') && e.status === 'active' && !e.resting);
  const who = !writes
    ? t('office.request.who.own')
    : writers.length === 0
      ? t('office.request.who.none')
      : writers.length === 1
        ? t('office.request.who.one', { name: writers[0]!.name })
        : t('office.request.who.first', { names: writers.map((w) => w.name).join(', ') });

  const taskLimit = (e: EditorView) => {
    const l = known?.limits.get(e.id);
    if (!l) return null;
    const tokens = fmtNum(l.taskTokens);
    if (l.taskTokens > 0 && l.taskMinutes > 0)
      return t('office.request.budget.task', { tokens, minutes: l.taskMinutes, name: e.name });
    if (l.taskTokens > 0) return t('office.request.budget.tokens', { tokens, name: e.name });
    if (l.taskMinutes > 0) return t('office.request.budget.minutes', { minutes: l.taskMinutes, name: e.name });
    return t('office.request.budget.noTaskLimit', { name: e.name });
  };
  const budget: string[] = [];
  if (known) {
    if (draft.kind === 'patrol') budget.push(t('office.request.budget.patrol'));
    if (draft.kind === 'reread') budget.push(t('office.request.budget.reread'));
    if (draft.kind === 'rewrite_document') budget.push(t('office.request.budget.pages'));
    if (writes) for (const w of writers.slice(0, 3)) budget.push(taskLimit(w) ?? '');
    budget.push(
      known.day
        ? t('office.request.budget.day', { spent: fmtNum(known.day.spent), total: fmtNum(known.day.total) })
        : t('office.request.budget.noDay'),
    );
  }

  return (
    <div className="office-request">
      <h3>{t('office.request.title')}</h3>
      <dl>
        <div>
          <dt>{t('office.request.purpose')}</dt>
          <dd>
            <b>{t(draft.label)}</b>
            <span>{t(draft.hint)}</span>
          </dd>
        </div>
        <div>
          <dt>{t('office.request.target')}</dt>
          <dd>{draft.target ? <b className="target">{draft.target.title}</b> : t('office.card.wholeWiki')}</dd>
        </div>
        <div>
          <dt>{t('office.request.who')}</dt>
          <dd>{who}</dd>
        </div>
        <div>
          <dt>{t('office.request.when')}</dt>
          <dd>
            {paused ? t('office.request.when.paused') : t('office.request.when.next')}
            {!!known?.waiting && <span>{t.n('office.request.when.waiting', known.waiting)}</span>}
          </dd>
        </div>
        <div>
          <dt>{t('office.request.budget')}</dt>
          <dd>
            {failed ? (
              <span>{t('office.request.budget.unknown')}</span>
            ) : !known ? (
              <span className="pending">{t('office.request.budget.loading')}</span>
            ) : (
              budget.filter(Boolean).map((line) => <span key={line}>{line}</span>)
            )}
          </dd>
        </div>
      </dl>
      <div className="actions">
        <button type="button" className="btn small ghost" onClick={onBack} disabled={busy}>
          {t('office.request.back')}
        </button>
        <button ref={send} type="button" className="btn small primary" onClick={onSend} disabled={busy}>
          {busy ? t('admin.working') : t('office.request.send')}
        </button>
      </div>
    </div>
  );
}
