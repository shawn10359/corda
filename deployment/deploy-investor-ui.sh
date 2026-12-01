#!/usr/bin/env bash
# Deploy corda-rr Helm chart to AKS or, with --environment local, to a local cluster.
# Called by Jenkinsfile.deploy-services — on-demand manual deploy.
#
# The SSR Solana endpoint is not a flag: the chart builds it from the solana.cluster the
# environment's values file sets, or reads it from the helius-credentials Secret where that
# is left empty.
#
# Browser-facing runtime config is not a script flag either — the key-less public RPC url
# (config.publicSolanaRpcUrl, which unlike the SSR one is safe to ship to a browser), the KYC
# mock (config.publicKycMock), the Sentry DSN and the public hostname all live in the per-mode
# values overlays (values-<environment>.yaml) and reach the browser via window.ENV.
#
# Devnet fetches the Privy app id from investor-backend GET /v1/config; the local/CI
# overlays supply the browser's investor-backend URL and Privy app id via extraEnv.
#
# --environment local is a special case: it skips the AKS connect step, uses whatever cluster
# kubectl already points at, uses the "corda-rr" image built locally instead of Artifactory,
# disables sumsub (no sumsub-credentials secret exists locally), and enables the
# browser-side KYC mock (with sumsub off, the KYC token route would otherwise return 503
# and block the UI's onboarding flow).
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
    --namespace)        NAMESPACE_OVERRIDE="$2"; shift 2 ;;
    --environment)      ENVIRONMENT="$2";       shift 2 ;;
    --image-tag)        IMAGE_TAG="$2";         shift 2 ;;
    *) echo "Unknown argument: $1"; exit 1 ;;
  esac
done

for var in ENVIRONMENT IMAGE_TAG; do
  if [[ -z "${!var}" ]]; then
    echo "ERROR: --$(echo "$var" | tr '[:upper:]' '[:lower:]' | tr '_' '-') is required"
    exit 1
  fi
done

# --namespace overrides just the namespace (ENVIRONMENT still selects the
# cluster/registry), so the PR smoke test can deploy into a throwaway namespace
# on the devnet cluster. Mirrors deploy-investor-gateway.sh.
NAMESPACE="${NAMESPACE_OVERRIDE:-$(environment_namespace "${ENVIRONMENT}")}"

# ── Connect to AKS ────────────────────────────────────────────────────────────

connect_to_cluster "${ENVIRONMENT}"

# ── Deploy corda-rr ───────────────────────────────────────────────────────────

echo "=== Deploying corda-rr (tag: ${IMAGE_TAG}) ==="

# Per-mode config (registry, public ingress and its hostname, sumsub/KYC, dev panel,
# entry-gate bypass, public RPC url, Sentry, resource sizing) lives in layered values
# overlays — see helm/corda-rr/values-<environment>.yaml.
CHART="${CHART_DIR}/corda-rr"
VALUES=(--values "${CHART}/values.yaml")
require_environment_values "${CHART}" "${ENVIRONMENT}"
VALUES+=(--values "${CHART}/values-${ENVIRONMENT}.yaml")
# local has the image cached and no AKS scheduling latency — fail fast.
if [[ "${ENVIRONMENT}" == "local" ]]; then
  WAIT_TIMEOUT="1m"
else
  WAIT_TIMEOUT="5m"
fi

helm upgrade --install corda-rr "${CHART}" \
  --namespace "${NAMESPACE}" \
  --set image.tag="${IMAGE_TAG}" \
  "${VALUES[@]}" \
  --wait \
  --timeout "${WAIT_TIMEOUT}"

# ── Smoke test ────────────────────────────────────────────────────────────────

# corda-rr is a Remix frontend — it has no /healthz. A 302 (redirect to login)
# on / confirms the app is up.
echo "=== Smoke testing corda-rr / ==="
trap cleanup_run EXIT
forward_service corda-rr-corda-rr 13000:3000
HTTP_STATUS="$(http_probe http://127.0.0.1:13000/ | tail -n1)"

if [[ "${HTTP_STATUS}" != "200" && "${HTTP_STATUS}" != "302" ]]; then
  echo "ERROR: / returned ${HTTP_STATUS}"
  exit 1
fi

echo "=== Smoke test passed (HTTP ${HTTP_STATUS}) ==="
echo "=== corda-rr deploy complete ==="
