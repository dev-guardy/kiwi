# syntax=docker/dockerfile:1
# The server image: API, worker and CLI in one. Build from the repository root:
#   docker build -f docker/server/Dockerfile -t ghcr.io/dev-guardy/kiwi-server .
#
# There is no compile step. The TypeScript sources are run by Node itself (see
# docker/server/kiwi), so the image holds the sources, the migrations and the
# production dependencies, nothing else.
ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-bookworm-slim AS base
# Debian (glibc), not Alpine: @napi-rs/canvas ships prebuilt binaries for both, and
# glibc is the better-trodden path for them.
ENV NODE_ENV=production
WORKDIR /app

# ── production dependencies, exactly as the lockfile says ──
FROM base AS deps
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
# The lockfile covers the whole workspace, so every package.json it names must be present.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY server/package.json server/
COPY web/package.json web/
RUN pnpm install --frozen-lockfile --prod --filter @kiwi/server

# ── runtime ──
FROM base AS runtime
LABEL org.opencontainers.image.title="KiWi server" \
      org.opencontainers.image.description="KiWi API, worker and command line" \
      org.opencontainers.image.licenses="Apache-2.0"
ENV HOST=0.0.0.0 \
    PORT=4100 \
    DATA_DIR=/data
# /data holds the uploaded originals. Created here and owned by the runtime user, so a
# fresh named volume mounted over it starts with the right owner.
RUN mkdir -p /data && chown node:node /data
# LibreOffice does two things here (server/src/parse/office.ts): it draws the slides of a
# deck whose arrangement carries meaning, so that the vision model can read what the text
# alone does not say; and it converts the formats read through it (DOC, RTF, ODT, HWP 3.0,
# XLS, XLSB, ODS, ODP, Pages, Keynote, old Visio, TIFF) into ones read natively. Writer and
# Calc carry the import filters for the documents and the sheets, Impress and Draw those for
# the decks, the drawings and pictures. It adds about 600 MB. Build with --build-arg WITH_OFFICE=0 to leave it out:
# decks are then read from their text alone, and the converted formats are accepted but
# reported as unsupported (docs/FORMATS.md).
ARG WITH_OFFICE=1
RUN if [ "$WITH_OFFICE" = "1" ]; then \
      apt-get update \
      && apt-get install -y --no-install-recommends libreoffice-impress libreoffice-writer libreoffice-calc fonts-nanum \
      && rm -rf /var/lib/apt/lists/*; \
    fi
# The photographs of phones (HEIC) are opened by libheif's own program, run beside the server
# as LibreOffice is (server/src/parse/heif.ts). It adds about 27 MB.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libheif-examples \
    && rm -rf /var/lib/apt/lists/*
# Each is used only if the file is there.
ENV SOFFICE_PATH=/usr/bin/soffice \
    HEIF_CONVERT_PATH=/usr/bin/heif-convert
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/server/node_modules ./server/node_modules
COPY server/package.json ./server/
COPY server/migrations ./server/migrations
COPY server/src ./server/src
# The sample wikis an empty installation can be filled with (server/src/sample/).
COPY examples/sample ./examples/sample
COPY --chmod=755 docker/server/kiwi /usr/local/bin/kiwi
COPY docker/server/selfcheck.mjs ./selfcheck.mjs
# The licence and its notices travel with every copy of the image.
COPY LICENSE NOTICE ./

USER node
WORKDIR /app/server
# Fail the build, not the deployment, if a source file or a native module does not load.
RUN kiwi selfcheck

VOLUME /data
EXPOSE 4100
# No HEALTHCHECK here: the image also runs the worker, which serves no HTTP. For the
# API, use `kiwi healthcheck` (GET /api/health, which also asks the database).
ENTRYPOINT ["kiwi"]
CMD ["api"]
