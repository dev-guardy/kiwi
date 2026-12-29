import { audienceFor } from '../auth/groups.ts';
import { config } from '../config.ts';
import { words } from '../content/index.ts';
import { sql } from '../db.ts';
import { openArchives, safeName, type Unpacked, unpack } from '../parse/archive.ts';
import { detectFormat, type FileFormat } from '../parse/index.ts';
import { mailAttachments } from '../parse/mail.ts';
import { formatSpec, sniffedMime } from '../parse/registry.ts';
import { UnsupportedFormat } from '../parse/types.ts';
import { putFile, storageKeyFor } from '../storage.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND } from '../tasks/schedule.ts';
import { randomId, sha256 } from '../util/ids.ts';
import { errorMessage } from '../util/log.ts';
import { together } from './together.ts';

/** One file taken out of an archive or a mail, and what became of it. */
export interface MemberResult {
  filename: string;
  ok: boolean;
  duplicate?: boolean;
  versionId?: string;
  removed?: boolean;
  /** Why it was not taken in, in the content language. */
  error?: string;
  /** The machine reason, as `UnsupportedFormat.reason` or `tooLarge`, `tooMany`, `nested`. */
  reason?: string;
}

export interface UploadResult {
  versionId: string;
  duplicate: boolean;
  /** The file was removed on purpose earlier and is not taken in again by itself. */
  removed?: boolean;
  /**
   * For a ZIP, the documents in it; for a mail, its attachments. Each is an upload of its own.
   * For a ZIP, `versionId` is that of its first document taken in, and `duplicate` says
   * whether every one of them was there already.
   */
  members?: MemberResult[];
}

interface UploadInput {
  collectionId: string;
  filename: string;
  data: Uint8Array;
  userId?: string;
  /** Taken from the watched folder, not handed in by a person. */
  unattended?: boolean;
  /**
   * Handed in by someone who may only hand files in (settings.ts, 'unsorted'), not arrange the drive: it does not join
   * a source someone else brought as a new edition of it (link-task.ts).
   */
  handIn?: boolean;
  /** Handed in through the platform acting for its user (the service token, api/app.ts). */
  platform?: boolean;
  /** Taken back out of the trash (drive/trash.ts): the trashed source it was. */
  restoredFrom?: string;
  /** The media type the file was sent with, if any: kept as it was told, never trusted. */
  mime?: string;
  /** For the watched folder: the file's path there, relative to the folder. */
  source?: string;
  /** For a document out of an archive or a mail: what it came out of, and its path inside. */
  container?: { kind: 'archive' | 'mail'; filename: string; sha256: string; path?: string };
  /** For a page collected from the web (web/intake.ts): how it was fetched. `source` is then its canonical address. */
  web?: WebIntake;
  /** The source a new version belongs to, when its identity is already known (a web page's address); linking files it there. */
  documentId?: string;
  /**
   * Where it was put when it was handed in (a folder of the same collection; null with `filedBy`: the collection
   * itself), and whose that placement is. The source it becomes lies there (link-task.ts). With neither, the source
   * waits to be filed (drive/librarian.ts).
   */
  folderId?: string | null;
  filedBy?: 'agent' | 'person';
  /** Security groups the source it starts is marked with (drive/security.ts): from the folder it was dropped in, or kept in the trash. */
  security?: string[];
  /** The source it starts is worked from and not shown (auth/acl.ts, keptAudience). */
  keptBack?: boolean;
  /**
   * For a web page whose content went back to that of an earlier version of its source
   * (A → B → A): that version. The bytes are taken in again as an edition of their own, so the
   * source's current edition says what the page says now; the stored file is shared.
   */
  sameAs?: string;
}

/** How a version collected from the web was fetched: the address asked for, where it ended, and what the server said. */
export interface WebIntake {
  url: string;
  final_url: string;
  fetched_at: string;
  status: number;
  etag: string | null;
  last_modified: string | null;
  content_type: string | null;
}

/**
 * What a file was when it was taken in (document_versions.intake), kept as it was: the
 * database refuses to change it, and reading the file again does not touch it.
 */
