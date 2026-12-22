/**
 * Motion, in one place.
 *
 * The stylesheet owns how things move: three durations, two easings and a spring, one scale of
 * distances and two of size (`--dur-*`, `--ease-*`, `--spring`, `--move-*`, `--grow`, `--press`
 * in styles.css), which a reader who asked for
 * reduced motion gets as "no movement, a short fade". Nothing here has a number of its own;
 * what needs a duration in script reads the token, so the two cannot drift apart.
 *
 * What appears is styled with `@starting-style` (it eases in from there by itself). What
 * disappears needs to stay in the page for the length of its exit, which is what `usePresence`
 * is for: every menu, popover, dialog, notice and disclosure leaves the same way.
 */
import {
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';

type Duration = 1 | 2 | 3;

/** A duration token in milliseconds, as the stylesheet has it now (0 under reduced motion for movement-only uses). */
export function duration(step: Duration): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(`--dur-${step}`).trim();
  const n = Number.parseFloat(raw);
  if (!Number.isFinite(n)) return 0;
  return raw.endsWith('ms') ? n : n * 1000;
}

/**
 * Keeps something in the page while it leaves. `shown` is whether to render it at all;
 * `leaving` is true for the length of the exit, and goes on the element as `data-leaving`,
 * where the stylesheet turns it into the exit.
 */
export function usePresence(open: boolean, step: Duration = 1): { shown: boolean; leaving: boolean } {
  const [shown, setShown] = useState(open);
  // Opened: in the page from this very render, so the first frame is the starting style.
  if (open && !shown) setShown(true);
  useEffect(() => {
    if (open || !shown) return;
    const ms = duration(step);
    if (ms <= 0) return setShown(false);
    const timer = window.setTimeout(() => setShown(false), ms);
    return () => window.clearTimeout(timer);
  }, [open, shown, step]);
  return { shown: open || shown, leaving: !open && shown };
}

/**
 * How long the pointer rests on a mark before its card is shown, and is off both before the card is put away: passing
 * over is not asking, and there is a gap to cross from the mark to the card. A wait and not a motion: it is the same for
 * a reader who asked for less movement.
 */
export const REST_MS = 200;
/** The same for the next card, once one has been looked at. */
const NEXT_MS = 60;
/** How long after a card was put away the next one still counts as looked at in the same go. */
const WARM_FOR = 400;
let cards = 0;
let lastCard = Number.NEGATIVE_INFINITY;

/**
 * The cards that marks in a text show when the pointer rests on them (a citation's source, an answer's number). The
 * first waits to be asked for. A reader going along a line from one mark to the next has asked already: the next card is
 * there at once, without its motion. `useCard` says that a card is up; `cardsWarm` whether one is, or just was;
 * `cardWait` how long to wait for the next.
 */
export function useCard(up: boolean): void {
  useEffect(() => {
    if (!up) return;
    cards++;
    return () => {
      cards--;
      lastCard = performance.now();
    };
  }, [up]);
}
export const cardsWarm = (): boolean => cards > 0 || performance.now() - lastCard < WARM_FOR;
export const cardWait = (): number => (cardsWarm() ? NEXT_MS : REST_MS);

/**
 * Content that opens and closes in place, pushing what follows: its height is animated by
 * the grid row it sits in (0fr to 1fr), so nothing is measured and nothing else is laid out
 * twice. Closed, the content is not in the page.
 */
export function Reveal({ open, children, className }: { open: boolean; children: ReactNode; className?: string }) {
  const { shown, leaving } = usePresence(open, 2);
  if (!shown) return null;
  return (
    <div
      className={`reveal${className ? ` ${className}` : ''}`}
      data-leaving={leaving || undefined}
      inert={leaving || undefined}
    >
      <div className="reveal-in">{children}</div>
    </div>
  );
}

/**
 * One marker that slides to whichever child is current, for tabs, segmented controls and the
 * contents rail. The container gets `--ind-x/y/w/h` (the current child's box inside it) and
 * `data-ind` once there is one; the stylesheet draws the marker from those. The first
 * placement does not animate: the marker starts where it belongs.
 */
