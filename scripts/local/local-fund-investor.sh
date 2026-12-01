#!/usr/bin/env bash
# Funds an investor with the stablecoin it deposits, against the local vault — see
# scripts/local/local-fund-investor.ts for what it actually does. Exercising the
# deployed stack, not deploying it: scripts/local/local-deploy.sh creates the vault
# but deliberately doesn't touch any investor.
#
# No SOL: the protocol payer covers every fee and every account's rent, so an
# investor that holds none is what the deposit below is meant to prove.
#
# Requires scripts/local/local-deploy.sh to have already created the vault.
#
# Usage:
#   ./scripts/local/local-fund-investor.sh .keys/sim_alice.json 1000
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/common.sh"
cd "$REPO_ROOT"

INVESTOR_KEYPAIR="${1:-}"
STABLECOIN_AMOUNT="${2:-}"
[[ -n "$INVESTOR_KEYPAIR" && -n "$STABLECOIN_AMOUNT" ]] \
  || die "usage: $0 <path-to-investor-keypair> <stablecoin-amount>   (e.g. .keys/sim_alice.json 1000)"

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

# .keys/deploy-authority.json is the authority the deploy gives the throwaway
# stablecoin mint, so it is the key that can issue it.
npx tsx "$REPO_ROOT/scripts/local/local-fund-investor.ts" \
  --investor-keypair="$INVESTOR_KEYPAIR" \
  --stablecoin-amount="$STABLECOIN_AMOUNT" \
  --mint-authority-keypair="$REPO_ROOT/.keys/deploy-authority.json" \
  --rpc-url="$AGENT_RPC_URL" \
  --vault-program-id="$VAULT_PROGRAM_ID" \
  --vault-id="$VAULT_ID" \
