#!/usr/bin/env bash
# Build locally images that scripts/local/local-deploy.sh deploys.
#
# No config needed beyond IMAGE_TAG which defaults to "local".
#
# Usage:
#   ./scripts/local/local-build-images.sh [config-file]   # defaults to scripts/local/local.config
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/common.sh"
CONFIG_FILE="${1:-$SCRIPT_DIR/local.config}"
cd "$REPO_ROOT"

# ── Config ────────────────────────────────────────────────────────────────────

load_config "$CONFIG_FILE"

require_bin docker
require_bin npm

IMAGE_TAG="${IMAGE_TAG:-local}"
IMAGE="investor-gateway:${IMAGE_TAG}"
INDEXER_IMAGE="indexer:${IMAGE_TAG}"
INVESTOR_BACKEND_IMAGE="investor-backend:${IMAGE_TAG}"
CURATOR_BACKEND_IMAGE="curator-backend:${IMAGE_TAG}"
PROTOCOL_TOOLS_IMAGE="protocol-tools:${IMAGE_TAG}"
TEST_VALIDATOR_IMAGE="test-validator:${IMAGE_TAG}"
CORDA_RR_IMAGE="corda-rr:${IMAGE_TAG}"
CURATOR_UI_IMAGE="curator-ui:${IMAGE_TAG}"

# kind runs its own node containers, so a locally-built image must be loaded
# in explicitly; Docker Desktop's cluster shares the host daemon and needs no
# such step.
load_local_image_into_cluster() {
  local image="$1"
  local current_context
  current_context="$(kubectl config current-context 2>/dev/null || true)"
  if [[ "$current_context" == kind-* ]]; then
    require_bin kind
    log "loading $image into kind cluster ${current_context#kind-}"
    kind load docker-image "$image" --name "${current_context#kind-}" >/dev/null
  fi
}

if [[ "$IMAGE_TAG" != "local" ]]; then
  log "IMAGE_TAG=$IMAGE_TAG set — nothing to build; verifying images already exist"
  for image in "$IMAGE" "$INDEXER_IMAGE" "$INVESTOR_BACKEND_IMAGE" "$CURATOR_BACKEND_IMAGE" \
    "$PROTOCOL_TOOLS_IMAGE" "$TEST_VALIDATOR_IMAGE" "$CORDA_RR_IMAGE" "$CURATOR_UI_IMAGE"; do
    docker image inspect "$image" >/dev/null 2>&1 \
      || die "image $image not found locally; build it first or unset IMAGE_TAG"
  done
  log "all images present"
  exit 0
fi

require_bin kubectl
require_bin solana-keygen

build_investor_gateway_image() {
  log "[investor-gateway] building image locally ($IMAGE)"
  (
    cd "$REPO_ROOT/services" || die "[investor-gateway] services directory not found"
    ./gradlew :investor-gateway:jibDockerBuild --no-configuration-cache \
      -Djib.to.image="$IMAGE" \
      || die "[investor-gateway] jibDockerBuild failed"
  )
  load_local_image_into_cluster "$IMAGE"
}

build_indexer_image() {
  log "[indexer-image] building image locally ($INDEXER_IMAGE)"
  (
    cd "$REPO_ROOT/services" || die "[indexer-image] services directory not found"
    ./gradlew :indexer:jibDockerBuild --no-configuration-cache \
      -PskipProgramBuild \
      -Djib.to.image="$INDEXER_IMAGE" \
      || die "[indexer-image] jibDockerBuild failed"
  )
  load_local_image_into_cluster "$INDEXER_IMAGE"
}

build_investor_backend_image() {
  log "[investor-backend] building image locally ($INVESTOR_BACKEND_IMAGE)"
  docker build \
    -f "$REPO_ROOT/apps/investor-backend/Dockerfile" \
    -t "$INVESTOR_BACKEND_IMAGE" \
    "$REPO_ROOT" \
    || die "[investor-backend] docker build failed"
  load_local_image_into_cluster "$INVESTOR_BACKEND_IMAGE"
}

build_curator_backend_image() {
  log "[curator-backend] building image locally ($CURATOR_BACKEND_IMAGE)"
  docker build \
    -f "$REPO_ROOT/apps/curator-ui/backend/Dockerfile" \
    -t "$CURATOR_BACKEND_IMAGE" \
    "$REPO_ROOT" \
    || die "[curator-backend] docker build failed"
  load_local_image_into_cluster "$CURATOR_BACKEND_IMAGE"
}

# The image the keygen and initialize Jobs run. It embeds the IDLs it checks the
# deployed programs against, so it depends on build_programs having run first —
# the same reason the indexer and validator images do.
build_protocol_tools_image() {
  log "[protocol-tools] building image locally ($PROTOCOL_TOOLS_IMAGE)"
  docker build \
    -f "$REPO_ROOT/tools/Dockerfile" \
    -t "$PROTOCOL_TOOLS_IMAGE" \
    "$REPO_ROOT" \
    || die "[protocol-tools] docker build failed"
  load_local_image_into_cluster "$PROTOCOL_TOOLS_IMAGE"
}