export function useIndicator<T extends HTMLElement>(
  current = '.active, .on, [aria-pressed="true"], [aria-selected="true"]',
  watch?: unknown,
): RefObject<T | null> {
  const box = useRef<T>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: watch is not read: a new value from the caller places the marker afresh, without sliding (Article passes the page's id)
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    let placed = false;
    const place = () => {
      const at = el.querySelector<HTMLElement>(current);
      if (!at || at.offsetParent === null) {
        delete el.dataset.ind;
        placed = false;
        return;
      }
      const outer = el.getBoundingClientRect();
      const inner = at.getBoundingClientRect();
      // Measured from the padding edge, which is where an absolutely placed marker starts.
      el.style.setProperty('--ind-x', `${inner.left - outer.left - el.clientLeft + el.scrollLeft}px`);
      el.style.setProperty('--ind-y', `${inner.top - outer.top - el.clientTop + el.scrollTop}px`);
      el.style.setProperty('--ind-w', `${inner.width}px`);
      el.style.setProperty('--ind-h', `${inner.height}px`);
      if (el.scrollWidth > el.clientWidth + 1 && at.parentElement === el) {
        const delta =
          inner.left < outer.left ? inner.left - outer.left : inner.right > outer.right ? inner.right - outer.right : 0;
        if (Math.abs(delta) > 1)
          el.scrollBy({ left: delta, behavior: placed && duration(2) > 0 ? 'smooth' : 'instant' });
      }
      if (!placed) {
        // In place before it may move.
        el.dataset.ind = 'set';
        void el.offsetWidth;
        placed = true;
      }
      el.dataset.ind = 'on';
    };
    place();
    // Text size, language, a wrapped row or a new set of children all move the current child.
    const resized = new ResizeObserver(place);
    resized.observe(el);
    for (const child of el.children) resized.observe(child);
    const changed = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type !== 'childList') continue;
        for (const node of record.removedNodes) if (node instanceof Element) resized.unobserve(node);
        for (const node of record.addedNodes) if (node instanceof Element) resized.observe(node);
      }
      place();
    });
    changed.observe(el, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['class', 'aria-pressed', 'aria-selected', 'aria-current'],
    });
    return () => {
      resized.disconnect();
      changed.disconnect();
    };
  }, [current, watch]);
  return box;
}

/** A row of tabs, a filter or a segmented control: a `div` with its children, and the one marker that slides to the current one. */
export function Sliding({
  boxRef,
  ...props
}: HTMLAttributes<HTMLDivElement> & { boxRef?: RefObject<HTMLDivElement | null> }) {
  const box = useIndicator<HTMLDivElement>();
  return (
    <div
      {...props}
      ref={(el) => {
        box.current = el;
        if (boxRef) boxRef.current = el;
      }}
    />
  );
}

type Moving = 'look' | 'page';
interface Transition {
  finished: Promise<void>;
}
/** The change being made now, if any: one that starts before the last has ended takes its place. */
let moving: Transition | undefined;

/**
 * Makes a change of the whole window as a view transition, where the browser has them: a picture of the window as it was
 * gives way to the window as it is. `kind` is on the document while it lasts (`data-moving`), for the stylesheet to say
 * what moves by itself and how. Elsewhere, and for a reader who asked for less movement, the change is simply made.
 */
function inOnePiece(kind: Moving, change: () => void, after?: () => void): void {
  const start = (document as Document & { startViewTransition?: (update: () => void) => Transition })
    .startViewTransition;
  if (!start || duration(2) <= 0) {
    change();
    return;
  }
  const root = document.documentElement;
  root.dataset.moving = kind;
  const now = start.call(document, () => {
    flushSync(change);
    after?.();
  });
  moving = now;
  const over = () => {
    if (moving !== now) return;
    moving = undefined;
    delete root.dataset.moving;
  };
  now.finished.then(over, over);
}

/** A change of the whole page's look (the theme, a list shown another way): one cross-fade of the window. */
export const crossFade = (change: () => void): void => inOnePiece('look', change);

/** The link last pressed, and when: where the reader's eye is as the page it leads to opens. */
let pressed: { link: HTMLAnchorElement; at: number } | undefined;
/** Longer after the press than this, a page that opens is not the answer to it. */
const PRESS_LASTS = 1500;

/** Remembers which link was pressed, for `turnPage`. Mounted once, by the router. */
export function usePressedLink(): void {
  useEffect(() => {
    const remember = (e: MouseEvent) => {
      const link = e.target instanceof Element ? e.target.closest('a[href]') : null;
      pressed = link instanceof HTMLAnchorElement ? { link, at: performance.now() } : undefined;
    };
    document.addEventListener('click', remember, { capture: true });
    return () => document.removeEventListener('click', remember, { capture: true });
  }, []);
}

/** What a title says, spaces aside. */
const wordsOf = (el: Element): string => (el.textContent ?? '').replace(/\s+/g, ' ').trim();
/** How many lines an element's text takes: a title set on one line does not turn into one set on three. */
function linesOf(el: Element): number {
  const range = document.createRange();
  range.selectNodeContents(el);
  const tops = new Set([...range.getClientRects()].filter((r) => r.width > 1).map((r) => Math.round(r.top / 8)));
  return tops.size;
}

/**
 * The page giving way to the next one. The bar stays where it is, the search field travels between the first page and the
 * bar, and what is between them changes. When the link pressed was a title, and the page it opens is called the same, the
 * title itself travels: what was pressed becomes what is read.
 */
