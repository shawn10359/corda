#!/usr/bin/env bash
# Updates the local vault's vToken oracle price — a thin wrapper around
# scripts/local/local-vault-setup.ts's `update-price` subcommand (cmdUpdatePrice),
# which signs oracle_wrapper's update_token_price with .keys/vtoken-wrapper-admin.json,
# the admin the initialize phase recorded on the instance.
#
# Deliberately direct on-chain, not via a backend service: unlike
# whitelisting/deposits/settlement, no backend exposes an oracle price-update
# endpoint — price feeds are an oracle-operator action, outside the
# curator/investor UI flows.
#
# Requires scripts/local/local-deploy.sh to have already created the vault, which
# is also what publishes the oracle instance id and mirrors the admin key into
# .keys/.
#
# Usage:
#   ./scripts/local/local-update-price.sh 1050000   # raw PRICE_PRECISION units: 1_000_000 = $1.00
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/common.sh"
cd "$REPO_ROOT"

PRICE_RAW="${1:-}"
[[ "$PRICE_RAW" =~ ^[0-9]+$ ]] || die "usage: $0 <price_raw>   (integer PRICE_PRECISION units, e.g. 1050000 = \$1.05)"

require_bin kubectl
require_bin npx
require_cluster

# Load local.config if present; a fresh CI agent (the PR smoke test) has none,
# so the required values (NAMESPACE, VALIDATOR_MODE, VAULT_*) come from the
# environment instead — the checks below catch any that are genuinely missing.
[[ -f "$SCRIPT_DIR/local.config" ]] && load_config "$SCRIPT_DIR/local.config"

require_validator_mode

trap cleanup_run EXIT

forward_test_validator
wait_for_forwards
export RPC_URL="$AGENT_RPC_URL"

# The wrapper instance id is the deploy's own choice, so it comes from what the
# initialize phase published rather than from a convention.
VTOKEN_ORACLE_ID="$(kubectl -n "$NAMESPACE" get configmap protocol-deploy-addresses \
  -o jsonpath='{.data.vtoken-oracle-id}')"
[[ -n "$VTOKEN_ORACLE_ID" ]] || die "configmap protocol-deploy-addresses has no vtoken-oracle-id — has the vault been deployed?"
export VTOKEN_ORACLE_ID

# local-vault-setup.ts loads the wrapper admin out of KEYS_DIR itself, so it is
# pointed at the directory the key was extracted into for this run.
role_keypair vtoken-wrapper-admin
KEYS_DIR="$ROLE_KEYS_DIR" npx tsx "$REPO_ROOT/scripts/local/local-vault-setup.ts" update-price "$PRICE_RAW"