# Compile the on-chain programs ONCE, up front (see the sequential call below,
# before the parallel image builds). --oracle-mode local puts the local-mode
# oracle_wrapper in target/deploy, so the test-only
# initialize_local_mode/update_token_price instructions exist in both the .so and
# the IDL — local-vault-setup.ts / local-update-price.sh depend on them. The
# script asserts that and the IDL/.so agreement rather than letting either
# surface at vault cold-start.
build_programs() {
  # Which variant is left in target/deploy comes from helm/protocol-init/values-local.yaml,
  # the same file the initialize phase reads it from, so a build and a deploy of the same
  # checkout cannot disagree about which oracle_wrapper the cluster is running.
  local mode
  mode="$(oracle_mode local)"
  log "[programs] building vault, rbac and both oracle_wrapper variants (deploying $mode)"
  "$REPO_ROOT/scripts/build-programs.sh" --oracle-mode "$mode" >/dev/null \
    || die "[programs] scripts/build-programs.sh --oracle-mode $mode failed"
}

build_test_validator_image() {
  # Slim image with the solana-test-validator + solana binaries and the .so files
  # built by build_programs (which runs first), which helm/test-validator runs as
  # its main container (see .ci/docker/test-validator/Dockerfile). Context is
  # target/deploy for the baked programs.
  #
  # Only consumed by VALIDATOR_MODE=in-cluster. In host mode (the common local
  # default) solana-test-validator runs directly on this machine, so this image
  # is built but unused; the first build downloads the release tarball, later
  # builds reuse the docker layer cache.
  log "[test-validator] building validator image locally ($TEST_VALIDATOR_IMAGE)"
  docker build \
    --build-arg SOLANA_VERSION="$("$REPO_ROOT/scripts/anchor-toml-version.sh" solana_version)" \
    -f "$REPO_ROOT/.ci/docker/test-validator/Dockerfile" \
    -t "$TEST_VALIDATOR_IMAGE" \
    "$REPO_ROOT/target/deploy" \
    || die "[test-validator] docker build failed"
  load_local_image_into_cluster "$TEST_VALIDATOR_IMAGE"
}

build_corda_rr_image() {
  log "[corda-rr] building image locally ($CORDA_RR_IMAGE)"
  # The corda-rr image is environment-agnostic — it bakes no PUBLIC_* build args
  # (see apps/corda-rr/Dockerfile). Every browser-facing value (RPC + backend
  # URLs, Privy app id, KYC mock, entry-gate bypass, ...) is injected at deploy
  # time as a runtime env var by the Helm chart — see helm/corda-rr/values-local.yaml
  # and the flags deploy-services.sh passes to deploy-investor-ui.sh — and read into
  # window.ENV by the app at startup.
  docker build \
    -f "$REPO_ROOT/apps/corda-rr/Dockerfile" \
    -t "$CORDA_RR_IMAGE" \
    "$REPO_ROOT/apps/corda-rr" \
    || die "[corda-rr] docker build failed"
  load_local_image_into_cluster "$CORDA_RR_IMAGE"
}

build_curator_ui_image() {
  log "[curator-ui] building image locally ($CURATOR_UI_IMAGE)"
  # No build args: the image bakes nothing environment-specific. The browser
  # reaches curator-backend by a same-origin path, and the attestation authority
  # is whatever the deployed vault records — see the Dockerfile's own note.
  (cd "$REPO_ROOT/apps/curator-ui" && npm ci && npm run build) \
    || die "[curator-ui] npm build failed"
  docker build \
    -f "$REPO_ROOT/apps/curator-ui/Dockerfile" \
    --build-context dist="$REPO_ROOT/apps/curator-ui/dist" \
    -t "$CURATOR_UI_IMAGE" \
    "$REPO_ROOT" \
    || die "[curator-ui] docker build failed"
  load_local_image_into_cluster "$CURATOR_UI_IMAGE"
}

# Programs first and sequentially: the image builds below run in parallel, and
# both the validator image (packages the .so files) and the indexer image
# (reads the IDLs, with -PskipProgramBuild) depend on these artifacts already
# existing and carrying oracle_wrapper's local-mode feature.
build_programs

log "building investor-gateway, indexer, investor-backend, curator-backend, protocol-tools, test-validator, corda-rr, and curator-ui images"
build_investor_gateway_image & PID_GATEWAY=$!
build_indexer_image & PID_INDEXER=$!
build_investor_backend_image & PID_INVESTOR_BACKEND=$!
build_curator_backend_image & PID_CURATOR_BACKEND=$!
build_protocol_tools_image & PID_PROTOCOL_TOOLS=$!
build_test_validator_image & PID_VALIDATOR=$!
build_corda_rr_image & PID_CORDA_RR=$!
build_curator_ui_image & PID_CURATOR_UI=$!

STATUS=0
wait "$PID_GATEWAY"           || { warn "investor-gateway image build failed";  STATUS=1; }
wait "$PID_INDEXER"           || { warn "indexer image build failed";           STATUS=1; }
wait "$PID_INVESTOR_BACKEND"  || { warn "investor-backend image build failed";  STATUS=1; }
wait "$PID_CURATOR_BACKEND"   || { warn "curator-backend image build failed";   STATUS=1; }
wait "$PID_PROTOCOL_TOOLS"    || { warn "protocol-tools image build failed";    STATUS=1; }
wait "$PID_VALIDATOR"         || { warn "test-validator image build failed";    STATUS=1; }
wait "$PID_CORDA_RR"          || { warn "corda-rr image build failed";          STATUS=1; }
wait "$PID_CURATOR_UI"        || { warn "curator-ui image build failed";        STATUS=1; }

[[ "$STATUS" -eq 0 ]] || die "one or more image builds failed (see log above)"

log "all images built successfully"
