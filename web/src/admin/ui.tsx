/**
 * The pieces every place of the console is drawn with, so that every place reads the same way:
 * the head of a page (where it is, its title, one short line, its actions), the filters over a
 * list, the frame a table scrolls in, the menu behind a row's one action, the states of a list
 * on its way, empty or failed, and the dialogs and notices. The Review page uses the dialogs and
 * notices too, and the agents' place (admin/editors) the head, the states and the forms.
 */
import {
  createContext,
  type FormEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Link } from 'react-router-dom';
import { Alert, Chevron, Refresh, Search, X } from '../components/icons';
import { KiwiMotion } from '../components/KiwiMotion';
import { Pager } from '../components/Pager';
import { Empty, SkeletonRows as SharedSkeletonRows, Steady, Time } from '../components/ui';
import { useBackdrop } from '../gestures';
import { type Key, tNow, useT } from '../i18n';
import { Sliding, useModal, usePresence } from '../motion';
import { useRead } from '../reads';
import { fmtNum } from '../util';
import { errorText } from './api';

/**
 * What the server answers at `path`, loaded again whenever the path changes. While the new
 * answer is on its way the previous one stays (`stale` says so), so a table that is being
 * sorted or paged does not blank; an answer that arrives after the path has moved on is dropped.
 */
export function useLoad<T>(path: string) {
  // Kept like every other read (reads.ts): a tab opened a moment ago is drawn at once and refreshed behind.
  const { data, stale, error, reload } = useRead<T>(path, { keep: true });
  return {
    data: data ?? null,
    stale,
    error: error ? errorText(error.status ? error : null, tNow()('admin.loadFailed.text')) : '',
    reload,
  };
}

/**
 * Asks again every `ms` while the window is in view, and once at once when it comes back into
 * view after being hidden for longer than that: a console left in a background tab asks nothing.
 */
export function useEvery(ms: number | null, reload: () => Promise<unknown> | undefined) {
  const again = useRef(reload);
  again.current = reload;
  useEffect(() => {
    if (!ms) return;
    let last = Date.now();
    const tick = () => {
      if (document.visibilityState !== 'visible') return;
      last = Date.now();
      void again.current();
    };
    const timer = window.setInterval(tick, ms);
    const back = () => {
      if (document.visibilityState === 'visible' && Date.now() - last >= ms) tick();
    };
    document.addEventListener('visibilitychange', back);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', back);
    };
  }, [ms]);
}

// ───────── the console's places ─────────

/** The console's places (pages/Admin.tsx). */
export type AdminTab =
  | 'overview'
  | 'users'
  | 'groups'
  | 'audit'
  | 'collections'
  | 'spaces'
  | 'usage'
  | 'relations'
  | 'disagreements'
  | 'ai'
  | 'edited'
  | 'editors'
  | 'tasks'
  | 'agents'
  | 'models'
  | 'settings';

/** Where in the console a section is, and the way to another place, with what to show there (?status=failed). */
export const AdminPlace = createContext<{
  group: Key | null;
  open: (tab: AdminTab, extra?: Record<string, string>) => void;
}>({ group: null, open: () => {} });
export const useAdminPlace = () => useContext(AdminPlace);

/**
 * The head of a place: where it is in the console, its title (the page's h1) with how many there
 * are when that is the point of the place, one short line, and its actions at the right. On a
 * phone the actions take the line under the title. `focusable` lets a view inside the place move
 * focus back to its title.
 */
export function SectionHead({
  id,
  title,
  count,
  sub,
  actions,
  focusable = false,
}: {
  id: string;
  title: ReactNode;
  count?: number | null;
  sub?: ReactNode;
  actions?: ReactNode;
  focusable?: boolean;
}) {
  const t = useT();
  const { group } = useAdminPlace();
  return (
    <header className="adm-head">
      <nav className="adm-crumb" aria-label={t('admin.crumbs')}>
        <Link to="/admin">{t('admin.title')}</Link>
        {group && (
          <>
            <Chevron size={12} />
            <span>{t(group)}</span>
          </>
        )}
      </nav>
      <h1 id={id} tabIndex={focusable ? -1 : undefined}>
        {title}
        {typeof count === 'number' && <span className="adm-head-n">{fmtNum(count)}</span>}
      </h1>
      {actions && <div className="adm-head-actions">{actions}</div>}
      {sub && <p className="adm-head-sub">{sub}</p>}
    </header>
  );
}

