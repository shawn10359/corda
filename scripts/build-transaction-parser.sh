#!/usr/bin/env bash
# Build a standalone inspector from the actual IDLs of a deployment.
set -euo pipefail

if [[ $# -lt 3 || $# -gt 4 ]]; then
  echo "usage: $0 DEPLOYMENT devnet|testnet|mainnet IDL_DIR [OUTPUT_DIR]" >&2
  exit 2
fi

deployment_name="$1"
network="$2"
case "$network" in devnet|testnet|mainnet) ;; *) echo "Invalid network: $network" >&2; exit 2 ;; esac
[[ "$deployment_name" =~ ^[a-zA-Z0-9._-]{1,64}$ ]] || { echo "Invalid deployment name" >&2; exit 2; }
idl_dir="$(cd "$3" && pwd)"
output_dir="${4:-target/transaction-inspector}"
mkdir -p "$output_dir"
output_dir="$(cd "$output_dir" && pwd)"
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

TRANSACTION_PARSER_IDL_DIR="$idl_dir" \
TRANSACTION_PARSER_DEPLOYMENT_NAME="$deployment_name" \
TRANSACTION_PARSER_NETWORK="$network" \
  cargo build --release --locked -p transaction-parser

cp "${CARGO_TARGET_DIR:-target}/release/transaction-parser" "$output_dir/transaction-parser"
"$output_dir/transaction-parser" --manifest | jq . > "$output_dir/manifest.json"
(
  cd "$output_dir"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum transaction-parser manifest.json > SHA256SUMS
  else
    shasum -a 256 transaction-parser manifest.json > SHA256SUMS
  fi
)
echo "Built $output_dir/transaction-parser for $(uname -s)/$(uname -m)"
