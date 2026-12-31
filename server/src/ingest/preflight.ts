/**
 * Checking a batch of files before any of it is taken in: what would happen to each file,
 * said before anything is stored.
 *
 * For each file (and each document inside a ZIP, each attachment of a mail): whether this
 * server reads it and why not, its size, whether the same bytes are already in the
 * collection (they would not be processed again), whether it may be a new version of a
 * source already there (a candidate by name: the reading decides), whether its pages need
 * the vision model and whether there is one, and whether it needs the converter. For the
 * batch: the collection and who can read it, the limits, and the three policies that apply
 * after the upload, which are separate: keeping the file, writing pages from it, publishing.
 *
 * Files are either sent (their bytes are looked at, then dropped) or only described by
 * name, size and hash, so that a large batch can be checked before it is sent. Nothing
 * here writes to the database or to storage. A PDF is looked at in a process of its own
 * (parse/isolate.ts), like every reading of untrusted bytes.
 *
 * What it names of what is there already is what the person checking may read: a source they may not read is never
 * named, by its title or its file's. The same bytes are said to be there (the upload would be refused as a duplicate
 * all the same), under the name the person gave them.
 */
import { canSee, type Viewer } from '../auth/acl.ts';
import { readableVersions } from '../auth/readable.ts';
import { config } from '../config.ts';
import { sql } from '../db.ts';
import { visionEnabled } from '../llm/vision.ts';
import { ignorableName, openArchives, safeName, unpack } from '../parse/archive.ts';
import { detectFormat, type FileFormat } from '../parse/index.ts';
import { probeIsolated } from '../parse/isolate.ts';
import { mailAttachments } from '../parse/mail.ts';
import { officeEnabled } from '../parse/office.ts';
import { FORMATS, type FormatSpec, formatSpec, readable } from '../parse/registry.ts';
import { UnsupportedFormat } from '../parse/types.ts';
import { aiPublish } from '../settings.ts';
import { mapLimit } from '../util/concurrency.ts';
import { sha256 } from '../util/ids.ts';
import { together } from './together.ts';

export interface PreflightFile {
  /** The name as sent; it may carry a folder path ("규정/2026/복무규정.hwp"). */
  name: string;
  /** The bytes, when the file is sent. */
  data?: Uint8Array;
  /** When the file is only described: its size and, if the sender computed it, its SHA-256 (hex). */
  size?: number;
  sha256?: string;
}

/**
 * Why a file would not be taken in, as a machine word. The UnsupportedFormat reasons
 * (format, legacyOffice, encrypted, archive, image, notText, tooLarge), and:
 *   converter_missing  read through LibreOffice, which this server does not have
 *   transcription_missing  a recording, on a server with no transcription service
 *   nested             an archive inside an archive inside another: not opened
 *   tooMany            beyond the number of files taken from one archive or mail, or checked at once
 *   ratio, bomb        inflates far more than a document does
 *   damaged            the archive entry cannot be read
 *   ignored            a file the operating system made (.DS_Store, __MACOSX, Thumbs.db, ~$lock)
 *   small_picture      a picture attached to a mail too small to be a document (a logo, an icon)
 *   empty              no bytes
 */
export type PreflightReason =
  | UnsupportedFormat['reason']
  | 'converter_missing'
  | 'transcription_missing'
  | 'nested'
  | 'tooMany'
  | 'ratio'
  | 'bomb'
  | 'damaged'
  | 'ignored'
  | 'small_picture'
  | 'empty';

/**
 * How much of the file the vision model must read:
 *   pages     most pages are pictures of text (a scan, a photo, a fax)
 *   pictures  the text is in the file; pictures in it are read when there are any
 *   none      text only
 *   unknown   not known before reading (a PDF only described, or one that could not be looked at)
 */
export type VisionNeed = 'pages' | 'pictures' | 'none' | 'unknown';

/** What a format this server cannot read now would need. */
const missingFor = (spec: FormatSpec): PreflightReason =>
  spec.transcribed ? 'transcription_missing' : 'converter_missing';

export interface PreflightItem {
  name: string;
  /** The folder path, or the path inside the archive. */
  path?: string;
  size: number | null;
  format: FileFormat | null;
  supported: boolean;
  reason?: PreflightReason;
  /** The same bytes are already in this collection: the file would not be processed again. */
  duplicate?: { version_id?: string; source_id: string | null; title: string | null; filename: string };
  /** The same bytes appear earlier in this batch (that file's name and path): they would be taken once. */
  repeated_in_batch?: { name: string; path?: string };
  /** A source in this collection this file may be a new version of, judged by name only. Reading the file decides. */
  new_version_of?: { source_id: string; title: string; filename: string };
  /** Someone removed this very file from the collection earlier; uploading it again brings it back. */
  previously_removed?: boolean;
  /**
   * The same bytes are a file of a source in this collection's trash (drive/trash.ts): restoring it brings the source
   * back where it lay, which uploading the file again would not.
   */
  in_trash?: { trash_id: string; title: string };
  vision: VisionNeed;
  /** Read after LibreOffice converts it (and whether this server has LibreOffice). */
  converter?: { to: string; available: boolean };
  /** Read from what is said in it, by the transcription service. */
  transcribed?: true;
  /** For a ZIP, its documents; for a mail, its attachments. Each would be an upload of its own. */
  members?: PreflightItem[];
}

