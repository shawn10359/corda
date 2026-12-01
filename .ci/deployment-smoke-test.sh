#!/usr/bin/env bash
# Runs the deploy against a throwaway namespace, from this build's images: the programs
# preloaded in a test validator, the protocol-init phases that generate the role keys and
# stand the vault up, the services, the investor lifecycle end to end, and the handover to
# the lasting authorities.
#
# Usage: deployment-smoke-test.sh deploy-protocol <phase>   deployment/deploy-protocol.sh
#        deployment-smoke-test.sh test-stack <phase>        deployment/test-stack.sh
#        deployment-smoke-test.sh <phase>                   one of this script's own, below
#
# Steps come from three places, and which one a step belongs to is the point:
#   deployment/deploy-protocol.sh   the deploy, identical to what the devnet pipeline runs
#   deployment/test-stack.sh        what only a throwaway environment needs — the namespace,
#                                the validator, a mint, the services, the lifecycle check,
#                                and the checks a namespace already deployed into can make
#   this script                  what only Jenkins needs: the kubeconfig, an image-pull
#                                secret, diagnostics, taking the namespace away again, and
#                                the one call the devnet pipeline makes straight from its
#                                Jenkinsfile, which here needs a forward to the validator
#
# The owning script is named at the call site rather than kept as a list here, so a step
# added to either one needs nothing changed in this file, and .ci/Jenkinsfile shows which
# of the three a step belongs to without anyone having to look it up. Names are passed
# through untouched, so that list and the owning script's own can be read against each
# other.
#
# Nothing about the deploy is implemented here or in test-stack.sh. A step added to this
# file rather than to one of those is a divergence rather than a test.
#
# .ci/Jenkinsfile runs one step per `sh`, so each invocation re-establishes the
# kubeconfig and the environment below rather than inheriting them from the call before.
set -euo pipefail

# Runs from the repo root whatever directory Jenkins calls it from, since every path below
# is repo-relative.
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source ./deployment/common.sh

STEP="${1:?a step is required — see the usage in the header}"

mkdir -p ~/.kube
printf '%s' "$KUBECONFIG_CONTENT" | base64 -d > ~/.kube/config
chmod 600 ~/.kube/config

# Everything below is derived from the build, so the stage that calls this holds only what
# Jenkins alone can hold: the kubeconfig credential.
: "${BUILD_VERSION:?must be set by .ci/Jenkinsfile}"

# The images this build published. Set explicitly because deploy-protocol.sh defaults it to
# "local", which would deploy tags that exist in no registry.
export IMAGE_TAG="$BUILD_VERSION"

# A namespace of this build's own, torn down when it ends. A Kubernetes namespace has to be
# a lowercase RFC 1123 label, and BUILD_VERSION is not: it can carry uppercase (PR-352-…),
# "_" and ".". Lowercased, anything else turned into a hyphen, and any trailing hyphen
# dropped — a label may not end in one, which a version ending in "." would otherwise
# produce.
export NAMESPACE="smoke-test-$(
  printf '%s' "$BUILD_VERSION" \
    | tr '[:upper:]' '[:lower:]' \
    | sed -e 's/[^a-z0-9-]/-/g' -e 's/-*$//'
)"

# Selects both what a deploy signs with (deployment/params/ci.sh) and what it stands the
# vault up with (helm/protocol-init/values-ci.yaml): everything devnet uses, except where a
# throwaway validator forces something else.
export ENVIRONMENT="ci"
# Copy artifactory-pull from the devnet namespace so AKS can pull this build's images. All
# smoke-test images (including test-validator) live on the devnet registry, so this one
# secret covers every pull. Only Jenkins needs it: a local K8s cluster builds its images.
image_pull_secret() {
  kubectl get secret artifactory-pull -n corda-protocol-devnet -o yaml \
           | sed "s/namespace: corda-protocol-devnet/namespace: ${NAMESPACE}/" \
           | kubectl apply -f -
}

case "$STEP" in
  deploy-protocol) shift; ./deployment/deploy-protocol.sh "$@" ;;
  test-stack)      shift; ./deployment/test-stack.sh "$@" ;;
  image-pull-secret) image_pull_secret ;;
  # The deploy pipeline invokes protocol-init straight from the Jenkinsfile, its Solana CLI
  # already pointed at devnet. Here the validator is a pod, so the same call takes a forward
  # to reach it, and the JSON goes to the build log rather than to a file: this namespace is
  # torn down when the build ends, so nothing would read one.
  read-addresses)
    deploy_params "$ENVIRONMENT"
    trap cleanup_run EXIT
    forward_test_validator
    wait_for_forwards
    ./deployment/protocol-tools.sh protocol-init read-addresses \
      ${AGENT_RPC_URL:+--rpc-url "$AGENT_RPC_URL"}
    ;;
  diagnostics) ./scripts/dump-k8s-diagnostics.sh "$NAMESPACE" ;;
  # Runs last of all, so the credential does not sit on a pod Jenkins reuses.
  delete-namespace)
    kubectl delete namespace "$NAMESPACE" --ignore-not-found=true --wait=false
    rm -f ~/.kube/config
    ;;
  *) echo "unknown step: $STEP — see the usage in the header" >&2; exit 1 ;;
esac
