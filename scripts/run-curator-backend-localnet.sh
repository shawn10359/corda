#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CURATOR_BACKEND_DIR="$ROOT_DIR/apps/curator-ui/backend"

if [[ "${1:-}" == "--help" ]]; then
  cat <<'EOF'
Usage:
  scripts/run-curator-backend-localnet.sh

The env vars below are rendered into a JSON config file
(apps/curator-ui/backend/.config.localnet.json) that the backend reads via
CURATOR_BACKEND_CONFIG_PATH. Secrets (INVESTOR_*) stay as env vars.

Environment:
  CURATOR_BACKEND_HTTP_PORT=<port>        Service HTTP port (default: 8281)
  CURATOR_BACKEND_BIND_HOST=<host>        Bind host (default: 127.0.0.1)
  CURATOR_BACKEND_ALLOWED_ORIGINS=<origins>
                                          CORS origins, * or comma-separated list (default: *)
  CURATOR_BACKEND_AUTO_KILL_PORT=true|false
                                          Kill existing listener on selected port (default: true)

  # Curator aggregate/query upstream
  CURATOR_INDEXER_BASE_URL=<url>

  # Vault/operation upstream
  CURATOR_VAULT_BASE_URL=<url>

  # Contract transaction preparation
  CURATOR_SOLANA_RPC_URL=<url>
  CURATOR_VAULT_PROGRAM_ID=<pubkey>
  CURATOR_RBAC_PROGRAM_ID=<pubkey>
  CURATOR_ORACLE_WRAPPER_PROGRAM_ID=<pubkey>
  CURATOR_VAULT_ID=<id>                   Used to derive the vault PDA
  CURATOR_WALLET_KEYPAIR_PATH=<path>      Wallet rbac grants the curator instructions to, listed
                                          as the custody wallet
                                          (default: deployment/test-principals/curator.json,
                                          what values-local.yaml names as its custody signer)
  CURATOR_VTOKEN_WHITELIST_KEYPAIR_PATH=<path>
                                          Signer for the two vToken whitelist instructions,
                                          which are granted to their own key (required)
  CURATOR_NONCE_AUTHORITY_KEYPAIR_PATH=<path>
                                          Authority on the backend's durable nonce accounts
                                          (default: .keys/nonce-authority.json, generated
                                          when missing)
  CURATOR_PROTOCOL_PAYER_KEYPAIR_PATH=<path>
                                          Protocol payer keypair (default: .keys/payer.json)
  CURATOR_LOCAL_ORACLE_ADMIN_KEYPAIR_PATH=<path>
                                          Local-only oracle admin signer (optional)
  CURATOR_SCREENING_GATEWAY_URL=<url>     Screening webhook target (default:
                                          http://127.0.0.1:8280 for local demos)

  # Curator request validation
  CURATOR_ADDRESS_FIELD_PATHS=<comma-separated-json-paths>

  # Curator Privy app ids, reported to the browser by /api/curator/config
  CURATOR_PRIVY_APP_ID=<app-id>
  CURATOR_PRIVY_CLIENT_ID=<optional-client-id>

  # Investor records database (required). Defaults to the Docker Postgres
  # scripts/run-investor-records-localnet.sh starts and migrates; run that first.
  INVESTOR_RECORDS_DATABASE_{HOST,PORT,NAME,USER,PASSWORD,SSLMODE}
EOF
  exit 0
fi

if [[ $# -gt 0 ]]; then
  echo "[run-curator-backend-localnet] Unsupported args: $*" >&2
  echo "[run-curator-backend-localnet] Use --help for usage." >&2
  exit 1
fi

if [[ ! -d "$CURATOR_BACKEND_DIR" ]]; then
  echo "[run-curator-backend-localnet] Missing curator backend directory: $CURATOR_BACKEND_DIR" >&2
  exit 1
fi

if [[ -f "$CURATOR_BACKEND_DIR/.env" ]]; then
  echo "[run-curator-backend-localnet] Loading $CURATOR_BACKEND_DIR/.env ..."
  set -a
  # shellcheck disable=SC1091
  source "$CURATOR_BACKEND_DIR/.env"
  set +a
fi

export INVESTOR_RECORDS_DATABASE_HOST="${INVESTOR_RECORDS_DATABASE_HOST:-127.0.0.1}"
export INVESTOR_RECORDS_DATABASE_PORT="${INVESTOR_RECORDS_DATABASE_PORT:-5432}"
export INVESTOR_RECORDS_DATABASE_NAME="${INVESTOR_RECORDS_DATABASE_NAME:-investor_records}"
export INVESTOR_RECORDS_DATABASE_USER="${INVESTOR_RECORDS_DATABASE_USER:-indexer}"
export INVESTOR_RECORDS_DATABASE_PASSWORD="${INVESTOR_RECORDS_DATABASE_PASSWORD:-dev}"
export INVESTOR_RECORDS_DATABASE_SSLMODE="${INVESTOR_RECORDS_DATABASE_SSLMODE:-disable}"

CURATOR_BACKEND_HTTP_PORT="${CURATOR_BACKEND_HTTP_PORT:-8281}"
CURATOR_BACKEND_BIND_HOST="${CURATOR_BACKEND_BIND_HOST:-127.0.0.1}"
CURATOR_BACKEND_ALLOWED_ORIGINS="${CURATOR_BACKEND_ALLOWED_ORIGINS:-*}"
CURATOR_SOLANA_RPC_URL="${CURATOR_SOLANA_RPC_URL:-${VITE_SOLANA_RPC_URL:-http://127.0.0.1:8899}}"
CURATOR_PRIVY_APP_ID="${CURATOR_PRIVY_APP_ID:-${VITE_PRIVY_APP_ID:-}}"
CURATOR_PRIVY_CLIENT_ID="${CURATOR_PRIVY_CLIENT_ID:-${VITE_PRIVY_CLIENT_ID:-}}"
CURATOR_VAULT_PROGRAM_ID="${CURATOR_VAULT_PROGRAM_ID:-${VITE_VAULT_PROGRAM_ID:-}}"
CURATOR_RBAC_PROGRAM_ID="${CURATOR_RBAC_PROGRAM_ID:-${VITE_RBAC_PROGRAM_ID:-}}"
CURATOR_ORACLE_WRAPPER_PROGRAM_ID="${CURATOR_ORACLE_WRAPPER_PROGRAM_ID:-${VITE_ORACLE_WRAPPER_PROGRAM_ID:-}}"
CURATOR_VAULT_ID="${CURATOR_VAULT_ID:-${VITE_VAULT_ID:-1}}"
CURATOR_SCREENING_GATEWAY_URL="${CURATOR_SCREENING_GATEWAY_URL:-http://127.0.0.1:8280}"
export CURATOR_SCREENING_GATEWAY_URL

# `scripts/local/local-deploy.sh` owns the canonical local key layout under
# `$ROOT_DIR/.keys`. The older `.keys/devnet` layout is still accepted for a
# manually prepared devnet checkout, but must not win over the local layout.
# Keep an explicitly configured path authoritative: silently substituting a
# different key can start the backend with a public key that has no RBAC grant.
resolve_optional_keypair() {
  local variable="$1"
  local label="$2"
  shift 2

  local configured="${!variable:-}"
  if [[ -n "$configured" ]]; then
    printf -v "$variable" '%s' "$configured"
    export "$variable"
    return 0
  fi

  local candidate
  for candidate in "$@"; do
    if [[ -f "$candidate" ]]; then
      printf -v "$variable" '%s' "$candidate"
      export "$variable"
      echo "[run-curator-backend-localnet] Using $label keypair: $candidate"
      return 0
    fi
  done
}

resolve_optional_keypair CURATOR_WALLET_KEYPAIR_PATH \
  "curator wallet" \
  "$ROOT_DIR/deployment/test-principals/curator.json"
# The config always names this one and the whitelist signer, so an unresolved path would
# reach the backend as an empty keypair path.
if [[ -z "${CURATOR_WALLET_KEYPAIR_PATH:-}" ]]; then
  echo "[run-curator-backend-localnet] No curator wallet keypair: set CURATOR_WALLET_KEYPAIR_PATH, or restore deployment/test-principals/curator.json" >&2
  exit 1
fi
resolve_optional_keypair CURATOR_VTOKEN_WHITELIST_KEYPAIR_PATH \
  "vtoken whitelist signer" \
  "$ROOT_DIR/.keys/vtoken-whitelist-signer.json" \
  "$ROOT_DIR/.keys/devnet/vtoken-whitelist-signer.json"
if [[ -z "${CURATOR_VTOKEN_WHITELIST_KEYPAIR_PATH:-}" ]]; then
  echo "[run-curator-backend-localnet] No vtoken whitelist signer keypair: set CURATOR_VTOKEN_WHITELIST_KEYPAIR_PATH, or restore .keys/vtoken-whitelist-signer.json" >&2
  exit 1
fi
resolve_optional_keypair CURATOR_NONCE_AUTHORITY_KEYPAIR_PATH \
  "nonce authority" \
  "$ROOT_DIR/.keys/nonce-authority.json"
# Granted nothing, so any key works and a fresh checkout gets one.
if [[ -z "${CURATOR_NONCE_AUTHORITY_KEYPAIR_PATH:-}" ]]; then
  CURATOR_NONCE_AUTHORITY_KEYPAIR_PATH="$ROOT_DIR/.keys/nonce-authority.json"
  mkdir -p "$ROOT_DIR/.keys"
  solana-keygen new --no-bip39-passphrase --silent -o "$CURATOR_NONCE_AUTHORITY_KEYPAIR_PATH"
  echo "[run-curator-backend-localnet] Generated nonce authority keypair: $CURATOR_NONCE_AUTHORITY_KEYPAIR_PATH"
fi
resolve_optional_keypair CURATOR_PROTOCOL_PAYER_KEYPAIR_PATH \
  "protocol payer" \
  "$ROOT_DIR/.keys/payer.json" \
  "$ROOT_DIR/.keys/devnet/payer.json"
resolve_optional_keypair CURATOR_LOCAL_ORACLE_ADMIN_KEYPAIR_PATH \
  "local oracle admin" \
  "$ROOT_DIR/.keys/vtoken-wrapper-admin.json" \
  "$ROOT_DIR/.keys/devnet/vtoken-wrapper-admin.json"

validate_optional_keypair() {
  local variable="$1"
  local label="$2"
  local path="${!variable:-}"
  [[ -z "$path" ]] && return 0

  if [[ ! -f "$path" || ! -r "$path" ]]; then
    cat >&2 <<EOF
[run-curator-backend-localnet] ${label} keypair is not readable:
  ${path}

This is a local filesystem key, not something Cargo or a redeploy can recreate.
For a fresh local stack, run scripts/local/local-deploy.sh; it generates the
role keys into Secrets in the namespace and mounts them into curator-backend.
If this is an existing ledger, restore the original keypair instead of
generating a replacement, or reset/rebootstrap the local ledger so the
replacement can be granted.
EOF
    exit 1
  fi

  if command -v solana-keygen >/dev/null 2>&1 && ! solana-keygen pubkey "$path" >/dev/null 2>&1; then
    echo "[run-curator-backend-localnet] ${label} keypair is not a valid Solana keypair: ${path}" >&2
    exit 1
  fi
}

validate_optional_keypair CURATOR_WALLET_KEYPAIR_PATH "curator wallet"
validate_optional_keypair CURATOR_VTOKEN_WHITELIST_KEYPAIR_PATH "vtoken whitelist signer"
validate_optional_keypair CURATOR_NONCE_AUTHORITY_KEYPAIR_PATH "nonce authority"
validate_optional_keypair CURATOR_PROTOCOL_PAYER_KEYPAIR_PATH "protocol payer"
validate_optional_keypair CURATOR_LOCAL_ORACLE_ADMIN_KEYPAIR_PATH "local oracle admin"

require_env() {
  local name="$1"
  local hint="$2"
  if [[ -z "${!name:-}" ]]; then
    echo "[run-curator-backend-localnet] Missing ${name}; ${hint}" >&2
    exit 1
  fi
}

require_env CURATOR_VAULT_PROGRAM_ID "set CURATOR_VAULT_PROGRAM_ID or VITE_VAULT_PROGRAM_ID"
require_env CURATOR_RBAC_PROGRAM_ID "set CURATOR_RBAC_PROGRAM_ID or VITE_RBAC_PROGRAM_ID"
require_env CURATOR_ORACLE_WRAPPER_PROGRAM_ID "set CURATOR_ORACLE_WRAPPER_PROGRAM_ID or VITE_ORACLE_WRAPPER_PROGRAM_ID"
require_env CURATOR_INDEXER_BASE_URL "set CURATOR_INDEXER_BASE_URL"
require_env CURATOR_VAULT_BASE_URL "set CURATOR_VAULT_BASE_URL"
require_env CURATOR_VAULT_ID "set CURATOR_VAULT_ID or VITE_VAULT_ID"
require_env CURATOR_PROTOCOL_PAYER_KEYPAIR_PATH "set CURATOR_PROTOCOL_PAYER_KEYPAIR_PATH or create .keys/payer.json"

# The backend now reads a JSON config file, not env vars. Render one from the
# inputs above into the crate dir (gitignored) and point the backend at it.
# Secrets (INVESTOR_*) remain env vars and are passed through as-is by
# `source .env` above.
CONFIG_JSON="$CURATOR_BACKEND_DIR/.config.localnet.json"
{
  printf '{\n'
  printf '  "http_port": %s,\n' "$CURATOR_BACKEND_HTTP_PORT"
  printf '  "bind_host": "%s",\n' "$CURATOR_BACKEND_BIND_HOST"
  printf '  "allowed_origins": "%s",\n' "$CURATOR_BACKEND_ALLOWED_ORIGINS"
  printf '  "indexer_base_url": "%s",\n' "$CURATOR_INDEXER_BASE_URL"
  printf '  "vault_base_url": "%s",\n' "$CURATOR_VAULT_BASE_URL"
  printf '  "public_solana_rpc_url": "%s",\n' "$CURATOR_SOLANA_RPC_URL"
  printf '  "vault_program_id": "%s",\n' "$CURATOR_VAULT_PROGRAM_ID"
  printf '  "rbac_program_id": "%s",\n' "$CURATOR_RBAC_PROGRAM_ID"
  printf '  "oracle_wrapper_program_id": "%s",\n' "$CURATOR_ORACLE_WRAPPER_PROGRAM_ID"
  printf '  "payer_keypair_path": "%s",\n' "$CURATOR_PROTOCOL_PAYER_KEYPAIR_PATH"
  printf '  "nonce_authority_keypair_path": "%s",\n' "$CURATOR_NONCE_AUTHORITY_KEYPAIR_PATH"
  printf '  "vtoken_whitelist_keypair_path": "%s",\n' "$CURATOR_VTOKEN_WHITELIST_KEYPAIR_PATH"
  # The wallet rbac grants the curator instructions to, as values-local.yaml lists it.
  printf '  "custody_wallets": [{ "address": "%s", "durable_nonce_ttl_minutes": 60 }],\n' \
    "$(solana-keygen pubkey "$CURATOR_WALLET_KEYPAIR_PATH")"
  if [[ -n "$CURATOR_PRIVY_APP_ID" ]]; then
    if [[ -n "$CURATOR_PRIVY_CLIENT_ID" && "$CURATOR_PRIVY_CLIENT_ID" != "$CURATOR_PRIVY_APP_ID" ]]; then
      printf '  "privy": { "app_id": "%s", "client_id": "%s" },\n' "$CURATOR_PRIVY_APP_ID" "$CURATOR_PRIVY_CLIENT_ID"
    else
      printf '  "privy": { "app_id": "%s" },\n' "$CURATOR_PRIVY_APP_ID"
    fi
  fi
  printf '  "vaults": [\n    {\n'
  vault_fields=()
  vault_fields+=("      \"vault_id\": $CURATOR_VAULT_ID")
  [[ -n "${CURATOR_LOCAL_ORACLE_ADMIN_KEYPAIR_PATH:-}" ]] && \
    vault_fields+=("      \"local_oracle_admin_keypair_path\": \"$CURATOR_LOCAL_ORACLE_ADMIN_KEYPAIR_PATH\"")
  [[ -n "${CURATOR_ADDRESS_FIELD_PATHS:-}" ]] && \
    vault_fields+=("      \"address_field_paths\": \"$CURATOR_ADDRESS_FIELD_PATHS\"")
  for i in "${!vault_fields[@]}"; do
    if [[ "$i" -lt $(( ${#vault_fields[@]} - 1 )) ]]; then
      printf '%s,\n' "${vault_fields[$i]}"
    else
      printf '%s\n' "${vault_fields[$i]}"
    fi
  done
  printf '    }\n  ]\n}\n'
} > "$CONFIG_JSON"
export CURATOR_BACKEND_CONFIG_PATH="$CONFIG_JSON"
# Where the backend reads and submits. An env var rather than a config field because in a real
# environment it carries an api key; on localnet the validator is the same endpoint the browser
# uses, so one value feeds both.
export SOLANA_RPC_URL="$CURATOR_SOLANA_RPC_URL"

stop_existing_on_port() {
  local auto_kill="${CURATOR_BACKEND_AUTO_KILL_PORT:-true}"
  if [[ "$auto_kill" != "true" ]]; then
    return 0
  fi
  if ! command -v lsof >/dev/null 2>&1; then
    return 0
  fi

  local pids
  pids="$(lsof -tiTCP:"${CURATOR_BACKEND_HTTP_PORT}" -sTCP:LISTEN 2>/dev/null || true)"
  if [[ -z "$pids" ]]; then
    return 0
  fi

  echo "[run-curator-backend-localnet] Stopping existing process(es) on port ${CURATOR_BACKEND_HTTP_PORT}: ${pids//$'\n'/ }"
  while IFS= read -r pid; do
    [[ -z "$pid" ]] && continue
    kill "$pid" >/dev/null 2>&1 || true
  done <<< "$pids"

  for _ in $(seq 1 25); do
    if ! lsof -tiTCP:"${CURATOR_BACKEND_HTTP_PORT}" -sTCP:LISTEN >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.2
  done
}

stop_existing_on_port

echo "[run-curator-backend-localnet] Starting curator backend..."
echo "[run-curator-backend-localnet] bind=${CURATOR_BACKEND_BIND_HOST}:${CURATOR_BACKEND_HTTP_PORT} indexer=${CURATOR_INDEXER_BASE_URL} vault=${CURATOR_VAULT_BASE_URL} rpc=${CURATOR_SOLANA_RPC_URL} vault_program=${CURATOR_VAULT_PROGRAM_ID} rbac=${CURATOR_RBAC_PROGRAM_ID} oracle=${CURATOR_ORACLE_WRAPPER_PROGRAM_ID} vault_id=${CURATOR_VAULT_ID} cors=${CURATOR_BACKEND_ALLOWED_ORIGINS}"
cd "$ROOT_DIR"
exec cargo run -p curator-backend
