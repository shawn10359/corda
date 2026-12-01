#!/usr/bin/env bash
# Deploy curator-backend Helm chart to AKS or, with --environment local, to a local cluster.
# Called by Jenkinsfile.deploy-services — on-demand manual deploy.
#
# Usage:
#   ./deployment/deploy-curator-backend.sh \
#     --environment <environment> \
#     --image-tag   <image-tag>
#
# The Solana endpoint is not a flag: the chart builds it from the solana.cluster the
# environment's values file sets, or reads it from the helius-credentials Secret where that
# is left empty. The key-less endpoint the browser is told to use is a values overlay
# setting (config.publicSolanaRpcUrl), not a flag either.
#
# The signers are not flags either. Every proxied instruction is signed by a custody wallet
# or a multisig the backend has no key for, except the two vToken whitelist ones, which the
# KYC webhook submits unattended and which the chart signs with the key protocol-init granted
# them to. The chart reads all of that out of the protocol-deploy-addresses ConfigMap the
# initialize phase publishes, so which instruction is signed how is settled in
# helm/protocol-init/values-<environment>.yaml. See "Signers" and "Startup checks" in
# apps/curator-ui/backend/README.md for what each signer kind means and what the backend
# checks before it serves.
#
# --environment local is a special case: it skips the AKS connect step, uses whatever cluster
# kubectl already points at, and uses the "curator-backend" image built locally instead of
# Artifactory.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/common.sh"

CHART_DIR="${REPO_ROOT}/helm"

# ── Argument parsing ──────────────────────────────────────────────────────────

ENVIRONMENT=""
IMAGE_TAG=""
NAMESPACE_OVERRIDE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --namespace)                 NAMESPACE_OVERRIDE="$2";        shift 2 ;;
    --environment)               ENVIRONMENT="$2";               shift 2 ;;
    --image-tag)                 IMAGE_TAG="$2";                 shift 2 ;;
    *) echo "Unknown argument: $1"; exit 1 ;;
  esac
done

NAMESPACE="${NAMESPACE_OVERRIDE:-$(environment_namespace "${ENVIRONMENT}")}"

for var in ENVIRONMENT IMAGE_TAG; do
  if [[ -z "${!var}" ]]; then
    echo "ERROR: --$(echo "$var" | tr '[:upper:]' '[:lower:]' | tr '_' '-') is required"
    exit 1
  fi
done

# ── Connect to cluster ────────────────────────────────────────────────────────

connect_to_cluster "${ENVIRONMENT}"

# ── Deploy curator-backend ────────────────────────────────────────────────────

echo "=== Deploying curator-backend (tag: ${IMAGE_TAG}) ==="

# Per-mode config (registry, public ingress + class, investorPrivy/sumsub,
# resource sizing) lives in layered values overlays — see
# helm/curator-backend/values-<environment>.yaml. This script picks the overlay and passes
# the image tag; everything else is either in the overlay or read from the cluster.
CHART="${CHART_DIR}/curator-backend"
VALUES=(--values "${CHART}/values.yaml")
require_environment_values "${CHART}" "${ENVIRONMENT}"
VALUES+=(--values "${CHART}/values-${ENVIRONMENT}.yaml")
# local has the image cached and no AKS scheduling latency — fail fast.
if [[ "${ENVIRONMENT}" == "local" ]]; then
  WAIT_TIMEOUT="1m"
else
  WAIT_TIMEOUT="5m"
fi

helm upgrade --install curator-backend "${CHART}" \
  "${VALUES[@]}" \
  --namespace "${NAMESPACE}" \
  --set "image.tag=${IMAGE_TAG}" \
  --wait \
  --timeout "${WAIT_TIMEOUT}"

# ── Smoke test ────────────────────────────────────────────────────────────────

echo "=== Smoke testing curator-backend /healthz ==="
trap cleanup_run EXIT
forward_service curator-backend-curator-backend 18281:8281
HTTP_STATUS="$(http_probe http://127.0.0.1:18281/healthz | tail -n1)"

if [[ "${HTTP_STATUS}" != "200" ]]; then
  echo "ERROR: /healthz returned ${HTTP_STATUS}"
  exit 1
fi

echo "=== Smoke test passed (HTTP ${HTTP_STATUS}) ==="
echo "=== curator-backend deploy complete ==="
