#!/usr/bin/env bash
set -euo pipefail

KEYS_DIR="${KEYS_DIR:-.keys}"

mkdir -p "$KEYS_DIR"

roles=(payer alice bob carol)

for role in "${roles[@]}"; do
  keypath="$KEYS_DIR/$role.json"
  if [[ -f "$keypath" ]]; then
    continue
  fi
  solana-keygen new --no-bip39-passphrase --silent --outfile "$keypath"

done

echo "Generated keys:" 
for role in "${roles[@]}"; do
  keypath="$KEYS_DIR/$role.json"
  pubkey=$(solana-keygen pubkey "$keypath")
  printf "%s: %s\n" "$role" "$pubkey"

done
