/**
 * Telling the server what was read and which search result was opened, so that what people
 * use comes first (server/src/popularity.ts). Sent with sendBeacon: nothing waits for the
 * answer, and it still leaves when the result is opened in this tab.
 */
import { activeLocale } from './i18n';
import { SPACE } from './space';

function beacon(path: string, body: Record<string, unknown>): void {
  // What is read in a space is its members' own business, and orders nobody's results.
  if (SPACE) return;
  const data = new Blob([JSON.stringify(body)], { type: 'application/json' });
  if (navigator.sendBeacon?.(path, data)) return;
  void fetch(path, {
    method: 'POST',
    body: data,
    keepalive: true,
    credentials: 'same-origin',
    headers: { 'accept-language': activeLocale() },
  }).catch(() => {});
}

/**
 * Count this page as read once it is actually in front of someone: a tab opened in the
 * background, or a page a browser loads ahead of time, counts when it is looked at.
 * Returns what to call if the page is left before that.
 */
export function reportSeen(type: 'article' | 'document' | 'thread', id: string): () => void {
  const send = () => beacon('/api/seen', { type, id });
  if (document.visibilityState === 'visible') {
    send();
    return () => {};
  }
  const onShow = () => {
    if (document.visibilityState !== 'visible') return;
    document.removeEventListener('visibilitychange', onShow);
    send();
  };
  document.addEventListener('visibilitychange', onShow);
  return () => document.removeEventListener('visibilitychange', onShow);
}

/** A search result was opened: which search, which result ("article:<id>"), at which place in the list. */
export function reportOpened(searchId: string | null, target: string, position: number): void {
  beacon('/api/click', { search_id: searchId, target, position });
}
