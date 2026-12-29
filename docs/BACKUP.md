# Backup, restore and export

An installation holds three kinds of data:

| What | Where | In a backup |
| --- | --- | --- |
| **The database** | PostgreSQL (`pg` volume) | **Yes.** The source of truth: sources and their versions and passages, pages and every revision, proposals, people, groups, read rights, settings, usage counts, the cache of embeddings |
| **Stored files** | `DATA_DIR` (`data` volume): `files/` originals, `media/` pictures taken out of them, `thumbs/` thumbnails | **Yes**, except thumbnails, which are made again when first shown |
| **The search index** | OpenSearch (`os` volume) | **No.** Everything in it is made from the database; `cli reindex --drop` makes it again, from cached embeddings, without asking the embedding model again |

Keep your `.env` too, separately. It is not in the backup because it holds secrets, but a restore
needs the same `POSTGRES_PASSWORD` and the same model settings.

**A backup is as confidential as everything in the wiki.** It holds every source of every
collection, whoever may read it, and every account's password hash. Store it encrypted, where only
the people who run the installation can reach it.

## Backing up

From the folder that holds `compose.yaml`, while the wiki runs:

```bash
scripts/backup.sh /backups
```

This writes `/backups/kiwi-backup-<UTC time>/`:

| File | What it is |
| --- | --- |
| `database.dump` | `pg_dump` custom format |
| `files.tar.gz` | The stored files |
| `about.txt` | When it was made, from which database, and its migrations |
| `SHA256SUMS` | Checksums of the three |

The backup is written under a `.partial` name and renamed only when complete.

How it works:

- **PostgreSQL tools.** They run inside the stack's `postgres` service, so their version always
  matches the server's.
- **Order.** The database is taken first and the files second. A file added in between is then in
  the backup without a row, which is harmless. The other order could leave a row whose file is
  missing.
- **Development setup.** Use the development database, and files from a folder on this machine:

  ```bash
  COMPOSE_FILE=compose.dev.yaml scripts/backup.sh --data-dir data /backups
  ```

  `PGDATABASE` and `PGUSER` name another database or role (default `kiwi`).

Run it on a schedule. For example, a nightly cron entry, keeping 14 days:

```cron
15 3 * * *  cd /opt/kiwi && scripts/backup.sh /backups && find /backups -maxdepth 1 -name 'kiwi-backup-*' -mtime +14 -exec rm -r {} +
```

## Restoring

Restore into a **new installation**: the same release or a newer one, set up as in
[DEPLOY.md](DEPLOY.md), started once and with no files uploaded. Then, from its folder:

```bash
scripts/restore.sh --yes /backups/kiwi-backup-20261208T031500Z
```

In order, stopping at the first thing that fails:

1. **The backup is checked against its checksums.** A damaged or incomplete one is refused, and
   nothing changes.
2. **The files need an empty place.** The `data` volume must be empty. The script never overwrites
   or removes a stored file.
3. **Writers are stopped.** `api`, `worker` and `web` are stopped.
4. **The database is replaced.** It is dropped, created empty, and the dump loaded in one
   transaction. That is why `--yes` is required.
5. **The files are unpacked.**
6. **The search index is rebuilt** (`cli reindex --drop`) and the stack started again.

Then check it:

```bash
docker compose exec api kiwi cli check
```

People sign in with the accounts and passwords they had when the backup was taken. A backup from an
older release is brought up to date by the migrations the API applies when it starts. One from a
newer release than the one restoring it is reported by `cli check` ("the database has migrations
this release does not know").

In development, `--data-dir <empty folder>` restores the files to a folder on this machine. The
script then prints the commands that rebuild the index and check, instead of running them.

## A restore drill

A backup that has never been restored is a hope. `scripts/restore-drill.sh` rehearses the whole
cycle on the development stack, on throwaway databases and folders, and removes everything it made
when it finishes:

1. It takes in the demo corpus (`examples/demo/files`) through the real pipeline: read, linked and
   indexed. No model is used, so no pages are written.
2. It backs that up with `scripts/backup.sh`.
3. It confirms that a damaged backup, a folder that is not empty, and a missing `--yes` are all
   refused without changing anything.
4. It restores into a second database and folder, and rebuilds the index under its own prefix.
5. It compares the two:
   - row counts;
   - digests of every passage's text, every version's file reference and every password hash;
   - the files' checksums;
   - the search index: passages indexed, and hits for one word.

The run on 2026-12-08, against the development stack (PostgreSQL 17.11, OpenSearch 3.10.1):

```text
== 1. a wiki to back up
documents=17  versions=18  passages=129  tasks=88  users=1  collections=1  migrations=32
files=20  indexed_passages=125  hits=26
== 2. backup
628K in kiwi-backup-20261207T155509Z
== 3. refusals
refused, nothing changed: a damaged backup
refused, nothing changed: a folder that is not empty
refused, nothing changed: no --yes
== 4. restore into a new database and folder
reindexed 17 documents, 0 articles, 0 threads
== 5. comparison
PASS: database, files and search index came back identical
```

The drill uses the development setup. Restoring into a Docker deployment takes the same steps
through the `api` service. That path was not rehearsed here: do it once on a spare machine before
you need it.

## Export: what one person may read

A backup is for the operator, and it holds everything. An **export** is for a person: everything
they may read, in open formats, to take elsewhere or to keep. Signed in, it is one click away:
**Export pages (ZIP)** in the account menu. The same archive can be asked for by address, narrowed
to collections, or made on the server for a given person:

```bash
# Signed in, in the browser:
https://wiki.example.com/api/export
https://wiki.example.com/api/export?collection=col_…&collection=col_…   # pages from these collections
https://wiki.example.com/api/export?originals=1                         # administrators: the original files too

# On the server, as a given person (written inside the container, then copied out):
docker compose exec api kiwi cli export --as <login> --out /tmp/export.zip
docker compose cp api:/tmp/export.zip ./export.zip
# In development:
pnpm --filter @kiwi/server cli export --as <login> [--collection <id>]… [--originals] [--out file]
```

The ZIP holds:

- **`pages/<id>-<slug>.md`**: every page the person may read, the fullest variant of each, as Markdown.
  Each file is what the page's own Markdown address (`/a/<id>.md`) gives that person, made by the
  same code ([API.md](API.md#a-page-as-data)).
  - Front matter gives the page's stable id, title, kind, address, language, as-of date, revision
    and when it last changed.
  - Its sources are listed with their title, version, date and address, and the passages cited, each
    with its label, version and address.
  - Citations become footnotes that link to the passage in the wiki. Links to other pages become
    links between the exported files when the target is in the export too, and otherwise keep the
    page's address in the wiki.
- **`originals/<collection>/…`** (administrators who ask for them): the original files of the
  collections they may read.
- **`manifest.json`**: what is in the archive, for whom it was made and when. For each page it gives
  what the front matter does not: its state, its collections and the sources it was written from.
  It says whether the export is complete and lists any original that was missing from storage.

The same read rule applies as everywhere else. A member never receives a page, passage or file
made from a source they may not read, and a guest receives nothing. Proposals that were never
published are not included.

The export is streamed, and its size is capped by `EXPORT_MAX_MB` (2048 by default, counted before
compression). One that would be larger is refused before it starts. One that grows past the cap
while being written stops there and says so in its manifest.
