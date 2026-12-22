/**
 * A stored file sent to a browser: read from the disk as it is sent, whole or the part asked for.
 *
 * A PDF viewer reads a file's end first and then only the pages it draws, so a book of a thousand pages opens as fast
 * as a letter; and neither takes its size in this process's memory for each reader. A file is stored under the hash
 * of its content, which is its entity tag: a browser that has it is told so (304) instead of being sent it again.
 */
import { basename } from 'node:path';
import { Readable } from 'node:stream';
import type { Context } from 'hono';
import { fileStream, storedSize } from '../storage.ts';

/** The bytes a `Range` header asks for: one range of a file of `size` bytes. Null: the whole file, as with no header or
 *  one this server does not read (several ranges, another unit). Undefined: a range outside the file. Pure. */
export function rangeOf(header: string | undefined, size: number): { start: number; end: number } | null | undefined {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '');
  if (!m || (!m[1] && !m[2])) return null;
  // "-500" is the last 500 bytes; "500-" is from there on.
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start < size && start <= end ? { start, end } : undefined;
}

const tagged = (header: string | undefined, etag: string): boolean =>
  !!header && header.split(',').some((t) => t.trim().replace(/^W\//, '') === etag);

/** Whether this request begins a reading of the file, rather than being one of the parts a viewer asks for as it goes. */
export const opensFile = (c: Context): boolean => /^(?:bytes=0-\d*)?$/.test(c.req.header('range')?.trim() ?? '');

/** The file stored under `key`, with what the caller says about it. Undefined where nothing is stored under it. */
export async function sendStored(
  c: Context,
  key: string,
  headers: Record<string, string>,
): Promise<Response | undefined> {
  const size = await storedSize(key);
  if (size === undefined) return undefined;
  const etag = `"${basename(key)}"`;
  const all = { ...headers, etag, 'accept-ranges': 'bytes' };
  if (tagged(c.req.header('if-none-match'), etag)) return new Response(null, { status: 304, headers: all });
  // A part of the file as the browser first had it (If-Range), which is always this one: its name is its content's.
  const ifRange = c.req.header('if-range');
  const range = ifRange && !tagged(ifRange, etag) ? null : rangeOf(c.req.header('range'), size);
  if (range === undefined)
    return new Response(null, { status: 416, headers: { ...all, 'content-range': `bytes */${size}` } });
  const length = String(range ? range.end - range.start + 1 : size);
  const body =
    c.req.method === 'HEAD' || size === 0
      ? null
      : (Readable.toWeb(fileStream(key, range ?? undefined)) as ReadableStream);
  return new Response(body, {
    status: range ? 206 : 200,
    headers: {
      ...all,
      'content-length': length,
      ...(range ? { 'content-range': `bytes ${range.start}-${range.end}/${size}` } : {}),
    },
  });
}
