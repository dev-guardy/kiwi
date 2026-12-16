/**
 * Unsaved edits, kept in the browser until they are saved or given up.
 *
 * A draft lives in local storage, so it outlives the tab, a crash and a restart of the browser. It
 * remembers the revision its text stands on (and the newer ones it was merged with, since the
 * numbers of its citations read against that list), so it can be put together with whatever the
 * page has become since: it is never dropped because the page moved on.
 *
 * Bounded: a draft is at most MAX_CHARS long, at most MAX_DRAFTS are kept, and the oldest give
 * way first. Kept only on this device, never sent anywhere until the person saves.
 *
 * Tabs know of each other: a page being edited in two tabs is said in both (BroadcastChannel, with
 * the storage event where there is none).
 */

export interface Draft {
  v: 2;
  /** The revision the edit was opened on: its numbering is the one the text's citations start from. */
  base: string;
  base_seq: number;
  /** Newer revisions merged in since, oldest first (each added its sources to the end of the list). */
  seen: string[];
  /** The revision the text stands on now: the last of `seen`, or the base. */
  seq: number;
  at: number;
  title: string;
  summary: string;
  body: string;
  note: string;
}

const PREFIX = 'kiwi.draft.v2.';
const OLD = 'kiwi.draft.';
export const MAX_DRAFTS = 20;
export const MAX_CHARS = 400_000;

const key = (id: string) => `${PREFIX}${id}`;

function valid(d: unknown): d is Draft {
  const x = d as Draft | null;
  return (
    !!x &&
    x.v === 2 &&
    typeof x.base === 'string' &&
    typeof x.body === 'string' &&
    typeof x.summary === 'string' &&
    Array.isArray(x.seen) &&
    typeof x.at === 'number'
  );
}

export function readDraft(id: string): Draft | null {
  try {
    const d: unknown = JSON.parse(localStorage.getItem(key(id)) ?? 'null');
    if (valid(d)) return d;
    // A draft kept by an earlier version, in the tab's storage: taken over once.
    const old = JSON.parse(sessionStorage.getItem(`${OLD}${id}`) ?? 'null') as {
      base?: string;
      summary?: string;
      body?: string;
      note?: string;
    } | null;
    if (old && typeof old.base === 'string' && typeof old.body === 'string')
      return {
        v: 2,
        base: old.base,
        base_seq: 0,
        seen: [],
        seq: 0,
        at: Date.now(),
        title: '',
        summary: old.summary ?? '',
        body: old.body,
        note: old.note ?? '',
      };
  } catch {
    // Unreadable: as if there were none.
  }
  return null;
}

/** All drafts kept, oldest first. */
function all(): Array<{ id: string; at: number }> {
  const out: Array<{ id: string; at: number }> = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k?.startsWith(PREFIX)) continue;
    try {
      const d: unknown = JSON.parse(localStorage.getItem(k) ?? 'null');
      out.push({ id: k.slice(PREFIX.length), at: valid(d) ? d.at : 0 });
    } catch {
      out.push({ id: k.slice(PREFIX.length), at: 0 });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Keep a draft. False when it could not be kept (too long, or the storage is full even after the oldest gave way). */
export function writeDraft(id: string, d: Draft): boolean {
  if (d.body.length + d.summary.length + d.note.length > MAX_CHARS) return false;
  const text = JSON.stringify(d);
  try {
    const others = all().filter((x) => x.id !== id);
    for (const x of others.slice(0, Math.max(0, others.length - (MAX_DRAFTS - 1)))) localStorage.removeItem(key(x.id));
  } catch {
    // Listing failed: keeping this one is still worth trying.
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      localStorage.setItem(key(id), text);
      sessionStorage.removeItem(`${OLD}${id}`);
      return true;
    } catch {
      // Full: the oldest other draft gives way, and it is tried again.
      const oldest = all().find((x) => x.id !== id);
      if (!oldest) return false;
      localStorage.removeItem(key(oldest.id));
    }
  }
  return false;
}

export function clearDraft(id: string): void {
  try {
    localStorage.removeItem(key(id));
    sessionStorage.removeItem(`${OLD}${id}`);
  } catch {
    // Nothing to do.
  }
}

/** This tab, among the tabs of the same browser. */
const TAB = Math.random().toString(36).slice(2);

/**
 * Say that this tab edits page `id`, and hear of other tabs that do. `onOther` is called with true
 * when another tab has the page open for editing, and false when it closed. Returns the goodbye.
 */
export function announceEditing(id: string, onOther: (open: boolean) => void): () => void {
  const others = new Set<string>();
  const changed = () => onOther(others.size > 0);
  const hear = (m: { type?: string; id?: string; tab?: string } | null) => {
    if (!m || m.id !== id || !m.tab || m.tab === TAB) return;
    if (m.type === 'open' || m.type === 'here') {
      const fresh = !others.has(m.tab);
      others.add(m.tab);
      if (fresh) changed();
      // A tab that just opened is told this one is here too.
      if (m.type === 'open') say('here');
    } else if (m.type === 'close' && others.delete(m.tab)) changed();
  };
  let channel: BroadcastChannel | null = null;
  const storage = (e: StorageEvent) => {
    if (e.key !== 'kiwi.editing' || !e.newValue) return;
    try {
      hear(JSON.parse(e.newValue) as { type?: string; id?: string; tab?: string });
    } catch {
      // Not ours.
    }
  };
  function say(type: 'open' | 'here' | 'close') {
    const m = { type, id, tab: TAB, at: Date.now() };
    if (channel) channel.postMessage(m);
    else
      try {
        localStorage.setItem('kiwi.editing', JSON.stringify(m));
      } catch {
        // No way to tell the other tabs; each still keeps its own draft.
      }
  }
  if (typeof BroadcastChannel === 'function') {
    channel = new BroadcastChannel('kiwi.editing');
    channel.onmessage = (e: MessageEvent) => hear(e.data as { type?: string; id?: string; tab?: string });
  } else window.addEventListener('storage', storage);
  say('open');
  const bye = () => say('close');
  window.addEventListener('pagehide', bye);
  return () => {
    bye();
    window.removeEventListener('pagehide', bye);
    window.removeEventListener('storage', storage);
    channel?.close();
  };
}
