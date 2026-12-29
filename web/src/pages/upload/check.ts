/**
 * What happens to each chosen file, known before a byte of it is sent.
 *
 * Each file is hashed here (sha256.ts) and described to the server by name, size and hash
 * (POST /api/collections/:id/preflight, JSON): it answers whether it can read it, whether it
 * already has it, whether it may be a new version of a source, whether its pages are pictures
 * of text, and what keeping, writing and publishing mean in that collection. A ZIP or a mail is
 * the one thing that must be looked into to be known: a small one is sent to the same check,
 * which opens it with the server's own limits and keeps nothing.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiError, languageHeader } from '../../api';
import { tNow } from '../../i18n';
import { at } from '../../space';
import { gathered } from './gather';
import type { Picked } from './pick';
import { alreadySending } from './sending';
import { hashOf } from './sha256';

export type Vision = 'pages' | 'pictures' | 'none' | 'unknown';

/** The server's word on one file (server ingest/preflight.ts PreflightItem, with its sentences). */
export interface Verdict {
  name: string;
  path?: string;
  size: number | null;
  format: string | null;
  supported: boolean;
  reason?: string;
  /** Why it would not be taken, in the reader's language. */
  why?: string;
  /** What would happen to it, in the reader's language. */
  notes: string[];
  duplicate?: { version_id: string; source_id: string | null; title: string | null; filename: string };
  repeated_in_batch?: { name: string; path?: string };
  new_version_of?: { source_id: string; title: string; filename: string };
  previously_removed?: boolean;
  vision: Vision;
  converter?: { to: string; available: boolean };
  transcribed?: true;
  members?: Verdict[];
}

export interface Limits {
  max_file_bytes: number;
  files_per_check: number;
  archive_files: number;
  archive_ratio: number;
  max_unpacked_bytes: number;
  mail_attachments: number;
}

export interface Preflight {
  collection: {
    id: string;
    name: string;
    readers: { audience_id: string; name: string; everyone: boolean };
    level: number;
  };
  items: Verdict[];
  vision_available: boolean;
  limits: Limits;
  policy: { publish: 'auto' | 'review'; publish_from: 'collection' | 'global' };
  texts: { keep: string; write: string; publish: string };
}

export interface Candidate {
  id: string;
  file: File;
  path: string;
  hash?: string;
  verdict?: Verdict;
  /** The collection the verdict is about: another collection has other duplicates and other rules. */
  askedFor?: string;
  /** A ZIP or a mail looked into for this collection, or tried. */
  lookedFor?: string;
  /** Looking into it failed, or it is too large to send twice. */
  notLooked?: 'large' | 'failed';
  /** The browser could not read it (moved, deleted, or not permitted since it was chosen). */
  unreadable?: boolean;
}

/** What this page decides itself, before and beside the server. */
export type Local = { kind: 'repeated'; of: string } | { kind: 'sending' } | null;

export type Phase =
  | { kind: 'idle' }
  | { kind: 'hashing'; done: number; total: number; read: number; bytes: number }
  | { kind: 'asking' }
  | { kind: 'looking'; name: string }
  | { kind: 'failed'; error: string };

/** A ZIP or a mail larger than this is looked into only when it is received: sending it twice to know what is inside costs more than it tells. */
const LOOK_MAX = 32 * 1024 * 1024;
const CHECK_DEFAULT = 200;

/** Each candidate's own decision: the same bytes chosen earlier, or already on their way to this collection. */
export function locals(cands: Candidate[], collectionId: string): Map<string, Local> {
  const out = new Map<string, Local>();
  const first = new Map<string, Candidate>();
  for (const c of cands) {
    if (!c.hash) continue;
    const earlier = first.get(c.hash);
    if (earlier) out.set(c.id, { kind: 'repeated', of: earlier.path });
    else {
      first.set(c.hash, c);
      if (alreadySending(c.hash, collectionId)) out.set(c.id, { kind: 'sending' });
    }
  }
  return out;
}

const takes = (v: Verdict) => v.supported && !v.duplicate && !v.repeated_in_batch;

/** A ZIP or a mail looked into whose files are all here already or unreadable: sending it would add nothing. */
export const emptyBox = (v: Verdict | undefined) =>
  !!v?.members?.length && !v.members.some(takes) && v.format !== 'eml';

/** Whether a candidate would be sent: readable, not here already, not chosen twice, and not a box with nothing new in it. */
export const sendable = (c: Candidate, local: Local | undefined, collectionId: string) =>
  !local && !!c.verdict && c.askedFor === collectionId && takes(c.verdict) && !emptyBox(c.verdict);

async function ask(collectionId: string, body: BodyInit, json: boolean): Promise<Preflight> {
  const res = await fetch(at(`/api/collections/${encodeURIComponent(collectionId)}/preflight`), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { ...languageHeader(), ...(json ? { 'content-type': 'application/json' } : {}) },
    body,
  });
  const data = (await res.json().catch(() => null)) as (Preflight & { error?: string }) | null;
  if (!res.ok || !data) throw new ApiError(res.status, data?.error ?? tNow()('error.request'));
  return data;
}

let ids = 0;

