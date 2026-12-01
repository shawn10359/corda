#!/usr/bin/env bash
set -euo pipefail

# Runs the on-chain test suite against a validator whose feature set matches the cluster the
# programs deploy to.
#
# The validator is started here rather than by `anchor test` because Anchor takes its validator
# configuration from Anchor.toml, which is static, and the gates to leave off are read from the
# cluster at build time (scripts/inactive-solana-features.sh). Everything else is what Anchor.toml's
# [test.validator] used to say, so the programs still arrive upgradeably at genesis and `anchor
# test` only deploys the test suite against them.
#
# The programs are built here too, because `anchor build` on its own leaves the production
# oracle_wrapper in target/deploy and the suite needs the local-mode one. Anchor is always told to
# skip its own build for that reason.
#
# Usage: test.sh [--skip-local-validator] [--skip-build] [anchor test args...]
#   --skip-local-validator   run against a validator already listening on RPC_PORT, and leave its
#                            feature set alone
#   --skip-build             take target/deploy as it is, for a caller that has just built it

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

# Read from Anchor.toml's [test.validator] so the validator started here and the one Anchor would
# have started are configured from one place.
anchor_toml_value() { awk -F'"' -v key="$1" '$0 ~ "^" key "[[:space:]]*=" {print $2; exit}' Anchor.toml; }
RPC_PORT="$(awk -F'= *' '/^rpc_port/{print $2; exit}' Anchor.toml)"
LEDGER="$(anchor_toml_value ledger)"
BIND_ADDRESS="$(anchor_toml_value bind_address)"
RPC_URL="http://$BIND_ADDRESS:$RPC_PORT"
READY_TIMEOUT=60

skip_local_validator=false
skip_build=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-local-validator) skip_local_validator=true; shift ;;
    --skip-build) skip_build=true; shift ;;
    *) break ;;
  esac
done

if [[ "$skip_build" == false ]]; then
  ./scripts/build-programs.sh --oracle-mode local
fi

if [[ "$skip_local_validator" == true ]]; then
  anchor test --validator legacy --skip-local-validator --skip-build --skip-deploy "$@"
  exit
fi

validator_pid=""
cleanup() {
  [[ -n "$validator_pid" ]] || return 0
  kill "$validator_pid" 2>/dev/null || true
  wait "$validator_pid" 2>/dev/null || true
}
trap cleanup EXIT

./scripts/inactive-solana-features.sh

deactivations=()
while read -r feature_id _; do
  deactivations+=(--deactivate-feature "$feature_id")
done < <(grep -v '^#' target/inactive-solana-features.txt)

# Loaded upgradeable under the provider wallet, which is what Anchor.toml's `upgradeable = true`
# produced: each program gets a ProgramData account, so initialize_protocol_config has an upgrade
# authority to check itself against.
wallet="$(anchor_toml_value wallet)"
upgrade_authority="$(solana-keygen pubkey "$wallet")"
programs=()
for program in vault rbac oracle_wrapper; do
  program_id="$(anchor_toml_value "$program")"
  [[ -f "target/deploy/$program.so" ]] \
    || { echo "target/deploy/$program.so missing — run ./scripts/build-programs.sh" >&2; exit 1; }
  programs+=(--upgradeable-program "$program_id" "target/deploy/$program.so" "$upgrade_authority")
done

mkdir -p "$(dirname "$LEDGER")"
solana-test-validator \
  --reset \
  --quiet \
  --ledger "$LEDGER" \
  --bind-address "$BIND_ADDRESS" \
  --rpc-port "$RPC_PORT" \
  "${programs[@]}" \
  "${deactivations[@]}" &
validator_pid=$!

for _ in $(seq "$READY_TIMEOUT"); do
  solana cluster-version --url "$RPC_URL" >/dev/null 2>&1 && break
  sleep 1
done
solana cluster-version --url "$RPC_URL" >/dev/null 2>&1 \
  || { echo "validator did not answer on $RPC_URL; see $LEDGER/validator.log" >&2; exit 1; }

# `anchor test` funds the provider wallet as part of starting its own validator, so with startup
# moved here the tests would otherwise find it empty and every transaction would fail preflight.
solana airdrop 1000 "$wallet" --url "$RPC_URL" >/dev/null

anchor test --validator legacy --skip-local-validator --skip-build --skip-deploy "$@"