export interface Preflight {
  collection: {
    id: string;
    name: string;
    readers: { audience_id: string; name: string; everyone: boolean };
    level: number;
  };
  items: PreflightItem[];
  totals: {
    files: number;
    bytes: number;
    supported: number;
    unsupported: number;
    duplicates: number;
    new_versions: number;
    vision_pages: number;
  };
  vision_available: boolean;
  limits: {
    max_file_bytes: number;
    files_per_check: number;
    archive_files: number;
    archive_ratio: number;
    max_unpacked_bytes: number;
    mail_attachments: number;
  };
  /** The policies that apply after the upload, each its own: what is written from the files, and how it is published. */
  policy: { publish: 'auto' | 'review'; publish_from: 'collection' | 'global' };
}

const VISION: Partial<Record<FileFormat, VisionNeed>> = {
  image: 'pages',
  tiff: 'pages',
  pdf: 'unknown',
  csv: 'none',
  tsv: 'none',
  txt: 'none',
  settings: 'none',
  captions: 'none',
  audio: 'none',
  video: 'none',
  md: 'none',
  xlsx: 'none',
  xls: 'none',
  xlsb: 'none',
  ods: 'none',
  json: 'none',
  xml: 'none',
  rst: 'none',
  adoc: 'none',
  org: 'none',
  heic: 'pages',
};
const SMALL_PICTURE = 20 * 1024;

