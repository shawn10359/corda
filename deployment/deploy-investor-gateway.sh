#!/usr/bin/env bash
# Deploy investor-gateway Helm chart to AKS or, to a local cluster.
# Called by Jenkinsfile.deploy-services — on-demand manual deploy.
#
# --environment local is a special case, it skips cloud related checks,
# uses whatever cluster kubectl already points at, and uses Docker image from local repository.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/common.sh"

CHART_DIR="${REPO_ROOT}/helm"

# ── Argument parsing ──────────────────────────────────────────────────────────

ENVIRONMENT=""
IMAGE_TAG=""
HYPERNATIVE_CLIENT_ID=""
HYPERNATIVE_SCREENER_POLICY_ID=""
NAMESPACE_OVERRIDE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --namespace)                    NAMESPACE_OVERRIDE="$2";              shift 2 ;;
    --environment)                  ENVIRONMENT="$2";                     shift 2 ;;
    --image-tag)                    IMAGE_TAG="$2";                       shift 2 ;;
    --hypernative-client-id)        HYPERNATIVE_CLIENT_ID="$2";           shift 2 ;;
    --hypernative-screener-policy-id) HYPERNATIVE_SCREENER_POLICY_ID="$2"; shift 2 ;;
    *) echo "Unknown argument: $1"; exit 1 ;;
  esac
done

for var in ENVIRONMENT IMAGE_TAG; do
  if [[ -z "${!var}" ]]; then
    echo "ERROR: --$(echo "$var" | tr '[:upper:]' '[:lower:]' | tr '_' '-') is required"
    exit 1
  fi
done

# Namespace defaults to the environment's standard one; --namespace overrides just
# the namespace so the PR smoke test can reuse the devnet cluster/registry in a
# throwaway namespace. ENVIRONMENT still selects independently the cluster + image
# registry — that's what lets .cd/Jenkinsfile.deploy-services (no override) and the
# .ci smoke test (override) share this script.
NAMESPACE="${NAMESPACE_OVERRIDE:-$(environment_namespace "${ENVIRONMENT}")}"

# ── Connect to cluster ────────────────────────────────────────────────────────

connect_to_cluster "${ENVIRONMENT}"

# ── Deploy investor-gateway ───────────────────────────────────────────────────

echo "=== Deploying investor-gateway (tag: ${IMAGE_TAG}) ==="

# Per-mode config (registry vs local image, resource sizing) lives in layered
# values overlays — see helm/investor-gateway/values-<environment>.yaml.
# This script only picks the overlay and passes the dynamic values (image tag,
# Hypernative ids).
CHART="${CHART_DIR}/investor-gateway"
VALUES=(--values "${CHART}/values.yaml")
require_environment_values "${CHART}" "${ENVIRONMENT}"
VALUES+=(--values "${CHART}/values-${ENVIRONMENT}.yaml")
# local has the image cached and no AKS scheduling latency — fail fast.
if [[ "${ENVIRONMENT}" == "local" ]]; then
  WAIT_TIMEOUT="1m"
else
  WAIT_TIMEOUT="5m"
fi

# A real environment's screener configuration is in its values overlay; only a throwaway stack
# brings its own, from scripts/local/local.config or the CI environment.
HYPERNATIVE_ARGS=()
[[ -z "${HYPERNATIVE_CLIENT_ID}" ]] \
  || HYPERNATIVE_ARGS+=(--set "gateway.hypernative.clientId=${HYPERNATIVE_CLIENT_ID}")
[[ -z "${HYPERNATIVE_SCREENER_POLICY_ID}" ]] \
  || HYPERNATIVE_ARGS+=(--set "gateway.hypernative.screenerPolicyId=${HYPERNATIVE_SCREENER_POLICY_ID}")

echo "=== Waiting for investor-gateway to become ready (up to ${WAIT_TIMEOUT}; helm prints nothing while it waits) ==="
if ! helm upgrade --install investor-gateway "${CHART}" \
  "${VALUES[@]}" \
  --namespace "${NAMESPACE}" \
  --set "image.tag=${IMAGE_TAG}" \
  ${HYPERNATIVE_ARGS[@]+"${HYPERNATIVE_ARGS[@]}"} \
  --wait \
  --timeout "${WAIT_TIMEOUT}"; then
  echo "ERROR: helm upgrade --install failed" >&2

  if [[ "${ENVIRONMENT}" == "local" ]]; then
    echo "If the pod is crash-looping, this is most likely Cloudflare Zero Trust / WARP intercepting the" >&2
    echo "gateway's outbound call to Hypernative with a TLS cert it doesn't trust. Turn off Zero Trust /" >&2
    echo "WARP on this machine and re-run deployment/deploy-local.sh. Last crash logs:" >&2
    kubectl -n "${NAMESPACE}" logs -l app.kubernetes.io/name=investor-gateway --previous --tail=30 2>/dev/null >&2 || true
  fi
  exit 1
fi

# ── Smoke test ────────────────────────────────────────────────────────────────

echo "=== Smoke testing investor-gateway /healthz ==="
trap cleanup_run EXIT
forward_service investor-gateway-investor-gateway 18280:8280
HTTP_STATUS="$(http_probe http://127.0.0.1:18280/healthz | tail -n1)"

if [[ "${HTTP_STATUS}" != "200" ]]; then
  echo "ERROR: /healthz returned ${HTTP_STATUS}"
  exit 1
fi

echo "=== Smoke test passed (HTTP ${HTTP_STATUS}) ==="
echo "=== investor-gateway deploy complete ==="
