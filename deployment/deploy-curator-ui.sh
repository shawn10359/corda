#!/usr/bin/env bash
# Deploy curator-ui Helm chart to AKS or, with --environment local, to a local cluster.
# Called by Jenkinsfile.deploy-services — on-demand manual deploy.
#
# --environment local is a special case: it skips the AKS connect step, uses whatever cluster
# kubectl already points at, and uses the "curator-ui" image built locally instead of Artifactory.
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
    --namespace)    NAMESPACE_OVERRIDE="$2"; shift 2 ;;
    --environment)  ENVIRONMENT="$2";  shift 2 ;;
    --image-tag)    IMAGE_TAG="$2";    shift 2 ;;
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

# ── Deploy curator-ui ─────────────────────────────────────────────────────────

echo "=== Deploying curator-ui (tag: ${IMAGE_TAG}) ==="

# Per-mode config (registry, ingress class, resource sizing) lives in layered values
# overlays — see helm/curator-ui/values-<environment>.yaml. This script picks the
# overlay and passes the one dynamic value, the image tag.
CHART="${CHART_DIR}/curator-ui"
VALUES=(--values "${CHART}/values.yaml")
require_environment_values "${CHART}" "${ENVIRONMENT}"
VALUES+=(--values "${CHART}/values-${ENVIRONMENT}.yaml")
# local has the image cached and no AKS scheduling latency — fail fast.
if [[ "${ENVIRONMENT}" == "local" ]]; then
  WAIT_TIMEOUT="1m"
else
  WAIT_TIMEOUT="5m"
fi

helm upgrade --install curator-ui "${CHART}" \
  "${VALUES[@]}" \
  --namespace "${NAMESPACE}" \
  --set "image.tag=${IMAGE_TAG}" \
  --wait \
  --timeout "${WAIT_TIMEOUT}"

# ── Smoke test ────────────────────────────────────────────────────────────────

echo "=== Smoke testing curator-ui ==="
trap cleanup_run EXIT
forward_service curator-ui-curator-ui 18080:8080
HTTP_STATUS="$(http_probe http://127.0.0.1:18080/ | tail -n1)"

if [[ "${HTTP_STATUS}" != "200" ]]; then
  echo "ERROR: / returned ${HTTP_STATUS}"
  exit 1
fi

echo "=== Smoke test passed (HTTP ${HTTP_STATUS}) ==="
echo "=== curator-ui deploy complete ==="
