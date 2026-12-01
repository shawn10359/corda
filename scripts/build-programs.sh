#!/usr/bin/env bash
set -euo pipefail

# Compiles vault, rbac and oracle_wrapper into target/deploy with this machine's toolchain and
# generates their IDLs, for running the tests and a local stack. The binaries are not the ones a
# deploy ships, which scripts/build-verifiable.sh builds.

source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

usage() {
  cat <<USAGE >&2
Usage: $0 --oracle-mode local|production
  --oracle-mode  Which oracle_wrapper variant target/deploy/oracle_wrapper.so and
                 target/idl/oracle_wrapper.json are.
USAGE
}

ORACLE_MODE=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --oracle-mode) ORACLE_MODE="${2:?--oracle-mode requires a value}"; shift 2 ;;
    *) usage; die "unexpected arg: $1" ;;
  esac
done
require_oracle_mode "$ORACLE_MODE"
require_bin cargo-build-sbf

cd "$REPO_ROOT"

for prog in "${PROGRAMS[@]}"; do
  log "building $prog (platform-tools $SBF_TOOLS_VERSION, SBPF $SBF_ARCH)..."
  read -r -a feature_args <<<"$(program_feature_args "$prog" "$ORACLE_MODE")"
  cargo build-sbf --tools-version "$SBF_TOOLS_VERSION" --arch "$SBF_ARCH" \
    --manifest-path "programs/$prog/Cargo.toml" ${feature_args[@]+-- "${feature_args[@]}"}
done

built="$(oracle_wrapper_so_mode target/deploy/oracle_wrapper.so)"
[[ "$built" == "$ORACLE_MODE" ]] \
  || die "target/deploy/oracle_wrapper.so is the $built build, not $ORACLE_MODE"

"$REPO_ROOT/scripts/build-idls.sh" --oracle-mode "$ORACLE_MODE"
