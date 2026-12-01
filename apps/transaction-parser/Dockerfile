# syntax=docker/dockerfile:1
# Build context: repository root.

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
COPY --from=planner /app/recipe.json recipe.json
COPY vendor ./vendor
RUN cargo chef cook --release -p transaction-parser --recipe-path recipe.json
COPY rust-toolchain.toml Cargo.toml Cargo.lock ./
COPY packages ./packages
COPY programs ./programs
COPY tools ./tools
COPY apps/investor-backend ./apps/investor-backend
COPY apps/curator-ui/backend ./apps/curator-ui/backend
COPY apps/chainlink-watcher ./apps/chainlink-watcher
COPY apps/transaction-parser ./apps/transaction-parser
ARG BUILD_VERSION=0.0.0-dev
ARG GIT_COMMIT=unknown
ENV BUILD_VERSION=$BUILD_VERSION
ENV GIT_COMMIT=$GIT_COMMIT
COPY target/idl/rbac.json target/idl/vault.json ./target/idl/
RUN cargo build -p transaction-parser --release --locked

FROM debian:bookworm-slim AS runtime
ARG BUILD_VERSION=0.0.0-dev
ARG GIT_COMMIT=unknown
LABEL org.opencontainers.image.title="transaction-parser" \
      org.opencontainers.image.description="Read-only Vault transaction inspector" \
      org.opencontainers.image.source="https://github.com/corda/corda-protocol-mvp" \
      org.opencontainers.image.version=$BUILD_VERSION \
      org.opencontainers.image.revision=$GIT_COMMIT
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --no-create-home appuser
COPY --from=builder /app/target/release/transaction-parser /usr/local/bin/transaction-parser
USER 10001:10001
ENV TRANSACTION_PARSER_BIND_HOST=0.0.0.0 \
    TRANSACTION_PARSER_HTTP_PORT=8390 \
    TRANSACTION_PARSER_ALLOW_NON_LOOPBACK_BIND=true \
    TRANSACTION_PARSER_ALLOWED_HOSTS=127.0.0.1:8390,localhost:8390 \
    TRANSACTION_PARSER_ALLOWED_ORIGINS=http://127.0.0.1:8390,http://localhost:8390 \
    TRANSACTION_PARSER_RPC_ENABLED=false \
    RUST_BACKTRACE=0
EXPOSE 8390
ENTRYPOINT ["/usr/local/bin/transaction-parser"]
