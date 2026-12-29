# syntax=docker/dockerfile:1
# The web image: the built reading and search app, served by nginx, which also forwards
# /api and /mcp to the API service. Build from the repository root:
#   docker build -f docker/web/Dockerfile -t ghcr.io/dev-guardy/kiwi-web .
ARG NODE_VERSION=24
ARG NGINX_TAG=stable-alpine

# ── build the static files ──
FROM node:${NODE_VERSION}-bookworm-slim AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /app
RUN corepack enable
# The lockfile covers the whole workspace, so every package.json it names must be present.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY server/package.json server/
COPY web/package.json web/
RUN pnpm install --frozen-lockfile --filter @kiwi/web
COPY web ./web
# What belongs together among the files of a folder is told by one set of rules, here and on the server.
COPY server/src/ingest/pack.ts ./server/src/ingest/pack.ts
RUN pnpm --filter @kiwi/web build
# nginx knows a file by its extension, and has none for a module script (.mjs): it would go out as plain bytes, which no
# browser runs. The build names them .js (web/vite.config.ts).
RUN if find web/dist -name '*.mjs' | grep .; then echo "module scripts nginx has no type for" >&2; exit 1; fi
# The one inline script the pages carry is allowed by its hash (see the template).
COPY docker/web/default.conf.template ./default.conf.template
RUN hash="$(cat web/dist/boot.sha256)" \
 && case "$hash" in sha256-?*) ;; *) echo "no hash for the boot script" >&2; exit 1 ;; esac \
 && sed -i "s|__BOOT_SCRIPT_HASH__|$hash|g" default.conf.template \
 && ! grep -q __BOOT_SCRIPT_HASH__ default.conf.template \
 && rm web/dist/boot.sha256

# ── serve ──
# The unprivileged variant runs as uid 101, listens on 8080 and writes only under /tmp.
FROM nginxinc/nginx-unprivileged:${NGINX_TAG} AS runtime
LABEL org.opencontainers.image.title="KiWi web app" \
      org.opencontainers.image.description="KiWi reading, search and administration app, served by nginx" \
      org.opencontainers.image.licenses="Apache-2.0"
# The licence and its notices travel with every copy of the image; they are not served.
COPY LICENSE NOTICE /usr/share/licenses/kiwi/
# Rendered at start by the image's entrypoint (envsubst) into /etc/nginx/conf.d/default.conf.
COPY --from=build /app/default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/web/dist /usr/share/nginx/html
# API_UPSTREAM           host:port of the API service
# CLIENT_MAX_BODY_SIZE   largest request body; the app sends up to four 100 MB files in one upload
# TRUSTED_PROXY          address or CIDR of a reverse proxy in front of this one, whose
#                        X-Forwarded-For is believed. The default trusts nobody.
# NGINX_ENTRYPOINT_LOCAL_RESOLVERS  makes the entrypoint export the container's DNS servers
#                        as NGINX_LOCAL_RESOLVERS, which the template uses.
ENV API_UPSTREAM=api:4100 \
    CLIENT_MAX_BODY_SIZE=512m \
    TRUSTED_PROXY=127.0.0.1 \
    NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=4 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
