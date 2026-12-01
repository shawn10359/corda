#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="${APP_DIR:-$ROOT_DIR}"

missing=()
for bin in solana solana-keygen anchor python3; do
  if ! command -v "$bin" >/dev/null 2>&1; then
    missing+=("$bin")
  fi
done

if [[ ${#missing[@]} -gt 0 ]]; then
  echo "Missing tools: ${missing[*]}" >&2
  echo "Install prerequisites before continuing." >&2
  exit 1
fi

cd "$ROOT_DIR"

scripts/keys.sh


echo ""
echo "Wallets are in $ROOT_DIR/.keys"
echo "To use the payer wallet with Anchor:" 
echo "  export ANCHOR_WALLET=\"$ROOT_DIR/.keys/payer.json\""
echo ""
echo "Default workspace dir: $APP_DIR"
echo ""
echo "To deploy the local stack (see LOCALNET.md):"
echo "  scripts/local-deploy.sh"
echo "To run tests:"
echo "  scripts/test.sh"
