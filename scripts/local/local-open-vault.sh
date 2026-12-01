#!/usr/bin/env bash
# Open the local vault for deposits and redemptions.
#
# The initialize phase leaves it paused: `resume` is granted to the curator wallet, not to
# a key the cluster holds. local-deploy.sh runs this straight after the deploy; run it by
# hand after a `pause`.
#
# Usage:
#   ./scripts/local/local-open-vault.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/common.sh"
cd "$REPO_ROOT"

require_bin kubectl
require_bin npx
require_cluster

# Load local.config if present; a fresh CI agent (the PR smoke test) has none,
# so the required values (NAMESPACE, VALIDATOR_MODE) come from the environment
# instead — the checks below catch any that are genuinely missing.
[[ -f "$SCRIPT_DIR/local.config" ]] && load_config "$SCRIPT_DIR/local.config"

require_validator_mode

trap cleanup_run EXIT

forward_service curator-backend-curator-backend 18281:8281
forward_test_validator
wait_for_forwards

# The curator wallet rbac granted the proxied instructions to, not a role key the cluster
# generated: `initialize.custodiedSigners` names this address, and curator-backend holds
# no key for it. See helm/protocol-init/values-local.yaml.
npx tsx "$REPO_ROOT/scripts/local/local-proxy-action-via-services.ts" \
  --keypair="$REPO_ROOT/deployment/test-principals/curator.json" \
  --action=resume \
  --body='{"deposits":true,"redemptions":true}' \
  --curator-backend-url="http://127.0.0.1:18281" \
  --rpc-url="$AGENT_RPC_URL"
