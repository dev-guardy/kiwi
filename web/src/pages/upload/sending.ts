/**
 * Files on their way to the server, one request each, two at a time.
 *
 * The list lives outside any screen: a person can choose files, start sending and go read
 * something else in the app without the transfer stopping, and come back to see where it is.
 * Closing or reloading the window does stop it, and the browser asks first while anything is
 * still being sent.
 *
 * Sending ends when the server has stored the file. Reading it and writing from it come
 * after, on the server; the upload page shows those apart (pipeline).
 */
import { useSyncExternalStore } from 'react';
import { languageHeader } from '../../api';
import type { Key } from '../../i18n';
import { staleAll } from '../../reads';
import { at } from '../../space';

export type SendStatus = 'waiting' | 'sending' | 'sent' | 'duplicate' | 'failed' | 'cancelled';

/** A file a ZIP or a mail held, taken in as an upload of its own. */
export interface SentMember {
  filename: string;
  ok: boolean;
  duplicate?: boolean;
  version_id?: string;
  error?: string;
}

export interface Sending {
  id: string;
  file: File;
  path: string;
  hash: string;
  collection: { id: string; name: string };
  /**
   * Where in the collection's folders it goes (pages/drive): a folder's id, and for a file out of a directory handed
   * in whole, the folders down to it ("A/B"), made where they are missing. With neither, the agents file it.
   */
  folder?: string | null;
  dir?: string;
  /** False: worked from and never shown (shown.tsx). */
  shown?: boolean;
  status: SendStatus;
  /** Bytes the server has received. */
  loaded: number;
  /** Why it was not sent: the server's words, or ours. */
  error?: string;
  errorKey?: Key;
  errorVars?: Record<string, string | number>;
  /** The version the server made of it, or the one it already had. */
  versionId?: string;
  members?: SentMember[];
}

const PARALLEL = 2;

let items: readonly Sending[] = [];
const requests = new Map<string, XMLHttpRequest>();
const watchers = new Set<() => void>();
let seq = 0;

const tell = () => {
  for (const fn of watchers) fn();
};
const change = (id: string, patch: Partial<Sending>) => {
  items = items.map((i) => (i.id === id ? { ...i, ...patch } : i));
  tell();
};

export const active = (s: Sending) => s.status === 'waiting' || s.status === 'sending';
export const finished = (s: Sending) => s.status === 'sent' || s.status === 'duplicate';

/**
 * The same bytes already on their way to (or stored in) this collection from this page: they are
 * not sent twice, even before the server could tell that it has them.
 */
export const alreadySending = (hash: string, collectionId: string) =>
  items.find((i) => i.hash === hash && i.collection.id === collectionId && (active(i) || finished(i)));

export function enqueue(
  files: Array<Pick<Sending, 'file' | 'path' | 'hash' | 'collection' | 'folder' | 'dir' | 'shown'>>,
): void {
  items = [...items, ...files.map((f): Sending => ({ ...f, id: `up${++seq}`, status: 'waiting', loaded: 0 }))];
  tell();
  pump();
}

export function cancel(id: string): void {
  const xhr = requests.get(id);
  if (xhr) xhr.abort();
  else change(id, { status: 'cancelled' });
  pump();
}

export function retry(id: string): void {
  const item = items.find((i) => i.id === id);
  if (!item || active(item) || finished(item)) return;
  // Sent from another line in the meantime: this one would only be refused as a duplicate.
  if (alreadySending(item.hash, item.collection.id)) return;
  change(id, { status: 'waiting', loaded: 0, error: undefined, errorKey: undefined, errorVars: undefined });
  pump();
}

/** Lines that need nothing more: sent, already there, or cancelled. Failures stay until they are sent again or left. */
export function clearDone(): void {
  items = items.filter((i) => !(finished(i) || i.status === 'cancelled'));
  tell();
}

export function forget(id: string): void {
  items = items.filter((i) => i.id !== id || active(i));
  tell();
}

function pump(): void {
  let running = items.filter((i) => i.status === 'sending').length;
  for (const next of items) {
    if (running >= PARALLEL) break;
    if (next.status !== 'waiting') continue;
    running++;
    start(next);
  }
}

interface UploadAnswer {
  results?: Array<{
    filename: string;
    ok: boolean;
    duplicate?: boolean;
    version_id?: string;
    error?: string;
    members?: SentMember[];
  }>;
  error?: string;
}

function start(item: Sending): void {
  const xhr = new XMLHttpRequest();
  requests.set(item.id, xhr);
  change(item.id, { status: 'sending', loaded: 0 });
  const fail = (patch: Pick<Sending, 'error' | 'errorKey' | 'errorVars'>) =>
    change(item.id, { status: 'failed', ...patch });
  const done = () => {
    requests.delete(item.id);
    pump();
  };
  xhr.open('POST', at(`/api/collections/${encodeURIComponent(item.collection.id)}/upload`));
  for (const [k, v] of Object.entries(languageHeader())) xhr.setRequestHeader(k, v);
  xhr.responseType = 'json';
  // Progress events come many times a second; a line moving by less than a percent is not redrawn.
  let shown = 0;
  xhr.upload.onprogress = (e) => {
    if (e.loaded - shown < item.file.size / 100 && e.loaded < e.total) return;
    shown = e.loaded;
    change(item.id, { loaded: e.loaded });
  };
  xhr.onload = () => {
    const answer = (xhr.response ?? null) as UploadAnswer | null;
    if (xhr.status === 401 || xhr.status === 403) {
      // Not allowed (the session ended, or the rule changed): the files waiting for the same collection would be refused the same way.
      const why = answer?.error ? { error: answer.error } : { errorKey: 'files.send.forbidden' as Key };
      items = items.map((i) =>
        i.id === item.id || (i.status === 'waiting' && i.collection.id === item.collection.id)
          ? { ...i, status: 'failed', ...why }
          : i,
      );
      tell();
      if (xhr.status === 401) window.dispatchEvent(new Event('kiwi:signed-out'));
    } else if (xhr.status >= 200 && xhr.status < 300) {
      const r = answer?.results?.[0];
      if (!r) fail({ errorKey: 'error.request' });
      else if (!r.ok) fail(r.error ? { error: r.error } : { errorKey: 'error.request' });
      else {
        change(item.id, {
          status: r.duplicate ? 'duplicate' : 'sent',
          loaded: item.file.size,
          versionId: r.version_id,
          members: r.members,
        });
        // Lists read before (the sources, the home page) are asked for again when next shown.
        staleAll();
      }
    } else
      fail(
        answer?.error ? { error: answer.error } : { errorKey: 'files.send.server', errorVars: { status: xhr.status } },
      );
    done();
  };
  xhr.onerror = () => {
    fail({ errorKey: 'files.send.network' });
    done();
  };
  xhr.onabort = () => {
    change(item.id, { status: 'cancelled', loaded: 0 });
    done();
  };
  const form = new FormData();
  form.append('files', item.file, item.file.name);
  if (item.folder) form.append('folder', item.folder);
  if (item.dir) form.append('path', item.dir);
  if (item.shown === false) form.append('shown', 'false');
  xhr.send(form);
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (e) => {
    if (!items.some(active)) return;
    e.preventDefault();
    // Older browsers ask only when this is set.
    e.returnValue = '';
  });
}

const subscribe = (fn: () => void) => {
  watchers.add(fn);
  return () => void watchers.delete(fn);
};
const snapshot = () => items;

/** The files sent from the upload page in this window, as they go. */
export const useSending = () => useSyncExternalStore(subscribe, snapshot);
