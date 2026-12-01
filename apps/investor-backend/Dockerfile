# syntax=docker/dockerfile:1
# Build context is the repo root: the Cargo workspace must be present so path
# dependencies and sibling backend manifests resolve during workspace loading.
#   docker build -f apps/investor-backend/Dockerfile -t investor-backend .

# cargo-chef isolates dependency compilation in a layer keyed only on the manifests, so a fresh CI
# pod imports prebuilt dependencies from the registry cache instead of recompiling the whole tree.
FROM rust:1-bookworm AS chef
WORKDIR /app
# rust-toolchain.toml is the only Rust pin. Every later stage inherits the toolchain installed
# here, including `cargo chef cook`, which runs before the sources are copied in.
COPY rust-toolchain.toml ./
RUN rustup toolchain install
RUN cargo install cargo-chef --locked --version 0.1.77

FROM chef AS planner
COPY rust-toolchain.toml Cargo.toml Cargo.lock ./
COPY vendor ./vendor
COPY packages ./packages
COPY programs ./programs
COPY tools ./tools
COPY apps/investor-backend ./apps/investor-backend
COPY apps/curator-ui/backend ./apps/curator-ui/backend
COPY apps/chainlink-watcher ./apps/chainlink-watcher
COPY apps/transaction-parser ./apps/transaction-parser
RUN cargo chef prepare --recipe-path recipe.json

FROM chef AS builder
# Compile only the third-party dependencies, from the recipe alone. `cargo chef cook` builds a
# throwaway project in which each of our own crates is an empty stub, so the dependency graph gets
# compiled but our real code never does. That makes this layer depend only on the manifests, so it
# stays cache-valid — and importable from the registry — until Cargo.toml or Cargo.lock change.
# BUILD_VERSION is set in the real build below, not here: setting it here would bust this layer every
# build, and bff-core's real source (which reads it) isn't compiled in the stub anyway.
COPY --from=planner /app/recipe.json recipe.json
COPY vendor ./vendor
RUN cargo chef cook --release -p investor-backend --recipe-path recipe.json
# Real sources now; with dependencies already built, only the workspace crates recompile.
COPY rust-toolchain.toml Cargo.toml Cargo.lock ./
COPY target/idl ./target-idl
COPY packages ./packages
COPY programs ./programs
COPY tools ./tools
COPY apps/investor-backend ./apps/investor-backend
COPY apps/curator-ui/backend ./apps/curator-ui/backend
COPY apps/chainlink-watcher ./apps/chainlink-watcher
COPY apps/transaction-parser ./apps/transaction-parser
ARG BUILD_VERSION=0.0.0-dev
ENV BUILD_VERSION=$BUILD_VERSION
# program-clients' idls/*.json are symlinks into target/idl, resolved at compile time by
# declare_program!, so the IDL must be in place before the build.
RUN mkdir -p target/idl && cp target-idl/*.json target/idl/ \
    && cargo build -p investor-backend --release

# Distroless cc ships glibc, libgcc and CA certificates, and nothing else: no shell and no package
# manager.
FROM gcr.io/distroless/cc-debian12 AS runtime
ARG BUILD_VERSION=0.0.0-dev
LABEL org.opencontainers.image.title="investor-backend" \
      org.opencontainers.image.source="https://github.com/corda/corda-protocol-mvp" \
      org.opencontainers.image.version=$BUILD_VERSION
COPY --from=builder /app/target/release/investor-backend /usr/local/bin/
USER 10001:10001
ENV INVESTOR_BACKEND_HTTP_PORT=8380
EXPOSE 8380
ENTRYPOINT ["/usr/local/bin/investor-backend"]
