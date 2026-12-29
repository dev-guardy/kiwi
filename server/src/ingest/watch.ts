/**
 * The inbox: a folder that is read for you.
 *
 * Point WATCH_DIR at the shared folder where people already keep their regulations.
 * A file saved there is taken in as if it had been uploaded; when a newer edition of
 * the same document appears, the pages written from it are amended. Files are only
 * read, never moved, renamed or deleted: the folder stays the owner's.
 *
 * Layout decides who may read what, and nothing here widens it:
 *   WATCH_DIR/규정.pdf            → the default collection
 *   WATCH_DIR/<collection>/…      → the collection with exactly that name
 * A subfolder that names no collection is ignored. A collection is created by an
 * administrator, who chooses its readers; a folder name must not be able to do that.
 *
 * The folder is polled, not subscribed to: file-system events are unreliable on the
 * network mounts such folders usually are.
 */
import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { config } from '../config.ts';
import { sql } from '../db.ts';
import { acceptedName } from '../parse/registry.ts';
import { UnsupportedFormat } from '../parse/types.ts';
import { sleep } from '../util/concurrency.ts';
import { errorMessage, log } from '../util/log.ts';
import { registerUpload } from './upload.ts';

const MAX_DEPTH = 6;
/** Hidden files, office lock files, and downloads still in progress. */
export const ignorable = (name: string) =>
  /^(?:\.|~\$|~)|\.(?:tmp|part|crdownload|download|swp|lock)$|^(?:Thumbs\.db|desktop\.ini)$/i.test(name);

interface Seen {
  /** Size and modification time at the last look. */
  stamp: string;
  /** Taken in (or refused) at this stamp: nothing to do until the file changes. */
  settled: boolean;
}

export class Inbox {
  private readonly seen = new Map<string, Seen>();
  private readonly unknownFolders = new Set<string>();
  private stopped = false;

  constructor(
    private readonly dir: string,
    private readonly defaultCollectionId: string,
    private readonly intervalMs = 5000,
  ) {}

  stop(): void {
    this.stopped = true;
  }

  async run(): Promise<void> {
    log.info('inbox watching', { dir: this.dir });
    while (!this.stopped) {
      try {
        await this.scan();
      } catch (e) {
        log.warn('inbox scan failed', { error: errorMessage(e) });
      }
      for (let waited = 0; waited < this.intervalMs && !this.stopped; waited += 250) await sleep(250);
    }
  }

  /** One pass over the folder. Returns the files taken in. */
  async scan(): Promise<string[]> {
    const collections = new Map(
      (await sql<{ id: string; name: string }[]>`select id, name from collections where kind = 'shared'`).map((c) => [
        c.name.normalize('NFC'),
        c.id,
      ]),
    );
    const taken: string[] = [];
    const present = new Set<string>();
    const top = await readdir(this.dir, { withFileTypes: true });
    for (const entry of top) {
      if (ignorable(entry.name)) continue;
      const path = join(this.dir, entry.name);
      if (entry.isDirectory()) {
        const collectionId = collections.get(entry.name.normalize('NFC'));
        if (!collectionId) {
          if (!this.unknownFolders.has(entry.name)) {
            this.unknownFolders.add(entry.name);
            log.warn('inbox: folder names no collection, ignored', { folder: entry.name });
          }
          continue;
        }
        this.unknownFolders.delete(entry.name);
        await this.walk(path, collectionId, 1, present, taken);
      } else if (entry.isFile()) await this.consider(path, this.defaultCollectionId, present, taken);
    }
    for (const path of this.seen.keys()) if (!present.has(path)) this.seen.delete(path);
    return taken;
  }

  private async walk(
    dir: string,
    collectionId: string,
    depth: number,
    present: Set<string>,
    taken: string[],
  ): Promise<void> {
    if (depth > MAX_DEPTH) return;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (ignorable(entry.name)) continue;
      const path = join(dir, entry.name);
      // Links are not followed: a link could lead out of the folder, or out of its collection.
      if (entry.isDirectory()) await this.walk(path, collectionId, depth + 1, present, taken);
      else if (entry.isFile()) await this.consider(path, collectionId, present, taken);
    }
  }

  private async consider(path: string, collectionId: string, present: Set<string>, taken: string[]): Promise<void> {
    const st = await lstat(path).catch(() => undefined);
    if (!st?.isFile()) return;
    present.add(path);
    const stamp = `${st.size}:${st.mtimeMs}`;
    const before = this.seen.get(path);
    if (before?.stamp === stamp && before.settled) return;
    // A file is taken only when it looked the same on two visits: one still being copied keeps changing.
    if (before?.stamp !== stamp) {
      this.seen.set(path, { stamp, settled: false });
      return;
    }
    this.seen.set(path, { stamp, settled: true });
    const name = relative(this.dir, path);
    if (st.size === 0) return;
    // A file under a name no format comes under is not read at all (parse/registry.ts): a video, a program.
    if (!acceptedName(path.split(/[\\/]/).pop()!)) {
      log.info('inbox: not a format taken in, skipped', { file: name });
      return;
    }
    if (st.size > config.parse.maxFileBytes) {
      log.warn('inbox: file too large, skipped', { file: name, bytes: st.size });
      return;
    }
    try {
      // The file read is the one looked at: opened without following a link put in its place since, and read through
      // the same handle. A folder many people drop files in must not hand over a file of the server's by a link.
      const fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      let data: Uint8Array;
      try {
        const now = await fh.stat();
        if (!now.isFile() || `${now.size}:${now.mtimeMs}` !== stamp) {
          this.seen.delete(path);
          return;
        }
        data = new Uint8Array(await fh.readFile());
      } finally {
        await fh.close();
      }
      if (data.byteLength > config.parse.maxFileBytes) return;
      // Names on macOS volumes are decomposed (NFD): the version's name is composed, the intake record keeps the name as found.
      const r = await registerUpload({
        collectionId,
        filename: path.split(/[\\/]/).pop()!,
        data,
        unattended: true,
        source: name,
      });
      if (r.removed) log.info('inbox: removed earlier on purpose, not taken in again', { file: name });
      else if (!r.duplicate) {
        taken.push(name);
        log.info('inbox: file taken in', { file: name, version: r.versionId });
      }
      if (r.members?.length) {
        log.info('inbox: files taken out of it', {
          file: name,
          taken: r.members.filter((m) => m.ok && !m.duplicate).length,
          skipped: r.members.filter((m) => !m.ok).map((m) => `${m.filename}: ${m.error}`),
        });
      }
    } catch (e) {
      if (e instanceof UnsupportedFormat)
        log.info('inbox: not a supported format, skipped', { file: name, reason: e.reason });
      else if ((e as NodeJS.ErrnoException).code === 'ELOOP')
        log.warn('inbox: a link put in place of a file, not followed', { file: name });
      else {
        // Unreadable for now (locked, permissions): look again on the next pass.
        this.seen.delete(path);
        log.warn('inbox: could not take file', { file: name, error: errorMessage(e) });
      }
    }
  }
}