/**
 * When what is shown was counted, and the way to count again: a quiet time and a button. While a
 * new answer is on its way the button turns; when the last answer failed, the time says how old
 * the numbers are.
 */
export function Updated({
  at,
  busy = false,
  failed,
  onRefresh,
}: {
  at: string | null | undefined;
  busy?: boolean;
  failed?: boolean;
  onRefresh: () => Promise<unknown> | undefined;
}) {
  const t = useT();
  const [asking, setAsking] = useState(false);
  const turning = busy || asking;
  return (
    <div className="adm-updated">
      {at && (
        <span className={failed ? 'stale' : undefined} role={failed ? 'status' : undefined}>
          {failed && <Alert size={13} />}
          {t(failed ? 'admin.updated.stale' : 'admin.updated')} <Time iso={at} />
        </span>
      )}
      <button
        type="button"
        className="btn small ghost adm-refresh"
        onClick={async () => {
          setAsking(true);
          try {
            await onRefresh();
          } finally {
            setAsking(false);
          }
        }}
        disabled={turning}
        aria-label={t('admin.tasks.refresh')}
        title={t('admin.tasks.refresh')}
      >
        <span className={turning ? 'adm-turning' : undefined}>
          <Refresh size={14} />
        </span>
      </button>
    </div>
  );
}

/**
 * The views of a list (all, waiting, failed …) as tabs on the list's own rule: the chosen one in
 * the accent, bold without moving its neighbours, with how many each holds beside its word. A
 * count not known yet keeps its place.
 */
export function FilterTabs<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  /** `tone`: how a count that is not nothing is said, `accent` for what waits for a person, `del` for what failed. */
  options: Array<{ id: T; label: string; n?: number | null; tone?: 'accent' | 'del' }>;
  onChange: (id: T) => void;
}) {
  return (
    <Sliding className="tabs adm-ftabs" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          className={o.id === value ? 'active' : undefined}
          aria-pressed={o.id === value}
          onClick={() => onChange(o.id)}
        >
          <Steady text={o.label} />
          {o.n !== undefined && (
            <span className={`adm-ftab-n${o.tone && o.n ? ` ${o.tone}` : ''}`}>{o.n === null ? '' : fmtNum(o.n)}</span>
          )}
        </button>
      ))}
    </Sliding>
  );
}

/**
 * A table's frame. It scrolls inside itself, never the page: sideways when the table is wider
 * than the column, with the first column staying where it is, and down when it is taller than
 * the window, with the head staying on top. A fade at an edge says there is more that way. While
 * it scrolls it can be reached and scrolled from the keyboard, and is named for a screen reader.
 */
