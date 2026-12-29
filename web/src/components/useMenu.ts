import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';
import { usePresence } from '../motion';

/**
 * A small menu under a button in the header. A click elsewhere or Escape closes it; the arrow
 * keys walk its items; closing it from the keyboard puts focus back on the button, so the
 * reader is where they were. It eases in and out (usePresence).
 */
export function useMenu() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const { shown, leaving } = usePresence(open);
  const items = () => [...(box.current?.querySelectorAll<HTMLElement>('.menu [role^="menuitem"]') ?? [])];
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) close();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, close]);
  const onKeyDown = (e: KeyboardEvent) => {
    const trigger = box.current?.querySelector<HTMLElement>(':scope > button');
    if (e.key === 'Escape' && open) {
      e.stopPropagation();
      close();
      trigger?.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      if (!open) setOpen(true);
      // The menu is in the page after this render.
      requestAnimationFrame(() => {
        const all = items();
        const at = all.indexOf(document.activeElement as HTMLElement);
        const next =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? all.length - 1
              : e.key === 'ArrowDown'
                ? (at + 1) % all.length
                : (at + all.length - 1) % all.length;
        all[at < 0 && e.key === 'ArrowUp' ? all.length - 1 : next]?.focus();
      });
    }
  };
  // Focus that leaves the menu (Tab past its last item) closes it.
  const onBlur = (e: React.FocusEvent) => {
    if (open && e.relatedTarget instanceof Node && !box.current?.contains(e.relatedTarget)) close();
  };
  return { open, shown, leaving, close, toggle: () => setOpen((o) => !o), box, onKeyDown, onBlur };
}
