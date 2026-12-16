#!/usr/bin/env bash
# Restore an KiWi backup made by scripts/backup.sh.
#
#   scripts/restore.sh --yes <backup-folder>                    into the Docker deployment
#   scripts/restore.sh --yes --data-dir <path> <backup-folder>  files into a folder on this machine
#
# Run it from the folder that holds the stack's compose file (COMPOSE_FILE as docker compose reads
# it). In order, stopping at the first thing that fails:
#
#   1. The backup's checksums are checked. A damaged or incomplete backup is refused before
#      anything changes.
#   2. The files must have an empty place to go: the deployment's `data` volume, or the
#      --data-dir folder (which may also not exist yet). This script never overwrites or removes
#      a stored file. On a deployment, restore into a new installation (docs/BACKUP.md).
#   3. api, worker and web are stopped if the stack has them, so that nothing writes meanwhile.
#   4. The database is replaced: dropped, created empty, and the dump loaded in one transaction.
#      What the database held is gone; that is what restoring means, and why --yes is required.
#   5. The files are unpacked.
#   6. On a deployment, the search index is rebuilt (`cli reindex --drop`) and the stack started.
#      With --data-dir the command to rebuild it is printed instead, since the index there is
#      the one your development settings name.
#
# Afterwards run `cli check`. Migrations newer than the backup are applied when the API starts;
# a backup from a newer release than the one restoring it is reported there.
#
# Environment:
#   PGDATABASE  the database inside the stack. Default: kiwi
#   PGUSER      the role to restore it as. Default: kiwi
set -euo pipefail

usage() { sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//'; }

data_dir=
sure=
while [ $# -gt 0 ]; do
  case "$1" in
    --data-dir) data_dir=${2:?--data-dir needs a folder}; shift 2 ;;
    --yes) sure=1; shift ;;
    -h | --help) usage; exit 0 ;;
    -*) echo "unknown option: $1" >&2; exit 2 ;;
    *) break ;;
  esac
done
[ $# -eq 1 ] || { usage >&2; exit 2; }
backup=$1

db=${PGDATABASE:-kiwi}
role=${PGUSER:-kiwi}
case "$db$role" in *[!A-Za-z0-9_]*) echo "PGDATABASE and PGUSER may hold letters, digits and _ only" >&2; exit 2 ;; esac

sha256_check() { if command -v sha256sum >/dev/null 2>&1; then sha256sum -c "$@"; else shasum -a 256 -c "$@"; fi; }
in_postgres() { docker compose exec -T postgres "$@"; }
has_service() { docker compose config --services | grep -qx "$1"; }

# 1. The backup is whole.
for f in database.dump files.tar.gz about.txt SHA256SUMS; do
  [ -f "$backup/$f" ] || { echo "$backup is not a complete backup: $f is missing" >&2; exit 1; }
done
(cd "$backup" && sha256_check --quiet SHA256SUMS) || { echo "the backup does not match its checksums; nothing was changed" >&2; exit 1; }
echo "backup checked: $(grep '^created_utc=' "$backup/about.txt" | cut -d= -f2), $(grep -c '^migration=' "$backup/about.txt") migrations, $(grep '^files=' "$backup/about.txt" | cut -d= -f2) files"

if [ -z "$sure" ]; then
  echo "This replaces everything in the database \"$db\" with the backup. Run again with --yes to do it." >&2
  exit 2
fi
if ! in_postgres pg_isready -q -U "$role" -d postgres; then
  echo "the stack's postgres service does not answer; start it first (docker compose up -d postgres)" >&2
  exit 1
fi

# 2. An empty place for the files.
if [ -n "$data_dir" ]; then
  if [ -d "$data_dir" ] && [ -n "$(ls -A "$data_dir")" ]; then
    echo "$data_dir is not empty; restore the files into an empty or new folder. Nothing was changed." >&2
    exit 1
  fi
  mkdir -p "$data_dir"
else
  if ! docker compose run --rm -T --no-deps --entrypoint sh api -c 'test -z "$(ls -A /data)"'; then
    echo "the data volume is not empty; restore into a new installation (docs/BACKUP.md). Nothing was changed." >&2
    exit 1
  fi
fi

# 3. Nothing else writes.
stopped=
for s in web worker api; do
  if has_service "$s"; then stopped="$stopped $s"; fi
done
if [ -n "$stopped" ]; then
  echo "stopping:$stopped"
  # shellcheck disable=SC2086  # one word per service
  docker compose stop $stopped
fi

# 4. The database.
echo "database: $db"
in_postgres psql -v ON_ERROR_STOP=1 -q -U "$role" -d postgres \
  -c "drop database if exists \"$db\" with (force)" \
  -c "create database \"$db\""
in_postgres pg_restore -U "$role" -d "$db" --no-owner --single-transaction < "$backup/database.dump"

# 5. The files.
echo "files: ${data_dir:-the data volume}"
if [ -n "$data_dir" ]; then
  tar -xzf "$backup/files.tar.gz" -C "$data_dir"
else
  docker compose run --rm -T --no-deps --entrypoint tar api -xzf - -C /data < "$backup/files.tar.gz"
fi

# 6. The search index, and the stack.
if [ -n "$stopped" ]; then
  echo "search index: rebuilding"
  docker compose run --rm -T api cli reindex --drop
  docker compose up -d
  echo "restored. Check it: docker compose exec api kiwi cli check"
else
  echo "restored. Rebuild the search index with the settings the API uses for this database, then check:"
  echo "  pnpm --filter @kiwi/server cli reindex --drop"
  echo "  pnpm --filter @kiwi/server cli check"
fi