/** A file name without what changes between versions of the same source: extension, dates, version marks, copies. */
export function nameStem(name: string): string {
  return safeName(name)
    .replace(/\.[^.]+$/, '')
    .toLowerCase()
    .replace(/\s*\(\d{1,3}\)$/, '')
    .replace(/(?:19|20)\d{2}[-._ 년]?\s*\d{1,2}[-._ 월]?\s*\d{1,2}일?/g, '')
    .replace(/(?:19|20)\d{2}년?/g, '')
    .replace(/(?:^|[\s_\-.(])(?:v|ver|rev|r)\.?\s*\d+(?:\.\d+)*/g, ' ')
    .replace(/최종본?|수정본?|개정본?|사본|복사본|초안|copy|final|draft|\d+차/g, '')
    .replace(/[\s_\-–—.,·()[\]{}「」『』<>《》'"]+/g, '');
}

/** The format a described file would be, by its name alone; undefined for a name no format comes under. */
function formatByName(name: string): FileFormat | undefined {
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
  return FORMATS.find((f) => f.extensions.includes(ext))?.id;
}

/**
 * `handIn`: the person may only hand files in (settings.ts, 'unsorted'), so a file of theirs becomes a new version only
 * of a source of their own (ingest/link-task.ts): only those are candidates.
 */
export async function preflight(
  collectionId: string,
  files: PreflightFile[],
  viewer: Viewer,
  o: { handIn?: boolean } = {},
): Promise<Preflight | undefined> {
  const [col] = await sql<
    {
      id: string;
      name: string;
      audience_id: string;
      audience: string;
      principals: string[];
      level: number;
      ai_publish: 'auto' | 'review' | null;
    }[]
  >`
    select c.id, c.name, c.audience_id, a.name as audience, a.principals, c.level, c.ai_publish
    from collections c join audiences a on a.id = c.audience_id where c.id = ${collectionId}`;
  if (!col) return undefined;

  const limit = config.parse.archiveFiles;
  const vision = visionEnabled();
  const office = officeEnabled();
  const items: PreflightItem[] = [];
  const firstOf = new Map<string, PreflightItem>();

  const base = (name: string): Pick<PreflightItem, 'name' | 'path'> => {
    const clean = name.replace(/\\/g, '/');
    return { name: safeName(clean), ...(clean.includes('/') ? { path: clean.normalize('NFC') } : {}) };
  };
  const refuse = (
    name: string,
    size: number | null,
    reason: PreflightReason,
    format: FileFormat | null = null,
  ): PreflightItem => ({ ...base(name), size, format, supported: false, reason, vision: 'none' });
  const osFile = (name: string) =>
    name
      .replace(/\\/g, '/')
      .split('/')
      .some(
        (s, i, all) =>
          s === '__MACOSX' ||
          (s.startsWith('.') && s !== '.' && s !== '..') ||
          (i === all.length - 1 && ignorableName(s)),
      );

  /** The checks that need only the bytes in hand; duplicates and candidates come after. */
  const look = async (
    name: string,
    data: Uint8Array,
    depth: number,
    hashOut: Map<PreflightItem, string>,
  ): Promise<PreflightItem> => {
    if (osFile(name)) return refuse(name, data.byteLength, 'ignored');
    if (data.byteLength === 0) return refuse(name, 0, 'empty');
    if (data.byteLength > config.parse.maxFileBytes) return refuse(name, data.byteLength, 'tooLarge');
    let format: FileFormat;
    try {
      format = detectFormat(data, safeName(name));
    } catch (e) {
      return refuse(name, data.byteLength, e instanceof UnsupportedFormat ? e.reason : 'format');
    }
    const spec = formatSpec(format)!;
    const item: PreflightItem = {
      ...base(name),
      size: data.byteLength,
      format,
      supported: true,
      vision: VISION[format] ?? 'pictures',
    };
    if (spec.converter) item.converter = { to: spec.converter, available: office };
    if (!readable(spec)) Object.assign(item, { supported: false, reason: missingFor(spec) });
    if (spec.transcribed) item.transcribed = true;
    if (spec.container === 'archive') {
      try {
        const { members, skipped } = unpack(data, name);
        item.members = [];
        for (const m of together(members, name)) item.members.push(await look(m.path, m.data, depth + 1, hashOut));
        for (const s of skipped) item.members.push(refuse(s.name, null, s.reason));
      } catch {
        return { ...item, supported: false, reason: 'damaged' };
      }
      item.vision = item.members.some((m) => m.vision === 'pages') ? 'pages' : 'none';
      if (!item.members.some((m) => m.supported)) Object.assign(item, { supported: false, reason: 'archive' });
      return item;
    }
    if (spec.container === 'attachments' && depth === 0) {
      const { members, skipped } = openArchives(mailAttachments(data).map((a) => ({ ...a, path: a.name })));
      item.members = skipped.map((s) => refuse(s.name, null, s.reason));
      let taken = 0;
      for (const a of members) {
        const sub = await look(a.path, a.data, depth + 1, hashOut);
        if (sub.supported && sub.format === 'image' && a.data.byteLength < SMALL_PICTURE)
          item.members.push({ ...sub, supported: false, reason: 'small_picture' });
        else if (sub.supported && ++taken > config.parse.mailAttachments)
          item.members.push({ ...sub, supported: false, reason: 'tooMany' });
        else item.members.push(sub);
      }
    }
    if (format === 'pdf' && item.supported) {
      try {
        const probe = await probeIsolated(data);
        if (probe.encrypted) return { ...item, supported: false, reason: 'encrypted', vision: 'none' };
        item.vision = probe.probed && probe.textPages < probe.probed / 2 ? 'pages' : 'pictures';
      } catch {
        item.vision = 'unknown';
      }
    }
    const hash = sha256(data);
    hashOut.set(item, hash);
    return item;
  };

  const hashOf = new Map<PreflightItem, string>();
  const sent = files.slice(0, limit);
  const looked = await mapLimit(sent, 2, async (f) => {
    if (f.data) return look(f.name, f.data, 0, hashOf);
    // Described only: what the name and the size can tell.
    if (osFile(f.name)) return refuse(f.name, f.size ?? null, 'ignored');
    const size = typeof f.size === 'number' && f.size >= 0 ? f.size : null;
    if (size === 0) return refuse(f.name, 0, 'empty');
    if (size !== null && size > config.parse.maxFileBytes) return refuse(f.name, size, 'tooLarge');
    const format = formatByName(safeName(f.name));
    if (!format) return refuse(f.name, size, 'format');
    const spec = formatSpec(format)!;
    const item: PreflightItem = {
      ...base(f.name),
      size,
      format,
      supported: true,
      vision: VISION[format] ?? 'pictures',
    };
    if (spec.converter) item.converter = { to: spec.converter, available: office };
    if (!readable(spec)) Object.assign(item, { supported: false, reason: missingFor(spec) });
    if (spec.transcribed) item.transcribed = true;
    if (spec.container) item.vision = 'unknown';
    if (f.sha256 && /^[0-9a-f]{64}$/i.test(f.sha256)) hashOf.set(item, f.sha256.toLowerCase());
    return item;
  });
  items.push(...looked);
  for (const f of files.slice(limit)) items.push(refuse(f.name, f.data?.byteLength ?? f.size ?? null, 'tooMany'));

  // Duplicates: in the collection already, or earlier in this batch.
  const hashes = [...new Set(hashOf.values())];
  const existing = hashes.length
    ? await sql<{ sha256: string; id: string; document_id: string | null; title: string | null; filename: string }[]>`
        select v.sha256, v.id, v.document_id, coalesce(d.title, v.title) as title, v.filename
        from document_versions v left join documents d on d.id = v.document_id
        where v.collection_id = ${col.id} and v.sha256 = any(${hashes})`
    : [];
  const readableIds = await readableVersions(
    viewer,
    existing.map((e) => e.id),
  );
  const removed = hashes.length
    ? new Set(
        (
          await sql<
            { sha256: string }[]
          >`select sha256 from removed_files where collection_id = ${col.id} and sha256 = any(${hashes})`
        ).map((r) => r.sha256),
      )
    : new Set<string>();
  const byHash = new Map(existing.map((e) => [e.sha256, e]));
  const trashed = new Map(
    (hashes.length
      ? await sql<{ sha256: string; trash_id: string; title: string; audience_id: string; level: number }[]>`
          select distinct on (f.sha256) f.sha256, t.id as trash_id, t.title, t.audience_id, t.level
          from trashed_files f join trashed_sources t on t.id = f.trash_id
          where t.collection_id = ${col.id} and f.sha256 = any(${hashes}) order by f.sha256, t.trashed_at desc`
      : []
    )
      .filter((r) => canSee(viewer, { required_audiences: [r.audience_id], level: r.level }))
      .map((r) => [r.sha256, { trash_id: r.trash_id, title: r.title }]),
  );
  // Candidates for a new version: sources in the collection whose file name or title has the same stem.
  // Of those the person may read; for one who may only hand files in, of their own.
  const known = await sql<{ document_id: string; title: string; filename: string }[]>`
    select distinct on (d.id) d.id as document_id, d.title, v.filename
    from documents d join document_versions v on v.document_id = d.id
    where d.collection_id = ${col.id} and d.audience_id = any(${viewer.audiences}::text[]) and d.level <= ${viewer.clearance}
      ${
        o.handIn
          ? sql`and not exists (select 1 from document_versions o where o.document_id = d.id and o.uploaded_by is distinct from ${viewer.userId})`
          : sql``
      }
    order by d.id, v.created_at desc limit 20000`;
  const stems = new Map<string, (typeof known)[number]>();
  for (const k of known)
    for (const s of [nameStem(k.filename), nameStem(k.title)]) if (s.length >= 3 && !stems.has(s)) stems.set(s, k);

  const settle = (item: PreflightItem) => {
    const hash = hashOf.get(item);
    if (hash) {
      const dup = byHash.get(hash);
      if (dup)
        item.duplicate = readableIds.has(dup.id)
          ? { version_id: dup.id, source_id: dup.document_id, title: dup.title, filename: dup.filename }
          : { source_id: null, title: null, filename: item.name };
      else if (firstOf.has(hash)) {
        const first = firstOf.get(hash)!;
        item.repeated_in_batch = { name: first.name, ...(first.path ? { path: first.path } : {}) };
      } else firstOf.set(hash, item);
      if (removed.has(hash)) item.previously_removed = true;
      if (!item.duplicate && trashed.has(hash)) item.in_trash = trashed.get(hash);
    }
    if (item.supported && !item.duplicate && !item.members) {
      const k = stems.get(nameStem(item.name));
      if (k) item.new_version_of = { source_id: k.document_id, title: k.title, filename: k.filename };
    }
    for (const m of item.members ?? []) settle(m);
  };
  for (const item of items) settle(item);

  const flat = items.flatMap((i) => (i.members?.length ? i.members : [i]));
  return {
    collection: {
      id: col.id,
      name: col.name,
      readers: { audience_id: col.audience_id, name: col.audience, everyone: col.principals.includes('all') },
      level: col.level,
    },
    items,
    totals: {
      files: flat.length,
      bytes: flat.reduce((n, i) => n + (i.size ?? 0), 0),
      supported: flat.filter((i) => i.supported).length,
      unsupported: flat.filter((i) => !i.supported).length,
      duplicates: flat.filter((i) => i.duplicate || i.repeated_in_batch !== undefined).length,
      new_versions: flat.filter((i) => i.new_version_of).length,
      vision_pages: flat.filter((i) => i.supported && i.vision === 'pages').length,
    },
    vision_available: vision,
    limits: {
      max_file_bytes: config.parse.maxFileBytes,
      files_per_check: limit,
      archive_files: config.parse.archiveFiles,
      archive_ratio: config.parse.archiveRatio,
      max_unpacked_bytes: config.parse.maxUnpackedBytes,
      mail_attachments: config.parse.mailAttachments,
    },
    policy: { publish: col.ai_publish ?? (await aiPublish()), publish_from: col.ai_publish ? 'collection' : 'global' },
  };
}
