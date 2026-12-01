#!/usr/bin/env bash
set -euo pipefail

# The distroless-jre base image the service images build on. Its tag is the pinned Temurin release
# plus the hash of the Dockerfile, which holds the distroless pin, so the image is built once per
# change to either pin rather than on every build. The tag is never deleted with a pull request's
# images, so main reuses the one a pull request built.
#
#   tag       Prints the image's tag.
#   publish   Builds and pushes JRE_BASE_IMAGE, unless the registry already has it.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

context=.ci/docker/distroless-jre
temurin_version="$(sed -n 's/^temurinVersion=//p' services/gradle.properties)"
[[ -n "$temurin_version" ]] || { echo "temurinVersion is not set in services/gradle.properties" >&2; exit 1; }
dockerfile_hash="$(git hash-object "${context}/Dockerfile")"

case "${1:-}" in
  tag) echo "${temurin_version}-${dockerfile_hash:0:12}" ;;
  publish)
    if timeout 60 docker buildx imagetools inspect "$JRE_BASE_IMAGE" >/dev/null 2>&1; then
      echo "Reusing ${JRE_BASE_IMAGE}"
    else
      echo "Building ${JRE_BASE_IMAGE}"
      docker buildx build \
        --build-arg "TEMURIN_VERSION=${temurin_version}" \
        --push \
        --provenance=false \
        -t "$JRE_BASE_IMAGE" \
        "$context"
    fi
    ;;
  *) echo "unknown command: ${1:-}" >&2; exit 1 ;;
esac
