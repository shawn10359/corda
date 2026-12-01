#!/usr/bin/env bash
# Create the investor_records database on the environment's Postgres server and apply its schema,
# with helm/investor-records-migrations. Its Job runs as a pre-install/pre-upgrade hook, so
# `helm upgrade` returns once the migration has finished.
#
# An environment without a values overlay has no investor records database yet, and is skipped.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/common.sh"

ENVIRONMENT=""
NAMESPACE_OVERRIDE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --namespace)   NAMESPACE_OVERRIDE="$2"; shift 2 ;;
    --environment) ENVIRONMENT="$2";        shift 2 ;;
    *) echo "Unknown argument: $1"; exit 1 ;;
  esac
done

[[ -n "${ENVIRONMENT}" ]] || die "--environment is required"

NAMESPACE="${NAMESPACE_OVERRIDE:-$(environment_namespace "${ENVIRONMENT}")}"
CHART="${REPO_ROOT}/helm/investor-records-migrations"

if [[ ! -f "${CHART}/values-${ENVIRONMENT}.yaml" ]]; then
  log "no investor records database in ${ENVIRONMENT}; skipping migrations"
  exit 0
fi

connect_to_cluster "${ENVIRONMENT}"

TAG="$(flyway_image_tag)"
POSTGRES_TAG="$(postgres_image_tag)"
echo "=== Migrating investor records (flyway ${TAG}) ==="

if ! helm upgrade --install investor-records-migrations "${CHART}" \
  --values "${CHART}/values.yaml" \
  --values "${CHART}/values-${ENVIRONMENT}.yaml" \
  --namespace "${NAMESPACE}" \
  --set "image.tag=${TAG}" \
  --set "bootstrap.image.tag=${POSTGRES_TAG}" \
  --wait \
  --timeout 6m; then
  kubectl -n "${NAMESPACE}" logs job/investor-records-migrations --all-containers --prefix --tail 100 || true
  die "investor records migration failed"
fi

echo "=== investor records migrated ==="
