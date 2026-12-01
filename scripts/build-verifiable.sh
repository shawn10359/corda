#!/usr/bin/env bash
set -euo pipefail

# Builds vault, rbac and oracle_wrapper reproducibly, so that anyone can rebuild a deployed
# program from its commit and get the same bytes. Every deploy ships the output of this script.
#
# The build runs in the digest-pinned solana-verifiable-build image, on a `git archive` of HEAD
# rather than the working tree, so uncommitted edits and local build state never reach the
# output. A program's id is compiled into it, so --program-id writes a deployment's ids into that
# copy of the source, and the oracle mode picks the oracle_wrapper variant.
#
# Writes target/verifiable/<prog>.so and prints each one's id, length and sha256, then the command
# that rebuilds them. On chain, a program's data account holds a 45-byte header, then the binary,
# then zeros if an upgrade has left the account larger. `solana program dump` writes everything
# after the header, so the first <length> bytes it writes have the sha256 printed here.
#
# The build never runs as root on the host, although the image is built to run as root. Under a
# rootless daemon, which maps the container's root to its own unprivileged user, it runs as the
# image's root and uses the image's platform-tools in place. Otherwise it runs as the calling
# user, which cannot read root's home, so the platform-tools are copied out of the image once,
# without running it, and cached under target/verifiable-cache. Either way the image's crate
# registry is root's, so a writable directory from that cache is mounted over it, at the same path
# because crate source paths end up in the binaries.

source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

usage() {
  cat <<USAGE >&2
Usage: $0 --oracle-mode local|production [--program-id <program>=<id>]...
  --oracle-mode  Which oracle_wrapper variant to build. local adds the local-mode feature.
  --program-id   The id to build <program> under, one of: ${PROGRAMS[*]}. Default: the id
                 committed in the source, which is localnet's.

The image is pulled through \$DOCKERHUB_REGISTRY when it is set.
USAGE
}

ORACLE_MODE=""
PROGRAM_ID_ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --oracle-mode) ORACLE_MODE="${2:?--oracle-mode requires a value}"; shift 2 ;;
    --program-id)  PROGRAM_ID_ARGS+=("${2:?--program-id requires a value}"); shift 2 ;;
    *) usage; die "unexpected arg: $1" ;;
  esac
done

require_oracle_mode "$ORACLE_MODE"
for arg in ${PROGRAM_ID_ARGS[@]+"${PROGRAM_ID_ARGS[@]}"}; do
  [[ "$arg" == *=* && " ${PROGRAMS[*]} " == *" ${arg%%=*} "* ]] \
    || die "--program-id takes <program>=<id>, with <program> one of: ${PROGRAMS[*]}"
done

for bin in git docker; do require_bin "$bin"; done

commit="$(git -C "$REPO_ROOT" rev-parse HEAD)"
image_ref="${DOCKERHUB_REGISTRY:+$DOCKERHUB_REGISTRY/}$SBF_VERIFIABLE_IMAGE"

OUT_DIR="$REPO_ROOT/target/verifiable"
rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR"

# A new directory each run, because Docker Desktop's view of a directory that was deleted and
# recreated can lag behind, and a mount of it then fails or misses files.
SRC_DIR="$(mktemp -d "$REPO_ROOT/target/verifiable-src.XXXXXX")"
trap 'rm -rf "$SRC_DIR"' EXIT
git -C "$REPO_ROOT" archive "$commit" | tar -x -C "$SRC_DIR"

for arg in ${PROGRAM_ID_ARGS[@]+"${PROGRAM_ID_ARGS[@]}"}; do
  set_program_id "$SRC_DIR" "${arg%%=*}" "${arg#*=}"
done

# A rootless daemon maps any container user but root to an id that cannot read the calling
# user's files.
rootless=false
docker info --format '{{.SecurityOptions}}' | grep -q 'name=rootless' && rootless=true

CACHE_DIR="$REPO_ROOT/target/verifiable-cache"
mkdir -p "$CACHE_DIR/registry"

# The image is published for linux/amd64 only.
docker_run=(
  docker run --rm --platform linux/amd64
  -v "$CACHE_DIR/registry:/usr/local/cargo/registry"
  -v "$SRC_DIR:/build"
)

if [[ "$rootless" == false ]]; then
  # Keyed by the image digest, so a new image gets fresh platform-tools.
  TOOLS_DIR="$CACHE_DIR/${SBF_VERIFIABLE_IMAGE##*:}"
  if [[ ! -d "$TOOLS_DIR/$SBF_TOOLS_VERSION" ]]; then
    log "copying platform-tools $SBF_TOOLS_VERSION out of $SBF_VERIFIABLE_IMAGE..."
    partial="$TOOLS_DIR/$SBF_TOOLS_VERSION.partial"
    rm -rf "$partial"
    mkdir -p "$TOOLS_DIR"
    container="$(docker create --platform linux/amd64 "$image_ref")"
    if ! docker cp "$container:/root/.cache/solana/$SBF_TOOLS_VERSION" "$partial"; then
      docker rm "$container" >/dev/null
      die "could not copy the platform-tools out of $SBF_VERIFIABLE_IMAGE"
    fi
    docker rm "$container" >/dev/null
    mv "$partial" "$TOOLS_DIR/$SBF_TOOLS_VERSION"
  fi
  docker_run+=(
    --user "$(id -u):$(id -g)"
    -e HOME=/sbf-home
    -v "$TOOLS_DIR:/sbf-home/.cache/solana"
  )
fi

# The image's own toolchain drives cargo build-sbf, not the one rust-toolchain.toml names.
toolchain="$("${docker_run[@]}" -w / "$image_ref" rustup show active-toolchain | cut -d' ' -f1)"

for prog in "${PROGRAMS[@]}"; do
  read -r -a feature_args <<<"$(program_feature_args "$prog" "$ORACLE_MODE")"
  log "building $prog (platform-tools $SBF_TOOLS_VERSION, SBPF $SBF_ARCH)..."
  "${docker_run[@]}" -e RUSTUP_TOOLCHAIN="$toolchain" -w "/build/programs/$prog" "$image_ref" \
    cargo build-sbf --arch "$SBF_ARCH" --tools-version "$SBF_TOOLS_VERSION" -- \
      --locked \
      --manifest-path "/build/programs/$prog/Cargo.toml" ${feature_args[@]+"${feature_args[@]}"} \
    || die "build of $prog failed"
  cp "$SRC_DIR/target/deploy/$prog.so" "$OUT_DIR/$prog.so"
done

built="$(oracle_wrapper_so_mode "$OUT_DIR/oracle_wrapper.so")"
[[ "$built" == "$ORACLE_MODE" ]] || die "oracle_wrapper.so is the $built build, not $ORACLE_MODE"

reproduce="./scripts/build-verifiable.sh --oracle-mode $ORACLE_MODE"
log
log "built $commit ($ORACLE_MODE oracle mode):"
for prog in "${PROGRAMS[@]}"; do
  id="$(sed -n 's/^declare_id!("\([^"]*\)");.*/\1/p' "$SRC_DIR/programs/$prog/src/lib.rs")"
  printf '  %-16s %s  %s bytes  sha256 %s\n' \
    "$prog" "$id" "$(file_size "$OUT_DIR/$prog.so")" "$(sha256_of "$OUT_DIR/$prog.so")"
  reproduce+=" --program-id $prog=$id"
done
log "to reproduce: git checkout $commit && $reproduce"
