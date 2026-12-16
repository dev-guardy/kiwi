/**
 * What the server answered lately, kept in memory so that a page already seen is drawn at once.
 *
 * Going back, switching between two tabs of a list, or following a link the pointer rested on
 * a moment ago all ask for something this window has just been told. The kept answer is shown
 * immediately and asked for again behind it (stale-while-revalidate): the reader never waits
 * for what they have already seen, and never keeps looking at an old answer for long.
 *
 * Nothing here outlives the window, and nothing outlives the session: who may read what is
 * decided by the server per request, so everything is dropped when the person signing in or
 * out changes, and everything is asked for again after any change sent to the server.
 */
import { useCallback, useDeferredValue, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ApiError, awaiting, getQuietly, holding, onWrite } from './api';
import { activeLocale } from './i18n';

interface Kept {
  value: unknown;
  at: number;
}

/** Answers kept; the least recently used goes first. */
const KEEP = 80;
/** An answer this young is not asked for again: a page fetched on hover is not fetched twice by the click. */
const FRESH_MS = 10_000;

const kept = new Map<string, Kept>();
const flying = new Map<string, Promise<unknown>>();
const watchers = new Set<() => void>();
const tell = () => {
  for (const fn of watchers) fn();
};

// The server words some of what it sends in the reader's language.
const keyOf = (path: string) => `${activeLocale()} ${path}`;

function keep(key: string, value: unknown): void {
  kept.delete(key);
  kept.set(key, { value, at: Date.now() });
  for (const old of [...kept.keys()].slice(0, Math.max(0, kept.size - KEEP))) kept.delete(old);
  tell();
}

function ask<T>(path: string): Promise<T> {
  const key = keyOf(path);
  let answer = flying.get(key) as Promise<T> | undefined;
  if (!answer) {
    answer = getQuietly<T>(path).then(
      (value) => {
        if (flying.get(key) === answer) {
          flying.delete(key);
          keep(key, value);
        }
        return value;
      },
      (error: unknown) => {
        if (flying.get(key) === answer) flying.delete(key);
        // Gone, or no longer this reader's to see: what was kept must not be shown again.
        if (error instanceof ApiError && [401, 403, 404, 410].includes(error.status) && kept.delete(key)) tell();
        throw error;
      },
    );
    flying.set(key, answer);
  }
  return answer;
}

/** The kept answer, however old, or nothing. */
export const peek = <T>(path: string): T | undefined => kept.get(keyOf(path))?.value as T | undefined;

/** The kept answer if it is young enough not to be asked for again, or nothing. */
export function recent<T>(path: string, ms = FRESH_MS): T | undefined {
  const have = kept.get(keyOf(path));
  return have && Date.now() - have.at < ms ? (have.value as T) : undefined;
}

/** An answer that arrived another way (a stream): kept as if it had been read, for whoever asks next. */
export const keepAnswer = (path: string, value: unknown): void => keep(keyOf(path), value);

/** Ask the server, share the question with anyone already asking, keep the answer. Somebody is waiting for this one. */
export const read = <T>(path: string): Promise<T> => awaiting(ask<T>(path));

/** The same, for a read nobody is waiting for (a count in the bar, a room kept up to date): no loading bar. */
export const readQuietly = <T>(path: string): Promise<T> => ask<T>(path);

/** Ask ahead of time, unless the answer is already here and young. Nobody is waiting; a failure is the page's to report. */
export function prefetch(path: string): void {
  const have = kept.get(keyOf(path));
  if (have && Date.now() - have.at < FRESH_MS) return;
  void ask(path).catch(() => {});
}

/** Everything is asked for again the next time it is wanted; what is on screen stays until then. */
export function staleAll(): void {
  for (const entry of kept.values()) entry.at = 0;
  flying.clear();
}

/** Forget everything: another person is at the keyboard now. */
export function forgetAll(): void {
  kept.clear();
  flying.clear();
  tell();
}

onWrite(staleAll);

export interface Read<T> {
  /** The answer: the kept one at first, the new one once it arrives. Undefined until there is any. */
  data: T | undefined;
  /** The answer on screen belongs to the address asked for before this one (only with `keep`). */
  stale: boolean;
  /** Why there is nothing to show. An answer that fails to refresh keeps showing what it had. */
  error: ApiError | undefined;
  /** Ask again now, for instance after changing something. */
  reload: () => Promise<void>;
}

/**
 * A read of `path`, kept and refreshed as described above. `null` asks for nothing.
 * With `keep`, the previous address's answer stays on screen (marked stale) until the new one
 * arrives: for lists that are filtered and paged in place, where a skeleton between two pages
 * would only be a flash.
 */
export function useRead<T>(path: string | null, { keep: keepLast = false }: { keep?: boolean | string } = {}): Read<T> {
  const lang = activeLocale();
  const subscribe = useCallback((fn: () => void) => {
    watchers.add(fn);
    return () => void watchers.delete(fn);
  }, []);
  const entry = useSyncExternalStore(subscribe, () => (path ? kept.get(keyOf(path)) : undefined));
  const [failed, setFailed] = useState<{ path: string; error: ApiError } | null>(null);
  // String keys keep a page through filtering within one query, never under different words.
  const last = useRef<{ value: unknown; group: boolean | string } | null>(null);
  if (entry) last.current = { value: entry.value, group: keepLast };
  else if (!path || !keepLast || keepLast !== last.current?.group) last.current = null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: lang is the trigger: a read is asked for in the interface language (keyOf), so another language makes a new reload and the read is asked for again
  const reload = useCallback(async () => {
    if (!path) return;
    try {
      await read(path);
      setFailed((f) => (f?.path === path ? null : f));
    } catch (e) {
      setFailed({ path, error: e instanceof ApiError ? e : new ApiError(0, String(e)) });
    }
  }, [path, lang]);

  useEffect(() => {
    if (!path) return;
    const have = kept.get(keyOf(path));
    if (have && Date.now() - have.at < FRESH_MS) return;
    void reload();
  }, [path, reload]);

  const error = failed && failed.path === path ? failed.error : undefined;
  const shown = entry ?? (error ? null : last.current);
  return { data: shown?.value as T | undefined, stale: !entry && !!shown, error: entry ? undefined : error, reload };
}

/**
 * For a long page (an article, a document): the answer that arrives where there was none is
 * drawn in slices, between which the window stays free to scroll and to answer; drawing it
 * in one piece holds a slow machine still for a quarter of a second. An answer that replaces
 * another (the next article, a refresh) is drawn at once, so the old one is never shown under
 * the new address.
 */
export function useArriving<T>(value: T | undefined): T | undefined {
  const later = useDeferredValue(value);
  const drawing = later === undefined && value !== undefined;
  // Still waited for while it is being drawn: the page the server wrote stays until this one is whole (handover.ts).
  useEffect(() => (drawing ? holding() : undefined), [drawing]);
  return later === undefined ? undefined : value;
}
