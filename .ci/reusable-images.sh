#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../scripts/lib/common.sh"

# Lets a pull-request build reuse images that an earlier build already tested with the same inputs,
# instead of building and testing them again. This is CI only, which runs from the repo root, after the
# Jenkinsfile has logged in to the registry.
#
# Images are grouped by the tests that cover them, and each group has a hash of its inputs. Once a
# build passes, the images of every group it rebuilt are tagged `reusable-<hash>`, and a later build
# with the same hash reuses them. Main always builds and tests everything to catch any false hits.
#
# Usage:
#   lookup <group>...    Prints each group's <GROUP>_INPUTS_HASH and <GROUP>_REUSABLE, with `-` in
#                        the name as `_`, and tags a reusable group's images with $BUILD_VERSION.
#                        <GROUP>_REUSABLE is always false on main.
#   extract-programs     Copies the reusable programs image's files into target/.
#   mark <group>...      Tags the $BUILD_VERSION images of each rebuilt group `reusable-<hash>`.
#                        Only once the build has passed.

# The programs image. group_input_paths adds the crates the programs compile from.
PROGRAMS_INPUTS=(
  Anchor.toml
  Cargo.toml
  Cargo.lock
  rust-toolchain.toml
  # The build, including the pinned verifiable-build image.
  scripts/build-verifiable.sh
  scripts/build-idls.sh
  scripts/lib/common.sh
  .ci/docker/programs
  # Pins the build image and how the programs are built.
  .ci/Jenkinsfile
)

PROGRAMS_IMAGES=(programs)

# The test validator image, tested by Program Tests.
PROGRAM_TESTS_INPUTS=(
  # The test crates. All of packages is more than they use, but simpler than listing them.
  packages
  # The vitest tests.
  tests
  vitest.config.ts
  tsconfig.json
  package.json
  package-lock.json
  # The test script, and the wallets and feature gates it uses.
  scripts/test.sh
  scripts/keys.sh
  scripts/inactive-solana-features.sh
  .config/nextest.toml
  # How the test validator image is built.
  .ci/docker/test-validator
  .ci/build-image.sh
  scripts/anchor-toml-version.sh
)

PROGRAM_TESTS_IMAGES=(test-validator)

# The Rust images, tested by Backend Checks.
RUST_INPUTS=(
  rust-toolchain.toml
  Cargo.toml
  Cargo.lock
  packages
  # Some crates compile against the program crates' Rust API, such as module paths, which the
  # hashed IDLs don't capture.
  programs
  tools
  # The Rust apps only, since apps/ also holds the UIs.
  apps/investor-backend
  apps/curator-ui/backend
  apps/chainlink-watcher
  apps/transaction-parser
  # The database tests apply the chart's migrations to the Postgres tag named here.
  helm/investor-records-migrations
  services/gradle/libs.versions.toml
  # How the images are built.
  .dockerignore
  .ci/build-image.sh
  # The nextest profiles Backend Checks and Investor Records Check run with.
  .config/nextest.toml
  # Pins the build image and how the Rust checks run.
  .ci/Jenkinsfile
)

RUST_IMAGES=(protocol-tools investor-backend curator-backend chainlink-watcher)

# Shared by the corda-rr and curator-ui groups, tested by Investor UI Checks and Curator UI Checks.
UI_INPUTS=(
  # How the images are built.
  .ci/build-image.sh
  # Pins the build image and how the UI checks run.
  .ci/Jenkinsfile
)

# The service images, tested by Services Check.
SERVICES_INPUTS=(
  services
  # The gateway test runs vault-core's sample attestation message binary through cargo.
  packages/vault-core
  Cargo.lock
  # Picks the feature gates the test validator leaves off.
  scripts/inactive-solana-features.sh
  # Pins the build image, which carries the test validator, and how the services build runs.
  .ci/Jenkinsfile
  # The base image the service images are built on.
  .ci/docker/distroless-jre
  .ci/distroless-jre.sh
)

# Prints the hash of the group's inputs. For every group but programs, these include the built
# program IDLs and binaries.
group_hash() {
  local inputs input
  # `|| exit 1` throughout, because bash turns off `set -e` in the command substitution that calls
  # this function.
  inputs="$(group_input_paths "$1")" || exit 1
  {
    for input in $inputs; do git rev-parse "HEAD:${input}" || exit 1; done
    # target/ holds only this build's files, because the checkout cleans it. The IDLs are hashed
    # too, because they also list events the programs never emit, which the binaries leave out.
    case "$1" in
      programs) ;;
      # Like the other groups, rust depends on what the program build outputs rather than on its
      # inputs. Its crates compile against the IDLs but never load the binaries, so only the IDLs
      # are hashed, and the group can be looked up while the programs are still building. programs/
      # is in RUST_INPUTS only for the Rust API that the IDLs don't capture.
      rust) sha256sum target/idl/*.json || exit 1 ;;
      *) sha256sum target/deploy/*.so target/idl/*.json || exit 1 ;;
    esac
  } | sha256sum | cut -d' ' -f1
}

group_input_paths() {
  case "$1" in
    programs)
      program_crates || exit 1
      printf '%s\n' "${PROGRAMS_INPUTS[@]}"
      ;;
    # The programs' inputs too, not just the hashed .so files: Program Tests also runs the unit
    # tests inside the program crates, and that test code isn't in the .so.
    program-tests)
      group_input_paths programs || exit 1
      printf '%s\n' "${PROGRAM_TESTS_INPUTS[@]}"
      ;;
    rust) printf '%s\n' "${RUST_INPUTS[@]}" ;;
    corda-rr) printf '%s\n' apps/corda-rr "${UI_INPUTS[@]}" ;;
    # Everything in apps/curator-ui but the backend, which the rust group covers. Read from git, so
    # a new file there is included.
    curator-ui)
      git ls-tree --name-only HEAD apps/curator-ui/ | grep -vx apps/curator-ui/backend
      printf '%s\n' "${UI_INPUTS[@]}"
      ;;
    services) printf '%s\n' "${SERVICES_INPUTS[@]}" ;;
    *) die "unknown group: $1" ;;
  esac
}

group_images() {
  case "$1" in
    # Each Gradle module that declares an image. grep rather than Gradle, which would add about 20s,
    # and a wrong list can't pass silently: a missed image fails the smoke test, and a wrong name
    # has no reusable tag.
    services)
      grep -rhoE 'localImageName = "([^"]+)"' services --include=build.gradle.kts \
        | sed -E 's/.*"([^"]+)".*/\1/' | sort -u
      ;;
    rust) printf '%s\n' "${RUST_IMAGES[@]}" ;;
    programs) printf '%s\n' "${PROGRAMS_IMAGES[@]}" ;;
    program-tests) printf '%s\n' "${PROGRAM_TESTS_IMAGES[@]}" ;;
    corda-rr | curator-ui) printf '%s\n' "$1" ;;
    *) die "unknown group: $1" ;;
  esac
}

