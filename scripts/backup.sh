#!/usr/bin/env bash
# Back up an KiWi installation: its database and its stored files.
#
#   scripts/backup.sh <folder>                       the Docker deployment (compose.yaml)
#   scripts/backup.sh --data-dir <path> <folder>     files from a folder on this machine instead
#
# Run it from the folder that holds the stack's compose file. Writes
#
#   <folder>/kiwi-backup-<UTC time>/
#     database.dump   the whole database (pg_dump custom format): sources, pages and their
#                     revisions, proposals, people, groups, settings, usage, cached embeddings
#     files.tar.gz    the stored files: originals (files/) and the pictures taken out of them
#                     (media/). Thumbnails are left out; they are made again when first shown.
#     about.txt       when, from which database and server, and the migrations it had
#     SHA256SUMS      checksums of the three; scripts/restore.sh checks them before it changes anything
#
# The search index is not backed up. Everything in it is made from the database, and
# `cli reindex --drop` makes it again; embeddings are cached in the database, so that does not ask
# the embedding model again for passages it has already seen. Keep your .env as well: it is not
# part of the backup, because it holds secrets.
#
# The PostgreSQL tools run inside the stack's own `postgres` service, so their version is the
# server's whatever is installed here. Which stack is the one docker compose finds: compose.yaml in
# this folder, or COMPOSE_FILE (compose.dev.yaml for the development database).
#
# Files come from the deployment's `data` volume, read through the `api` service, or, with
# --data-dir, from a folder on this machine (development: the DATA_DIR the API and worker use).
#
# The wiki keeps running. The database is taken first and the files second: a file added in
# between is then in the backup without a database row, which is harmless; the other order could
# leave a database row whose file is missing.
#
# Environment:
#   PGDATABASE  the database inside the stack. Default: kiwi
#   PGUSER      the role to dump it as. Default: kiwi
set -euo pipefail

usage() { sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//'; }

data_dir=
while [ $# -gt 0 ]; do
  case "$1" in
    --data-dir) data_dir=${2:?--data-dir needs a folder}; shift 2 ;;
    -h | --help) usage; exit 0 ;;
    -*) echo "unknown option: $1" >&2; exit 2 ;;
    *) break ;;
  esac
done
[ $# -eq 1 ] || { usage >&2; exit 2; }

db=${PGDATABASE:-kiwi}
role=${PGUSER:-kiwi}
# The names go into commands run inside the container.
case "$db$role" in *[!A-Za-z0-9_]*) echo "PGDATABASE and PGUSER may hold letters, digits and _ only" >&2; exit 2 ;; esac

sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
in_postgres() { docker compose exec -T postgres "$@"; }

if [ -n "$data_dir" ] && [ ! -d "$data_dir" ]; then echo "no such folder: $data_dir" >&2; exit 1; fi
if ! in_postgres pg_isready -q -U "$role" -d "$db"; then
  echo "the stack's postgres service does not answer; start it first (docker compose up -d postgres)" >&2
  exit 1
fi

mkdir -p "$1"
dest="$(cd "$1" && pwd)/kiwi-backup-$(date -u +%Y%m%dT%H%M%SZ)"
# Written under another name and renamed when whole, so that an interrupted backup is never
# mistaken for a complete one.
work="$dest.partial"
mkdir "$work"
trap 'echo "backup failed; the incomplete copy is in $work" >&2' ERR

echo "database: $db"
in_postgres pg_dump -U "$role" -d "$db" --format=custom > "$work/database.dump"

echo "files: ${data_dir:-the data volume}"
if [ -n "$data_dir" ]; then
  # COPYFILE_DISABLE: macOS's tar would otherwise add its own metadata files.
  COPYFILE_DISABLE=1 tar -czf "$work/files.tar.gz" --exclude ./thumbs -C "$data_dir" .
else
  docker compose exec -T api tar -czf - --exclude ./thumbs -C /data . > "$work/files.tar.gz"
fi

{
  echo "created_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "database=$db"
  echo "server_version=$(in_postgres psql -U "$role" -d "$db" -Atc 'show server_version')"
  echo "files=$(tar -tzf "$work/files.tar.gz" | grep -vc '/$' || true)"
  in_postgres psql -U "$role" -d "$db" -Atc 'select name from schema_migrations order by name' | sed 's/^/migration=/'
} > "$work/about.txt"

(cd "$work" && sha256 database.dump files.tar.gz about.txt > SHA256SUMS)
mv "$work" "$dest"
trap - ERR

echo "backup: $dest"
du -h "$dest"/*
