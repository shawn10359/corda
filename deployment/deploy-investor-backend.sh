#!/usr/bin/env bash
# Deploy investor-backend Helm chart to AKS or, with --environment local, to a local cluster.
# Called by Jenkinsfile.deploy-services — on-demand manual deploy.
#
# --privy-app-id and --privy-app-secret are optional. When supplied the script
# creates/updates the investor-backend-privy k8s secret so the helm chart can
# mount it. Leave both blank to reuse whatever secret is already in the cluster
# (--environment local always disables Privy instead).
#
# --environment local is a special case: it skips the AKS connect step, uses whatever cluster
# kubectl already points at, and uses the "investor-backend" image built locally instead of
# Artifactory.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/common.sh"

CHART_DIR="${REPO_ROOT}/helm"

# ── Argument parsing ──────────────────────────────────────────────────────────

ENVIRONMENT=""
IMAGE_TAG=""
PRIVY_APP_ID=""
PRIVY_APP_SECRET=""
NAMESPACE_OVERRIDE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --namespace)        NAMESPACE_OVERRIDE="$2"; shift 2 ;;
    --environment)      ENVIRONMENT="$2";      shift 2 ;;
    --image-tag)        IMAGE_TAG="$2";        shift 2 ;;
    --privy-app-id)     PRIVY_APP_ID="$2";     shift 2 ;;
    --privy-app-secret) PRIVY_APP_SECRET="$2"; shift 2 ;;
    *) echo "Unknown argument: $1"; exit 1 ;;
  esac
done

for var in ENVIRONMENT IMAGE_TAG; do
  if [[ -z "${!var}" ]]; then
    echo "ERROR: --$(echo "$var" | tr '[:upper:]' '[:lower:]' | tr '_' '-') is required"
    exit 1
  fi
done

if [[ -n "${PRIVY_APP_ID}" && -z "${PRIVY_APP_SECRET}" ]] || \
   [[ -z "${PRIVY_APP_ID}" && -n "${PRIVY_APP_SECRET}" ]]; then
  echo "ERROR: --privy-app-id and --privy-app-secret must both be supplied or both omitted"
  exit 1
fi

NAMESPACE="${NAMESPACE_OVERRIDE:-$(environment_namespace "${ENVIRONMENT}")}"

# ── Connect to cluster ────────────────────────────────────────────────────────

connect_to_cluster "${ENVIRONMENT}"

# ── Create/update investor-backend-privy secret ───────────────────────────────

if [[ -n "${PRIVY_APP_ID}" ]]; then
  echo "=== Updating investor-backend-privy secret ==="
  kubectl -n "${NAMESPACE}" create secret generic investor-backend-privy \
    --from-literal=appId="${PRIVY_APP_ID}" \
    --from-literal=appSecret="${PRIVY_APP_SECRET}" \
    --save-config \
    --dry-run=client -o yaml | kubectl apply -f -
fi

# ── Deploy investor-backend ───────────────────────────────────────────────────

echo "=== Deploying investor-backend (tag: ${IMAGE_TAG}) ==="

# Per-mode config (registry vs local image, ingress on/off, Privy on/off,
# resource sizing) lives in layered Helm values overlays — see
# helm/investor-backend/values-<environment>.yaml. This script only picks the
# overlay and passes the genuinely dynamic values (image tag, namespace); the
# Privy secret is created above when creds are given.
CHART="${CHART_DIR}/investor-backend"
VALUES=(--values "${CHART}/values.yaml")
require_environment_values "${CHART}" "${ENVIRONMENT}"
VALUES+=(--values "${CHART}/values-${ENVIRONMENT}.yaml")
# local has the image cached and no AKS scheduling latency — fail fast.
if [[ "${ENVIRONMENT}" == "local" ]]; then
  WAIT_TIMEOUT="1m"
else
  WAIT_TIMEOUT="5m"
fi

helm upgrade --install investor-backend "${CHART}" \
  "${VALUES[@]}" \
  --namespace "${NAMESPACE}" \
  --set "image.tag=${IMAGE_TAG}" \
  --wait \
  --timeout "${WAIT_TIMEOUT}"

# ── Smoke test ────────────────────────────────────────────────────────────────

echo "=== Smoke testing investor-backend /v1/healthz ==="
trap cleanup_run EXIT
forward_service investor-backend-investor-backend 18380:8380
HEALTH_BODY="$(http_probe http://127.0.0.1:18380/v1/healthz)"

HTTP_STATUS=$(printf '%s' "${HEALTH_BODY}" | tail -n1)
HEALTH_JSON=$(printf '%s' "${HEALTH_BODY}" | sed '$d')

if [[ "${HTTP_STATUS}" != "200" ]]; then
  echo "ERROR: /v1/healthz returned ${HTTP_STATUS}"
  exit 1
fi

# Confirm the shipped gateway-only image, not an accidental test-signer build
# that would sign attestations locally and bypass Hypernative screening.
if command -v jq >/dev/null 2>&1; then
  ATTESTATION_MODE=$(printf '%s' "${HEALTH_JSON}" | jq -r '.attestationMode')
  if [[ "${ATTESTATION_MODE}" != "gateway" ]]; then
    echo "ERROR: attestationMode is '${ATTESTATION_MODE}', expected 'gateway'"
    echo "       The deployed image signs attestations locally — wrong build."
    exit 1
  fi
else
  echo "WARNING: jq not found — skipping attestationMode check"
fi

echo "=== Smoke test passed (HTTP ${HTTP_STATUS}, attestationMode=gateway) ==="
echo "=== investor-backend deploy complete ==="
