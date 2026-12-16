#!/usr/bin/env bash
# A backup and restore drill on the development stack, on throwaway databases and folders only.
#
#   scripts/restore-drill.sh
#
# Needs the development stack (docker compose -f compose.dev.yaml up -d) and installed
# dependencies (pnpm install). Uses no model and touches nothing that exists: everything it makes
# is named after this run and removed at the end, whether the drill passes or not.
#
#   1. A wiki to back up: a new database, the demo corpus (examples/demo/files) taken in by the
#      real pipeline (read, linked and indexed; no model, so no pages are written), its files in a
#      new folder, its index under a prefix of its own.
#   2. scripts/backup.sh.
#   3. Refusals that must change nothing: a damaged backup, a folder that is not empty, no --yes.
#   4. scripts/restore.sh into a second new database and folder, and the index rebuilt from it.
#   5. The two compared: row counts, a digest of every passage's text, of every version's file
#      reference and of every password hash, the files' checksums, and the search index (passages
#      indexed, hits for one word). Any difference fails the drill.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
export COMPOSE_FILE=compose.dev.yaml
opensearch=${OPENSEARCH_URL:-http://127.0.0.1:9209}
pg_url=${DRILL_DATABASE_SERVER:-postgres://kiwi:kiwi@127.0.0.1:54329}

run=$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')
src=kiwi_drill_src_$run
dst=kiwi_drill_dst_$run
work=$(mktemp -d "${TMPDIR:-/tmp}/kiwi-drill-$run.XXXX")
data_src=$work/data-src
data_dst=$work/data-restored
mkdir -p "$data_src" "$work/backups"

psql_in() { docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U kiwi -d "$1" -Atc "$2"; }
if command -v sha256sum >/dev/null 2>&1; then sha256=(sha256sum); else sha256=(shasum -a 256); fi
cleanup() {
  for d in "$src" "$dst"; do psql_in postgres "drop database if exists $d with (force)" >/dev/null 2>&1 || true; done
  for i in $(curl -s "$opensearch/_cat/indices/drill_${run}_*?h=index" || true); do curl -s -X DELETE "$opensearch/$i" >/dev/null || true; done
  rm -rf "$work"
}
trap cleanup EXIT

cli() { # cli <database> <index prefix> <data folder> <command…>
  local db=$1 prefix=$2 data=$3
  shift 3
  (cd server && env -i PATH="$PATH" HOME="$HOME" DATABASE_URL="$pg_url/$db" OPENSEARCH_URL="$opensearch" \
    INDEX_PREFIX="$prefix" DATA_DIR="$data" KIWI_ADMIN_PASSWORD=drill-only-password LOG_LEVEL=warn \
    node --import tsx src/cli.ts "$@")
}
json() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(new Function("j","return "+process.argv[1])(JSON.parse(s))))' "$1"; }
fingerprint() { # <database> <data folder> <index prefix>
  psql_in "$1" "
    select 'documents=' || count(*) from documents union all
    select 'versions=' || count(*) from document_versions union all
    select 'passages=' || count(*) from segments union all
    select 'tasks=' || count(*) from tasks union all
    select 'users=' || count(*) from users union all
    select 'collections=' || count(*) from collections union all
    select 'migrations=' || count(*) from schema_migrations union all
    select 'passage_text=' || md5(string_agg(id || ':' || md5(text), ',' order by id)) from segments union all
    select 'version_files=' || md5(string_agg(id || ':' || storage_key || ':' || sha256, ',' order by id)) from document_versions union all
    select 'password_hashes=' || md5(string_agg(login || ':' || password_hash, ',' order by login)) from users"
  echo "files=$(cd "$2" && find . -type f ! -path './thumbs/*' | wc -l | tr -d ' ') $(cd "$2" && find . -type f ! -path './thumbs/*' | LC_ALL=C sort | xargs "${sha256[@]}" | "${sha256[@]}" | cut -c1-16)"
  echo "indexed_passages=$(curl -s "$opensearch/$3_passages/_count" | json j.count)"
  echo "hits=$(curl -s -H 'content-type: application/json' "$opensearch/$3_passages/_search" \
    -d '{"size":0,"track_total_hits":true,"query":{"match":{"text":"견인"}}}' | json j.hits.total.value)"
}

echo "== 1. a wiki to back up (run $run)"
psql_in postgres "create database $src" >/dev/null
cli "$src" "drill_${run}_a" "$data_src" seed >/dev/null
cli "$src" "drill_${run}_a" "$data_src" ingest "$root"/examples/demo/files/* >/dev/null
cli "$src" "drill_${run}_a" "$data_src" work --only parse,link,index_document >/dev/null
fingerprint "$src" "$data_src" "drill_${run}_a" | tee "$work/before.txt"

echo "== 2. backup"
PGDATABASE=$src scripts/backup.sh --data-dir "$data_src" "$work/backups" >/dev/null
backup=$(ls -d "$work"/backups/kiwi-backup-*)
echo "$(du -sh "$backup" | cut -f1) in $(basename "$backup")"

echo "== 3. refusals"
cp -R "$backup" "$work/damaged"
printf 'x' | dd of="$work/damaged/files.tar.gz" bs=1 seek=100 conv=notrunc 2>/dev/null
refused() { # <what> <command…>: the command must fail and leave neither database nor folder behind
  local what=$1
  shift
  if "$@" >/dev/null 2>&1; then echo "FAIL: $what was not refused"; exit 1; fi
  if [ "$(psql_in postgres "select count(*) from pg_database where datname = '$dst'")" != 0 ] || [ -e "$data_dst" ]; then
    echo "FAIL: $what was refused but changed something"; exit 1
  fi
  echo "refused, nothing changed: $what"
}
refused "a damaged backup" env PGDATABASE="$dst" scripts/restore.sh --yes --data-dir "$data_dst" "$work/damaged"
refused "a folder that is not empty" env PGDATABASE="$dst" scripts/restore.sh --yes --data-dir "$data_src" "$backup"
refused "no --yes" env PGDATABASE="$dst" scripts/restore.sh --data-dir "$data_dst" "$backup"

echo "== 4. restore into a new database and folder"
PGDATABASE=$dst scripts/restore.sh --yes --data-dir "$data_dst" "$backup" >/dev/null 2>&1
cli "$dst" "drill_${run}_b" "$data_dst" reindex
fingerprint "$dst" "$data_dst" "drill_${run}_b" > "$work/after.txt"

echo "== 5. comparison"
if ! diff "$work/before.txt" "$work/after.txt"; then echo "FAIL: the restored wiki differs"; exit 1; fi
echo "PASS: database, files and search index came back identical"
