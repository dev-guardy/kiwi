/**
 * An archive of documents (ZIP, TAR, GZIP, a mailbox) is unpacked into one upload per document (ingest/upload.ts), so
 * that each keeps its own versions, its own pages and its own place in search: a
 * folder of regulations zipped together is still a folder of regulations.
 *
 * The archive is untrusted, so the unpacking takes nothing on faith:
 *   - nothing is written to disk: members are held in memory and stored by their hash
 *     like any upload, and a member's name is only its last path segment, so a name
 *     such as "../../x" cannot lead anywhere;
 *   - at most `archiveFiles` members, none larger than `maxFileBytes`, all of them
 *     together no more than `maxUnpackedBytes` (checked while inflating, not trusted
 *     from the directory), none inflating more than `archiveRatio` times its packed
 *     size;
 *   - an archive inside the archive is opened in its place, down to `NESTED` of them, on
 *     what is left of the same members and the same bytes;
 *   - names are decoded as zip.ts decodes them (UTF-8, or CP949 from Korean Windows)
 *     and normalised to NFC, the form macOS does not use.
 */
import { gunzipSync } from 'node:zlib';
import { config } from '../config.ts';
import { words } from '../content/index.ts';
import { errorMessage } from '../util/log.ts';
import { decodeText } from './encoding.ts';
import { detectFormat } from './index.ts';
import { headerText } from './mail.ts';
import { damagedFile } from './types.ts';
import { openZip } from './zip.ts';

export interface Member {
  /** The file name to register it under: the last segment of its path, NFC. */
  name: string;
  /** Its path inside the archive, NFC. */
  path: string;
  data: Uint8Array;
}

export interface Unpacked {
  members: Member[];
  /** Members left out, with the reason in the content language and as a machine word. */
  skipped: Array<{ name: string; why: string; reason: SkipReason }>;
}

export type SkipReason = 'tooMany' | 'encrypted' | 'tooLarge' | 'ratio' | 'bomb' | 'damaged' | 'nested';

export interface UnpackLimits {
  files: number;
  fileBytes: number;
  totalBytes: number;
  ratio: number;
}

const limitsFromConfig = (): UnpackLimits => ({
  files: config.parse.archiveFiles,
  fileBytes: config.parse.maxFileBytes,
  totalBytes: config.parse.maxUnpackedBytes,
  ratio: config.parse.archiveRatio,
});

/** What file systems leave in folders, office lock files and downloads in progress: never documents. */
export const ignorableName = (name: string) =>
  /^(?:\.|~\$|~)|\.(?:tmp|part|crdownload|download|swp|lock)$|^(?:Thumbs\.db|desktop\.ini|__MACOSX)$/i.test(name);

/** A name safe to show and to keep: one path segment, NFC, no control characters, at most 200 characters with its extension kept. */
export function safeName(raw: string): string {
  const base = raw.normalize('NFC').split(/[\\/]/).filter(Boolean).pop() ?? '';
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!clean || clean === '.' || clean === '..') return 'file';
  if (clean.length <= 200) return clean;
  const dot = clean.lastIndexOf('.');
  const ext = dot > 0 && clean.length - dot <= 10 ? clean.slice(dot) : '';
  return clean.slice(0, 200 - ext.length) + ext;
}

/** Packed this small and inflating this much is a sign of a bomb, not of a document. */
const RATIO_FLOOR = 1024 * 1024;

export function unpackZip(data: Uint8Array, limits: UnpackLimits = limitsFromConfig()): Unpacked {
  const zip = openZip(data, { maxTotal: limits.totalBytes });
  const members: Member[] = [];
  const skipped: Unpacked['skipped'] = [];
  let exhausted = false;
  for (const raw of zip.names()) {
    // Steps up ("..") and absolute starts lead nowhere here (nothing is written to disk), and are dropped from the path shown.
    const segments = raw
      .normalize('NFC')
      .split('/')
      .filter((s) => s && s !== '.' && s !== '..');
    const path = segments.join('/');
    const name = segments[segments.length - 1] ?? '';
    // Folders that operating systems add (__MACOSX, .git, .DS_Store) and lock files are not the sender's documents.
    if (!name || segments.some((s) => s === '__MACOSX' || s.startsWith('.')) || ignorableName(name)) continue;
    const info = zip.info(raw)!;
    if (exhausted) {
      skipped.push({ name, why: words.parse.zipBomb, reason: 'bomb' });
      continue;
    }
    if (members.length >= limits.files) {
      skipped.push({ name, why: words.parse.archiveTooMany(limits.files), reason: 'tooMany' });
      continue;
    }
    if (info.encrypted) {
      skipped.push({ name, why: words.parse.zipEncrypted, reason: 'encrypted' });
      continue;
    }
    if (info.size > limits.fileBytes) {
      skipped.push({
        name,
        why: words.parse.fileTooLarge(Math.round(limits.fileBytes / 1024 / 1024)),
        reason: 'tooLarge',
      });
      continue;
    }
    if (info.size > RATIO_FLOOR && info.size > info.packed * limits.ratio) {
      skipped.push({ name, why: words.parse.archiveRatio, reason: 'ratio' });
      continue;
    }
    if (info.size === 0) continue;
    try {
      members.push({ name: safeName(name), path, data: zip.read(raw)! });
    } catch (e) {
      const why = errorMessage(e);
      // Once the budget is spent, every further member would be refused the same way.
      if (why === words.parse.zipBomb) exhausted = true;
      skipped.push({
        name,
        why,
        reason: why === words.parse.zipBomb ? 'bomb' : why === words.parse.zipEncrypted ? 'encrypted' : 'damaged',
      });
    }
  }
  return { members, skipped };
}

