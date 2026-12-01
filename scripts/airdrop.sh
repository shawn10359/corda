#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "Usage: scripts/airdrop.sh <role> [amount]" >&2
  exit 1
fi

ROLE="$1"
AMOUNT="${2:-2}"
KEYS_DIR="${KEYS_DIR:-.keys}"
SOLANA_URL="${SOLANA_URL:-http://127.0.0.1:8899}"

KEYPATH="$KEYS_DIR/$ROLE.json"

if [[ ! -f "$KEYPATH" ]]; then
  echo "Missing keypair: $KEYPATH" >&2
  exit 1
fi

PUBKEY=$(solana-keygen pubkey "$KEYPATH")

solana airdrop --url "$SOLANA_URL" "$AMOUNT" "$PUBKEY"
