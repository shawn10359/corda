#!/usr/bin/env bash
set -euo pipefail

# Generates the programs' IDLs into target/idl and their TypeScript types into target/types,
# without building the program binaries.
#
# oracle_wrapper's interface depends on the oracle mode, so both variants are generated, as
# oracle_wrapper_production.json and oracle_wrapper_local.json, and the Rust client crates bind
# both. target/idl/oracle_wrapper.json and its types are the variant --oracle-mode names, which
# is the one a deploy uploads and the off-chain code reads.
#
# Each IDL carries its program's id from declare_id!, so a deploy runs this after syncing the ids
# it deploys under.

source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

usage() {
  cat <<USAGE >&2
Usage: $0 --oracle-mode local|production
  --oracle-mode  Which oracle_wrapper variant target/idl/oracle_wrapper.json is.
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
require_bin anchor

cd "$REPO_ROOT"

mkdir -p target/idl target/types

for prog in vault rbac; do
  log "generating the $prog IDL..."
  anchor idl build -p "$prog" -o "target/idl/$prog.json" -t "target/types/$prog.ts"
done

for mode in production local; do
  idl="target/idl/oracle_wrapper_$mode.json"
  args=(-p oracle_wrapper -o "$idl")
  [[ "$mode" == "$ORACLE_MODE" ]] && args+=(-t target/types/oracle_wrapper.ts)
  read -r -a feature_args <<<"$(program_feature_args oracle_wrapper "$mode")"
  [[ "${#feature_args[@]}" -gt 0 ]] && args+=(-- "${feature_args[@]}")

  log "generating the oracle_wrapper IDL ($mode)..."
  anchor idl build "${args[@]}"
  generated="$(oracle_wrapper_idl_mode "$idl")"
  [[ "$generated" == "$mode" ]] || die "$idl is the $generated interface, not $mode"
done
cp "target/idl/oracle_wrapper_$ORACLE_MODE.json" target/idl/oracle_wrapper.json

log "IDLs in target/idl, types in target/types; oracle_wrapper.json is the $ORACLE_MODE interface"
