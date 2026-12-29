/**
 * Before anything is sent: each file's SHA-256 is worked out here, in the browser, and the server is asked
 * which of those bytes it already has (POST /api/collections/:id/preflight with names, sizes and hashes;
 * server/src/ingest/preflight.ts). Only what is new is sent. What is in the collection already, what sits in
 * its trash (restoring it brings the source back where it lay, which sending the file again would not), what
 * was chosen twice and what this server cannot read are said instead, each with the source it matches.
 *
 * Without an answer (the server could not be asked), everything is sent: the server takes the same bytes once
 * whatever happens here.
 */
import { post } from '../../api';
import { gathered } from '../upload/gather';
import type { Picked } from '../upload/pick';
import { hashOf } from '../upload/sha256';

/** `kept`: here already, and from now on not shown, as it was handed in again to be. */
export type SkipKind = 'duplicate' | 'kept' | 'trash' | 'repeated' | 'unsupported';

export interface Skipped {
  path: string;
  kind: SkipKind;
  /** The source the same bytes are, or the trashed one. */
  title?: string | null;
  sourceId?: string | null;
  trashId?: string;
}

interface Verdict {
  supported: boolean;
  reason?: string;
  duplicate?: { source_id: string | null; title: string | null; filename: string };
  repeated_in_batch?: { name: string };
  in_trash?: { trash_id: string; title: string };
}

/** Files described to the server at once. The server checks a limited number per request and refuses the rest. */
const PER_REQUEST = 100;

export async function checkFiles(
  collectionId: string,
  chosen: Picked[],
  onProgress: (done: number) => void,
  /** False: these files may not be shown. What is here already is not sent again, and is not to be shown either. */
  shown = true,
): Promise<{ send: Picked[]; skipped: Skipped[] }> {
  const picked = await gathered(chosen);
  const hashes: string[] = [];
  for (const [i, p] of picked.entries()) {
    try {
      hashes.push(await hashOf(p.file));
    } catch {
      hashes.push('');
    }
    onProgress(i + 1);
  }
  const verdicts: Array<Verdict | undefined> = [];
  try {
    for (let i = 0; i < picked.length; i += PER_REQUEST) {
      const part = picked.slice(i, i + PER_REQUEST);
      const answer = await post<{ items: Verdict[] }>(
        `/api/collections/${encodeURIComponent(collectionId)}/preflight`,
        {
          files: part.map((p, k) => ({
            name: p.path,
            size: p.file.size,
            ...(hashes[i + k] ? { sha256: hashes[i + k] } : {}),
          })),
        },
      );
      verdicts.push(...part.map((_, k) => answer.items[k]));
    }
  } catch {
    return { send: picked, skipped: [] };
  }
  const send: Picked[] = [];
  const skipped: Skipped[] = [];
  picked.forEach((p, i) => {
    const v = verdicts[i];
    // Here, and no source yet: it is sent again, for the server to hear that it is not to be shown.
    if (!v || (v.duplicate && !shown && !v.duplicate.source_id)) send.push(p);
    else if (v.duplicate)
      skipped.push({
        path: p.path,
        kind: shown ? 'duplicate' : 'kept',
        title: v.duplicate.title ?? v.duplicate.filename,
        sourceId: v.duplicate.source_id,
      });
    else if (v.in_trash)
      skipped.push({ path: p.path, kind: 'trash', title: v.in_trash.title, trashId: v.in_trash.trash_id });
    else if (v.repeated_in_batch) skipped.push({ path: p.path, kind: 'repeated' });
    // A file the operating system made (.DS_Store, a lock file) is passed over without a word.
    else if (!v.supported) {
      if (v.reason !== 'ignored') skipped.push({ path: p.path, kind: 'unsupported' });
    } else send.push(p);
  });
  return { send, skipped };
}
