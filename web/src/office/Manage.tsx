/**
 * What an administrator can do from the office and the console: name a runner, and order work.
 *
 * An order is not a different kind of work: it is the same task the system would queue by
 * itself, put at the front of one runner's line (or of everyone's, when no runner is named).
 * The room then shows it happening like anything else. Only administrators are shown these:
 * the server refuses everyone else (POST /api/admin/orders).
 */
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ApiError, type DocumentList, get, patch, post } from '../api';
import { Pencil } from '../components/icons';
import { useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { typedSoFar, useSettled } from '../typing';
import type { AgentView } from './types';
import './manage.css';

const errorText = (e: unknown, fallback: string) => (e instanceof ApiError && e.message ? e.message : fallback);

/** The agent's name, with a pencil for the administrator. Enter saves, Escape puts the old name back. */
export function AgentName({ agent, canManage }: { agent: AgentView; canManage: boolean }) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(agent.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const id = useId();

  useEffect(() => {
    if (!editing) setName(agent.name);
  }, [agent.name, editing]);
  useEffect(() => {
    if (editing) input.current?.select();
  }, [editing]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const next = name.trim();
    if (!next || next === agent.name) {
      setEditing(false);
      setError('');
      return;
    }
    setBusy(true);
    try {
      await patch(`/api/admin/agents/${agent.id}`, { name: next });
      setEditing(false);
      setError('');
    } catch (err) {
      setError(errorText(err, t('office.rename.failed')));
      input.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  if (!editing) {
    return (
      <span className="office-name">
        <b>{agent.name}</b>
        {canManage && (
          <button
            type="button"
            className="pencil"
            onClick={() => setEditing(true)}
            aria-label={t('office.rename.named', { name: agent.name })}
            title={t('office.rename.title')}
          >
            <Pencil size={12} />
          </button>
        )}
      </span>
    );
  }
  return (
    <form className="office-rename" onSubmit={save}>
      <label className="sr-only" htmlFor={id}>
        {t('office.rename.label')}
      </label>
      <input
        id={id}
        ref={input}
        value={name}
        maxLength={12}
        disabled={busy}
        aria-invalid={!!error}
        aria-describedby={error ? `${id}-e` : undefined}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            // Not the card: only the edit is abandoned.
            e.stopPropagation();
            setEditing(false);
            setError('');
          }
        }}
      />
      <button type="submit" className="btn small primary" disabled={busy || !name.trim()}>
        {busy ? t('office.rename.saving') : t('common.save')}
      </button>
      {error && (
        <p className="office-error" id={`${id}-e`} role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

export type OrderKind = 'patrol' | 'rewrite' | 'rewrite_document' | 'reread';
type Target = { type: 'article' | 'document'; id: string; title: string };
/** An order chosen but not sent: what it is and what it is about (nothing, for a patrol). */
export interface OrderDraft {
  kind: OrderKind;
  label: Key;
  hint: Key;
  target: Target | null;
}
/** Shows an order before it is sent: `send` sends it, `back` goes back to choosing. */
export type OrderReview = (draft: OrderDraft, send: () => void, back: () => void, busy: boolean) => ReactNode;

const ORDERS: Array<{ kind: OrderKind; label: Key; hint: Key; needs: 'none' | 'article' | 'document' }> = [
  { kind: 'patrol', label: 'office.order.patrol', hint: 'office.order.patrol.hint', needs: 'none' },
  { kind: 'rewrite', label: 'office.order.rewrite', hint: 'office.order.rewrite.hint', needs: 'article' },
  { kind: 'reread', label: 'office.order.reread', hint: 'office.order.reread.hint', needs: 'document' },
  {
    kind: 'rewrite_document',
    label: 'office.order.rewrite_document',
    hint: 'office.order.rewrite_document.hint',
    needs: 'document',
  },
];

/** How many pages or sources the picker offers at once. */
const PICK_COUNT = 6;

/** Find one page or one source to order work on. Only what this administrator may read turns up. */
function PickTarget({ want, onPick }: { want: 'article' | 'document'; onPick: (target: Target) => void }) {
  const t = useT();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Target[] | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();

  // biome-ignore lint/correctness/useExhaustiveDependencies: want is the trigger: the box takes focus again when the kind of target asked for changes
  useEffect(() => {
    input.current?.focus();
  }, [want]);
  // Documents are looked for by the server, a few at a time: the list is as long as the library.
  const wanted = useSettled(typedSoFar(q));
  useEffect(() => {
    if (want !== 'document') return;
    const asked = new AbortController();
    get<DocumentList>(`/api/documents?${new URLSearchParams({ q: wanted, size: String(PICK_COUNT) })}`, asked.signal)
      .then((r) => setFound(r.documents.map((d) => ({ type: 'document', id: d.id, title: d.title }))))
      .catch(() => {
        if (!asked.signal.aborted) setFound([]);
      });
    return () => asked.abort();
  }, [want, wanted]);
  useEffect(() => {
    if (want !== 'article') return;
    const text = q.trim();
    if (text.length < 2) {
      setFound(null);
      return;
    }
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      // Title completion, not a search: picking a page to hand out must not count as demand for it.
      get<{ suggestions: Array<{ text: string; article_id: string; context?: string }> }>(
        `/api/suggest?q=${encodeURIComponent(text)}`,
        ctrl.signal,
      )
        .then((r) =>
          setFound(
            r.suggestions.slice(0, PICK_COUNT).map((s) => ({
              type: 'article',
              id: s.article_id,
              title: s.context ? `${s.context} / ${s.text}` : s.text,
            })),
          ),
        )
        .catch(() => {});
    }, 200);
    return () => {
      ctrl.abort();
      window.clearTimeout(timer);
    };
  }, [q, want]);

  return (
    <div className="office-pick">
      <label htmlFor={id}>{want === 'article' ? t('office.pick.article') : t('office.pick.document')}</label>
      <input
        id={id}
        ref={input}
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={want === 'article' ? t('office.pick.article.find') : t('office.pick.document.find')}
        autoComplete="off"
      />
      {found && found.length === 0 && (
        <p className="none">{want === 'article' ? t('office.pick.article.none') : t('office.pick.document.none')}</p>
      )}
      {found && found.length > 0 && (
        <ul>
          {found.map((target) => (
            <li key={target.id}>
              <button type="button" onClick={() => onPick(target)}>
                {target.title}
              </button>
            </li>
          ))}
        </ul>
      )}
      {!found && want === 'article' && <p className="none">{t('office.pick.short')}</p>}
    </div>
  );
}

/**
 * The steps of an order: what kind, then (for most kinds) which page or source. With
 * `agent` (a runner), that runner does it next (after what it is doing now); without, whoever is
 * free first. `onDone` is told what was ordered once the server has taken it. Give `onCancel`
 * where nothing around the form already offers a way out. With `review`, the order is shown
 * whole (what for, on what, by whom, with what budget) and sent only from there.
 *
 * Rewriting a page people edited throws their lines away, so the server refuses until
 * it is told that this is meant; the person is asked here, once, and the order sent again.
 */
export function OrderForm({
  agent,
  onDone,
  onCancel,
  review,
}: {
  agent: AgentView | null;
  onDone: (text: string) => void;
  onCancel?: () => void;
  review?: OrderReview;
}) {
  const t = useT();
  const [kind, setKind] = useState<OrderKind | null>(null);
  const [draft, setDraft] = useState<OrderDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [ask, setAsk] = useState<{ kind: OrderKind; target: Target; lines: number; why: string } | null>(null);
  const confirm = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (ask && !confirm.current?.open) confirm.current?.showModal();
  }, [ask]);

  const send = async (k: OrderKind, target?: Target, discardHuman = false) => {
    setBusy(true);
    setError('');
    try {
      const r = await post<{ queued: number; agent: string | null; what: string }>('/api/admin/orders', {
        kind: k,
        ...(agent ? { agent_id: agent.id } : {}),
        ...(target?.type === 'article' ? { article_id: target.id } : {}),
        ...(target?.type === 'document' ? { document_id: target.id } : {}),
        ...(discardHuman ? { discard_human: true } : {}),
      });
      const given = r.agent
        ? t('office.order.given', { agent: r.agent, what: r.what })
        : t('office.order.givenAny', { what: r.what });
      onDone(
        r.queued === 0
          ? t('office.order.nothing')
          : agent && agent.state !== 'idle'
            ? `${given} ${t('office.order.afterCurrent')}`
            : given,
      );
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.data?.needs === 'discard_human' && target) {
        setAsk({ kind: k, target, lines: Number(e.data.human_lines) || 0, why: e.message });
      } else setError(errorText(e, t('office.order.failed')));
    } finally {
      setBusy(false);
    }
  };

  const chosen = ORDERS.find((o) => o.kind === kind);
  /** Send it, or first show it whole when there is a review to read. */
  const pick = (o: (typeof ORDERS)[number], target?: Target) =>
    review
      ? setDraft({ kind: o.kind, label: o.label, hint: o.hint, target: target ?? null })
      : void send(o.kind, target);
  return (
    <>
      {review && draft ? (
        review(
          draft,
          () => void send(draft.kind, draft.target ?? undefined),
          () => setDraft(null),
          busy,
        )
      ) : !chosen ? (
        <ul className="office-order-kinds">
          {ORDERS.map((o, i) => (
            <li key={o.kind}>
              <button
                type="button"
                disabled={busy}
                data-autofocus={i === 0 ? true : undefined}
                onClick={() => (o.needs === 'none' ? pick(o) : setKind(o.kind))}
              >
                <b>{t(o.label)}</b>
                <span>{t(o.hint)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <>
          <p className="office-order-chosen">
            <b>{t(chosen.label)}</b>
            <button type="button" className="link" onClick={() => setKind(null)} disabled={busy}>
              {t('office.order.other')}
            </button>
          </p>
          <PickTarget
            want={chosen.needs === 'article' ? 'article' : 'document'}
            onPick={(target) => pick(chosen, target)}
          />
        </>
      )}
      {error && (
        <p className="office-error" role="alert">
          {error}
        </p>
      )}
      {onCancel && !(review && draft) && (
        <button type="button" className="btn small ghost" onClick={onCancel} disabled={busy}>
          {t('common.cancel')}
        </button>
      )}
      {/* On the page itself, not inside whatever holds this form: another dialog, a floating box. */}
      {createPortal(
        <dialog ref={confirm} className="confirm" onClose={() => setAsk(null)}>
          {ask && (
            <>
              <h2>{t('edit.rewrite_title')}</h2>
              <p className="office-order-target">{ask.target.title}</p>
              <p>{ask.lines > 0 ? t.n('edit.rewrite_body', ask.lines) : ask.why}</p>
              <div className="actions">
                <button
                  type="button"
                  className="btn"
                  onClick={() => confirm.current?.close()}
                  // biome-ignore lint/a11y/noAutofocus: the dialog the person has just opened starts on its harmless choice
                  autoFocus
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  className="btn danger-solid"
                  onClick={() => {
                    const { kind: k, target } = ask;
                    confirm.current?.close();
                    void send(k, target, true);
                  }}
                >
                  {t('edit.rewrite_confirm')}
                </button>
              </div>
            </>
          )}
        </dialog>,
        document.body,
      )}
    </>
  );
}

const SAID_FOR_MS = 6000;

/** The "Assign a task" button and what opens under it. Says what was ordered once the server has taken it. */
export function OrderWork({
  agent,
  onOrdered,
  review,
}: {
  agent: AgentView | null;
  onOrdered?: (text: string) => void;
  review?: OrderReview;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [said, setSaid] = useState('');
  const away = agent?.state === 'offline';

  // biome-ignore lint/correctness/useExhaustiveDependencies: agent?.id is the trigger: another agent chosen starts over
  useEffect(() => {
    setOpen(false);
    setSaid('');
  }, [agent?.id]);
  // The room and the list take over from here; the sentence only confirms the click.
  useEffect(() => {
    if (!said) return;
    const timer = window.setTimeout(() => setSaid(''), SAID_FOR_MS);
    return () => window.clearTimeout(timer);
  }, [said]);

  return (
    <div className="office-order">
      {!open ? (
        <button
          type="button"
          className="btn small primary"
          onClick={() => {
            setSaid('');
            setOpen(true);
          }}
          disabled={away}
          title={away ? t('office.order.away') : undefined}
        >
          {t('office.order.button')}
        </button>
      ) : (
        <fieldset
          className="office-order-box"
          aria-label={agent ? t('office.order.to', { name: agent.name }) : t('office.order.button')}
        >
          <OrderForm
            agent={agent}
            review={review}
            onCancel={() => setOpen(false)}
            onDone={(text) => {
              setSaid(text);
              onOrdered?.(text);
              setOpen(false);
            }}
          />
        </fieldset>
      )}
      {said && (
        <p className="office-said" role="status">
          {said}
        </p>
      )}
    </div>
  );
}
