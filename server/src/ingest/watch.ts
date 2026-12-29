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
import { closeSync, constants, openSync, readFileSync } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { config } from '../config.ts';
import { sql } from '../db.ts';
import { acceptedName } from '../parse/registry.ts';
import { UnsupportedFormat } from '../parse/types.ts';
import { sleep } from '../util/concurrency.ts';
import { errorMessage, log } from '../util/log.ts';
import { holdsOthers, isPart, Shelf, shownIn, wholeOf } from './pack.ts';
import { readsOf, wholeBytes } from './together.ts';
import { registerUpload } from './upload.ts';

const MAX_DEPTH = 6;
const PICTURE = /\.(?:png|jpe?g|webp|gif|bmp|avif|svg)$/i;
/** Hidden files, office lock files, and downloads still in progress. */
export const ignorable = (name: string) =>
  /^(?:\.|~\$|~)|\.(?:tmp|part|crdownload|download|swp|lock)$|^(?:Thumbs\.db|desktop\.ini)$/i.test(name);

/** A picture beside notes waits this long: the note that shows it may still be on its way. */
const PICTURE_WAITS = 60_000;

interface Seen {
  /** Size and modification time at the last look, and those of what is part of it. */
  stamp: string;
  /** Taken in (or refused) at this stamp: nothing to do until the file changes. */
  settled: boolean;
  /** When it was first seen so. */
  since: number;
}

/** A file as it lies in the folder; what is in it is read when it is asked for. */
class Lying {
  readonly name: string;
  constructor(
    /** Where it lies among the files of its collection. */
    readonly path: string,
    readonly full: string,
    readonly size: number,
    readonly stamp: string,
  ) {
    this.name = full.split(/[\\/]/).pop()!;
  }

  /** Opened without following a link put in its place, as every file of the folder is. */
  get data(): Uint8Array {
    const fd = openSync(this.full, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      return new Uint8Array(readFileSync(fd));
    } finally {
      closeSync(fd);
    }
  }
}

/** What a note, a page or a paper is made of besides itself (ingest/pack.ts), as it was read last. */
interface Made {
  parts: Lying[];
  /** The pictures it shows by name: one that comes later makes it another file. */
  shows: Set<string>;
}

export class Inbox {
  private readonly seen = new Map<string, Seen>();
  private readonly unknownFolders = new Set<string>();
  private readonly made = new Map<string, Made>();
  private stopped = false;