/** An archive in an archive in an archive: what people send. Deeper than this it is made to be opened without end. */
const NESTED = 3;

type Format = ReturnType<typeof detectFormat>;
/** The archive these bytes are, or none; a file nobody reads is none, and is refused where it is taken in. */
function archiveOf(data: Uint8Array, name: string): Extract<Format, 'zip' | 'tar' | 'mbox'> | undefined {
  try {
    const format = detectFormat(data, name);
    return format === 'zip' || format === 'tar' || format === 'mbox' ? format : undefined;
  } catch {
    return undefined;
  }
}

/** The documents of an archive, those of the archives in it among them, each under its path from the outermost. */
export function unpack(data: Uint8Array, name: string, limits: UnpackLimits = limitsFromConfig()): Unpacked {
  const format = archiveOf(data, name);
  const { members, skipped } =
    format === 'mbox'
      ? unpackMailbox(data, limits)
      : format === 'tar'
        ? unpackTar(data, name, limits)
        : unpackZip(data, limits);
  const rest = openArchives(members, limits);
  return { members: rest.members, skipped: [...skipped, ...rest.skipped] };
}

const weigh = (members: Member[]) => members.reduce((n, m) => n + m.data.byteLength, 0);

/** Files as they are taken in: those that are archives opened in their place, the others as they are. */
export function openArchives(files: Member[], limits: UnpackLimits = limitsFromConfig(), depth = 1): Unpacked {
  const members: Member[] = [];
  const skipped: Unpacked['skipped'] = [];
  // What the documents may still weigh: an archive is not kept, and only what is in it counts.
  const formats = files.map((f) => archiveOf(f.data, f.name));
  let bytes = limits.totalBytes - weigh(files.filter((_, i) => !formats[i]));
  for (const [i, f] of files.entries()) {
    const format = formats[i];
    if (format && depth >= NESTED) {
      skipped.push({ name: f.name, why: words.parse.archiveNested, reason: 'nested' });
      continue;
    }
    if (members.length >= limits.files) {
      skipped.push({ name: f.name, why: words.parse.archiveTooMany(limits.files), reason: 'tooMany' });
      continue;
    }
    if (!format) {
      members.push(f);
      continue;
    }
    const left = { ...limits, files: limits.files - members.length, totalBytes: Math.max(0, bytes) };
    try {
      const inner =
        format === 'mbox'
          ? unpackMailbox(f.data, left)
          : format === 'tar'
            ? unpackTar(f.data, f.name, left)
            : unpackZip(f.data, left);
      const opened = openArchives(inner.members, left, depth + 1);
      bytes -= weigh(opened.members);
      members.push(...opened.members.map((m) => ({ ...m, path: `${f.path}/${m.path}` })));
      skipped.push(...inner.skipped, ...opened.skipped);
    } catch (e) {
      skipped.push({ name: f.name, why: errorMessage(e), reason: 'damaged' });
    }
  }
  return { members, skipped };
}

const GZIP = [0x1f, 0x8b];
const isGzip = (b: Uint8Array) => b[0] === GZIP[0] && b[1] === GZIP[1];
const text = (b: Uint8Array) => decodeText(b.subarray(0, b.indexOf(0) < 0 ? b.length : b.indexOf(0)));