# Prints the group's images. Stops if there are none, which would otherwise count as reusable.
images_of() {
  local images
  images="$(group_images "$1")"
  [[ -n "$images" ]] || die "no images found for the $1 group"
  printf '%s\n' "$images"
}

# The group's name in environment variables, for example CORDA_RR for corda-rr.
env_prefix() { tr '[:lower:]-' '[:upper:]_' <<<"$1"; }

# Prints the group's reusable tag, from <GROUP>_INPUTS_HASH.
reusable_tag() {
  local var
  var="$(env_prefix "$1")_INPUTS_HASH"
  printf 'reusable-%s' "${!var}"
}

image_ref() { printf '%s/%s:%s' "$DEPLOYMENT_DOCKER_REGISTRY" "$1" "$2"; }

# Points <image>:<to> at the same manifest as <image>:<from>, inside the registry.
# --prefer-index=false keeps the manifest as it is, so both tags share one digest.
copy_tag() {
  docker buildx imagetools create --prefer-index=false \
    --tag "$(image_ref "$1" "$3")" "$(image_ref "$1" "$2")"
}

# Whether every image in <group> has the reusable tag for <hash>. Any failure, a hung lookup
# included, counts as no, so a registry problem means a full build rather than skipped tests.
# `|| return 1` because `set -e` is off in a function called as an `if` condition.
all_reusable() {
  local images image
  images="$(images_of "$1")" || return 1
  for image in $images; do
    timeout 60 docker buildx imagetools inspect "$(image_ref "$image" "reusable-$2")" >/dev/null \
      || return 1
  done
}

# Prints the directories of the workspace crates the programs compile from. Reads only the
# manifests, so it needs no network.
program_crates() {
  cargo metadata --no-deps --offline --format-version 1 | jq -r --arg programs "${PROGRAMS[*]}" '
    .workspace_root as $root
    | (.packages | map({key: .name, value: .}) | from_entries) as $packages
    | def crates($name): [$name] + ([$packages[$name].dependencies[]
        | select(.path != null and .kind != "dev") | .name] | map(crates(.)) | add // []);
    $programs | split(" ") | map(crates(.)) | add | unique
    | map($packages[.].manifest_path | ltrimstr($root + "/") | rtrimstr("/Cargo.toml")) | .[]'
}

lookup_groups() {
  local group upper hash reusable
  for group in "$@"; do
    upper="$(env_prefix "$group")"
    hash="$(group_hash "$group")"
    reusable=false
    if [[ "${BRANCH_IS_PRIMARY:-}" != true ]] && all_reusable "$group" "$hash"; then
      reusable=true
      # stdout carries only the variables the Jenkinsfile reads.
      reuse_images "$group" "$hash" >&2
    fi
    echo "${group} inputs ${hash}, reusable: ${reusable}" >&2
    printf '%s_INPUTS_HASH=%s\n%s_REUSABLE=%s\n' "$upper" "$hash" "$upper" "$reusable"
  done
}

# Tags the group's images for <hash> with $BUILD_VERSION. A reused image still reports the version
# of the build that first made it.
reuse_images() {
  local images image
  images="$(images_of "$1")"
  for image in $images; do
    copy_tag "$image" "reusable-$2" "$BUILD_VERSION"
  done
}

extract_programs() {
  local tag ref container dir
  tag="$(reusable_tag programs)"
  ref="$(image_ref programs "$tag")"
  docker pull --quiet "$ref" >/dev/null
  # A scratch image has no command, so create needs one, although it never runs.
  container="$(docker create "$ref" none)"
  for dir in deploy idl types; do
    mkdir -p "target/${dir}"
    docker cp "${container}:/${dir}/." "target/${dir}/"
  done
  docker rm "$container" >/dev/null
  log "extracted $(ls target/deploy/*.so | wc -l | tr -d ' ') programs from ${ref}"
}

# A reused group already has its tag, from the build that marked it.
mark_reusable() {
  local group var tag images image
  for group in "$@"; do
    var="$(env_prefix "$group")_REUSABLE"
    [[ "${!var}" == true ]] && continue
    tag="$(reusable_tag "$group")"
    images="$(images_of "$group")"
    for image in $images; do
      copy_tag "$image" "$BUILD_VERSION" "$tag"
    done
  done
}

case "$1" in
  lookup) shift; lookup_groups "$@" ;;
  extract-programs) extract_programs ;;
  mark) shift; mark_reusable "$@" ;;
  *) die "unknown command: $1" ;;
esac