export interface Intake {
  /** The name as it came, not normalised (macOS sends decomposed Hangul). */
  filename: string;
  bytes: number;
  sha256: string;
  received_at: string;
  /**
   * How it came: uploaded by a person, through the platform for its user, found in the watched folder, taken out of an
   * archive or a mail, or collected from the web.
   */
  via: 'upload' | 'platform' | 'watch' | 'archive' | 'mail' | 'web';
  uploaded_by: string | null;
  /** Handed in by someone who may only hand files in (UploadInput.handIn). */
  hand_in?: true;
  /** Taken back out of the trash by a person (UploadInput.restoredFrom). */
  restored_from?: string;
  source?: string;
  container?: UploadInput['container'];
  /** For via 'web': the fetch, as WebIntake says. The server's Last-Modified is kept as it said; it is not the date the source changed. */
  url?: string;
  final_url?: string;
  fetched_at?: string;
  status?: number;
  etag?: string | null;
  last_modified?: string | null;
  content_type?: string | null;
  /** Taken in again: the earlier version with the same bytes (a web page that went back to them). */
  same_as?: string;
  /** The media type its bytes were recognised as, and the one it was sent with. */
  mime: string;
  declared_mime?: string;
  format: FileFormat;
}

/**
 * Accept a file into a collection. The bytes are stored unmodified and addressed
 * by their hash; everything else is derived later and can be rebuilt from them.
 *
 * An archive of documents is not one document: each document in it, or in an archive in
 * it, is taken in as an upload of its own (parse/archive.ts says how safely). A mail is a
 * document, and each of its attachments is taken in beside it.
 */
export async function registerUpload(input: UploadInput): Promise<UploadResult> {
  const format = detectFormat(input.data, input.filename);
  const spec = formatSpec(format)!;
  if (spec.container === 'archive') return registerArchive(input);
  const own = await registerOne(input, format);
  if (spec.container === 'attachments' && !own.duplicate && !own.removed) {
    const members = await registerAttachments(input);
    if (members.length) own.members = members;
  }
  return own;
}

async function registerOne(input: UploadInput, format: FileFormat): Promise<UploadResult> {
  const hash = sha256(input.data);
  const existing = await sql<{ id: string }[]>`
    select id from document_versions where collection_id = ${input.collectionId} and sha256 = ${hash} order by created_at`;
  // The same bytes are taken in once, unless they come back as content a source had before (sameAs names that version).
  const back = !!input.sameAs && existing.some((e) => e.id === input.sameAs);
  if (existing.length && !back) return { versionId: existing[0]!.id, duplicate: true };
  // Someone removed this very file. A folder that still holds it does not bring it back; a person uploading it does.
  if (input.unattended) {
    const [gone] =
      await sql`select 1 from removed_files where collection_id = ${input.collectionId} and sha256 = ${hash}`;
    if (gone) return { versionId: '', duplicate: true, removed: true };
  } else await sql`delete from removed_files where collection_id = ${input.collectionId} and sha256 = ${hash}`;

  const key = storageKeyFor(hash, format);
  await putFile(key, input.data);
  const id = randomId('ver');
  const intake: Intake = {
    filename: input.filename,
    bytes: input.data.byteLength,
    sha256: hash,
    received_at: new Date().toISOString(),
    via:
      input.container?.kind ??
      (input.web ? 'web' : input.unattended ? 'watch' : input.platform ? 'platform' : 'upload'),
    uploaded_by: input.userId ?? null,
    ...(input.handIn ? { hand_in: true as const } : {}),
    ...(input.restoredFrom ? { restored_from: input.restoredFrom } : {}),
    ...(input.source ? { source: input.source } : {}),
    ...(input.container ? { container: input.container } : {}),
    ...(input.web ?? {}),
    ...(back ? { same_as: input.sameAs } : {}),
    mime: sniffedMime(input.data, format),
    ...(input.mime ? { declared_mime: input.mime.slice(0, 200) } : {}),
    format,
  };
  await sql.begin(async (tx) => {
    await tx`
      insert into document_versions (id, collection_id, filename, format, bytes, sha256, storage_key, uploaded_by, intake, document_id, folder_id, filed_by, security, original_open)
      values (${id}, ${input.collectionId}, ${safeName(input.filename)}, ${format}, ${input.data.byteLength}, ${hash}, ${key}, ${input.userId ?? null}, ${tx.json(intake as never)},
              ${input.documentId ?? null},
              -- A folder of this collection, or none: never one of another collection.
              (select f.id from folders f where f.id = ${input.folderId ?? null} and f.collection_id = ${input.collectionId}),
              ${input.filedBy ?? (input.folderId && !input.security ? 'person' : null)}, ${input.security ?? []}, ${!input.keptBack})`;
    // The audience it will have is there before it is a source: whoever hands it in holds it by the time it is one.
    if (input.keptBack) await audienceFor(tx, input.collectionId, input.security ?? [], { by: input.userId ?? null });
    await enqueue('parse', id, { versionId: id }, { priority: BAND.parse, scope: input.collectionId }, tx);
  });
  return { versionId: id, duplicate: false };
}