/** A TAR, packed with GZIP or not; or one file packed with GZIP. */
export function unpackTar(data: Uint8Array, name: string, limits: UnpackLimits = limitsFromConfig()): Unpacked {
  let tar = data;
  if (isGzip(data)) {
    const most = Math.max(1, Math.min(limits.totalBytes, Math.max(RATIO_FLOOR, data.byteLength * limits.ratio)));
    try {
      tar = new Uint8Array(gunzipSync(data, { maxOutputLength: most }));
    } catch (e) {
      const large = (e as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE';
      if (large) return { members: [], skipped: [{ name, why: words.parse.zipBomb, reason: 'bomb' }] };
      throw damagedFile(words.parse.zipBroken('gzip'));
    }
    if (Buffer.from(tar.subarray(257, 262)).toString('latin1') !== 'ustar') {
      // One file: the name it had, where it was kept, or the archive's without its last part.
      const flags = data[3]!;
      const from = 10 + (flags & 4 ? 2 + data[10]! + data[11]! * 256 : 0);
      const kept = flags & 8 ? text(data.subarray(from, from + 1024)) : '';
      const own = safeName(kept || name.replace(/\.gz$/i, ''));
      if (tar.byteLength > limits.fileBytes)
        return {
          members: [],
          skipped: [
            {
              name: own,
              why: words.parse.fileTooLarge(Math.round(limits.fileBytes / 1024 / 1024)),
              reason: 'tooLarge',
            },
          ],
        };
      return { members: [{ name: own, path: own, data: tar }], skipped: [] };
    }
  }
  const members: Member[] = [];
  const skipped: Unpacked['skipped'] = [];
  /** A size or a time: octal digits, or a number of its own where the digits do not hold it. */
  const number = (b: Uint8Array) =>
    b[0]! & 0x80
      ? b.subarray(1).reduce((n, x) => n * 256 + x, b[0]! & 0x7f)
      : Number.parseInt(text(b).trim() || '0', 8);
  let long = '';
  for (let o = 0; o + 512 <= tar.length && tar[o] !== 0; ) {
    const head = tar.subarray(o, o + 512);
    const size = number(head.subarray(124, 136));
    if (!Number.isFinite(size) || size < 0) throw damagedFile(words.parse.zipBroken('tar'));
    const body = tar.subarray(o + 512, o + 512 + size);
    o += 512 + Math.ceil(size / 512) * 512;
    const kind = String.fromCharCode(head[156]!);
    if (kind === 'L') {
      long = text(body);
      continue;
    }
    if (kind === 'x') {
      long = /(?:^|\n)\d+ path=([^\n]+)\n/.exec(Buffer.from(body).toString('utf8'))?.[1] ?? long;
      continue;
    }
    const prefix = text(head.subarray(345, 500));
    const raw = long || (prefix ? `${prefix}/` : '') + text(head.subarray(0, 100));
    long = '';
    if ((kind !== '0' && kind !== '\0') || !size) continue;
    const segments = raw
      .normalize('NFC')
      .split('/')
      .filter((x) => x && x !== '.' && x !== '..');
    const own = segments.at(-1) ?? '';
    if (!own || segments.some((x) => x.startsWith('.')) || ignorableName(own)) continue;
    if (body.byteLength < size) skipped.push({ name: own, why: words.parse.zipBroken('tar'), reason: 'damaged' });
    else if (members.length >= limits.files)
      skipped.push({ name: own, why: words.parse.archiveTooMany(limits.files), reason: 'tooMany' });
    else if (size > limits.fileBytes)
      skipped.push({
        name: own,
        why: words.parse.fileTooLarge(Math.round(limits.fileBytes / 1024 / 1024)),
        reason: 'tooLarge',
      });
    else members.push({ name: safeName(own), path: segments.join('/'), data: body.slice() });
  }
  return { members, skipped };
}

/** Where a mail begins in a mailbox: "From " and who sent it, at a line's start after an empty one, and a header under it. */
const POSTMARK = /(?:^|\r?\n\r?\n)(?=From [^\r\n]*\d{4}[^\r\n]*\r?\n[\w-]+:)/g;

/** A mailbox: each mail in it is a mail of its own, called by its subject. */
export function unpackMailbox(data: Uint8Array, limits: UnpackLimits = limitsFromConfig()): Unpacked {
  const box = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('latin1');
  const starts = [...box.matchAll(POSTMARK)].map((m) => m.index + m[0].length);
  const members: Member[] = [];
  const skipped: Unpacked['skipped'] = [];
  for (const [i, at] of starts.entries()) {
    const own = box.slice(box.indexOf('\n', at) + 1, starts[i + 1] ?? box.length);
    const head = own.slice(0, Math.max(0, own.search(/\r?\n\r?\n/)) || 4096).replace(/\r?\n[ \t]+/g, ' ');
    const subject = headerText(/^Subject:[ \t]*(.*)$/im.exec(head)?.[1] ?? '');
    const name = safeName(
      `${
        subject
          .replace(/[\\/:*?"<>|]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 120) || `mail ${i + 1}`
      }.eml`,
    );
    if (members.length >= limits.files) {
      // Said once, with how many: a mailbox holds thousands.
      skipped.push({
        name: `${name}${starts.length - i > 1 ? ` (+${starts.length - i - 1})` : ''}`,
        why: words.parse.archiveTooMany(limits.files),
        reason: 'tooMany',
      });
      break;
    }
    if (own.length > limits.fileBytes)
      skipped.push({
        name,
        why: words.parse.fileTooLarge(Math.round(limits.fileBytes / 1024 / 1024)),
        reason: 'tooLarge',
      });
    // A line of a mail that begins with "From " is written ">From ", so as not to begin another.
    else
      members.push({
        name,
        path: name,
        data: new Uint8Array(Buffer.from(own.replace(/^>(>*From )/gm, '$1'), 'latin1')),
      });
  }
  return { members, skipped };
}
