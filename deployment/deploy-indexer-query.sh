#!/usr/bin/env bash
# Deploy indexer-query Helm chart to AKS (or, with --environment local, to a local cluster).
# Called by Jenkinsfile.deploy-services — on-demand manual deploy.
#
# --environment local and ci skip the AKS connect step and use whatever cluster kubectl
# already points at. local additionally uses the "indexer" image built locally instead of
# Artifactory, and connects to Postgres without requiring TLS.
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
    --namespace)          NAMESPACE_OVERRIDE="$2"; shift 2 ;;
    --environment)        ENVIRONMENT="$2";       shift 2 ;;
    --image-tag)          IMAGE_TAG="$2";          shift 2 ;;
    *) echo "Unknown argument: $1"; exit 1 ;;
  esac
done

for var in ENVIRONMENT IMAGE_TAG; do
  if [[ -z "${!var}" ]]; then
    echo "ERROR: --$(echo "$var" | tr '[:upper:]' '[:lower:]' | tr '_' '-') is required"
    exit 1
  fi
done

NAMESPACE="${NAMESPACE_OVERRIDE:-$(environment_namespace "${ENVIRONMENT}")}"

# ── Connect to cluster ────────────────────────────────────────────────────────

connect_to_cluster "${ENVIRONMENT}"

# ── Deploy indexer-query ──────────────────────────────────────────────────────

echo "=== Deploying indexer-query (tag: ${IMAGE_TAG}) ==="

# Per-mode config (registry, resource sizing) lives in layered values overlays —
# see helm/indexer-query/values-<environment>.yaml, which is also where the database
# this namespace connects to is named. This script only picks the overlay and passes
# the one dynamic value, the image tag.
CHART="${CHART_DIR}/indexer-query"
VALUES=(--values "${CHART}/values.yaml")
require_environment_values "${CHART}" "${ENVIRONMENT}"
VALUES+=(--values "${CHART}/values-${ENVIRONMENT}.yaml")

helm upgrade --install indexer-query "${CHART}" \
  "${VALUES[@]}" \
  --namespace "${NAMESPACE}" \
  --set "image.tag=${IMAGE_TAG}" \
  --wait \
  --timeout 5m

# ── Smoke test ────────────────────────────────────────────────────────────────

echo "=== Smoke testing indexer-query ==="
trap cleanup_run EXIT
forward_service indexer-query-indexer-query 18180:8180
HTTP_STATUS="$(http_probe http://127.0.0.1:18180/healthz | tail -n1)"
# Unlike every other indexer-query route, /api/vaults issues a live
# getProgramAccounts RPC call against the configured Solana validator rather
# than just reading Postgres — so it doubles as the one check here that
# actually proves the indexer can reach the validator, not just that its HTTP
# server is up.
VAULTS_RESPONSE=$(curl -s http://127.0.0.1:18180/api/vaults)

if [[ "${HTTP_STATUS}" != "200" ]]; then
  echo "ERROR: /healthz returned ${HTTP_STATUS}"
  exit 1
fi

if ! grep -Eq '^[[:space:]]*\[' <<<"${VAULTS_RESPONSE}"; then
  echo "ERROR: /api/vaults did not return a JSON array — likely no Solana RPC connectivity. response: ${VAULTS_RESPONSE}"
  exit 1
fi

# An empty array ("[]") is valid JSON and would pass the check above even with
# no Solana RPC connectivity at all if getProgramAccounts silently returned
# nothing — checking for at least one decoded vault's "address" field is what
# actually proves a real vault account was read back, not just that the route
# responded.
if ! grep -Eq '"address"[[:space:]]*:' <<<"${VAULTS_RESPONSE}"; then
  echo "ERROR: /api/vaults returned no vaults with an 'address' field — response: ${VAULTS_RESPONSE}"
  exit 1
fi

echo "=== Smoke test passed (healthz HTTP ${HTTP_STATUS}, /api/vaults reachable) ==="
echo "=== indexer-query deploy complete ==="
