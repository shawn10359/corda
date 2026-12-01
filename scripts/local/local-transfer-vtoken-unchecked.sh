#!/usr/bin/env bash
# Transfers half of an investor's vToken balance to a freshly generated account via SPL
# Token's plain (unchecked) Transfer instruction — see
# scripts/local/local-transfer-vtoken-unchecked.ts for what it actually does.
#
# Entirely a direct on-chain transaction: no curator-backend/investor-backend call, so
# it proves the indexer's vToken-mint stream captures a transfer no service ever touched.
#
# Requires the investor to already hold vTokens from a settled deposit — see
# scripts/local/local-settlement.sh.
#
# Usage:
#   ./scripts/local/local-transfer-vtoken-unchecked.sh .keys/sim_alice.json
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/common.sh"
cd "$REPO_ROOT"

INVESTOR_KEYPAIR="${1:-}"
[[ -n "$INVESTOR_KEYPAIR" ]] || die "usage: $0 <path-to-investor-keypair>   (e.g. .keys/sim_alice.json)"

require_bin kubectl
require_bin npx
require_cluster

# Load local.config if present; a fresh CI agent (the PR smoke test) has none,
# so the required values (NAMESPACE, VALIDATOR_MODE, VAULT_*) come from the
# environment instead — the checks below catch any that are genuinely missing.
[[ -f "$SCRIPT_DIR/local.config" ]] && load_config "$SCRIPT_DIR/local.config"
VAULT_PROGRAM_ID="$(program_id vault)"
VAULT_ID="${VAULT_ID:-$(deployed_vault_id)}"

require_validator_mode

trap cleanup_run EXIT

forward_test_validator
wait_for_forwards

# .keys/deploy-authority.json already pays for every other local script's fees/rent —
# the investor deliberately never holds SOL (see local-fund-investor.sh).
npx tsx "$REPO_ROOT/scripts/local/local-transfer-vtoken-unchecked.ts" \
  --investor-keypair="$INVESTOR_KEYPAIR" \
  --fee-payer-keypair="$REPO_ROOT/.keys/deploy-authority.json" \
  --rpc-url="$AGENT_RPC_URL" \
  --vault-program-id="$VAULT_PROGRAM_ID" \
  --vault-id="$VAULT_ID"