  constructor(
    private readonly dir: string,
    private readonly defaultCollectionId: string,
    private readonly intervalMs = 5000,
    private readonly pictureWaits = PICTURE_WAITS,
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
    const loose: Lying[] = [];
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
        const files: Lying[] = [];
        await this.walk(path, path, 1, files);
        await this.take(files, collectionId, present, taken);
      } else if (entry.isFile()) await this.look(this.dir, path, loose);
    }
    await this.take(loose, this.defaultCollectionId, present, taken);
    for (const path of this.seen.keys()) if (!present.has(path)) this.seen.delete(path);
    for (const path of this.made.keys()) if (!present.has(path)) this.made.delete(path);
    return taken;
  }

  private async walk(root: string, dir: string, depth: number, files: Lying[]): Promise<void> {
    if (depth > MAX_DEPTH) return;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (ignorable(entry.name)) continue;
      const path = join(dir, entry.name);
      // Links are not followed: a link could lead out of the folder, or out of its collection.
      if (entry.isDirectory()) await this.walk(root, path, depth + 1, files);
      else if (entry.isFile()) await this.look(root, path, files);
    }
  }

  private async look(root: string, path: string, files: Lying[]): Promise<void> {
    const st = await lstat(path).catch(() => undefined);
    if (st?.isFile())
      files.push(new Lying(relative(root, path).replaceAll('\\', '/'), path, st.size, `${st.size}:${st.mtimeMs}`));
  }

  /** The files of one collection: those others may belong into first, then the rest, but for what became part of one. */
  private async take(files: Lying[], collectionId: string, present: Set<string>, taken: string[]): Promise<void> {
    for (const f of files) present.add(f.full);
    const shelf = new Shelf(files);
    const now = new Map(files.map((f) => [f.full, f.stamp]));
    const holders = files.filter((f) => holdsOthers(f.path));
    const come = new Set(files.filter((f) => !this.seen.has(f.full)).map((f) => f.name.normalize('NFC').toLowerCase()));
    for (const f of holders) {
      const made = this.made.get(f.full);
      // A picture it shows, which was not there when it was read.
      if (made && [...made.shows].some((name) => come.has(name))) this.seen.delete(f.full);
      const stamp = [f.stamp, ...(made?.parts.map((p) => now.get(p.full) ?? '') ?? [])].join('|');
      await this.consider(f, stamp, collectionId, taken, shelf);
    }
    const parts = new Set(holders.flatMap((f) => this.made.get(f.full)?.parts.map((p) => p.full) ?? []));
    for (const f of files) {
      if (holdsOthers(f.path)) continue;
      if (parts.has(f.full)) this.seen.set(f.full, { stamp: f.stamp, settled: true, since: Date.now() });
      else await this.consider(f, f.stamp, collectionId, taken, holders.length ? shelf : undefined);
    }
  }

  private async consider(
    file: Lying,
    stamp: string,
    collectionId: string,
    taken: string[],
    shelf: Shelf<Lying> | undefined,
  ): Promise<void> {
    const path = file.full;
    const before = this.seen.get(path);
    if (before?.stamp === stamp && before.settled) return;
    // A file is taken only when it looked the same on two visits: one still being copied keeps changing.
    if (before?.stamp !== stamp) {
      this.seen.set(path, { stamp, settled: false, since: Date.now() });
      return;
    }
    const holds = holdsOthers(file.path);
    if (shelf && !holds && PICTURE.test(file.name) && Date.now() - before.since < this.pictureWaits) return;
    this.seen.set(path, { ...before, settled: true });
    const name = relative(this.dir, path);
    if (file.size === 0) return;
    // A file under a name no format comes under is not read at all (parse/registry.ts): a video, a program.
    if (!acceptedName(file.name)) {
      log.info('inbox: not a format taken in, skipped', { file: name });
      return;
    }
    if (file.size > config.parse.maxFileBytes) {
      log.warn('inbox: file too large, skipped', { file: name, bytes: file.size });
      return;
    }
    try {
      // The file read is the one looked at: opened without following a link put in its place since, and read through
      // the same handle. A folder many people drop files in must not hand over a file of the server's by a link.
      const fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      let data: Uint8Array;
      try {
        const now = await fh.stat();
        if (!now.isFile() || `${now.size}:${now.mtimeMs}` !== file.stamp) {
          this.seen.delete(path);
          return;
        }
        data = new Uint8Array(await fh.readFile());
      } finally {
        await fh.close();
      }
      if (data.byteLength > config.parse.maxFileBytes) return;
      if (shelf && holds) {
        const reads = readsOf<Lying>();
        const small = {
          ...reads,
          textOf: (f: Lying) => (f.size > config.parse.maxFileBytes ? undefined : reads.textOf(f)),
        };
        if (isPart(file, shelf, small)) return;
        const whole = wholeOf(file, shelf, small);
        const parts = whole?.used ?? [];
        this.made.set(path, { parts, shows: shownIn(reads.textOf(file) ?? '') });
        this.seen.set(path, { ...before, stamp: [file.stamp, ...parts.map((p) => p.stamp)].join('|'), settled: true });
        if (whole) data = wholeBytes(whole);
      }
      // Names on macOS volumes are decomposed (NFD): the version's name is composed, the intake record keeps the name as found.
      const r = await registerUpload({
        collectionId,
        filename: file.name,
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
