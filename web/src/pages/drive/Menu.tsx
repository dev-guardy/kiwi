/**
 * The menu of what is selected in the drive, where the pointer asked for it (a right click) or under
 * the "more" button. It takes focus when it opens, moves with the arrow keys, and closes on Escape,
 * on a choice, or on a click anywhere else; focus then goes back where it was.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

export interface MenuEntry {
  label: string;
  run: () => void;
  danger?: boolean;
}

export function Menu({
  x,
  y,
  toLeft = false,
  entries,
  onClose,
}: {
  x: number;
  y: number;
  /** x is where the menu ends, as under a button at the end of a row, not where it begins. */
  toLeft?: boolean;
  entries: MenuEntry[];
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ x, y });
  // Kept inside the window: a menu asked for near an edge opens toward the room there is.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setAt({
      x: Math.max(8, Math.min(toLeft ? x - r.width : x, window.innerWidth - r.width - 8)),
      y: y + r.height > window.innerHeight - 8 ? Math.max(8, y - r.height) : y,
    });
    el.querySelector<HTMLButtonElement>('button')?.focus();
  }, [x, y, toLeft]);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener('pointerdown', away);
    window.addEventListener('resize', onClose);
    window.addEventListener('scroll', onClose, true);
    return () => {
      window.removeEventListener('pointerdown', away);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('scroll', onClose, true);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [onClose]);
  if (entries.length === 0) return null;
  const keys = (e: React.KeyboardEvent) => {
    const items = [...(box.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    const go = (n: number) => {
      e.preventDefault();
      items[(n + items.length) % items.length]?.focus();
    };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(items.length - 1);
    else if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      onClose();
    }
  };
  return (
    <div
      ref={box}
      className="drive-menu"
      role="menu"
      style={{ left: at.x, top: at.y }}
      onKeyDown={keys}
      onContextMenu={(e) => e.preventDefault()}
    >
      {entries.map((m) => (
        <button
          key={m.label}
          type="button"
          role="menuitem"
          className={m.danger ? 'danger' : undefined}
          onClick={() => {
            onClose();
            m.run();
          }}
        >
          {m.label}
        </button>
      ))}
    </div>
  );
}
