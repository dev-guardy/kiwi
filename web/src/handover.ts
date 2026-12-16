/**
 * Taking over from the page the server wrote.
 *
 * For addresses that search engines index, the server sends the page's text inside the HTML
 * (`#ssr`, see server/src/api/seo.ts), so there is something to read before any script has
 * run. The app starts beside it, hidden, and replaces it once it has drawn the same page:
 * that is, once the reads it began with have been answered. A reader on a slow line sees the
 * text at once and the full page a moment later, never an empty window in between.
 */
import { type RefObject, useLayoutEffect } from 'react';
import { flushSync } from 'react-dom';
import { awaitedReads } from './api';

/** However slow the server is, the app is shown after this: it has its own way of saying it is waiting. */
const LATEST_MS = 5000;
/** One answer often leads to the next request (who am I, then the page); give that a moment to begin. */
const SETTLE_MS = 80;
/** The written page fades out over the app only while the reader is at its top: lower, it is swapped at once. */
const FADE_WITHIN_PX = 40;
/** However the fade goes, the written page is gone by then. */
const FADE_LATEST_MS = 600;

type SearchField = 'global' | 'documents';
interface Transfer {
  field: SearchField;
  value: string;
  start: number | null;
  end: number | null;
}

/** The title filter on /docs and the global query both have name="q" in the server HTML. */
export function useSearchTransfer(
  field: SearchField,
  input: RefObject<HTMLInputElement | null>,
  accept: (value: string) => void,
) {
  useLayoutEffect(() => {
    if (!document.getElementById('ssr')) return;
    const adopt = (event: Event) => {
      const el = input.current;
      const query = (event as CustomEvent<Transfer>).detail;
      if (!el || query.field !== field) return;
      // Commit the controlled value before restoring selection, even during a deferred render.
      flushSync(() => {
        el.focus({ preventScroll: true });
        accept(query.value);
      });
      el.setSelectionRange(query.start, query.end);
    };
    window.addEventListener('kiwi:query', adopt, { once: true });
    return () => window.removeEventListener('kiwi:query', adopt);
  }, [accept, field, input]);
}

let begun = false;

/** Called once the app is first in the window (main.tsx). A second call does nothing. */
export function handOver(): void {
  const written = document.getElementById('ssr');
  if (!written || begun) return;
  begun = true;
  let done = false;
  let began = awaitedReads.count() > 0;
  let settle: number | undefined;
  const finish = () => {
    if (done) return;
    done = true;
    stop();
    window.clearTimeout(latest);
    window.clearTimeout(settle);
    const field = document.activeElement;
    const query: Transfer | null =
      field instanceof HTMLInputElement && written.contains(field) && field.name === 'q'
        ? {
            field: field.closest('.docs-find') ? 'documents' : 'global',
            value: field.value,
            start: field.selectionStart,
            end: field.selectionEnd,
          }
        : null;
    // A page the server wrote in the app's own shape (the home page, a page of the wiki, a post) is swapped in one
    // frame: nothing on it moves. One it wrote as running text (a thread, a list) is not the app's layout: it fades
    // out over the app, at the top of the page where the reader still is, rather than vanishing.
    const shaped = !written.classList.contains('text') || !!written.querySelector('.article-head');
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (shaped || calm || window.scrollY > FADE_WITHIN_PX) written.remove();
    else {
      written.classList.add('leaving');
      written.inert = true;
      const gone = () => written.remove();
      written.addEventListener('animationend', gone, { once: true });
      window.setTimeout(gone, FADE_LATEST_MS);
    }
    document.documentElement.classList.remove('ssr-first');
    if (query) window.dispatchEvent(new CustomEvent('kiwi:query', { detail: query }));
    // The app could not scroll to "#section" while it was hidden.
    const anchor = decodeURIComponent(window.location.hash.slice(1));
    if (anchor) document.getElementById(anchor)?.scrollIntoView();
  };
  const look = () => {
    window.clearTimeout(settle);
    if (awaitedReads.count() > 0) began = true;
    else if (began) settle = window.setTimeout(() => awaitedReads.count() === 0 && finish(), SETTLE_MS);
  };
  const stop = awaitedReads.subscribe(look);
  const latest = window.setTimeout(finish, LATEST_MS);
  // A page that asks the server for nothing is ready as soon as it is drawn.
  window.setTimeout(() => !began && finish(), SETTLE_MS * 2);
}
