# syntax=docker/dockerfile:1
# The protocol-tools image: the command-line tools under tools/ that a deploy or the smoke test
# runs. It has no entrypoint, so whatever runs it names the binary.
#
# Build context is the repo root: the Cargo workspace must be present so path
# dependencies and sibling manifests resolve during workspace loading.
#   docker build -f tools/Dockerfile -t protocol-tools .

# cargo-chef isolates dependency compilation in a layer keyed only on the manifests, so a fresh CI
# pod imports prebuilt dependencies from the registry cache instead of recompiling the whole tree.
FROM rust:1-bookworm AS chef
WORKDIR /app
# rust-toolchain.toml is the only Rust pin. Every later stage inherits the toolchain installed
# here, including `cargo chef cook`, which runs before the sources are copied in.
COPY rust-toolchain.toml ./
RUN rustup toolchain install
RUN cargo install cargo-chef --locked --version 0.1.77

# protocol-init drives the cluster through kubectl, so the runtime image carries one. Fetched here
# rather than in the runtime stage because the distroless runtime has no shell or curl. Pinned to the clusters' minor version and checksum-verified; the architecture
# comes from dpkg rather than a build arg, since build-image.sh forwards every ARG a Dockerfile
# declares and would override it with an empty value.
FROM chef AS kubectl
RUN KUBECTL_VERSION=v1.35.10 \
    && arch="$(dpkg --print-architecture)" \
    && base="https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/${arch}" \
    && curl -fsSLO "${base}/kubectl" \
    && curl -fsSLO "${base}/kubectl.sha256" \
    && echo "$(cat kubectl.sha256)  kubectl" | sha256sum --check --strict - \
    && install -m 0755 kubectl /usr/local/bin/kubectl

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
# throwaway project in which every workspace crate is an empty stub, so the dependency graph gets
# compiled but the real sources never do. That makes this layer depend only on the manifests, so it
# stays cache-valid — and importable from the registry — until Cargo.toml or Cargo.lock change.
COPY --from=planner /app/recipe.json recipe.json
COPY vendor ./vendor
RUN cargo chef cook --release -p protocol-init -p squads-cli -p protocol-read --recipe-path recipe.json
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
# program-clients' idls/*.json are symlinks into target/idl, resolved at compile time by
# declare_program!, so the IDL must be in place before the build. protocol-init also embeds these
# same IDLs to check the deployed programs against, which is why the image is only as good as the
# build that produced them.
RUN mkdir -p target/idl && cp target-idl/*.json target/idl/ \
    && cargo build -p protocol-init -p squads-cli -p protocol-read --release

# Distroless cc ships glibc, libgcc and CA certificates (for the Kubernetes API and the RPC
# endpoint), and nothing else: no shell and no package manager.
FROM gcr.io/distroless/cc-debian12 AS runtime
ARG BUILD_VERSION=0.0.0-dev
LABEL org.opencontainers.image.title="protocol-tools" \
      org.opencontainers.image.source="https://github.com/corda/corda-protocol-mvp" \
      org.opencontainers.image.version=$BUILD_VERSION
COPY --from=kubectl /usr/local/bin/kubectl /usr/local/bin/kubectl
COPY --from=builder /app/target/release/protocol-init /app/target/release/squads-cli \
    /app/target/release/protocol-read /usr/local/bin/
USER 10001:10001