export function TableFrame({
  label,
  className,
  busy = false,
  children,
}: {
  label: string;
  className?: string;
  busy?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false, down: false, below: false, scrolls: false });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const left = el.scrollLeft > 1;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      const down = el.scrollTop > 1;
      const below = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
      const scrolls = el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
      setEdges((e) =>
        e.left === left && e.right === right && e.down === down && e.below === below && e.scrolls === scrolls
          ? e
          : { left, right, down, below, scrolls },
      );
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const seen = new ResizeObserver(update);
    seen.observe(el);
    if (el.firstElementChild) seen.observe(el.firstElementChild);
    return () => {
      el.removeEventListener('scroll', update);
      seen.disconnect();
    };
  }, []);
  return (
    <div
      className={[
        'adm-frame',
        edges.left && 'more-left',
        edges.right && 'more-right',
        edges.down && 'scrolled',
        edges.below && 'more-down',
        busy && 'adm-stale',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      aria-busy={busy || undefined}
    >
      <div
        ref={ref}
        className="adm-frame-in"
        {...(edges.scrolls ? { tabIndex: 0, role: 'region', 'aria-label': label } : {})}
      >
        {children}
      </div>
    </div>
  );
}
/**
 * Rows of a table on their way, as many and as wide as the table's columns, inside the table's own
 * body under its real head: nothing moves when the rows arrive. A screen reader hears that they load.
 */
export function WaitRows({
  cols,
  rows = 5,
  lead = false,
  classes = [],
}: {
  cols: number;
  rows?: number;
  lead?: boolean;
  /** Each column's class, as the table's own cells have it (a column a narrow frame leaves out). */
  classes?: string[];
}) {
  const t = useT();
  return (
    <>
      {Array.from({ length: rows }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: placeholders, as many as asked for; they are never reordered and hold nothing
        <tr key={i} className="adm-wait-row">
          {Array.from({ length: cols }, (_, c) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: as above
            <td key={c} className={classes[c] || undefined}>
              {i === 0 && c === 0 && <span className="sr-only">{t('common.loadingLabel')}</span>}
              {c === 0 ? (
                <span className="adm-wait-cell">
                  {lead && <span className="skeleton adm-wait-lead" />}
                  <span className="adm-wait-lines">
                    <span className="skeleton adm-wait" style={{ width: `${62 - ((i * 13) % 24)}%` }} />
                    <span className="skeleton adm-wait thin" style={{ width: `${38 - ((i * 7) % 16)}%` }} />
                  </span>
                </span>
              ) : (
                <span className="skeleton adm-wait short" />
              )}
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

// ───────── settings ─────────

/**
 * One setting: what it is and what it changes on the left, its control on the right (under it on
 * a narrow screen). `ids` names the title and the hint for the control to be labelled by.
 */
export function SettingRow({
  title,
  hint,
  ids,
  children,
}: {
  title: string;
  hint?: ReactNode;
  ids: { title: string; hint: string };
  children: ReactNode;
}) {
  return (
    <li className="adm-setting">
      <div className="adm-setting-text">
        <h3 id={ids.title}>{title}</h3>
        {hint && <p id={ids.hint}>{hint}</p>}
      </div>
      <div className="adm-setting-control">{children}</div>
    </li>
  );
}

/** The ids a setting's title and hint go by. */
export function useSettingIds() {
  const id = useId();
  return { title: `${id}-t`, hint: `${id}-h` };
}

/** One of a few, as quiet rows: the radio, the name, a line under it. */
export function Choices<V extends string>({
  value,
  options,
  onChoose,
  disabled = false,
  labelledBy,
  describedBy,
}: {
  value: V;
  options: Array<{ value: V; label: string; note?: ReactNode }>;
  onChoose: (v: V) => void;
  disabled?: boolean;
  labelledBy: string;
  describedBy?: string;
}) {
  const name = useId();
  return (
    <div className="adm-radios" role="radiogroup" aria-labelledby={labelledBy} aria-describedby={describedBy}>
      {options.map((o) => (
        <label key={o.value} className={`adm-radio${value === o.value ? ' on' : ''}`}>
          <input
            type="radio"
            name={name}
            value={o.value}
            checked={value === o.value}
            disabled={disabled}
            onChange={() => onChoose(o.value)}
          />
          <span>
            <b>{o.label}</b>
            {o.note && <small>{o.note}</small>}
          </span>
        </label>
      ))}
    </div>
  );
}

// ───────── a row's other actions ─────────

const More = () => (
  <svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
    <circle cx="5" cy="12" r="1.75" />
    <circle cx="12" cy="12" r="1.75" />
    <circle cx="19" cy="12" r="1.75" />
  </svg>
);

export type MenuItem = { label: string; onSelect: () => void; danger?: boolean; disabled?: boolean; title?: string };

/**
 * A panel in the browser's top layer under (or above) the button that opens it: placed when it
 * opens, closed by a click elsewhere, Escape, a scroll of the page or a change of the window's size.
 */
function usePop() {
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const m = pop.current;
    if (!m) return;
    const toggled = (e: Event) => setOpen((e as ToggleEvent).newState === 'open');
    m.addEventListener('toggle', toggled);
    return () => m.removeEventListener('toggle', toggled);
  }, []);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e.type === 'scroll' && pop.current?.contains(e.target as Node)) return;
      pop.current?.hidePopover();
    };
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, { capture: true, passive: true });
    return () => {
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, { capture: true });
    };
  }, [open]);
  const show = () => {
    const m = pop.current;
    const b = button.current;
    if (!m || !b) return;
    m.showPopover();
    const r = b.getBoundingClientRect();
    const gap = 4;
    const left = Math.max(8, Math.min(r.right - m.offsetWidth, window.innerWidth - m.offsetWidth - 8));
    const below = r.bottom + gap + m.offsetHeight <= window.innerHeight - 8;
    m.style.left = `${left}px`;
    const under = below || r.top - gap - m.offsetHeight < 8;
    m.style.top = `${under ? r.bottom + gap : r.top - gap - m.offsetHeight}px`;
    m.style.transformOrigin = under ? 'top right' : 'bottom right';
  };
  const hide = (back = true) => {
    pop.current?.hidePopover();
    if (back) button.current?.focus();
  };
  return { button, pop, open, show, hide };
}

