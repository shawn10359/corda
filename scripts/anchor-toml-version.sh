#!/usr/bin/env bash
set -euo pipefail

# Prints a version pinned in Anchor.toml's [toolchain] section — the single
# source of truth for the Solana/Anchor toolchain, shared by
# check-toolchain.sh and the test-validator image build
# (.ci/docker/test-validator/Dockerfile).
#
# Usage: anchor-toml-version.sh <key>   # e.g. solana_version, anchor_version

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

key="${1:?usage: anchor-toml-version.sh <key> (e.g. solana_version, anchor_version)}"
value="$(awk -F'"' -v key="$key" '$0 ~ "^" key "[[:space:]]*=" {print $2; exit}' "$ROOT_DIR/Anchor.toml")"
[[ -n "$value" ]] || { echo "$key not found in Anchor.toml" >&2; exit 1; }
printf '%s\n' "$value"
