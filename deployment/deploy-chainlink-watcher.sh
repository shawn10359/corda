#!/usr/bin/env bash
# Deploy the chainlink-watcher Helm chart to AKS.
#
# The release follows the oracle mode helm/protocol-init/values-<environment>.yaml states:
# installed where the watched oracle is a chainlinkcache and uninstalled where it is not,
# so this runs in every environment and each gets the watcher it can actually use.
#
# Usage:
#   ./deployment/deploy-chainlink-watcher.sh \
#     --environment <environment> \
#     --image-tag   <image-tag> \
#     [--oracle vtoken|stablecoin]
#
# --oracle picks which of the vault's oracles is watched, and the chart defaults to vtoken.
# The chart reads the vault program and vault id from the protocol-deploy-addresses
# ConfigMap the initialize phase publishes, and the watcher reads everything else from the
# vault.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/common.sh"

CHART_DIR="${REPO_ROOT}/helm"

# ── Argument parsing ──────────────────────────────────────────────────────────

ENVIRONMENT=""
IMAGE_TAG=""
ORACLE="vtoken"
NAMESPACE_OVERRIDE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --namespace)   NAMESPACE_OVERRIDE="$2"; shift 2 ;;
    --environment) ENVIRONMENT="$2";        shift 2 ;;
    --image-tag)   IMAGE_TAG="$2";          shift 2 ;;
    --oracle)      ORACLE="$2";             shift 2 ;;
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

case "${ORACLE}" in
  vtoken|stablecoin) ;;
  *) die "--oracle must be vtoken or stablecoin, got '${ORACLE}'" ;;
esac

# ── Connect to cluster ────────────────────────────────────────────────────────

connect_to_cluster "${ENVIRONMENT}"

# ── Whether this environment has a watcher to run ─────────────────────────────

# Only a wrapper initialized as a Data Streams cache accepts a pushed report. Which mode a wrapper was
# initialized in is protocol-init's to state, so the release is uninstalled rather than
# skipped wherever that mode is something else: an environment moved off Chainlink would
# otherwise keep a watcher pushing into a wrapper that now refuses it.
ORACLE_MODE="$(settings_value "${ENVIRONMENT}" ".vault.initialConfig.${ORACLE}Oracle.mode")"
if [[ "${ORACLE_MODE}" != "chainlinkcache" ]]; then
  echo "=== no chainlink-watcher: ${ENVIRONMENT} runs a ${ORACLE} oracle in ${ORACLE_MODE} mode ==="
  helm uninstall chainlink-watcher --namespace "${NAMESPACE}" --ignore-not-found --wait
  exit 0
fi

# ── Deploy chainlink-watcher ──────────────────────────────────────────────────

echo "=== Deploying chainlink-watcher (tag: ${IMAGE_TAG}, oracle: ${ORACLE}) ==="

CHART="${CHART_DIR}/chainlink-watcher"
VALUES=(--values "${CHART}/values.yaml")
require_environment_values "${CHART}" "${ENVIRONMENT}"
VALUES+=(--values "${CHART}/values-${ENVIRONMENT}.yaml")

helm upgrade --install chainlink-watcher "${CHART}" \
  "${VALUES[@]}" \
  --namespace "${NAMESPACE}" \
  --set "image.tag=${IMAGE_TAG}" \
  --set "watcher.oracle=${ORACLE}" \
  --wait \
  --timeout 5m
