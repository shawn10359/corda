#!/usr/bin/env bash
set -euo pipefail

# Runs one of the protocol-tools image's binaries on this machine: protocol-init for the phases
# that sign with a key kept out of K8s, squads-cli or protocol-read. Arguments go to the binary
# unchanged, and only the binary writes to stdout, so a caller can read its output.
#
# On Linux the binary is the one the image carries, so these run the same build as the Jobs and
# nothing is compiled here. It is copied out of the image once per image into
# target/protocol-tools/. Elsewhere the image's Linux binary cannot run, so it is built from
# source instead.
#
# Usage: protocol-tools.sh <protocol-init|squads-cli|protocol-read> <arguments>...
#
# Configuration comes from the environment: ENVIRONMENT selects the overlay that names the image
# repository, and IMAGE_TAG the tag ("local" when unset, as in deploy-protocol.sh).

source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
cd "$REPO_ROOT"

TOOL="${1:-}"
[[ "$TOOL" == protocol-init || "$TOOL" == squads-cli || "$TOOL" == protocol-read ]] \
  || die "usage: protocol-tools.sh <protocol-init|squads-cli|protocol-read> <arguments>..."
shift
[[ -n "${ENVIRONMENT:-}" ]] || die "ENVIRONMENT is not set"
IMAGE_TAG="${IMAGE_TAG:-local}"

if [[ "$(uname -s)" != Linux ]]; then
  require_bin cargo
  exec cargo run -q -p "$TOOL" -- "$@"
fi

require_bin docker
require_bin helm

# The image the keygen and initialize Jobs run, read off the Job template rendered with this
# environment's overlay and IMAGE_TAG. Rendered rather than read from values.yaml, because an
# overlay can replace the repository: values-local.yaml names a local image with no registry.
chart="$REPO_ROOT/helm/protocol-init"
require_environment_values "$chart" "$ENVIRONMENT"
image="$(helm template protocol-init "$chart" \
  --values "$chart/values.yaml" \
  --values "$chart/values-${ENVIRONMENT}.yaml" \
  --set job.phase=keygen --set job.name=protocol-init \
  --set "image.tag=${IMAGE_TAG}" \
  --show-only templates/job.yaml \
  | sed -n 's/^ *image: "\(.*\)"$/\1/p')"
[[ -n "$image" ]] || die "[$TOOL] helm/protocol-init renders no image for $ENVIRONMENT"

if ! docker image inspect "$image" >/dev/null 2>&1; then
  log "[$TOOL] pulling $image" >&2
  docker pull -q "$image" >&2 || die "[$TOOL] could not pull $image"
fi

# Keyed by image id rather than tag, because a local build reuses its tag.
image_id="$(docker image inspect --format '{{.Id}}' "$image")"
binary="$REPO_ROOT/target/protocol-tools/${image_id#sha256:}/$TOOL"
if [[ ! -x "$binary" ]]; then
  mkdir -p "$(dirname "$binary")"
  # The image has no default command, and `docker create` refuses one without, though it never
  # runs it.
  container="$(docker create "$image" "/usr/local/bin/$TOOL")"
  copied=true
  docker cp "$container:/usr/local/bin/$TOOL" "$binary.partial" >&2 || copied=false
  docker rm "$container" >/dev/null
  [[ "$copied" == true ]] || die "[$TOOL] could not copy the binary out of $image"
  mv "$binary.partial" "$binary"
fi

exec "$binary" "$@"
