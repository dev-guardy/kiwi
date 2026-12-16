/**
 * A ZIP of documents is unpacked into one upload per document (ingest/upload.ts), so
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
 *   - one level only: an archive inside the archive is not opened;
 *   - names are decoded as zip.ts decodes them (UTF-8, or CP949 from Korean Windows)
 *     and normalised to NFC, the form macOS does not use.
 */
import { config } from '../config.ts';
import { words } from '../content/index.ts';
import { errorMessage } from '../util/log.ts';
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

export type SkipReason = 'tooMany' | 'encrypted' | 'tooLarge' | 'ratio' | 'bomb' | 'damaged';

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
