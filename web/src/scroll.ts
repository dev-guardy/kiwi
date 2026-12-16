/**
 * Where the page was scrolled to, kept per history entry.
 *
 * Going to a new page starts at its top. Going back returns to where the reader was, which
 * the browser cannot do by itself here: when it tries, the page's text has not been fetched
 * yet and there is nothing to scroll to. So the position is remembered when a page is left
 * and put back once the page's reads have been answered.
 */
import { useEffect, useLayoutEffect } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

const KEY = 'kiwi.scroll';
/** History entries remembered; older ones start at the top again. */
const KEPT = 50;
/** A page still not drawn after this is not waited for. */
const GIVE_UP_MS = 4000;

type Positions = Record<string, number>;
const read = (): Positions => {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? '{}') as Positions;
  } catch {
    return {};
  }
};
const remember = (entry: string, y: number) => {
  const all = read();
  delete all[entry];
  all[entry] = Math.round(y);
  const keys = Object.keys(all);
  for (const old of keys.slice(0, Math.max(0, keys.length - KEPT))) delete all[old];
  try {
    sessionStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* storage full or forbidden: the page starts at the top, as before */
  }
};

export function useScrollMemory(): void {
  const location = useLocation();
  const how = useNavigationType();

  // The browser's own attempt would fight with ours.
  useEffect(() => {
    const before = window.history.scrollRestoration;
    window.history.scrollRestoration = 'manual';
    return () => {
      window.history.scrollRestoration = before;
    };
  }, []);

  // Follow the position while the entry is on screen and note it when the entry is left. A
  // layout effect, so that the next page (shorter, or still empty) cannot move it first.
  useLayoutEffect(() => {
    const entry = location.key;
    let y = window.scrollY;
    const follow = () => {
      y = window.scrollY;
    };
    window.addEventListener('scroll', follow, { passive: true });
    return () => {
      window.removeEventListener('scroll', follow);
      remember(entry, y);
    };
  }, [location.key]);

  useLayoutEffect(() => {
    const y = how === 'POP' ? read()[location.key] : undefined;
    if (y === undefined) {
      // "#section" is scrolled to by the page that owns the section.
      if (!location.hash) window.scrollTo(0, 0);
      return;
    }
    // Back or forward: return to the place, as soon as the page is tall enough to have it.
    const started = performance.now();
    let frame = 0;
    const put = () => {
      window.scrollTo(0, y);
      const reached = Math.abs(window.scrollY - y) < 2;
      // Once reached, late reads (including an AI answer) must never pull the reader back.
      if (!reached && performance.now() - started < GIVE_UP_MS) frame = requestAnimationFrame(put);
    };
    put();
    if (!frame) return;
    // The reader scrolling by hand has the last word.
    const stop = () => cancelAnimationFrame(frame);
    window.addEventListener('pointerdown', stop, { once: true });
    window.addEventListener('wheel', stop, { passive: true, once: true });
    window.addEventListener('touchmove', stop, { passive: true, once: true });
    window.addEventListener('keydown', stop, { once: true });
    return () => {
      stop();
      window.removeEventListener('pointerdown', stop);
      window.removeEventListener('wheel', stop);
      window.removeEventListener('touchmove', stop);
      window.removeEventListener('keydown', stop);
    };
  }, [location.key, location.hash, how]);
}
