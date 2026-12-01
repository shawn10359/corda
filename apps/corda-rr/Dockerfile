# syntax=docker/dockerfile:1
# Build context is apps/corda-rr (self-contained npm project).
#   docker build -f apps/corda-rr/Dockerfile -t corda-rr apps/corda-rr

# Keep the Node major in step with NODE_VERSION in the build-solana image, which compiles the app
# in CI. The runtime image's tag names only the major, so its digest pins the patch release,
# v24.22.3.
ARG NODE_IMAGE=node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
ARG NODE_RUNTIME_IMAGE=gcr.io/distroless/nodejs24-debian13@sha256:d1c8c1be703f1dca243457ac656e7eee7c571a7136a6e681d17c4294e6fe7a6d

FROM ${NODE_IMAGE} AS deps
WORKDIR /app
# Native deps (bufferutil/utf-8-validate) compile via node-gyp, which needs
# python3 + a C toolchain not present in the slim image.
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
# .npmrc carries legacy-peer-deps=true, required for `npm ci` to resolve. npm-stubs holds the
# empty package that package.json's overrides install in place of x402's unused wagmi.
COPY package.json package-lock.json .npmrc ./
COPY npm-stubs ./npm-stubs
# No cache mount: it's per-pod (useless on a fresh CI pod) and blocks this layer from reusing the
# registry cache. As a plain layer it exports to :buildcache and a cold pod imports it.
#
# The find strips files neither the build nor a running server reads: source maps, type
# declarations, and docs — mostly bundled inside the production wallet libs (@reown/viem via
# @privy-io). Deleting them in the install step means this layer changes only with the
# lockfile.
RUN npm ci \
    && find node_modules -type f \( \
        -name '*.map' \
        -o -name '*.d.ts' -o -name '*.d.cts' -o -name '*.d.mts' \
        -o -name '*.md' -o -name '*.markdown' -o -name '*.flow' \
    \) -delete

FROM deps AS builder
COPY . .
# Opt out of the Vercel preset so the build emits the standard
# build/server/index.js that react-router-serve expects.
ENV DOCKER_BUILD=1
# No PUBLIC_* build args, by design. Every client-visible value that could vary by
# environment — RPC endpoint, program IDs, vault id, backend URL, Privy app id, Sentry
# DSN, and the demo toggles (entry-gate bypass, KYC mock, dev panel) — is resolved at
# runtime (via window.ENV or the investor-backend), never baked. That keeps one image
# portable across every environment; see src/lib/runtime-env.ts. Keep this stage free of
# environment config.
RUN npm run build

# The compiled app. CI compiles it on the agent with the dependencies its checks installed, and
# passes it in with `--build-context build=<dir>` instead of running this stage.
FROM scratch AS build
COPY --from=builder /app/build /

# Production dependencies only. Peer dependencies the server needs, such as react-is, must be in
# package.json, since npm doesn't install them (legacy-peer-deps).
FROM deps AS runtime-deps
RUN npm prune --omit=dev

# Distroless Node ships node and the libraries it links against, and nothing else: no npm, no
# shell and no package manager. Its entrypoint is node.
FROM ${NODE_RUNTIME_IMAGE} AS runtime
ARG BUILD_VERSION=0.0.0-dev
LABEL org.opencontainers.image.title="corda-rr" \
      org.opencontainers.image.source="https://github.com/corda/corda-protocol-mvp" \
      org.opencontainers.image.version=$BUILD_VERSION
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json .npmrc ./
COPY npm-stubs ./npm-stubs
# --link lets Docker add a layer without the ones beneath it, so a newly compiled app goes on top
# of the cached dependencies without downloading them.
COPY --link --from=runtime-deps /app/node_modules ./node_modules
COPY --link --from=build / ./build
USER nonroot
ENV PORT=3000
ENV BUILD_VERSION=$BUILD_VERSION
EXPOSE 3000
# The `start` script, without `npm run` because the image has no npm. react-router-serve closes
# the server on SIGTERM itself, so it needs no init process in front of it.
CMD ["node_modules/@react-router/serve/dist/cli.js", "./build/server/index.js"]
