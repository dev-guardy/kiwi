/**
 * Where the office's snapshots come from. The server pushes one whenever something changes and
 * says `beat` while nothing does; if the push channel drops we ask every few seconds until it is
 * back. When nothing has been heard for a while the page is told the picture is stale, and when
 * even asking fails, or the browser goes offline, that it is lost: the page then stops showing work
 * as going on. In development, while the server has no office yet, a pretend one stands in.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, patch } from '../api';
import { activeLocale, work } from '../i18n';
import { keepAnswer, peek, readQuietly, read as readShared } from '../reads';
import type { MockOffice } from './mock';
import type { OfficeSnapshot } from './types';

/**
 * loading: nothing yet. connecting: shown, the push channel not open yet. live: pushed. polling: asked for, the push
 * channel having failed. stale: nothing heard for a while. lost: neither works right now. mock: made up.
 */
export type OfficeLink = 'loading' | 'connecting' | 'live' | 'polling' | 'stale' | 'lost' | 'mock';

export interface Office {
  snap: OfficeSnapshot | null;
  link: OfficeLink;
  /** When the server was last heard from (ms), for "as of". */
  heardAt: number | null;
  /** Ask for a number of runners. Resolves with what the server settled on. */
  setCount(n: number): Promise<number>;
  /** Try to reach the server now rather than at the next attempt. */
  retry(): void;
}

const POLL_MS = 4000;
/** The server sends a snapshot every few seconds and a beat at least every 15: this long without either is stale. */
const STALE_MS = 20000;
/** And this long is lost, whatever the browser thinks of its connection. */
const LOST_MS = 45000;
/** A snapshot this young, seen by another part of the app, is drawn at once while the live one is on its way. */
const SEED_MS = 60_000;
const PATH = '/api/agents';

export const wantsMock = (search: string) => new URLSearchParams(search).get('mock') === '1';

/**
 * The last snapshot any part of the app was given, for whom and in which language. Going from the
 * first page to the office (or back) draws the room as it just was, instead of an empty frame, until
 * the server's own word arrives a moment later.
 */
let last: { viewer: string; locale: string; at: number; snap: OfficeSnapshot } | null = null;
const remember = (viewer: string, snap: OfficeSnapshot) => {
  last = { viewer, locale: activeLocale(), at: Date.now(), snap };
};
function seedFor(viewer: string): OfficeSnapshot | null {
  if (last && last.viewer === viewer && last.locale === activeLocale() && Date.now() - last.at < SEED_MS)
    return last.snap;
  // Asked ahead of time with the page (routes.tsx), at most a few seconds ago.
  return peek<OfficeSnapshot>(PATH) ?? null;
}

/**
 * `viewer` changes when the person does (sign in, sign out): what they may see changes with it.
 * `quiet`: nobody is waiting for this (the first page shows the office under its search box): its
 * reads do not hold the page back or show the loading bar.
 */
