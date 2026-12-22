#!/usr/bin/env bash
# Build everything a closed network needs and pack it into one tarball.
#
#   scripts/offline-bundle.sh
#   PLATFORM=linux/amd64 scripts/offline-bundle.sh    # for an x86-64 server, built on any machine
#   OUT_DIR=/media/usb scripts/offline-bundle.sh
#
# Run it on a machine with internet access and Docker 23 or newer (BuildKit). Output:
#
#   <OUT_DIR>/kiwi-<version>-<os>-<arch>.tar          the bundle
#   <OUT_DIR>/kiwi-<version>-<os>-<arch>.tar.sha256   its checksum
#
# The bundle unpacks to kiwi-<version>/ holding
#   images.tar.gz   the four images (server, web, opensearch, postgres), for `docker load`
#   compose.yaml    the stack
#   .env.example    settings to copy to .env, with KIWI_VERSION set to this release
#   DEPLOY.md       the operator's guide
#
# Nothing from your .env or your data goes into the images or the bundle.
#
# Environment:
#   PLATFORM  target platform of the images. Default: the platform of this Docker daemon.
#             The closed-network server decides this, not the build machine.
#   VERSION   tag for the images. Default: "version" in package.json.
#   OUT_DIR   where to write. Default: ./dist
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT=$PWD

command -v docker >/dev/null || { echo "docker is required" >&2; exit 1; }
docker buildx version >/dev/null 2>&1 || { echo "docker buildx (BuildKit) is required" >&2; exit 1; }

VERSION=${VERSION:-$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' package.json | head -n 1)}
[ -n "$VERSION" ] || { echo "could not read the version from package.json; set VERSION" >&2; exit 1; }
PLATFORM=${PLATFORM:-$(docker version --format '{{.Server.Os}}/{{.Server.Arch}}')}
OUT_DIR=${OUT_DIR:-$ROOT/dist}
NAME=kiwi-$VERSION
BUNDLE=$NAME-${PLATFORM//\//-}.tar
IMAGES=(server web opensearch postgres)
# As compose.yaml names them.
PREFIX=ghcr.io/dev-guardy/kiwi-

echo "==> KiWi $VERSION for $PLATFORM"

build() {
  local name=$1
  shift
  echo "==> building $PREFIX$name:$VERSION"
  # --provenance=false: a plain single-platform image, which every `docker load` understands.
  docker build --platform "$PLATFORM" --provenance=false \
    -t "$PREFIX$name:$VERSION" -t "$PREFIX$name:latest" "$@"
}
build server -f docker/server/Dockerfile .
build web -f docker/web/Dockerfile .
build opensearch docker/opensearch
build postgres docker/postgres

# The images must be what the target runs: a build that silently fell back to this
# machine's architecture would only be noticed inside the closed network.
refs=()
for name in "${IMAGES[@]}"; do
  ref=$PREFIX$name:$VERSION
  got=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$ref")
  [ "$got" = "$PLATFORM" ] || { echo "$ref is $got, expected $PLATFORM" >&2; exit 1; }
  refs+=("$ref" "$PREFIX$name:latest")
done

STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/$NAME" "$OUT_DIR"

echo "==> saving images (this takes a few minutes)"
docker save "${refs[@]}" | gzip > "$STAGE/$NAME/images.tar.gz"

cp compose.yaml "$STAGE/$NAME/compose.yaml"
cp docs/DEPLOY.md "$STAGE/$NAME/DEPLOY.md"
# Pin the release in the settings the operator starts from.
sed "s/^KIWI_VERSION=.*/KIWI_VERSION=$VERSION/" .env.example > "$STAGE/$NAME/.env.example"
grep -q "^KIWI_VERSION=$VERSION\$" "$STAGE/$NAME/.env.example" \
  || { echo ".env.example has no KIWI_VERSION line to pin" >&2; exit 1; }
printf '%s %s\n' "$VERSION" "$PLATFORM" > "$STAGE/$NAME/VERSION"

echo "==> writing $OUT_DIR/$BUNDLE"
# COPYFILE_DISABLE keeps macOS tar from adding ._ resource files that GNU tar then complains about.
COPYFILE_DISABLE=1 tar -C "$STAGE" -cf "$OUT_DIR/$BUNDLE" "$NAME"
(
  cd "$OUT_DIR"
  if command -v sha256sum >/dev/null; then sha256sum "$BUNDLE"; else shasum -a 256 "$BUNDLE"; fi > "$BUNDLE.sha256"
)

echo
echo "Bundle:   $OUT_DIR/$BUNDLE ($(du -h "$OUT_DIR/$BUNDLE" | cut -f1))"
echo "Checksum: $OUT_DIR/$BUNDLE.sha256"
echo
echo "In the closed network:"
echo "  sha256sum -c $BUNDLE.sha256"
echo "  tar -xf $BUNDLE && cd $NAME"
echo "  docker load -i images.tar.gz"
echo "  cp .env.example .env    # then edit it; see DEPLOY.md"
echo "  docker compose up -d"
