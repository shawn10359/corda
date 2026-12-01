# Self-contained runtime image for the in-cluster solana-test-validator, run as
# the main container by helm/test-validator (the PR smoke test and local
# VALIDATOR_MODE=in-cluster).
#
# Build context is target/deploy (the anchor-built .so files). SOLANA_VERSION is
# required and set by the caller from Anchor.toml's solana_version (see
# scripts/anchor-toml-version.sh) so the validator matches the toolchain that
# built the programs.
#
# The image also carries the SquadsV4 program and its ProgramConfig account, copied from
# mainnet when the image is built, so the smoke test can create a multisig and run a
# proposal through it. Both are pinned by hash: the program has no upgrade authority on
# mainnet, and the config would only change if Squads changed its treasury or fee.

FROM debian:bookworm-slim AS fetch
ARG SOLANA_VERSION
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl bzip2 jq \
    && rm -rf /var/lib/apt/lists/*
# The gnu (glibc) release runs unmodified on debian-slim. Extracts to
# /opt/solana-release/bin/.
RUN curl -sSfL \
      "https://release.anza.xyz/v${SOLANA_VERSION:?SOLANA_VERSION build-arg is required (set from Anchor.toml solana_version)}/solana-release-x86_64-unknown-linux-gnu.tar.bz2" \
    | tar -xj -C /opt
ARG SQUADS_PROGRAM_SHA256=dec8d3e0fae58c7c8f2416e5f67c25e673f047afd6dd2bba4a47e0b29a01d34c
ARG SQUADS_PROGRAM_CONFIG_DATA_SHA256=ba8e7712f069f2e68e8583b105ac2eb22d791265440da56df32f9f3f734af3e0
RUN mkdir /squads \
    && /opt/solana-release/bin/solana program dump -um "SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf" /squads/squads_multisig.so \
    && /opt/solana-release/bin/solana account -um "BSTq9w3kZwNwpBXJEvTZz2G9ZTNyKBvoSeXMvwb4cNZr" \
         --output json-compact -o /squads/squads_program_config.json \
    && echo "$SQUADS_PROGRAM_SHA256  /squads/squads_multisig.so" | sha256sum -c \
    && jq -r '.account.data[0]' /squads/squads_program_config.json | base64 -d \
         | sha256sum | grep -q "^$SQUADS_PROGRAM_CONFIG_DATA_SHA256 " \
    || { echo "the SquadsV4 program or its ProgramConfig differs from the pinned hashes" >&2; exit 1; }

# Distroless cc ships glibc, libgcc and libstdc++, which is all the validator links against. The
# debug variant adds busybox, whose sh, wget and grep run the readiness probe in
# helm/test-validator/templates/deployment.yaml.
FROM gcr.io/distroless/cc-debian12:debug
COPY --from=fetch /opt/solana-release/bin/solana-test-validator /usr/local/bin/
# The validator loads these via --bpf-program / --upgradeable-program / --account at the
# /programs path the chart's args reference.
COPY vault.so oracle_wrapper.so rbac.so /programs/
COPY --from=fetch /squads/ /programs/