export function turnPage(change: () => void): void {
  const link = pressed && performance.now() - pressed.at < PRESS_LASTS ? pressed.link : undefined;
  pressed = undefined;
  const from = link?.isConnected ? (link.querySelector<HTMLElement>('[data-title]') ?? link) : undefined;
  const said = from ? wordsOf(from) : '';
  const lines = from && said ? linesOf(from) : 0;
  let to: HTMLElement | null = null;
  if (from && lines) from.style.setProperty('view-transition-name', 'subject');
  inOnePiece(
    'page',
    () => {
      change();
    },
    () => {
      from?.style.removeProperty('view-transition-name');
      const title = document.querySelector<HTMLElement>('main h1');
      if (!title || !lines || wordsOf(title) !== said || linesOf(title) !== lines) return;
      to = title;
      title.style.setProperty('view-transition-name', 'subject');
    },
  );
  const over = () => to?.style.removeProperty('view-transition-name');
  if (moving) moving.finished.then(over, over);
  else from?.style.removeProperty('view-transition-name');
}

/**
 * A list that grows while it is watched (a feed, a queue). Rows that arrive after it was
 * first drawn ease in; the rows it was drawn with do not. `ready` is whether the list has
 * its first rows yet.
 */
export function useLive<T extends HTMLElement>(ready = true): RefObject<T | null> {
  const list = useRef<T>(null);
  useEffect(() => {
    if (!ready) return;
    const frame = requestAnimationFrame(() => list.current?.setAttribute('data-live', ''));
    return () => cancelAnimationFrame(frame);
  }, [ready]);
  return list;
}

/**
 * A modal dialog that is open for as long as it is in the page: opened when it is drawn, and
 * when its owner stops drawing it, it leaves with the exit every dialog has, and focus goes
 * back to whatever opened it (or to `fallback`, if that is gone too).
 */
export function useModal(ref: RefObject<HTMLDialogElement | null>, fallback?: () => HTMLElement | null): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: the dialog opens when it is drawn and closes when it goes; it must not close and open again for a new fallback, which is a new function on every render
  useLayoutEffect(() => {
    const d = ref.current;
    if (!d) return;
    const opener = document.activeElement;
    if (!d.open) d.showModal();
    let painted = false;
    const frame = requestAnimationFrame(() => {
      painted = true;
    });
    return () => {
      // Still in the page at this point: the copy that plays the exit is taken from it.
      cancelAnimationFrame(frame);
      if (painted && d.open) leaveBehind(d);
      d.close();
      const back = opener instanceof HTMLElement && opener.isConnected ? opener : fallback?.();
      // After the dialog is gone, or the browser would hand focus straight back to it.
      queueMicrotask(() => {
        if (!d.open && (document.activeElement === document.body || document.activeElement === d))
          back?.focus({ preventScroll: true });
      });
    };
  }, []);
}

/** True once the page has been scrolled past `after` pixels: read from a sentinel, not from scroll events. */
export function useScrolledPast(after: number | (() => number)): boolean {
  const [past, setPast] = useState(false);
  useEffect(() => {
    const mark = document.createElement('div');
    mark.setAttribute('aria-hidden', 'true');
    Object.assign(mark.style, {
      position: 'absolute',
      top: '0',
      left: '0',
      width: '1px',
      pointerEvents: 'none',
      visibility: 'hidden',
    });
    const size = () => (mark.style.height = `${typeof after === 'number' ? after : after()}px`);
    size();
    document.body.prepend(mark);
    const seen = new IntersectionObserver(([entry]) => setPast(!entry!.isIntersecting));
    seen.observe(mark);
    window.addEventListener('resize', size, { passive: true });
    return () => {
      seen.disconnect();
      window.removeEventListener('resize', size);
      mark.remove();
    };
  }, [after]);
  return past;
}

/**
 * For something the app is about to take out of the page whole (a dialog whose owner stopped
 * rendering it): a copy is left where it stood for the length of the exit, marked
 * `data-leaving`, and then removed. The copy is for the eye only: inert, hidden from
 * assistive technology, and gone before anything could be done with it.
 */
export function leaveBehind(el: HTMLElement, step: Duration = 2): void {
  const ms = duration(step);
  if (ms <= 0 || !el.isConnected) return;
  const at = el.getBoundingClientRect();
  if (at.width === 0) return;
  const scrim = document.createElement('div');
  scrim.className = 'leaving-scrim';
  scrim.setAttribute('aria-hidden', 'true');
  scrim.inert = true;
  const copy = el.cloneNode(true) as HTMLElement;
  for (const named of [copy, ...copy.querySelectorAll('[id]')]) named.removeAttribute('id');
  copy.setAttribute('open', '');
  // It stands as the original stood, without easing in a second time.
  Object.assign(copy.style, {
    left: `${at.left}px`,
    top: `${at.top}px`,
    width: `${at.width}px`,
    height: `${at.height}px`,
    transition: 'none',
  });
  scrim.append(copy);
  document.body.append(scrim);
  // One frame in the open state, then the exit.
  requestAnimationFrame(() => {
    copy.style.transition = '';
    scrim.dataset.leaving = '';
    copy.dataset.leaving = '';
  });
  window.setTimeout(() => scrim.remove(), ms + 50);
}
