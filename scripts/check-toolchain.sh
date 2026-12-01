#!/usr/bin/env bash
set -euo pipefail

# Checks the active Solana and Anchor toolchain against Anchor.toml's solana_version /
# anchor_version, and cross-checks the Anchor version against anchor-lang in Cargo.toml.
#
# The build and deploy pipelines run this, as does local setup, so versions never drift
# between CI and developer machines. The toolchain is checked rather than installed,
# because the build image (github.com/corda/rust-solana-buildimage) ships it already
# activated. A mismatch means the image and Anchor.toml have drifted, and the fix is to
# bump whichever is behind.
#
# Requires solana and anchor on PATH. For local setup install them from
# https://solana.com/docs and the Anchor docs.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

SOLANA_VERSION="$(scripts/anchor-toml-version.sh solana_version)"
ANCHOR_VERSION="$(scripts/anchor-toml-version.sh anchor_version)"
CARGO_ANCHOR_VERSION="$(awk -F'"' '/^anchor-lang =/{print $2; exit}' Cargo.toml)"

if [[ "$ANCHOR_VERSION" != "$CARGO_ANCHOR_VERSION" ]]; then
  echo "ERROR: anchor_version in Anchor.toml ($ANCHOR_VERSION) does not match anchor-lang in Cargo.toml ($CARGO_ANCHOR_VERSION)" >&2
  exit 1
fi

# Both tools print `<name> <version> ...`, so field 2 is the version.
require_version() {
  local tool="$1" want="$2" got
  got="$("$tool" --version | awk '{print $2}')"
  if [[ "$got" != "$want" ]]; then
    cat >&2 <<MSG
ERROR: active $tool is $got, Anchor.toml pins $want.

The toolchain comes preinstalled in the build image, github.com/corda/rust-solana-buildimage.
Either bump SOLANA_VERSION/ANCHOR_VERSION in its Dockerfile and point .ci/Jenkinsfile,
.ci/JenkinsfileSnyk and .cd/Jenkinsfile.* at the tag that image build publishes, or set
Anchor.toml to what the image already carries.

On a developer machine, switch with:
  agave-install init $SOLANA_VERSION
  avm install $ANCHOR_VERSION && avm use $ANCHOR_VERSION
MSG
    exit 1
  fi
  echo "$tool $got"
}

# The solana check has to run first. On a machine where anchor came from avm (a developer
# machine, not the build image) `anchor` is a wrapper around avm that switches the active
# Solana version to whatever Anchor.toml says, so calling it first would hide the drift.
require_version solana "$SOLANA_VERSION"
require_version anchor "$ANCHOR_VERSION"
