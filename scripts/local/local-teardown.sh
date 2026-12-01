#!/usr/bin/env bash
# Tear down the local Kubernetes deployment entirely: deletes the whole
# corda-protocol-local namespace (investor-gateway) plus the locally-built investor-gateway image.
#
# Usage: ./scripts/local/local-teardown.sh [config-file]   # defaults to scripts/local/local.config
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/common.sh"
CONFIG_FILE="${1:-$SCRIPT_DIR/local.config}"
cd "$REPO_ROOT"

# NAMESPACE comes from the config file (see scripts/local/example.config) so teardown
# targets the same namespace the deploy used.
load_config "$CONFIG_FILE"
[[ -n "${NAMESPACE:-}" ]] || die "NAMESPACE is not set in $CONFIG_FILE"

IMAGE="investor-gateway:local"

if kubectl get namespace "$NAMESPACE" >/dev/null 2>&1; then
  log "namespace '$NAMESPACE' found — deleting (this can take a minute)"
  kubectl delete namespace "$NAMESPACE" --ignore-not-found=true --wait=true
else
  log "namespace '$NAMESPACE' not present — nothing to delete"
fi

#if [[ -n "$(docker images -q "$IMAGE" 2>/dev/null)" ]]; then
#  log "local image '$IMAGE' found — removing"
#  docker rmi -f "$IMAGE" >/dev/null
#else
#  log "local image '$IMAGE' not present — nothing to remove"
#fi


LEDGER_DIR="$REPO_ROOT/test-ledger"

# Matches start_host_validator() in local-deploy.sh, which starts this same
# process (--ledger pointed at $LEDGER_DIR) with nohup/disown and no PID file.
if pgrep -f "solana-test-validator.*${LEDGER_DIR}" >/dev/null 2>&1; then
  log "host solana-test-validator (VALIDATOR_MODE=host) found — stopping"
  pkill -f "solana-test-validator.*${LEDGER_DIR}" || true
else
  log "no host solana-test-validator running — nothing to stop"
fi

log "done"
