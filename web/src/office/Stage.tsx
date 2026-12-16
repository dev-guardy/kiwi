/**
 * The room: the canvas and the engine behind it (studio.ts), in a file of its own that is fetched
 * after the page around it is drawn. The page says everything the room shows in words; the room is
 * a picture of it, hidden from screen readers, and pointing at a kiwi is a shortcut to what a
 * button beside it also does.
 *
 * `compact` is the glimpse the first page shows: as tall as its place, turned to the desks where
 * work goes on, and not panned by hand. The office page shows the whole room, which a narrow window
 * pans with buttons and a finger.
 */
import { Component, type ReactNode, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Chevron } from '../components/icons';
import { useT } from '../i18n';
import type { Cast } from './cast';
import { KiwiStudio, type RoomScene } from './studio';
import './now.css';

/**
 * The room's picture of the cast: every agent once, as itself, by its mood (where it belongs) and
 * its state (what kind of work it does there). What it does at several runners at once is the work
 * at its desk, not more kiwis; the install's own work, done as no agent, is in the list of runners.
 */
const sceneOf = (cast: Cast): RoomScene => ({
  people: cast.characters.map((c) => ({
    id: c.id,
    seat: c.seat,
    name: c.name,
    look: c.look,
    state: c.state,
    mood: c.mood,
    queued: c.mood === 'waiting' && !!c.queued,
    partner: c.lead?.partner ?? null,
  })),
});

export interface StageProps {
  cast: Cast;
  selected?: string | null;
  onSelect: (id: string | null) => void;
  frozen: boolean;
  compact?: boolean;
}

export default function Stage(props: StageProps) {
  const t = useT();
  return (
    <DrawingGuard fallback={t('office.canvas.broken')}>
      <Room {...props} />
    </DrawingGuard>
  );
}

/** If the drawing fails on some browser, the page still says everything in words. */
class DrawingGuard extends Component<{ fallback: string; children: ReactNode }, { broken: boolean }> {
  state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  render() {
    if (this.state.broken) return <p className="office-broken">{this.props.fallback}</p>;
    return this.props.children;
  }
}

function Room({ cast, selected = null, onSelect, frozen, compact = false }: StageProps) {
  const t = useT();
  const wrap = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ before: false, after: false });
  const move = (direction: number) => {
    const el = wrap.current;
    if (!el) return;
    el.scrollBy({
      left: direction * el.clientWidth * 0.7,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  };
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<KiwiStudio | null>(null);
  const pick = useRef(onSelect);
  pick.current = onSelect;

  // Layout effects, this one and the scene's below: the room is sized before the first paint, not
  // drawn at the browser's 300×150 first and then grown, pushing everything under it down.
  // biome-ignore lint/correctness/useExhaustiveDependencies: compact is fixed for a page: the engine is made once, for the room it is in
  useLayoutEffect(() => {
    const el = wrap.current!;
    const e = new KiwiStudio(canvas.current!, { onSelect: (id) => pick.current(id), compact });
    engine.current = e;
    const root = document.documentElement;
    const theme = () => e.setTheme(root.dataset.theme === 'dark');
    theme();
    const themes = new MutationObserver(theme);
    themes.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
    const motion = () => e.setStill(calm.matches);
    motion();
    calm.addEventListener('change', motion);
    // A glimpse fills the box the page keeps for it; the office's room is as tall as the window allows.
    const fit = () =>
      compact
        ? e.resize(el.clientWidth, el.clientHeight)
        : e.resize(el.clientWidth, Math.max(288, Math.min(460, window.innerHeight * 0.46)));
    const update = () => {
      const before = el.scrollLeft > 1;
      const after = el.scrollLeft < el.scrollWidth - el.clientWidth - 1;
      setEdges((old) => (old.before === before && old.after === after ? old : { before, after }));
    };
    // Sized now, not when the observer first reports: that can be a frame late, after the default size was painted.
    fit();
    const sizes = new ResizeObserver(() => {
      fit();
      update();
    });
    sizes.observe(el);
    sizes.observe(el.firstElementChild!);
    el.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', fit);
    return () => {
      window.removeEventListener('resize', fit);
      el.removeEventListener('scroll', update);
      sizes.disconnect();
      themes.disconnect();
      calm.removeEventListener('change', motion);
      e.destroy();
      engine.current = null;
    };
  }, []);
  const scene = useMemo(() => sceneOf(cast), [cast]);
  useLayoutEffect(() => {
    engine.current?.setScene(scene);
  }, [scene]);
  useLayoutEffect(() => {
    engine.current?.setSelected(selected);
  }, [selected]);
  useLayoutEffect(() => {
    engine.current?.setFrozen(frozen);
  }, [frozen]);

  const pan = !compact && (edges.before || edges.after);
  return (
    <>
      <div className="office-scroll" ref={wrap} aria-hidden data-pan={pan || undefined}>
        <div className="office-track">
          <canvas ref={canvas} />
        </div>
      </div>
      {pan && (
        <div className="office-pan">
          <button type="button" disabled={!edges.before} onClick={() => move(-1)} aria-label={t('office.left')}>
            <Chevron size={20} />
          </button>
          <button type="button" disabled={!edges.after} onClick={() => move(1)} aria-label={t('office.right')}>
            <Chevron size={20} />
          </button>
        </div>
      )}
    </>
  );
}
