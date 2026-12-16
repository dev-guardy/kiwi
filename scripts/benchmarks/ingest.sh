#!/usr/bin/env bash
# Readers, collections and files for the public benchmarks, after scripts/benchmarks/prepare.py.
#
#   scripts/benchmarks/ingest.sh data/benchmarks
#
# Run from the repository root; the server's environment (.env) says which database and search index.
# Each dataset goes into a collection of its own, read by a user of its own, so that each can be measured
# alone (`cli eval rag run --as mhr`); MultiHop-RAG goes into three, read by users who see one, two and all
# three of them, so that the same questions can be asked of an index that grows; `everything` reads all.
# Afterwards run the worker until its queue is empty (`cli work`, or the worker process).
set -euo pipefail

dir="$(cd "${1:?usage: scripts/benchmarks/ingest.sh <the directory prepare.py wrote into>}" && pwd)"
cli() { pnpm --silent --filter @kiwi/server cli "$@"; }

for login in mhr200 mhr400 mhr quality ud everything; do
  cli user add "$login" > /dev/null
done

cli ingest --collection "MultiHop-RAG (1 of 3)" --readers mhr200,mhr400,mhr,everything "$dir"/corpus/mhr-a/*.md | tail -n 1
cli ingest --collection "MultiHop-RAG (2 of 3)" --readers mhr400,mhr,everything "$dir"/corpus/mhr-b/*.md | tail -n 1
cli ingest --collection "MultiHop-RAG (3 of 3)" --readers mhr,everything "$dir"/corpus/mhr-c/*.md | tail -n 1
cli ingest --collection "QuALITY" --readers quality,everything "$dir"/corpus/quality/*.md | tail -n 1
cli ingest --collection "UltraDomain mix" --readers ud,everything "$dir"/corpus/ud/*.md | tail -n 1
echo "queued. Run the worker until the queue is empty: pnpm --filter @kiwi/server cli work"
