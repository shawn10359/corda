#!/usr/bin/env bash
set -uo pipefail

# Deletes this build's published images from the deployment registry. Images are pushed as they are
# built, before the checks and the smoke test covering them, so a failed build can leave unverified
# images behind. Best-effort by design: it logs and continues on any error, and the
# Jenkinsfile calls it with `|| true`, because a failed cleanup must never turn an already-failed build
# into a different failure, and must never block a passing build.
#
# Two publish paths produce two image sets, discovered separately:
#   - App images (build-image.sh) are listed in PUSHED_IMAGES_FILE as each one is pushed.
#   - Service images (Gradle `publishImage`) are discovered from the Gradle modules that declare
#     one (`localImageName`), which keeps this in sync as services are added or renamed.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

app_names="$(cat "$PUSHED_IMAGES_FILE" 2>/dev/null)"

service_names="$(grep -rhoE 'localImageName = "([^"]+)"' services --include=build.gradle.kts 2>/dev/null \
  | sed -E 's/.*"([^"]+)".*/\1/')"

names="$(printf '%s\n%s\n' "$app_names" "$service_names" | sed '/^$/d' | sort -u)"

if [[ -z "$names" ]]; then
  echo "no images to delete for ${BUILD_VERSION}"
  exit 0
fi

auth=(--user "${CORDA_ARTIFACTORY_USERNAME}:${CORDA_ARTIFACTORY_PASSWORD}")
accept=(
  -H 'Accept: application/vnd.oci.image.index.v1+json'
  -H 'Accept: application/vnd.docker.distribution.manifest.list.v2+json'
  -H 'Accept: application/vnd.oci.image.manifest.v1+json'
  -H 'Accept: application/vnd.docker.distribution.manifest.v2+json'
)

tag="${BUILD_VERSION}"
while IFS= read -r name; do
  [[ -z "$name" ]] && continue

  digest="$(curl -sS -I "${auth[@]}" "${accept[@]}" \
    "https://${DEPLOYMENT_DOCKER_REGISTRY}/v2/${name}/manifests/${tag}" 2>/dev/null \
    | tr -d '\r' | awk -F': ' 'tolower($1)=="docker-content-digest"{print $2}')"

  if [[ -z "$digest" ]]; then
    echo "WARN: could not resolve digest for ${name}:${tag} — skipping (delete may be disabled or the tag is already gone)"
    continue
  fi

  # Check every other tag on this image for the same digest before deleting anything. This is O(tags)
  # HEAD requests, which is fine given tag retention keeps the list small; correctness matters more here
  # than the extra round trips.
  other_tags="$(curl -sS "${auth[@]}" "https://${DEPLOYMENT_DOCKER_REGISTRY}/v2/${name}/tags/list" 2>/dev/null \
    | jq -r '.tags[]?' 2>/dev/null | grep -vFx "$tag" || true)"

  shared_with=""
  while IFS= read -r other_tag; do
    [[ -z "$other_tag" ]] && continue
    other_digest="$(curl -sS -I "${auth[@]}" "${accept[@]}" \
      "https://${DEPLOYMENT_DOCKER_REGISTRY}/v2/${name}/manifests/${other_tag}" 2>/dev/null \
      | tr -d '\r' | awk -F': ' 'tolower($1)=="docker-content-digest"{print $2}')"
    if [[ "$other_digest" == "$digest" ]]; then
      shared_with="$other_tag"
      break
    fi
  done <<<"$other_tags"

  if [[ -n "$shared_with" ]]; then
    echo "WARN: ${name}:${tag} shares digest ${digest} with tag '${shared_with}' — skipping delete so that tag isn't destroyed too"
    continue
  fi

  code="$(curl -sS -o /dev/null -w '%{http_code}' "${auth[@]}" -X DELETE \
    "https://${DEPLOYMENT_DOCKER_REGISTRY}/v2/${name}/manifests/${digest}" 2>/dev/null)"

  if [[ "$code" == "202" || "$code" == "200" ]]; then
    echo "deleted ${name}:${tag} (${digest})"
  else
    echo "WARN: delete of ${name}:${tag} returned HTTP ${code} (needs Delete permission on the repo?)"
  fi
done <<<"$names"
