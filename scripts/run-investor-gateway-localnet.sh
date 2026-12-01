#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICES_DIR="$ROOT_DIR/services"
INVESTOR_GATEWAY_DIR="$SERVICES_DIR/investor-gateway"

usage() {
  cat <<'EOF'
Usage:
  scripts/run-investor-gateway-localnet.sh [--gateway.<path>=<value>]...

Description:
  Builds the investor-gateway shadow jar and runs it.

  Any `--gateway.<path>=<value>` flag is forwarded to the gateway as `-Dgateway.<path>=<value>`,
  overriding the built-in defaults in application.conf. The HTTP port is set with
  INVESTOR_GATEWAY_HTTP_PORT (default 8280).

  Hypernative API secrets are read from the environment (not flags), so they stay out of the
  process command line:
    HYPERNATIVE_CLIENT_SECRET

  Examples:
    --gateway.hypernative.clientId=<id>
    --gateway.hypernative.screenerPolicyId=<uuid>
    --gateway.attestation.signerKeypairFile=/path/to/keypair.json

Options:
  --help    Show this help

Requires java (matching the build toolchain); solana is only needed when falling back to the
default signer keypair.
EOF
}

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "[run-investor-gateway-localnet] Required command '$1' not found on PATH" >&2
    exit 1
  fi
}
require_command java

GATEWAY_PROPS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --help)
      usage
      exit 0
      ;;
    --gateway.*=*)
      GATEWAY_PROPS+=("-D${1#--}")
      shift
      ;;
    *)
      echo "[run-investor-gateway-localnet] Unsupported arg: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ ! -d "$INVESTOR_GATEWAY_DIR" ]]; then
  echo "[run-investor-gateway-localnet] Missing investor gateway directory: $INVESTOR_GATEWAY_DIR" >&2
  exit 1
fi

HTTP_PORT="${INVESTOR_GATEWAY_HTTP_PORT:-8280}"
GATEWAY_PROPS+=("-Dktor.deployment.port=$HTTP_PORT")

# Localnet default: sign with the developer's default Solana keypair (usually the vault admin /
# compliance authority) unless a signer keypair file was supplied explicitly. The file path is not
# a secret, so it travels as a system property like any other non-secret value.
has_signer=false
for prop in ${GATEWAY_PROPS[@]+"${GATEWAY_PROPS[@]}"}; do
  [[ "$prop" == -Dgateway.attestation.signerKeypairFile=* ]] && has_signer=true
done
# signerKeypairFile is required — the gateway fails to start without it. When no file is supplied,
# fall back to the developer's default Solana keypair, generating one if it doesn't exist yet.
if ! $has_signer; then
  default_keypair="${HOME}/.config/solana/id.json"
  if [[ ! -f "$default_keypair" ]]; then
    require_command solana-keygen
    echo "[run-investor-gateway-localnet] Generating default signer keypair $default_keypair"
    mkdir -p "$(dirname "$default_keypair")"
    solana-keygen new --no-bip39-passphrase --outfile "$default_keypair" >/dev/null
  fi
  GATEWAY_PROPS+=("-Dgateway.attestation.signerKeypairFile=$default_keypair")
  echo "[run-investor-gateway-localnet] Using default signer keypair file $default_keypair"
fi

# expiresInSeconds is required too; default to the hour the Helm chart deploys with.
if [[ " ${GATEWAY_PROPS[*]:-} " != *" -Dgateway.attestation.expiresInSeconds="* ]]; then
  GATEWAY_PROPS+=("-Dgateway.attestation.expiresInSeconds=3600")
fi

if [[ -z "${HYPERNATIVE_CLIENT_SECRET:-}" ]]; then
  echo "[run-investor-gateway-localnet] Warning: no Hypernative secret (HYPERNATIVE_CLIENT_SECRET) set; screening calls will fail until one is provided." >&2
fi

cd "$SERVICES_DIR"
echo "[run-investor-gateway-localnet] Building shadow jar..."
./gradlew --quiet investor-gateway:shadowJar

SHADOW_JAR="$INVESTOR_GATEWAY_DIR/build/libs/investor-gateway-all.jar"
if [[ ! -f "$SHADOW_JAR" ]]; then
  echo "[run-investor-gateway-localnet] Shadow jar not found at $SHADOW_JAR" >&2
  exit 1
fi

echo "[run-investor-gateway-localnet] Starting: java ${GATEWAY_PROPS[*]:-} -jar $SHADOW_JAR"
exec java ${GATEWAY_PROPS[@]+"${GATEWAY_PROPS[@]}"} -jar "$SHADOW_JAR"
