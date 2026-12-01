#!/usr/bin/env bash
set -euo pipefail

# Prepares the image builder that .ci/build-image.sh builds through.
#
# The app images are built with a cache kept in the shared registry, so a fresh CI pod can
# download the layers a previous build produced instead of recompiling everything from scratch.
# Reading and writing a registry cache needs buildx's docker-container builder, because the default
# builder cannot push a cache to a registry. This script creates that builder.

# The build daemon runs in a separate sidecar container reached over the network with TLS, described
# by the DOCKER_* environment variables. The docker-container builder cannot read those variables
# itself (it fails with "TLS data loaded from environment"), so save the same address and client
# certificates as a named docker context that the builder can point at instead. On a reused pod
# the context already exists, so ignore that error with "|| true".
docker context create r3dind --docker \
  "host=${DOCKER_HOST},ca=${DOCKER_CERT_PATH}/ca.pem,cert=${DOCKER_CERT_PATH}/cert.pem,key=${DOCKER_CERT_PATH}/key.pem" \
  || true

# Send the Dockerfiles' Docker Hub pulls to the Artifactory cache. BuildKit falls back to Docker
# Hub when the mirror does not answer.
buildkitd_config="$(mktemp)"
cat > "${buildkitd_config}" <<EOF
[registry."docker.io"]
  mirrors = ["${DOCKERHUB_REGISTRY}"]
EOF

# The builder's own image, pinned rather than buildx's moving default, and pulled through the
# Artifactory cache like every other Docker Hub image.
buildkit_image="${DOCKERHUB_REGISTRY}/moby/buildkit:v0.33.1"

# Create the builder on that context. The docker-container driver is required because the default
# driver cannot export a full cache (mode=max) to a registry. --bootstrap starts it now so that a
# builder which cannot start fails here rather than partway through an image build. On a reused
# pod the builder already exists, so fall back to selecting it and reusing its warm local cache.
#
# The name carries a digest of the config and the image because buildx refuses to apply either to
# a builder that already exists, and falls through to that reuse. A builder from before a change
# would therefore keep running the old config or image. Naming them apart makes a change build a
# new builder instead.
builder="r3-$({ cat "${buildkitd_config}"; echo "${buildkit_image}"; } | sha256sum | cut -c1-8)"
docker buildx create --name "${builder}" --driver docker-container --use --bootstrap \
  --driver-opt "image=${buildkit_image}" --config "${buildkitd_config}" r3dind \
  || docker buildx use "${builder}"