/**
 * A button that opens a small panel of choices that stay open while they are changed (which
 * columns a table shows). Escape closes it and gives focus back to the button.
 */
export function PopButton({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const { button, pop, open, show, hide } = usePop();
  return (
    <>
      <button
        ref={button}
        type="button"
        className="btn adm-disclose"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => (open ? hide() : show())}
      >
        {label}
        <Chevron size={12} />
      </button>
      <div
        ref={pop}
        id={id}
        popover="auto"
        role="dialog"
        aria-label={label}
        className="adm-menu-pop adm-pop-panel"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            hide();
          }
        }}
      >
        {children}
      </div>
    </>
  );
}

/**
 * The actions of a row beyond its one main action, behind one button. The menu stands over
 * everything (the browser's top layer), so a table's frame does not cut it off; it opens under
 * the button or above it where there is no room, and closes on a click elsewhere, Escape, Tab,
 * a scroll or a choice. The arrow keys, Home and End move among its items.
 */
export function RowMenu({ label, items }: { label: string; items: Array<MenuItem | false | null | undefined> }) {
  const id = useId();
  const { button, pop: menu, open, show: place, hide } = usePop();
  const shown = items.filter((x): x is MenuItem => !!x);
  const entries = () => [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [])];
  const show = (at: 'first' | 'last') => {
    place();
    const all = entries();
    (at === 'first' ? all[0] : all.at(-1))?.focus();
  };

  if (shown.length === 0) return null;
  return (
    <>
      <button
        ref={button}
        type="button"
        className="adm-icon-btn adm-more"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        aria-label={label}
        title={label}
        onClick={() => (open ? hide() : show('first'))}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            show(e.key === 'ArrowDown' ? 'first' : 'last');
          }
        }}
      >
        <More />
      </button>
      <div
        ref={menu}
        id={id}
        popover="auto"
        role="menu"
        aria-label={label}
        className="adm-menu-pop"
        onKeyDown={(e) => {
          const all = entries();
          const at = all.indexOf(document.activeElement as HTMLElement);
          const go = (i: number) => {
            e.preventDefault();
            all[(i + all.length) % all.length]?.focus();
          };
          if (e.key === 'ArrowDown') go(at + 1);
          else if (e.key === 'ArrowUp') go(at - 1);
          else if (e.key === 'Home') go(0);
          else if (e.key === 'End') go(all.length - 1);
          else if (e.key === 'Escape') {
            e.preventDefault();
            hide();
          } else if (e.key === 'Tab') hide(false);
        }}
      >
        {shown.map((item) => (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            className={item.danger ? 'danger' : undefined}
            disabled={item.disabled}
            title={item.title}
            onClick={() => {
              hide();
              item.onSelect();
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
    </>
  );
}

// ───────── notices ─────────

type Notify = (text: string, tone?: 'ok' | 'error') => void;
const NoticeContext = createContext<Notify>(() => {});
/** Say that something was saved (or was not), without moving focus. */
export const useNotify = () => useContext(NoticeContext);

export function Notices({ children }: { children: ReactNode }) {
  const t = useT();
  const [notice, setNotice] = useState<{ id: number; text: string; tone: 'ok' | 'error' } | null>(null);
  const notify = useCallback<Notify>((text, tone = 'ok') => setNotice({ id: Date.now(), text, tone }), []);
  // The notice that is leaving keeps its words for the length of its exit.
  const last = useRef(notice);
  if (notice) last.current = notice;
  const { shown, leaving } = usePresence(!!notice, 2);
  const toast = notice ?? last.current;
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), notice.tone === 'error' ? 8000 : 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  return (
    <NoticeContext.Provider value={notify}>
      {children}
      {/* Always in the page so screen readers announce what arrives in it. */}
      <div className="adm-toasts" role="status" aria-live="polite">
        {shown && toast && (
          <div className={`adm-toast ${toast.tone}`} key={toast.id} data-leaving={leaving || undefined}>
            {toast.tone === 'error' ? <Alert size={15} /> : <KiwiMotion name="saved" />}
            <span>{toast.text}</span>
            <button type="button" onClick={() => setNotice(null)} aria-label={t('admin.notice.close')}>
              <X size={14} />
            </button>
          </div>
        )}
      </div>
    </NoticeContext.Provider>
  );
}

// ───────── dialog ─────────

/**
 * A modal dialog on the native element: focus stays inside, Escape closes, the page
 * behind is inert, and focus returns to whatever opened it. While `busy`, it stays open.
 * `step` names the content being shown; when it changes, focus moves to the new content.
 */
export function Dialog({
  title,
  onClose,
  onSubmit,
  busy = false,
  wide = false,
  step = '',
  footer,
  children,
}: {
  title: string;
  onClose: () => void;
  onSubmit?: () => void;
  busy?: boolean;
  wide?: boolean;
  step?: string;
  footer: ReactNode;
  children: ReactNode;
}) {
  const t = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  // If what opened it is gone when it closes (a deleted row, a menu that has closed), the panel takes focus.
  useModal(ref, () => document.getElementById('adm-panel'));
  // biome-ignore lint/correctness/useExhaustiveDependencies: step is the trigger: each step of the dialog starts on its own first field
  useEffect(() => {
    const d = ref.current!;
    // The element marked for it, else the first field; never the close button by accident.
    const target =
      d.querySelector<HTMLElement>('[data-autofocus]') ??
      // Of a group of options, the one that is chosen.
      d.querySelector<HTMLElement>(
        '.adm-dialog-body :is(input:not([type="radio"]:not(:checked)), select, textarea):not(:disabled)',
      ) ??
      d.querySelector<HTMLElement>('.adm-dialog-foot button');
    target?.focus();
  }, [step]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    onSubmit?.();
    // If the form refused, go to the first field that needs attention.
    requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
  };
  return (
    <dialog
      ref={ref}
      className={`adm-dialog${wide ? ' wide' : ''}`}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      {...useBackdrop(onClose, !busy)}
    >
      <form className="adm-dialog-form" onSubmit={submit} noValidate>
        <header className="adm-dialog-head">
          <h2 id={titleId}>{title}</h2>
          <button
            type="button"
            className="adm-icon-btn"
            onClick={onClose}
            disabled={busy}
            aria-label={t('common.close')}
          >
            <X size={16} />
          </button>
        </header>
        <div className="adm-dialog-body">{children}</div>
        <footer className="adm-dialog-foot">{footer}</footer>
      </form>
    </dialog>
  );
}

/** "Are you sure" for something that takes access away or cannot be undone. Focus starts on the way out. */
export function Confirm({
  title,
  action,
  danger = false,
  onConfirm,
  onClose,
  children,
}: {
  title: string;
  action: string;
  danger?: boolean;
  /** Rejects with the reason when it could not be done; the dialog stays open and shows it. */
  onConfirm: () => Promise<void>;
  onClose: () => void;
  children: ReactNode;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async () => {
    setBusy(true);
    setError('');
    try {
      await onConfirm();
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={title}
      onClose={onClose}
      onSubmit={run}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy} data-autofocus>
            {t('common.cancel')}
          </button>
          <button type="submit" className={`btn ${danger ? 'adm-danger' : 'primary'}`} disabled={busy}>
            {busy ? t('admin.working') : action}
          </button>
        </>
      }
    >
      <div className="adm-confirm">{children}</div>
      <FormError text={error} />
    </Dialog>
  );
}

// ───────── form pieces ─────────

export function FormError({ text }: { text: string }) {
  if (!text) return null;
  return (
    <p className="adm-error" role="alert">
      <Alert size={15} />
      <span>{text}</span>
    </p>
  );
}

/** A labelled input with its hint and its error wired up for assistive technology. */
export function TextField({
  label,
  value,
  onChange,
  hint,
  error,
  type = 'text',
  ...rest
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: ReactNode;
  error?: string;
  type?: string;
  autoComplete?: string;
  placeholder?: string;
  maxLength?: number;
  disabled?: boolean;
  required?: boolean;
  autoFocus?: boolean;
  inputMode?: 'numeric' | 'text';
}) {
  const id = useId();
  const { autoFocus, ...input } = rest;
  return (
    <div className="adm-field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={`${hint ? `${id}-hint ` : ''}${error ? `${id}-error` : ''}`.trim() || undefined}
        spellCheck={false}
        {...(autoFocus ? { 'data-autofocus': true } : {})}
        {...input}
      />
      {error && (
        <p className="adm-field-error" id={`${id}-error`}>
          {error}
        </p>
      )}
      {hint && (
        <p className="adm-hint" id={`${id}-hint`}>
          {hint}
        </p>
      )}
    </div>
  );
}

/** The reading levels, 0 to 9. */
const LEVELS = Array.from({ length: 10 }, (_, level) => level);

/** The 0–9 reading level, for a user (clearance) or a collection (level). */
export function LevelField({
  label,
  value,
  onChange,
  hint,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  hint: ReactNode;
}) {
  const t = useT();
  const id = useId();
  return (
    <div className="adm-field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(Number(e.target.value))} aria-describedby={`${id}-hint`}>
        {LEVELS.map((level) => (
          <option key={level} value={level}>
            {level === 0 ? t('admin.level.default') : level}
          </option>
        ))}
      </select>
      <p className="adm-hint" id={`${id}-hint`}>
        {hint}
      </p>
    </div>
  );
}

// ───────── states ─────────

/** How long a part of a place may be on its way before the page says the server is slow. */
const SLOW_AFTER_MS = 6000;

/**
 * What stands where a part of a place will be while it is on its way: figures where the figures
 * will be, rows where the rows will be, each as tall as what it becomes. If the answer has not
 * come after a while, it says so and offers to ask again.
 */
export function Pending({
  tiles = 0,
  lines = 0,
  wide = false,
  onRetry,
}: {
  tiles?: number;
  lines?: number;
  wide?: boolean;
  onRetry?: () => void;
}) {
  const t = useT();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <section className="adm-pending" aria-busy="true" aria-label={t('common.loadingLabel')}>
      {tiles > 0 && (
        <div className="adm-stats">
          {Array.from({ length: tiles }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: placeholders, as many as asked for; they are never reordered and hold nothing
            <div className="adm-stat" key={i}>
              <span className="skeleton adm-wait label" />
              <span className="skeleton adm-wait value" />
            </div>
          ))}
        </div>
      )}
      {lines > 0 && (
        <div className={`adm-wait-list${wide ? ' wide' : ''}`}>
          {Array.from({ length: lines }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: placeholders, as many as asked for; they are never reordered and hold nothing
            <div key={i}>
              <span className="skeleton adm-wait" style={{ width: `${34 - ((i * 7) % 16)}%` }} />
              <span className="skeleton adm-wait" style={{ width: `${18 + ((i * 5) % 12)}%` }} />
            </div>
          ))}
        </div>
      )}
      {slow && (
        <p className="adm-slow" role="status">
          {t('admin.slow')}
          {onRetry && (
            <button type="button" className="btn small" onClick={onRetry}>
              {t('common.retry')}
            </button>
          )}
        </p>
      )}
    </section>
  );
}

