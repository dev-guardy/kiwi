/**
 * A panel that slides over the page: the contents and the citations of an article when the
 * window has no room for them beside the text.
 *
 *   side 'bottom'  a phone: rises from the bottom edge, modal. The page behind is inert and does
 *                  not scroll; the sheet is closed with its button, Escape, a tap on the shade, or
 *                  by pulling its top edge down.
 *   side 'left' / 'right'  a tablet or a narrow desk: stands at the edge, over the text.
 *                  `modal` false keeps the page usable beside it (the citations panel: another
 *                  citation can be chosen while it is open); Escape still closes it.
 *
 * It is a <dialog>, so a modal sheet gets what the platform gives one: the rest of the page is
 * inert, focus stays inside, and the sheet is announced as a dialog with its label. Focus goes
 * into it when it opens (`initialFocus`, else its first control) and back to what opened it when
 * it closes, without scrolling the page: closing a panel never moves the reader.
 */

import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useBackdrop } from '../gestures';
import { useT } from '../i18n';
import { duration } from '../motion';
import { X } from './icons';

export type SheetSide = 'bottom' | 'left' | 'right';

/** How far the sheet must be pulled down to close: a quarter of its height, at least this many pixels. */
const PULL_CLOSE_PX = 96;

export function Sheet({
  open,
  onClose,
  onClosed,
  side,
  modal,
  label,
  title,
  initialFocus,
  className,
  children,
}: {
  open: boolean;
  onClose: () => void;
  /** Called once the sheet has gone and the page is usable again (focus can be moved into it). */
  onClosed?: () => void;
  side: SheetSide;
  modal: boolean;
  /** The accessible name: what the sheet holds. */
  label: string;
  /** What its head shows; the label when absent. */
  title?: ReactNode;
  initialFocus?: () => HTMLElement | null | undefined;
  className?: string;
  children: ReactNode;
}) {
  const t = useT();
  const box = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const closedRef = useRef(onClosed);
  closedRef.current = onClosed;
  const focusFirst = useRef(initialFocus);
  focusFirst.current = initialFocus;
  // In the page from the moment it opens until its exit has played.
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  const [pull, setPull] = useState(0);

  // Open and close the dialog itself. Shown modally or not as asked; a change of `modal` while
  // open (the window crossed a width) reopens it the new way.
  useLayoutEffect(() => {
    const d = box.current;
    if (!d || !mounted) return;
    if (open) {
      delete d.dataset.leaving;
      if (d.open && d.matches(':modal') !== modal) d.close();
      if (!d.open) {
        if (!opener.current)
          opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        if (modal) d.showModal();
        else d.show();
        const first =
          focusFirst.current?.() ??
          d.querySelector<HTMLElement>('[data-autofocus], button, [href], input, [tabindex]:not([tabindex="-1"])');
        first?.focus({ preventScroll: true });
      }
      return;
    }
    if (!d.open) return setMounted(false);
    d.dataset.leaving = '';
    const back = opener.current;
    opener.current = null;
    // Focus goes back to what opened the sheet, where it is: the page does not move.
    if (back?.isConnected && (d.contains(document.activeElement) || document.activeElement === document.body))
      back.focus({ preventScroll: true });
    const timer = window.setTimeout(() => {
      d.close();
      delete d.dataset.leaving;
      setMounted(false);
      closedRef.current?.();
    }, duration(3));
    return () => window.clearTimeout(timer);
  }, [open, modal, mounted]);

  // Escape. A modal dialog says so with `cancel`; one that is not modal is told by the keyboard,
  // wherever focus is, unless something modal is on top of it.
  useEffect(() => {
    if (!open || modal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog:modal')) return;
      e.preventDefault();
      closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, modal]);

  // Pulling the top edge of a bottom sheet down closes it. Only the grip and the head answer, so
  // the list inside scrolls as a list.
  const start = useRef<{ y: number; id: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if (side !== 'bottom' || e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, a')) return;
    start.current = { y: e.clientY, id: e.pointerId };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!start.current || start.current.id !== e.pointerId) return;
    setPull(Math.max(0, e.clientY - start.current.y));
  };
  const onPointerEnd = (e: React.PointerEvent) => {
    if (!start.current || start.current.id !== e.pointerId) return;
    const height = box.current?.getBoundingClientRect().height ?? 0;
    const far = e.type === 'pointerup' && e.clientY - start.current.y > Math.max(PULL_CLOSE_PX, height / 4);
    start.current = null;
    setPull(0);
    if (far) closeRef.current();
  };

  const backdrop = useBackdrop(() => closeRef.current(), modal && open);
  if (!mounted) return null;
  return (
    <dialog
      ref={box}
      className={`sheet sheet-${side}${className ? ` ${className}` : ''}`}
      aria-label={label}
      data-pulling={pull > 0 || undefined}
      style={pull > 0 ? { transform: `translateY(${pull}px)` } : undefined}
      onCancel={(e) => {
        e.preventDefault();
        closeRef.current();
      }}
      {...backdrop}
    >
      <div
        className="sheet-head"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onLostPointerCapture={onPointerEnd}
      >
        {side === 'bottom' && <span className="sheet-grip" aria-hidden="true" />}
        <h2 className="sheet-title">{title ?? label}</h2>
        <button
          type="button"
          className="btn ghost icon-only sheet-close"
          onClick={() => closeRef.current()}
          aria-label={t('article.sheet.close')}
        >
          <X size={18} />
        </button>
      </div>
      <div className="sheet-body">{children}</div>
    </dialog>
  );
}
