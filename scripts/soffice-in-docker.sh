#!/bin/sh
# A stand-in for the soffice binary on a development machine that has Docker but no
# LibreOffice: runs the LibreOffice of the server image on the current directory, with
# no network. Point SOFFICE_PATH at this file. Takes the arguments soffice takes.
#
#   docker compose build api        # once, to have the image
#   SOFFICE_PATH=$PWD/scripts/soffice-in-docker.sh pnpm dev:worker
#
# In the Docker deployment none of this is needed: the worker runs inside that image.
set -eu
image="${KIWI_OFFICE_IMAGE:-ghcr.io/dev-guardy/kiwi-server:latest}"
for a; do
  shift
  # The profile directory named by the caller is a path on this machine; inside the container use one of its own.
  case "$a" in -env:UserInstallation=*) set -- "$@" "-env:UserInstallation=file:///tmp/profile" ;; *) set -- "$@" "$a" ;; esac
done
# The caller stops a conversion by killing this script's process group, which ends the
# docker client but not the container: the container therefore has a time limit of its own
# (SOFFICE_TIMEOUT_SECONDS, passed by the server, plus a margin), and --init passes a
# SIGTERM from the client on to soffice. Memory and process counts are capped for hostile files.
limit=$(( ${SOFFICE_TIMEOUT_SECONDS:-180} + 30 ))
exec docker run --rm --init --network none --cap-drop ALL --security-opt no-new-privileges:true \
  --memory 2g --pids-limit 256 \
  --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD":/work -w /work --entrypoint timeout "$image" -s KILL "$limit" soffice "$@"
