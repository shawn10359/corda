#!/usr/bin/env bash
# Whitelist a wallet for the local vault's vToken, through the rbac proxy signed by the
# vToken whitelist signer — see scripts/local/local-whitelist-investor.ts for why it goes
# straight on chain rather than through curator-backend.
#
# Requires scripts/local/local-deploy.sh to have already created the vault and granted
# that key the add_to_vtoken_whitelist permission.
#
# Usage:
#   ./scripts/local/local-whitelist-investor.sh .keys/sim_alice.json
#   ./scripts/local/local-whitelist-investor.sh 73fWzDAfUgjYGiBe6XWC3fLD8rGzgDooZhTnvUS1WMos
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/common.sh"
cd "$REPO_ROOT"

WHO="${1:-}"
[[ -n "$WHO" ]] || die "usage: $0 <wallet-address-or-path-to-keypair>   (e.g. .keys/sim_alice.json, or a raw wallet address)"

require_bin kubectl
require_bin npx
require_cluster

# Load local.config if present; a fresh CI agent (the PR smoke test) has none,
# so the required values (NAMESPACE, VALIDATOR_MODE, VAULT_*) come from the
# environment instead — the checks below catch any that are genuinely missing.
[[ -f "$SCRIPT_DIR/local.config" ]] && load_config "$SCRIPT_DIR/local.config"
VAULT_PROGRAM_ID="$(program_id vault)"
RBAC_PROGRAM_ID="$(program_id rbac)"
VAULT_ID="${VAULT_ID:-$(deployed_vault_id)}"

require_validator_mode

trap cleanup_run EXIT

forward_test_validator
wait_for_forwards

role_keypair vtoken-whitelist-signer
npx tsx "$REPO_ROOT/scripts/local/local-whitelist-investor.ts" \
  --owner="$WHO" \
  --signer-keypair="$ROLE_KEYPAIR_FILE" \
  --rpc-url="$AGENT_RPC_URL" \
  --vault-program-id="$VAULT_PROGRAM_ID" \
  --rbac-program-id="$RBAC_PROGRAM_ID" \
  --vault-id="$VAULT_ID"
