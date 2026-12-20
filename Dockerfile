# syntax=docker/dockerfile:1

# The external port scanner is built when WITH_NAABU=1. The default compose
# file passes it; a direct `docker build` stays scanner-free unless it asks.
ARG WITH_NAABU=0
ARG NAABU_VERSION=2.8.0

FROM node:26-alpine AS build
WORKDIR /app

# Manifests first, so editing source does not re-run the install layer.
# Every workspace manifest, so `npm ci` sees the same graph as the lockfile.
# A new package must not require a Dockerfile edit.
COPY package.json package-lock.json ./
COPY --parents packages/*/package.json ./
RUN npm ci

COPY packages/core packages/core
COPY packages/server packages/server
COPY packages/ui packages/ui

RUN npm run build --workspace @freebootarr/server \
 && npm run build --workspace @freebootarr/ui \
 && npm prune --omit=dev

# The external scanner. WITH_NAABU=1 downloads the pinned musl release and
# verifies the checksum from the release's own file; WITH_NAABU=0 leaves an
# empty /out so the final stage's bind mount is valid but installs nothing.
FROM node:26-alpine AS scanner
ARG TARGETARCH
ARG WITH_NAABU
ARG NAABU_VERSION
COPY third_party/naabu/NOTICE.md /out/NOTICE.md
RUN if [ "$WITH_NAABU" = "1" ]; then \
      apk add --no-cache curl unzip; \
      case "$TARGETARCH" in \
        amd64) asset="linux_amd64_musl" ;; \
        arm64) asset="linux_arm64_musl" ;; \
        *) echo "WITH_NAABU supports amd64 and arm64 only" >&2; exit 1 ;; \
      esac; \
      cd /tmp; \
      curl -fsSLO "https://github.com/projectdiscovery/naabu/releases/download/v${NAABU_VERSION}/naabu_${NAABU_VERSION}_${asset}.zip"; \
      curl -fsSLO "https://github.com/projectdiscovery/naabu/releases/download/v${NAABU_VERSION}/naabu-checksums.txt"; \
      grep "naabu_${NAABU_VERSION}_${asset}.zip" naabu-checksums.txt | sha256sum -c -; \
      unzip -q "naabu_${NAABU_VERSION}_${asset}.zip" -d /out; \
    fi

FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production \
    FREEBOOTARR_STATE_DIR=/data \
    FREEBOOTARR_ARTWORK_DIR=/artwork \
    FREEBOOTARR_HOST=0.0.0.0 \
    FREEBOOTARR_UI_DIR=/app/packages/ui/out \
    PORT=8484 \
    UV_THREADPOOL_SIZE=32

# Every filesystem call Node makes asynchronously shares one thread pool of four
# threads by default. A scan reads many files at once, so four threads are not
# enough for the scan *and* the requests that run alongside it: a directory
# listing that touches no network at all queues behind the scan and a page looks
# broken. The pool has to be read before the process starts, which is why it is
# an image setting rather than one this server can apply at runtime, and it must
# stay above `library.read_concurrency` so the scan's own reads are not the ones
# queueing.

# A named volume inherits this ownership; a bind mount does not.
RUN mkdir -p /data /artwork && chown node:node /data /artwork

# The external unpacker for formats the built-in reader cannot open (7z, a
# compressed or solid RAR, bzip2, xz). From Alpine's own repository, so the
# distribution tracks its security fixes; `import.unpack_tool` decides whether
# it is used, and diagnostics reports the version it found.
#
# `chromaprint` provides `fpcalc`, the Chromaprint binary the fingerprint rung
# runs. The rung is on by default when this binary and an AcoustID key exist.
# `fpcalc -version` is part of the build so a renamed package, a missing binary
# or an architecture change fails here rather than at the first scan.
RUN apk add --no-cache 7zip chromaprint && fpcalc -version

COPY --from=build --chown=node:node /app/package.json /app/package-lock.json ./
COPY --from=build --chown=node:node /app/node_modules node_modules
COPY --from=build --chown=node:node /app/packages/core/package.json packages/core/package.json
COPY --from=build --chown=node:node /app/packages/core/dist packages/core/dist
COPY --from=build --chown=node:node /app/packages/core/migrations packages/core/migrations
COPY --from=build --chown=node:node /app/packages/server/package.json packages/server/package.json
COPY --from=build --chown=node:node /app/packages/server/dist packages/server/dist
COPY --from=build --chown=node:node /app/packages/ui/out packages/ui/out

# The scanner is installed only when the image was built with WITH_NAABU=1.
# `setcap` is the file capability that makes `-scan-type s` work as `node`; the
# container still needs `cap_add: [NET_RAW]`, which compose.yaml supplies.
ARG WITH_NAABU
RUN --mount=type=bind,from=scanner,source=/out,target=/tmp/naabu \
    if [ "$WITH_NAABU" = "1" ]; then \
      apk add --no-cache libpcap libcap; \
      install -m 755 /tmp/naabu/naabu /usr/local/bin/naabu; \
      setcap cap_net_raw+ep /usr/local/bin/naabu; \
      mkdir -p /usr/local/share/licenses/naabu; \
      cp /tmp/naabu/LICENSE.md /usr/local/share/licenses/naabu/LICENSE.md; \
      cp /tmp/naabu/NOTICE.md /usr/local/share/licenses/naabu/NOTICE.md; \
    fi

USER node
VOLUME ["/data", "/artwork"]
EXPOSE 8484

# The probe is BusyBox wget, not a second Node: a Node healthcheck costs about
# 20 MiB of anonymous memory every ten seconds. The body check is deliberate:
# BusyBox wget exits 0 on an HTTP error, and the static handler answers unknown
# paths with the UI shell and a 200, so the status alone is not evidence.
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -T 3 -q -O - http://127.0.0.1:8484/health | grep -q '"ok":true'

CMD ["node", "packages/server/dist/server.js"]
