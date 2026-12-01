#!/usr/bin/env bash
# Deploy indexer-ingest Helm chart to AKS (or, with --environment local, to a local cluster).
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

# ── Deploy indexer-ingest ─────────────────────────────────────────────────────

echo "=== Deploying indexer-ingest (tag: ${IMAGE_TAG}) ==="

# Per-mode config (registry, resource sizing) lives in layered values overlays —
# see helm/indexer-ingest/values-<environment>.yaml, which is also where the database
# this namespace connects to is named. This script only picks the overlay and passes
# the one dynamic value, the image tag.
CHART="${CHART_DIR}/indexer-ingest"
VALUES=(--values "${CHART}/values.yaml")
require_environment_values "${CHART}" "${ENVIRONMENT}"
VALUES+=(--values "${CHART}/values-${ENVIRONMENT}.yaml")

helm upgrade --install indexer-ingest "${CHART}" \
  "${VALUES[@]}" \
  --namespace "${NAMESPACE}" \
  --set "image.tag=${IMAGE_TAG}" \
  --wait \
  --timeout 5m

# indexer-ingest has no HTTP endpoint (just a livenessProbe running `pgrep -f indexer`), so
# there's nothing to smoke-test here beyond the pod reaching Ready above.
echo "=== indexer-ingest deploy complete ==="
