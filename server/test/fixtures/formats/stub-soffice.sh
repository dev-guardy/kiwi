#!/bin/sh
# A stand-in for soffice in tests: takes the arguments office.ts passes, and instead of
# converting copies a file LibreOffice converted once (converted/<ext>.<target>).
#   STUB_MODE=copy (default) | fail (exit 1) | silent (exit 0, writes nothing)
#   STUB_MODE=hang: starts a child that sleeps, writes both process ids to $STUB_PIDS, and sleeps.
here=$(cd "$(dirname "$0")" && pwd)
target=''; outdir='.'; input=''
while [ $# -gt 0 ]; do
  case "$1" in
    --convert-to) target="${2%%:*}"; shift ;;
    --outdir) outdir="$2"; shift ;;
    -*) ;;
    *) input="$1" ;;
  esac
  shift
done
case "${STUB_MODE:-copy}" in
  fail) echo "stub: failing on purpose" >&2; exit 1 ;;
  silent) exit 0 ;;
  hang)
    sleep 60 &
    echo "$$ $!" > "$STUB_PIDS"
    wait
    exit 0 ;;
esac
ext="${input##*.}"
mkdir -p "$outdir"
cp "$here/converted/$ext.$target" "$outdir/${input%.*}.$target"