/** A picture attached this small is a signature's logo or an icon, not a document. */
const SMALL_PICTURE = 20 * 1024;

/** What is attached to a mail; the documents of an archive among it, each on its own. */
async function registerAttachments(input: UploadInput, depth = 1): Promise<MemberResult[]> {
  const files = openArchives(mailAttachments(input.data).map((f) => ({ ...f, path: f.name })));
  return [
    ...(await registerMembers(input, 'mail', files.members, config.parse.mailAttachments, depth)),
    ...leftOut(files.skipped),
  ];
}

const leftOut = (skipped: Unpacked['skipped']): MemberResult[] =>
  skipped.map((s) => ({ filename: safeName(s.name), ok: false, error: s.why, reason: s.reason }));

/** A mail attached to a mail in an archive: as deep as mails are followed for what is attached to them. */
const MAIL_DEPTH = 3;

async function registerMembers(
  input: UploadInput,
  kind: 'archive' | 'mail',
  files: Array<{ name: string; data: Uint8Array; path?: string }>,
  limit: number,
  depth = 1,
): Promise<MemberResult[]> {
  const out: MemberResult[] = [];
  let taken = 0;
  const from = { kind, filename: input.filename, sha256: sha256(input.data) };
  for (const f of files) {
    const filename = safeName(f.name);
    if (taken >= limit) {
      out.push({ filename, ok: false, error: words.parse.archiveTooMany(limit), reason: 'tooMany' });
      continue;
    }
    if (f.data.byteLength > config.parse.maxFileBytes) {
      out.push({
        filename,
        ok: false,
        error: words.parse.fileTooLarge(Math.round(config.parse.maxFileBytes / 1024 / 1024)),
        reason: 'tooLarge',
      });
      continue;
    }
    try {
      const format = detectFormat(f.data, filename);
      if (format === 'image' && f.data.byteLength < SMALL_PICTURE) continue;
      const r = await registerOne(
        { ...input, filename, data: f.data, mime: undefined, container: { ...from, path: f.path ?? f.name } },
        format,
      );
      taken++;
      out.push({
        filename,
        ok: true,
        duplicate: r.duplicate,
        versionId: r.versionId || undefined,
        ...(r.removed ? { removed: true } : {}),
      });
      if (formatSpec(format)!.container === 'attachments' && !r.duplicate && !r.removed && depth < MAIL_DEPTH)
        out.push(...(await registerAttachments({ ...input, filename, data: f.data }, depth + 1)));
    } catch (e) {
      out.push({
        filename,
        ok: false,
        error: errorMessage(e),
        ...(e instanceof UnsupportedFormat ? { reason: e.reason } : {}),
      });
    }
  }
  return out;
}

async function registerArchive(input: UploadInput): Promise<UploadResult> {
  const { members, skipped } = unpack(input.data, input.filename);
  const results = await registerMembers(input, 'archive', together(members, input.filename), config.parse.archiveFiles);
  results.push(...leftOut(skipped));
  const taken = results.filter((r) => r.ok && r.versionId);
  if (!taken.length) {
    if (results.some((r) => r.removed)) return { versionId: '', duplicate: true, removed: true, members: results };
    throw new UnsupportedFormat('archive', words.parse.zipNotDocument);
  }
  return { versionId: taken[0]!.versionId!, duplicate: taken.every((r) => r.duplicate), members: results };
}