export function useCheck(collectionId: string, containers: ReadonlySet<string>) {
  const [cands, setCands] = useState<Candidate[]>([]);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [answer, setAnswer] = useState<Omit<Preflight, 'items'> | null>(null);
  // The list as the work below sees it; every change goes through it, then to the screen.
  const now = useRef(cands);
  const col = useRef(collectionId);
  const boxes = useRef(containers);
  useLayoutEffect(() => {
    col.current = collectionId;
    boxes.current = containers;
  }, [collectionId, containers]);
  const running = useRef(false);
  const again = useRef(false);
  const limit = useRef(CHECK_DEFAULT);

  const update = (id: string, patch: Partial<Candidate>) => {
    now.current = now.current.map((c) => (c.id === id ? { ...c, ...patch } : c));
    setCands(now.current);
  };

  const settle = async () => {
    // 1. The hashes, one file after another: the disk is the limit, not the processor.
    const todo = now.current.filter((c) => !c.hash && !c.unreadable);
    if (todo.length) {
      const bytes = todo.reduce((a, c) => a + c.file.size, 0);
      let read = 0;
      let last = 0;
      setPhase({ kind: 'hashing', done: 0, total: todo.length, read: 0, bytes });
      for (const [i, c] of todo.entries()) {
        if (!now.current.some((x) => x.id === c.id)) continue;
        try {
          const hash = await hashOf(c.file, (n) => {
            const t = performance.now();
            if (t - last < 120) return;
            last = t;
            setPhase({ kind: 'hashing', done: i, total: todo.length, read: read + n, bytes });
          });
          update(c.id, { hash });
        } catch {
          update(c.id, { unreadable: true });
        }
        read += c.file.size;
        setPhase({ kind: 'hashing', done: i + 1, total: todo.length, read, bytes });
      }
    }
    // 2. The server's word on each file it has not judged for this collection. A file chosen twice is asked about once.
    const target = col.current;
    if (!target) return setPhase({ kind: 'idle' });
    const mine = locals(now.current, target);
    const open = now.current.filter((c) => c.hash && c.askedFor !== target && mine.get(c.id)?.kind !== 'repeated');
    for (let i = 0; i < open.length; i += limit.current) {
      const chunk = open.slice(i, i + limit.current);
      setPhase({ kind: 'asking' });
      const out = await ask(
        target,
        JSON.stringify({ files: chunk.map((c) => ({ name: c.path, size: c.file.size, sha256: c.hash })) }),
        true,
      );
      if (col.current !== target) {
        again.current = true;
        return;
      }
      const { items, ...rest } = out;
      limit.current = Math.max(1, rest.limits.files_per_check || CHECK_DEFAULT);
      setAnswer(rest);
      for (const [k, c] of chunk.entries()) {
        const verdict = items[k];
        if (verdict) update(c.id, { verdict, askedFor: target, lookedFor: undefined, notLooked: undefined });
      }
    }
    // 3. Inside each ZIP and mail that would be sent.
    for (const c of now.current) {
      const v = c.verdict;
      if (
        !v ||
        c.askedFor !== target ||
        c.lookedFor === target ||
        !v.supported ||
        v.duplicate ||
        v.repeated_in_batch ||
        !v.format ||
        !boxes.current.has(v.format)
      )
        continue;
      if (c.file.size > LOOK_MAX) {
        update(c.id, { lookedFor: target, notLooked: 'large' });
        continue;
      }
      setPhase({ kind: 'looking', name: c.file.name });
      try {
        const form = new FormData();
        form.append('files', c.file, c.path);
        const out = await ask(target, form, false);
        if (col.current !== target) {
          again.current = true;
          return;
        }
        if (out.items[0]) update(c.id, { verdict: out.items[0], lookedFor: target });
      } catch {
        update(c.id, { lookedFor: target, notLooked: 'failed' });
      }
    }
    setPhase({ kind: 'idle' });
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: settle reads everything it needs through refs: work stays one function, so what depends on it runs only when it should
  const work = useCallback(async () => {
    if (running.current) {
      again.current = true;
      return;
    }
    running.current = true;
    try {
      do {
        again.current = false;
        await settle();
      } while (again.current);
    } catch (e) {
      setPhase({ kind: 'failed', error: e instanceof Error ? e.message : String(e) });
    } finally {
      running.current = false;
    }
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: collectionId is the trigger: another collection, other duplicates and other rules (col follows it in the layout effect above)
  useEffect(() => {
    if (now.current.length) void work();
  }, [collectionId, work]);

  const add = useCallback(
    async (chosen: Picked[]) => {
      if (!chosen.length) return;
      const picked = await gathered(chosen);
      now.current = [...now.current, ...picked.map((p) => ({ id: `f${++ids}`, file: p.file, path: p.path }))];
      setCands(now.current);
      void work();
    },
    [work],
  );
  const remove = useCallback((id: string) => {
    now.current = now.current.filter((c) => c.id !== id);
    setCands(now.current);
  }, []);
  const removeMany = useCallback((gone: Set<string>) => {
    now.current = now.current.filter((c) => !gone.has(c.id));
    setCands(now.current);
    if (!now.current.length) setPhase({ kind: 'idle' });
  }, []);

  return { cands, phase, answer, add, remove, removeMany, retry: work };
}