export function useOffice(viewer: string, admin: boolean, { quiet = false }: { quiet?: boolean } = {}): Office {
  const [snap, setSnap] = useState<OfficeSnapshot | null>(() => seedFor(viewer));
  const [link, setLink] = useState<OfficeLink>('loading');
  const [heardAt, setHeardAt] = useState<number | null>(null);
  const mock = useRef<MockOffice | null>(null);
  const again = useRef<() => void>(() => {});

  // biome-ignore lint/correctness/useExhaustiveDependencies: viewer is the trigger: everything starts again for another person, which is also the only time admin changes; admin only seeds the mock, and quiet never changes for a page
  useEffect(() => {
    let alive = true;
    let es: EventSource | null = null;
    let streaming = false;
    let poll = 0;
    let retry = 0;
    let attempts = 0;
    let lastWord = Date.now();
    let asking = false;
    let unsubscribe: (() => void) | null = null;
    // Shared with anyone already asking (the bar's count, the read asked ahead with the page) and kept for seedFor().
    const read = (path: string) => (quiet ? readQuietly<OfficeSnapshot>(path) : readShared<OfficeSnapshot>(path));
    const seed = seedFor(viewer);
    setSnap(seed);
    setLink('loading');
    setHeardAt(null);
    mock.current = null;
    /** The server said something: a snapshot, a beat, an answer. */
    const heard = () => {
      lastWord = Date.now();
      setHeardAt(lastWord);
    };
    const take = (s: OfficeSnapshot) => {
      remember(viewer, s);
      // The bar's count of agents at work reads the same answer instead of asking beside the stream.
      keepAnswer(PATH, s);
      setSnap(s);
    };

    const startMock = () => {
      // The pretend office is code nobody else needs: it is fetched only when it is asked for.
      void work(import('./mock')).then(({ createMockOffice, mockOptionsFromUrl }) => {
        if (!alive) return;
        const m = createMockOffice(mockOptionsFromUrl(window.location.search, admin));
        mock.current = m;
        setSnap(m.get());
        setLink('mock');
        unsubscribe = m.subscribe((s) => alive && setSnap(s));
      });
    };

    const ask = () => {
      if (asking) return Promise.resolve();
      asking = true;
      return read(PATH)
        .then((s) => {
          if (!alive) return;
          heard();
          take(s);
          setLink(streaming ? 'live' : 'polling');
          if (!es && !retry) openStream();
        })
        .catch(() => {
          // Asking failed: what is shown is only as good as the last word.
          if (alive) setLink('lost');
        })
        .finally(() => {
          asking = false;
        });
    };

    const startPolling = () => {
      if (!poll) poll = window.setInterval(() => !document.hidden && void ask(), POLL_MS);
    };
    const stopPolling = () => {
      window.clearInterval(poll);
      poll = 0;
    };

    const openStream = () => {
      retry = 0;
      if (!alive) return;
      if (!('EventSource' in window)) {
        setLink('polling');
        startPolling();
        return;
      }
      const source = new EventSource(`${PATH}/stream?lang=${activeLocale()}`);
      es = source;
      source.onmessage = (e) => {
        if (!alive) return;
        let s: OfficeSnapshot;
        try {
          s = JSON.parse(e.data as string) as OfficeSnapshot;
        } catch {
          return;
        }
        streaming = true;
        attempts = 0;
        heard();
        stopPolling();
        take(s);
        setLink('live');
      };
      // Nothing changed, and the server says it is still there.
      source.addEventListener('beat', () => {
        if (!alive) return;
        streaming = true;
        heard();
        setLink('live');
      });
      source.onerror = () => {
        if (!alive) return;
        streaming = false;
        startPolling();
        void ask();
        // The browser retries by itself unless the server answered with something final.
        if (source.readyState === EventSource.CLOSED) {
          source.close();
          es = null;
          retry = window.setTimeout(openStream, Math.min(30000, 3000 * 2 ** attempts++));
        }
      };
    };

    // A push channel can go silent without an error (a proxy in between, a laptop asleep). The
    // server is never silent for long, so silence means the picture may be out of date: say so,
    // and ask.
    const watch = window.setInterval(() => {
      if (document.hidden || mock.current) return;
      const quietFor = Date.now() - lastWord;
      if (quietFor > LOST_MS) setLink('lost');
      else if (quietFor > STALE_MS) setLink((l) => (l === 'lost' ? l : 'stale'));
      if (quietFor > STALE_MS) void ask();
    }, 5000);
    const offline = () => alive && !mock.current && setLink('lost');
    const online = () => alive && !mock.current && void ask();
    window.addEventListener('offline', offline);
    window.addEventListener('online', online);
    again.current = () => {
      if (mock.current) return;
      if (!es) {
        window.clearTimeout(retry);
        retry = 0;
        attempts = 0;
      }
      void ask();
    };

    if (wantsMock(window.location.search)) startMock();
    else if (seed) {
      // Drawn already from what was just seen: the stream's first message is the server's word on it.
      setLink('connecting');
      openStream();
    } else {
      read(PATH)
        .then((s) => {
          if (!alive) return;
          heard();
          take(s);
          // Not "polling": the stream is being opened, and says live with its first word.
          setLink('connecting');
          openStream();
        })
        .catch((err: unknown) => {
          if (!alive) return;
          if (import.meta.env.DEV && err instanceof ApiError && err.status === 404) startMock();
          else {
            setLink('lost');
            startPolling();
          }
        });
    }

    return () => {
      alive = false;
      es?.close();
      stopPolling();
      window.clearTimeout(retry);
      window.clearInterval(watch);
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', online);
      unsubscribe?.();
    };
  }, [viewer]);

  const setCount = useCallback(async (n: number) => {
    if (mock.current) return (await mock.current.setCount(n)).enabled;
    return (await patch<{ enabled: number }>('/api/admin/agents', { count: n })).enabled;
  }, []);

  const retryNow = useCallback(() => again.current(), []);

  return { snap, link, heardAt, setCount, retry: retryNow };
}
