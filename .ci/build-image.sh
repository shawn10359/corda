#!/usr/bin/env bash
set -euo pipefail

# Builds image $1 from Dockerfile $2 and context $3, and pushes it to the deployment registry as
# $1:BUILD_VERSION. Which build args the image consumes is read from the Dockerfile's own
# `ARG` declarations — those are the single source for that, so CI doesn't
# re-list them. Each declared ARG (except BUILD_VERSION, set explicitly below)
# is forwarded with its value taken from the environment when present.
#
# Each further argument, `<stage>=<dir>`, makes the build use the files in <dir> instead of
# building that Dockerfile stage.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

NAME="$1"
DOCKERFILE="$2"
CONTEXT="$3"

named_contexts=()
for named_context in "${@:4}"; do
  named_contexts+=(--build-context "$named_context")
done

# Forward each ARG the Dockerfile declares (bare `--build-arg VAR` takes VAR's value from the
# environment). BUILD_VERSION is passed explicitly with a value, so exclude it here.
build_args=(--build-arg "BUILD_VERSION=${BUILD_VERSION}")
while IFS= read -r var; do
  [[ -n "$var" ]] && build_args+=(--build-arg "$var")
done < <(grep -E '^ARG ' "$DOCKERFILE" | sed 's/^ARG //; s/=.*//' | sort -u | grep -vx BUILD_VERSION || true)

# The build cache lives in the registry under a tag named buildcache, one per image, so a fresh CI
# machine can download previously built layers with --cache-from instead of rebuilding them.
# mode=max stores the intermediate build stages too (such as the compiled dependency layers), not
# only the final image, which is what lets the cargo-chef dependency layer be reused.
# image-manifest and oci-mediatypes write the cache in a format Artifactory accepts. Only
# primary-branch builds write the shared tag (PUSH_IMAGE_CACHE), so pull requests read main's
# cache without overwriting it.
cache_ref="${DEPLOYMENT_DOCKER_REGISTRY}/${NAME}:buildcache"
cache_args=(--cache-from "type=registry,ref=${cache_ref}")
if [[ "$PUSH_IMAGE_CACHE" == true ]]; then
  cache_args+=(--cache-to "type=registry,ref=${cache_ref},mode=max,image-manifest=true,oci-mediatypes=true")
fi

# Pushed straight from the builder, which already holds the compressed layers, so the image never
# goes through the docker daemon. --provenance=false pushes a plain image manifest rather than an
# index carrying an attestation. The docker-container builder this uses is created once in the
# Jenkinsfile 'Setup Image Cache' stage.
docker buildx build "${build_args[@]}" "${cache_args[@]}" "${named_contexts[@]}" \
  --push \
  --provenance=false \
  -f "$DOCKERFILE" \
  -t "${DEPLOYMENT_DOCKER_REGISTRY}/${NAME}:${BUILD_VERSION}" \
  "$CONTEXT"

mkdir -p "$(dirname "$PUSHED_IMAGES_FILE")"
echo "$NAME" >>"$PUSHED_IMAGES_FILE"
