/** Small pieces of the office that live in the page rather than on the canvas. */
import { useEffect, useRef } from 'react';
import { type PixelName, useCalm } from '../components/KiwiMotion';
import { tNow } from '../i18n';
import { ICON_COLORS, ICONS, type IconName } from './icons';
import { type Action, drawBird, SPEEDS } from './kiwi';
import type { Look } from './types';

/** One of the 8x8 activity icons, as crisp as on the canvas. Ink follows the text colour. */
export function PixelIcon({ name, size = 16 }: { name: IconName; size?: number }) {
  const rows = ICONS[name];
  const cells: React.ReactNode[] = [];
  for (let y = 0; y < 8; y++) {
    const row = rows[y]!;
    for (let x = 0; x < 8; x++) {
      const ch = row[x]!;
      if (ch === '.') continue;
      // Runs of one colour become one rectangle.
      let w = 1;
      while (x + w < 8 && row[x + w] === ch) w++;
      cells.push(
        <rect
          key={`${x}.${y}`}
          x={x}
          y={y}
          width={w}
          height={1}
          fill={ch === '#' ? 'currentColor' : ch === 'w' ? 'var(--bg-raised)' : ICON_COLORS[ch]}
        />,
      );
      x += w - 1;
    }
  }
  return (
    <svg className="pxi" viewBox="0 0 8 8" width={size} height={size} shapeRendering="crispEdges" aria-hidden>
      {cells}
    </svg>
  );
}

/** The head of an agent's kiwi, the same bird as in the room: 32 pixels of the 48, at `scale` × 16 CSS pixels. */
export function AgentFace({ look, scale = 2, away = false }: { look: Look; scale?: number; away?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { color, mark, role } = look;
  useEffect(() => {
    const c = ref.current?.getContext('2d');
    if (!c) return;
    c.imageSmoothingEnabled = false;
    c.clearRect(0, 0, 32, 32);
    c.drawImage(drawBird({ role, color, mark, action: 'idle', dir: 'down' }, 0), 6, 1, 32, 32, 0, 0, 32, 32);
  }, [color, mark, role]);
  return (
    <canvas
      ref={ref}
      width={32}
      height={32}
      className={away ? 'agent-face away' : 'agent-face'}
      style={{ width: 16 * scale, height: 16 * scale }}
      aria-hidden
    />
  );
}

/** What a kiwi does in the room for each kind of motion the lists name (components/KiwiMotion.tsx, PixelName). */
const ACTION_OF: Record<PixelName, Action> = {
  write: 'work',
  browse: 'read',
  verify: 'think',
  index: 'work',
  coffee: 'coffee',
  sleep: 'nap',
  book: 'read',
  wait: 'wait',
  carry: 'carry',
  done: 'done',
};

/**
 * An agent's own kiwi doing what it does: the same bird as its face and as in the room (its colour, wing mark and hat),
 * drawn frame by frame at the room's pace. Still for a reader who asked for less motion, while the tab is hidden, or
 * when `still`. Decorative: the words beside it say what it shows.
 */
export function AgentFigure({
  look,
  motion,
  size = 48,
  still = false,
}: {
  look: Look;
  motion: PixelName;
  size?: 48 | 96;
  still?: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const calm = useCalm();
  const quiet = still || calm;
  const action = ACTION_OF[motion];
  const { color, mark, role } = look;
  useEffect(() => {
    const c = ref.current?.getContext('2d');
    if (!c) return;
    c.imageSmoothingEnabled = false;
    let frame = 0;
    const draw = () => {
      c.clearRect(0, 0, 48, 48);
      c.drawImage(drawBird({ role, color, mark, action, dir: 'down' }, frame), 0, 0);
    };
    draw();
    if (quiet) return;
    const timer = window.setInterval(() => {
      frame = (frame + 1) % 4;
      draw();
    }, 1000 / SPEEDS[action]);
    return () => window.clearInterval(timer);
  }, [color, mark, role, action, quiet]);
  return (
    <canvas
      ref={ref}
      width={48}
      height={48}
      className="pixel-motion agent-figure"
      style={{ width: size, height: size }}
      aria-hidden
    />
  );
}

/** "3 min": how long something has been going on. */
export function forHowLong(iso: string, now: number): string {
  const t = tNow();
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (s < 60) return t('office.since.now');
  if (s < 3600) return t('office.since.minutes', { n: Math.floor(s / 60) });
  if (s < 86400) return t('office.since.hours', { n: Math.floor(s / 3600) });
  return t('office.since.days', { n: Math.floor(s / 86400) });
}