/** Rows of people or agents on their way: the shared rows with the round picture they start with. */
export function SkeletonRows({ rows = 4, lead = true }: { rows?: number; lead?: boolean }) {
  return <SharedSkeletonRows rows={rows} lead={lead} />;
}

/** Rows of a checklist that are on their way: as tall as the rows they become. */
export function ChecklistWait({ rows = 4 }: { rows?: number }) {
  const t = useT();
  return (
    <div role="progressbar" aria-busy="true" aria-label={t('common.loadingLabel')}>
      {Array.from({ length: rows }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: placeholders, as many as asked for; they are never reordered and hold nothing
        <div className="adm-check adm-check-wait" key={i}>
          <span className="skeleton adm-wait box" />
          <span className="skeleton adm-wait" style={{ width: `${38 - ((i * 9) % 20)}%` }} />
        </div>
      ))}
    </div>
  );
}

/** The box a long list is found in. What is typed is looked for by the server after a pause (people.ts `useFind`). */
export function FindBox({
  value,
  onChange,
  label,
  placeholder,
  className = 'adm-filter',
}: {
  value: string;
  onChange: (text: string) => void;
  label: string;
  placeholder: string;
  className?: string;
}) {
  const t = useT();
  return (
    <div className={`adm-search ${className}`}>
      <Search size={15} />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={label}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.preventDefault();
          if (e.key === 'Escape' && value) {
            e.preventDefault();
            onChange('');
          }
        }}
      />
      {value && (
        <button type="button" className="adm-search-clear" onClick={() => onChange('')} aria-label={t('admin.clear')}>
          <X size={13} />
        </button>
      )}
    </div>
  );
}

