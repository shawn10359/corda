#!/usr/bin/env bash
set -euo pipefail

# Runs the toolchain check, then installs the workspace's JavaScript dependencies with
# npm ci. Those cover the TypeScript harness for the on-chain side, meaning vitest for
# tests/, tsc for the IDL typecheck, and tsx for scripts/local. The apps under apps/ carry
# their own package.json and install separately.
#
# The deploy pipelines run scripts/check-toolchain.sh directly, since they use no
# JavaScript.
#
# Requires npm on PATH on top of what check-toolchain.sh needs. Install Node.js from
# https://nodejs.org.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

scripts/check-toolchain.sh

# rust-toolchain.toml can pin a Rust that is not installed yet, which rustup then fetches on
# first use. Force that to happen here, while nothing else runs, because CI goes on to invoke
# cargo from several parallel stages and concurrent rustup installs corrupt each other.
cargo --version

echo "installing JavaScript dependencies ..."
npm ci --include=dev --no-audit
