#!/usr/bin/env bash
# Creates one investor's deposit proposal.
# Represents one investor's own activity.
# Run scripts/local/local-settlement.sh afterwards.
#
# Requires scripts/local/local-deploy.sh to have already deployed investor-backend.
#
# Usage:
#   ./scripts/local/local-deposit-investor.sh .keys/sim_alice.json 1000
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/common.sh"
cd "$REPO_ROOT"

INVESTOR_KEYPAIR="${1:-}"
AMOUNT_STABLECOIN="${2:-}"
[[ -n "$INVESTOR_KEYPAIR" && -n "$AMOUNT_STABLECOIN" ]] \
  || die "usage: $0 <path-to-investor-keypair> <amount-stablecoin>   (e.g. .keys/sim_alice.json 100)"

require_bin kubectl
require_bin npx
require_cluster

# Load local.config if present; a fresh CI agent (the PR smoke test) has none,
# so the required values (NAMESPACE, VALIDATOR_MODE, VAULT_*) come from the
# environment instead — the checks below catch any that are genuinely missing.
[[ -f "$SCRIPT_DIR/local.config" ]] && load_config "$SCRIPT_DIR/local.config"

require_validator_mode

trap cleanup_run EXIT

echo "=== port-forwarding investor-backend and indexer-query ==="
forward_service investor-backend-investor-backend 18380:8380
# So local-deposit-investor-via-services.ts can print the resulting deposit
# proposal back from indexer-query at the end — investor-backend has no "list
# my deposits" endpoint of its own.
forward_service indexer-query-indexer-query 18180:8180
forward_test_validator
wait_for_forwards

npx tsx "$REPO_ROOT/scripts/local/local-deposit-investor-via-services.ts" \
  --investor-keypair="$INVESTOR_KEYPAIR" \
  --amount-stablecoin="$AMOUNT_STABLECOIN" \
  --investor-backend-url="http://127.0.0.1:18380" \
  --indexer-query-url="http://127.0.0.1:18180" \
  --rpc-url="$AGENT_RPC_URL" \
  ${PRIVY_ACCESS_TOKEN:+--privy-access-token="$PRIVY_ACCESS_TOKEN"}
