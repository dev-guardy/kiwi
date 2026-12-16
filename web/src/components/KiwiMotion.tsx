import { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

type MotionName = 'query' | 'search' | 'reading' | 'cited' | 'saved';
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
const snapshot = () =>
  (document.documentElement.dataset.theme === 'dark' ? 1 : 0) | (document.hidden || reduced.matches ? 2 : 0);
function watch(change: () => void) {
  const theme = new MutationObserver(change);
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  reduced.addEventListener('change', change);
  document.addEventListener('visibilitychange', change);
  return () => {
    theme.disconnect();
    reduced.removeEventListener('change', change);
    document.removeEventListener('visibilitychange', change);
  };
}

/** Whether pictures should hold still: motion turned down by the reader, or nobody looking at the tab. */
export function useCalm(): boolean {
  return !!(useSyncExternalStore(watch, snapshot) & 2);
}

/** The caption, status or accessible name lives on the surrounding control. */
export function KiwiMotion({ name }: { name: MotionName }) {
  const mode = useSyncExternalStore(watch, snapshot);
  const [initialMode] = useState(mode);
  const [finished, setFinished] = useState(false);
  const once = name === 'cited' || name === 'saved';
  const file = `${name}${mode & 1 ? '-dark' : ''}.svg`;
  const paused = !!(mode & 2);
  const still = `/motion/still/${file}`;
  const animated = `/motion/svg/${file}`;
  const [replay, setReplay] = useState<string>();
  useEffect(() => {
    if (once && mode !== initialMode) setFinished(true);
  }, [mode, initialMode, once]);
  useEffect(() => {
    if (!once || paused || finished) return;
    // Each confirmed event gets a fresh timeline, even if another copy has just played.
    const controller = new AbortController();
    let url: string | undefined;
    fetch(animated, { signal: controller.signal })
      .then((r) => (r.ok ? r.blob() : null))
      .then((blob) => {
        if (!blob || controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setReplay(url);
      })
      .catch(() => {});
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [animated, once, paused, finished]);
  const quiet = paused || finished;
  return (
    <img
      className={`kiwi-motion motion-${name}`}
      src={quiet ? still : once ? (replay ?? still) : animated}
      draggable={false}
      alt=""
      onError={() => setFinished(true)}
    />
  );
}

/** The kiwis of the office in pixels: four kinds of work, three ways to rest, waiting, carrying, and a task done. */
export type PixelName =
  'write' | 'browse' | 'verify' | 'index' | 'coffee' | 'sleep' | 'book' | 'wait' | 'carry' | 'done';

/**
 * A kiwi of the office at work or at rest, drawn in pixels at a whole multiple of its 48 pixels and
 * never smoothed. It moves only while somebody can see it and wants motion: with reduced motion asked
 * for, or the tab hidden, it is the still. `done` plays once, from a copy of its own each time it is
 * put in the page, so a second task done in a row is seen as a second. Decorative: the words beside
 * it say what it shows.
 */
export function PixelMotion({ name, size = 48, still = false }: { name: PixelName; size?: 48 | 96; still?: boolean }) {
  const mode = useSyncExternalStore(watch, snapshot);
  const quiet = still || !!(mode & 2);
  const once = name === 'done';
  const [replay, setReplay] = useState<string>();
  // Hidden or calmed while it played: it is not played again when the tab comes back.
  const [spent, setSpent] = useState(quiet);
  useEffect(() => {
    if (quiet) setSpent(true);
  }, [quiet]);
  useEffect(() => {
    if (!once || spent) return;
    const controller = new AbortController();
    let url: string | undefined;
    fetch(`/motion/pixel/${name}.webp`, { signal: controller.signal })
      .then((r) => (r.ok ? r.blob() : null))
      .then((blob) => {
        if (!blob || controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setReplay(url);
      })
      .catch(() => {});
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [name, once, spent]);
  const stillSrc = `/motion/pixel/${name}.png`;
  const src = quiet || (once && spent) ? stillSrc : once ? (replay ?? stillSrc) : `/motion/pixel/${name}.webp`;
  return (
    <img
      className="pixel-motion"
      src={src}
      width={size}
      height={size}
      alt=""
      draggable={false}
      decoding="async"
      onError={(e) => {
        if (!e.currentTarget.src.endsWith('.png')) e.currentTarget.src = stillSrc;
      }}
    />
  );
}

/** Mounted per request. A faster response or a new query removes the timer with it. */
export function QueryMotion() {
  const [track, setTrack] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => setTrack(document.getElementById('query-track')), 180);
    return () => window.clearTimeout(timer);
  }, []);
  return track ? createPortal(<KiwiMotion name="query" />, track) : null;
}
