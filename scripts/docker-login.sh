#!/usr/bin/env bash
set -euo pipefail

# Logs the docker CLI in to each registry named, with the Artifactory credentials.
#
# Usage: docker-login.sh <registry>...

source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

: "${CORDA_ARTIFACTORY_USERNAME:?must be set}"
: "${CORDA_ARTIFACTORY_PASSWORD:?must be set}"
[[ $# -gt 0 ]] || die "usage: $0 <registry>..."

# The daemon validates the credentials, and at the start of a build the docker sidecar may still
# be starting.
for attempt in $(seq 1 30); do
  docker info >/dev/null 2>&1 && break
  [[ "$attempt" -lt 30 ]] || die "the docker daemon did not answer within 30s"
  sleep 1
done

for registry in "$@"; do
  echo "${CORDA_ARTIFACTORY_PASSWORD}" | docker login "$registry" \
    --username "${CORDA_ARTIFACTORY_USERNAME}" --password-stdin
done