/** Under a paged list: which rows of how many are shown, and the way to the other pages. Nothing when everything fits on one page. */
export function ListPages({
  page,
  size,
  total,
  shown,
  onPage,
  label,
  range,
}: {
  page: number;
  size: number;
  total: number;
  shown: number;
  onPage: (page: number) => void;
  label: string;
  range: Key;
}) {
  const t = useT();
  if (total <= shown) return null;
  const first = (page - 1) * size + 1;
  return (
    <div className="adm-usage-pages">
      <span role="status">
        {t(range, { from: fmtNum(first), to: fmtNum(first + shown - 1), total: fmtNum(total) })}
      </span>
      <Pager page={page} pages={Math.ceil(total / size)} onPage={onPage} label={label} />
    </div>
  );
}

/** The list could not be loaded: say so, and offer to try again. */
export function LoadError({ text, onRetry }: { text: string; onRetry: () => void }) {
  const t = useT();
  return (
    <div className="empty-state adm-failed" role="alert">
      <b>
        <Alert size={15} /> {t('admin.loadFailed')}
      </b>
      <p>{text}</p>
      <button type="button" className="btn small" onClick={onRetry}>
        {t('common.retry')}
      </button>
    </div>
  );
}

export { Empty };

export function Avatar({ name, muted }: { name: string; muted?: boolean }) {
  return (
    <span className={`adm-avatar${muted ? ' muted' : ''}`} aria-hidden>
      {[...name][0] ?? '?'}
    </span>
  );
}
