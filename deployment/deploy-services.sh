#!/usr/bin/env bash
set -euo pipefail

# One service's Helm release, with the arguments its deployment/deploy-<service>.sh takes
# assembled the same way in every environment.
#
# The releases themselves were never the thing that drifted — .cd/Jenkinsfile.deploy-services
# and the smoke test have always called the same deploy-*.sh scripts. What drifted was which
# flags each got and what values they carried, spelled out twice: once as inlined `sh` blocks
# in that pipeline and once as a function per service in the throwaway stack. This is that
# assembly, in one place, so a flag added for one environment reaches the other.
#
# Usage: deploy-services.sh <service>
#
# Services, one release each:
#   investor-records · indexer-ingest · indexer-query · investor-gateway · investor-ui
#   investor-backend · curator-backend · curator-ui · chainlink-watcher
#
# Which services an environment deploys, and in what order, is the caller's: a real
# deployment gets a Jenkins stage per service so one can be redeployed on its own, and a
# throwaway stack brings them up in parallel groups because its wall-clock is a PR's wait.
#
# Configuration comes from the environment. Required: ENVIRONMENT, NAMESPACE and IMAGE_TAG.
#
# Optional: INVESTOR_PRIVY_APP_ID with INVESTOR_PRIVY_APP_SECRET, and HYPERNATIVE_CLIENT_ID
# with HYPERNATIVE_SCREENER_POLICY_ID where a throwaway stack brings its own screener account.
# They are env vars rather than parameters so no credential reaches a command line.

source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
cd "$REPO_ROOT"

# Everything from the header block down to the first line that is not a comment, so a paragraph
# added above reaches --help without a line number here being updated to match.
usage() { sed -n '4,/^[^#]/p' "${BASH_SOURCE[0]}" | sed -n 's/^# \{0,1\}//p' >&2; }

case "${1:-}" in -h|--help) usage; exit 0 ;; esac
SERVICE="${1:?a service is required — see the list above}"

[[ -n "${ENVIRONMENT:-}" ]] || die "ENVIRONMENT is not set"
[[ -n "${NAMESPACE:-}"   ]] || die "NAMESPACE is not set"
[[ -n "${IMAGE_TAG:-}"   ]] || die "IMAGE_TAG is not set"

deploy_params "$ENVIRONMENT"

# Before the vault is logged below, which is the first thing here that needs a cluster. Each
# deploy-<service>.sh calls this again and a working context is left alone, so the only cost
# of connecting here is the line it logs.
connect_to_cluster "$ENVIRONMENT"

# Logged rather than passed on: what the charts read for themselves is still worth having in
# the build output, and an unpublished address fails here rather than inside a render.
log "serving vault $(require_deployed_address vault-id) on program $(require_deployed_address vault-program)"

# What every release takes. --namespace is passed even though the scripts derive the
# environment's own namespace themselves, because a throwaway namespace is named after
# the build rather than the environment and the two paths should not differ in how they say
# where to deploy.
COMMON_FLAGS=(
  --environment "$ENVIRONMENT"
  --namespace "$NAMESPACE"
  --image-tag "$IMAGE_TAG"
)

# A schema migration rather than a service, so it takes no image tag.
investor_records() {
  "$REPO_ROOT/deployment/deploy-investor-records.sh" \
    --environment "$ENVIRONMENT" \
    --namespace "$NAMESPACE"
}

indexer_ingest() {
  "$REPO_ROOT/deployment/deploy-indexer-ingest.sh" "${COMMON_FLAGS[@]}"
}

indexer_query() {
  "$REPO_ROOT/deployment/deploy-indexer-query.sh" "${COMMON_FLAGS[@]}"
}

# A real environment keeps its screener configuration in helm/investor-gateway/values-<env>.yaml
# and its secret in a Terraform-managed Secret. Only a throwaway stack brings its own, which is
# why VALIDATOR_MODE gates this: a value exported on the machine running the deploy must not
# reach an environment that has its own.
investor_gateway() {
  local screening=()
  if [[ "$VALIDATOR_MODE" != external ]]; then
    [[ -z "${HYPERNATIVE_CLIENT_ID:-}" ]] \
      || screening+=(--hypernative-client-id "$HYPERNATIVE_CLIENT_ID")
    [[ -z "${HYPERNATIVE_SCREENER_POLICY_ID:-}" ]] \
      || screening+=(--hypernative-screener-policy-id "$HYPERNATIVE_SCREENER_POLICY_ID")
  fi

  "$REPO_ROOT/deployment/deploy-investor-gateway.sh" \
    "${COMMON_FLAGS[@]}" \
    ${screening[@]+"${screening[@]}"}
}

investor_ui() {
  "$REPO_ROOT/deployment/deploy-investor-ui.sh" "${COMMON_FLAGS[@]}"
}

# Privy issues the investor DIDs. Only a real environment has an app to issue them under,
# and only its secret is sensitive — the app id ships to the browser from /v1/config.
investor_backend() {
  local privy=()
  if [[ -n "${INVESTOR_PRIVY_APP_ID:-}" ]]; then
    [[ -n "${INVESTOR_PRIVY_APP_SECRET:-}" ]] \
      || die "[investor-backend] INVESTOR_PRIVY_APP_ID is set but INVESTOR_PRIVY_APP_SECRET is not"
    privy+=(--privy-app-id "$INVESTOR_PRIVY_APP_ID" --privy-app-secret "$INVESTOR_PRIVY_APP_SECRET")
  fi

  "$REPO_ROOT/deployment/deploy-investor-backend.sh" \
    "${COMMON_FLAGS[@]}" \
    ${privy[@]+"${privy[@]}"}
}

curator_backend() {
  "$REPO_ROOT/deployment/deploy-curator-backend.sh" "${COMMON_FLAGS[@]}"
}

curator_ui() {
  "$REPO_ROOT/deployment/deploy-curator-ui.sh" "${COMMON_FLAGS[@]}"
}

# The vToken price is the one a watcher is deployed for. Whether this environment gets one at
# all is the script's own call, from the oracle mode helm/protocol-init states, so naming this
# service where there is no Chainlink cache to push into is a no-op rather than a failure.
chainlink_watcher() {
  "$REPO_ROOT/deployment/deploy-chainlink-watcher.sh" \
    "${COMMON_FLAGS[@]}" \
    --oracle vtoken
}

SERVICES=(
  investor-records
  indexer-ingest
  indexer-query
  investor-gateway
  investor-ui
  investor-backend
  curator-backend
  curator-ui
  chainlink-watcher
)

for service in "${SERVICES[@]}"; do
  [[ "$service" == "$SERVICE" ]] || continue
  log "=== deploying $service to $NAMESPACE ==="
  "${service//-/_}"
  exit 0
done
usage
die "unknown service: $SERVICE"
