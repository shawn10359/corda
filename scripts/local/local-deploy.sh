#!/usr/bin/env bash
# Deploy services to a local Kubernetes cluster (kind / Docker Desktop),
# reusing deployment/deploy-*.sh — the same script Jenkins uses to deploy to AKS .
#
# Usage:
#   cp scripts/local/example.config scripts/local/local.config   # fill in real values, once
#   ./scripts/local/local-deploy.sh [config-file]     # defaults to scripts/local/local.config
#
# Requires the config file (see scripts/local/example.config) and a live kubectl context.
set -euo pipefail

usage() {
  cat <<USAGE >&2
Usage: $0 [config-file]
Deploys services to the local Kubernetes cluster kubectl is
currently pointed at. Config comes from the given config file (default:
local.config; copy example.config to start). A relative path is
resolved against the repo root.
USAGE
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
esac
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/common.sh"
CONFIG_FILE="${1:-$SCRIPT_DIR/local.config}"
cd "$REPO_ROOT"

# ── Config ────────────────────────────────────────────────────────────────────

load_config "$CONFIG_FILE"

require_bin docker
require_bin helm
require_bin kubectl
require_bin solana-keygen
require_bin npx
require_bin openssl
require_cluster
kubectl cluster-info >/dev/null 2>&1 \
  || die "kubectl cannot reach a cluster; point your kube-context at a local cluster (kind / Docker Desktop) first"

IMAGE_TAG="${IMAGE_TAG:-local}"

# How the indexer reaches a Solana validator (required, from local.config — see
# example.config). "in-cluster" deploys helm/test-validator into this namespace, but that
# needs io_uring, which some local Docker/Kubernetes setups lack; "host" instead runs
# solana-test-validator on this machine and points the indexer at it through
# K8S_HOST_GATEWAY. Both are deployment/test-stack.sh's start-validator step.
require_validator_mode


REQUIRED_IMAGES=(
  "investor-gateway:${IMAGE_TAG}" "indexer:${IMAGE_TAG}" "investor-backend:${IMAGE_TAG}" "curator-backend:${IMAGE_TAG}"
  "corda-rr:${IMAGE_TAG}" "curator-ui:${IMAGE_TAG}"
  # The keygen and initialize Jobs run this one. Checked here rather than left to
  # the Job, where a missing image is an ImagePullBackOff several phases in.
  "protocol-tools:${IMAGE_TAG}"
)
[[ "$VALIDATOR_MODE" == "in-cluster" ]] && REQUIRED_IMAGES+=("test-validator:${IMAGE_TAG}")
for image in "${REQUIRED_IMAGES[@]}"; do
  docker image inspect "$image" >/dev/null 2>&1 \
    || die "image $image not found locally; run ./scripts/local/local-build-images.sh first"
done

# The role keys come from protocol-init's keygen phase, which generates them inside
# K8s and leaves them there; a local script that has to sign with one takes it
# out of its Secret when it runs. What lands in .keys/ is only this machine's own: the
# deploy authority, the holder it would rotate to, and the simulated investor.
mkdir -p "$REPO_ROOT/.keys"

# Selects both what a deploy signs with (deployment/params/local.sh) and what it stands
# the vault up with (helm/protocol-init/values-local.yaml): the smoke test's values, with
# the validator wherever VALIDATOR_MODE says. The rest of the config (NAMESPACE,
# VALIDATOR_MODE, HYPERNATIVE_*) was exported above by load_config, so every subprocess
# below inherits it.
export ENVIRONMENT="local"

# What a real environment already has, and a local one has to be given: the namespace, the
# validator with the programs already inside it, the indexers' database, and the mint. The same
# steps the smoke test stands its environment up with.
stack() { "$REPO_ROOT/deployment/test-stack.sh" "$1"; }

# The deploy, step by step, in the order .cd/Jenkinsfile.deploy-all runs them.
# Spelled out rather than folded into one call so this list and the pipeline's can be read
# against each other. It is the pipeline's minus the build-programs and deploy-programs phases,
# whose programs came with the validator, and minus the closing handover — see the note at the end.
deploy() { "$REPO_ROOT/deployment/deploy-protocol.sh" "$1"; }

stack create-namespace
stack start-validator
stack start-database
# The faucet fills the wallet, the deploy spends from it, and only then is there a key
# that can pay for the mint. The same order the smoke test uses.
stack create-funding-wallet
deploy create-deploy-authority
deploy fund-deploy-authority
stack create-stablecoin-mint
stack create-squads-multisig

deploy verify-programs
deploy publish-idls
deploy create-rbac-admin
deploy generate-keys
deploy bootstrap-protocol-config
deploy initialize-vault

# The addresses the deploy produced, composed from the namespace and the chain, printed for
# whoever ran this. Invoked directly because it signs nothing: the validator is the only
# thing it has to reach, which in-cluster means a forward of its own.
trap cleanup_run EXIT
forward_test_validator
wait_for_forwards
"$REPO_ROOT/deployment/protocol-tools.sh" protocol-init read-addresses \
  ${AGENT_RPC_URL:+--rpc-url "$AGENT_RPC_URL"}

stack deploy-services
stack verify-deploy

# The handover the pipeline closes with is deliberately not run here: the deploy authority
# keeps the programs' upgrade authority, which is what lets this machine rebuild and
# re-deploy them.
#
# Standing up another vault means running local-teardown.sh first, which stops the validator
# so the next run starts one on a fresh ledger. The initialize phase deletes the init
# authority's Secret when it finishes, so a run against a ledger that already carries a vault
# generates a key the protocol config does not admit and stops at bootstrap-protocol-config.
