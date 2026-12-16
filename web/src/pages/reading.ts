/**
 * What an article page needs to know about the reader's window and the page's place in time,
 * kept out of Article.tsx.
 *
 *   useReaderMode   which of the three layouts the window has room for (the widths are the
 *                   stylesheet's: see `.reader` in styles.css)
 *   useRevisionWatch  whether a revision newer than the one on screen was published, asked every
 *                   so often while the page is in view and never swapped in by itself
 *   keepPlace       redraws the page without moving the words the reader is looking at
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { getQuietly } from '../api';
import { every } from '../visible';

export type ReaderMode = 'wide' | 'medium' | 'small';

/** Narrower than this, the text stands alone and contents and citations open over it. */
const NARROW = '(max-width: 1100px)';
/** A phone: the panels rise from the bottom as sheets. */
const SMALL = '(max-width: 840px)';

function watch(query: string) {
  return (onChange: () => void) => {
    const list = window.matchMedia(query);
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  };
}
const narrow = watch(NARROW);
const small = watch(SMALL);
const watchers = new Map<string, ReturnType<typeof watch>>();

/** Whether the window matches one of the stylesheet's media queries, kept in step as the window changes. */
export function useMedia(query: string): boolean {
  let sub = watchers.get(query);
  if (!sub) {
    sub = watch(query);
    watchers.set(query, sub);
  }
  return useSyncExternalStore(
    sub,
    () => window.matchMedia(query).matches,
    () => false,
  );
}

export function useReaderMode(): ReaderMode {
  const isNarrow = useSyncExternalStore(
    narrow,
    () => window.matchMedia(NARROW).matches,
    () => false,
  );
  const isSmall = useSyncExternalStore(
    small,
    () => window.matchMedia(SMALL).matches,
    () => false,
  );
  return isSmall ? 'small' : isNarrow ? 'medium' : 'wide';
}

/** How often an open page asks whether it has been revised: often while it is being rewritten, now and then otherwise. */
const LOOK_EVERY_MS = 60_000;
const LOOK_WHILE_WRITING_MS = 5_000;

/**
 * Whether a revision newer than the one on screen was published (its number, or null), and
 * whether the page is being written again now. Only the page as it stands is watched (not an old
 * revision opened from the history), and only while the tab is in view (visible.ts). The answer
 * is a number, not the text: what the reader is reading stays until they ask for the new one.
 */
export function useRevisionWatch(
  id: string | null,
  seq: number | null,
  updatingAtLoad: boolean,
): { newer: number | null; updating: boolean } {
  const [state, setState] = useState<{ newer: number | null; updating: boolean | null }>({
    newer: null,
    updating: null,
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: id and seq are the trigger: another page or revision forgets what was heard about the last
  useEffect(() => setState({ newer: null, updating: null }), [id, seq]);
  const updating = state.updating ?? updatingAtLoad;
  useEffect(() => {
    if (!id || seq === null) return;
    return every(updating ? LOOK_WHILE_WRITING_MS : LOOK_EVERY_MS, () => {
      getQuietly<{ seq: number; updating?: boolean }>(`/api/articles/${id}/head`)
        .then((head) => setState({ newer: head.seq > seq ? head.seq : null, updating: !!head.updating }))
        .catch(() => {});
    });
  }, [id, seq, updating]);
  return { newer: state.newer, updating };
}

/**
 * Runs `change` (which redraws the text) and then scrolls so that the element the reader had at
 * the top of the window, or the nearest heading above it, is where it was: a newer revision or a
 * closed panel does not move the reader to another part of the page.
 */
export async function keepPlace(change: () => Promise<unknown> | undefined): Promise<void> {
  const header = document.querySelector('.header')?.getBoundingClientRect().bottom ?? 0;
  const marks = [...document.querySelectorAll<HTMLElement>('.reader article [id^="h-"]')];
  let anchor: HTMLElement | undefined;
  for (const el of marks) {
    if (el.getBoundingClientRect().top > header + 1) break;
    anchor = el;
  }
  const id = anchor?.id;
  const before = anchor ? anchor.getBoundingClientRect().top : 0;
  const y = window.scrollY;
  await change();
  // Two frames: the new text is committed and laid out.
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const again = id ? document.getElementById(id) : null;
  if (again) window.scrollBy(0, again.getBoundingClientRect().top - before);
  else window.scrollTo(0, y);
}
