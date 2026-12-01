#!/usr/bin/env bash
# Settles whatever deposit proposals are currently pending on the local vault.
#
# Requires scripts/local/local-deploy.sh to have already deployed investor-backend
# and curator-backend and bound the local vault to RBAC.
#
# Usage:
#   ./scripts/local/local-settlement.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/common.sh"
cd "$REPO_ROOT"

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

echo "=== port-forwarding curator-backend, investor-backend, and indexer-query ==="
forward_service curator-backend-curator-backend 18281:8281
forward_service investor-backend-investor-backend 18380:8380
forward_service indexer-query-indexer-query 18180:8180
forward_test_validator
wait_for_forwards

# The curator wallet rbac granted the proxied instructions to, not a role key the cluster
# generated: `initialize.custodiedSigners` names this address, and curator-backend holds
# no key for it. See helm/protocol-init/values-local.yaml.
npx tsx "$REPO_ROOT/scripts/local/local-settlement-via-services.ts" \
  --curator-keypair="$REPO_ROOT/deployment/test-principals/curator.json" \
  --curator-backend-url="http://127.0.0.1:18281" \
  --investor-backend-url="http://127.0.0.1:18380" \
  --indexer-query-url="http://127.0.0.1:18180" \
  --rpc-url="$AGENT_RPC_URL" \
  --vault-id="$VAULT_ID" \
  --vault-program-id="$VAULT_PROGRAM_ID"
