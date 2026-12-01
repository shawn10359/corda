#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$ROOT_DIR/scripts/lib/common.sh"
SERVICES_DIR="$ROOT_DIR/services"
INDEXER_DIR="$SERVICES_DIR/indexer"

usage() {
  cat <<'EOF'
Usage:
  scripts/run-indexer-localnet.sh [--indexer.<path>=<value>]...

Description:
  Builds the indexer shadow jar and runs it against a local Docker Postgres container
  (auto-started if not already running).

  Any `--indexer.<path>=<value>` flag is forwarded to the indexer as `-Dindexer.<path>=<value>`, which overrides any
  config defaults.

  For the `indexer.database.{jdbcUrl,user,password}` keys specifically: the script will
  consume any user-supplied values to configure the Docker Postgres container, and will
  fall back to its own dev-friendly defaults for any not supplied.

  Examples:
    --indexer.rpcUrl=https://my-rpc.example.com
    --indexer.database.password=hunter2

Options:
  --reset-db             Remove the existing Docker Postgres container and volume before
                         starting, so the new container reinitializes with the script's
                         current defaults. Destroys all data in the local indexer DB.
  --help                 Show this help

Requires the anchor and solana CLIs, java, and docker (for the Postgres container).
EOF
}

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "[run-indexer-localnet] Required command '$1' not found on PATH" >&2
    exit 1
  fi
}
require_command anchor
require_command solana
require_command java

INDEXER_PROPS=()
RESET_DB=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --help)
      usage
      exit 0
      ;;
    --reset-db)
      RESET_DB=true
      shift
      ;;
    --indexer.*=*)
      INDEXER_PROPS+=("-D${1#--}")
      shift
      ;;
    *)
      echo "[run-indexer-localnet] Unsupported arg: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

# Dev-mode database components. These are the script's single source of truth; the JDBC URL
# passed to the JVM is constructed from them, and Docker's postgres is started against the same
# values. Intentionally distinct from application.conf so it's clear these belong to the script.
DB_HOST="127.0.0.1"
DB_PORT="5432"
DB_NAME="corda_indexer_dev"
DB_USER="indexer"
DB_PASSWORD="dev"

# Walk INDEXER_PROPS and pull any user-supplied DB overrides into the components above.
# A jdbcUrl override is decomposed so the components stay authoritative; everything else is
# preserved unchanged in INDEXER_PROPS.
non_db_props=()
for prop in ${INDEXER_PROPS[@]+"${INDEXER_PROPS[@]}"}; do
  case "$prop" in
    -Dindexer.database.jdbcUrl=*)
      url="${prop#*=}"
      if [[ "$url" != jdbc:postgresql://* ]]; then
        echo "[run-indexer-localnet] Only jdbc:postgresql:// URLs are supported, got: $url" >&2
        exit 1
      fi
      no_prefix="${url#jdbc:postgresql://}"
      host_port="${no_prefix%%/*}"
      raw_name="${no_prefix#*/}"
      DB_NAME="${raw_name%%\?*}"
      DB_HOST="${host_port%%:*}"
      [[ "$host_port" == *:* ]] && DB_PORT="${host_port##*:}"
      ;;
    -Dindexer.database.user=*)     DB_USER="${prop#*=}" ;;
    -Dindexer.database.password=*) DB_PASSWORD="${prop#*=}" ;;
    *) non_db_props+=("$prop") ;;
  esac
done

# Rebuild INDEXER_PROPS from non-DB props + the canonical DB triple derived from the components.
INDEXER_PROPS=(
  ${non_db_props[@]+"${non_db_props[@]}"}
  "-Dindexer.database.jdbcUrl=jdbc:postgresql://${DB_HOST}:${DB_PORT}/${DB_NAME}"
  "-Dindexer.database.user=$DB_USER"
  "-Dindexer.database.password=$DB_PASSWORD"
)

# Localnet defaults, overridable with the matching --indexer.ingest.* flag. These live here
# rather than in application.conf, whose defaults must be safe for any deployment.
RPC_URL="http://127.0.0.1:8899"
has_rpc_url=false
has_websocket_url=false
has_vault_program_id=false
for prop in "${INDEXER_PROPS[@]}"; do
  [[ "$prop" == -Dindexer.rpcUrl=* ]] && { RPC_URL="${prop#*=}"; has_rpc_url=true; }
  [[ "$prop" == -Dindexer.websocketUrl=* ]] && has_websocket_url=true
  [[ "$prop" == -Dindexer.vaultProgramId=* ]] && has_vault_program_id=true
done
$has_rpc_url || INDEXER_PROPS+=("-Dindexer.rpcUrl=$RPC_URL")
$has_websocket_url || INDEXER_PROPS+=("-Dindexer.websocketUrl=ws://127.0.0.1:8900")
if ! $has_vault_program_id; then
  vault_program_id=$(cd "$ROOT_DIR" && anchor keys list | awk '$1 == "vault:" {print $2}')
  if [[ -z "$vault_program_id" ]]; then
    echo "[run-indexer-localnet] Unable to read the vault program id from 'anchor keys list'" >&2
    exit 1
  fi
  INDEXER_PROPS+=("-Dindexer.vaultProgramId=$vault_program_id")
fi

ensure_local_postgres() {
  if ! command -v docker >/dev/null 2>&1; then
    echo "[run-indexer-localnet] Docker not found; cannot auto-start Postgres" >&2
    return 1
  fi

  if [[ "$DB_HOST" != "127.0.0.1" && "$DB_HOST" != "localhost" ]]; then
    echo "[run-indexer-localnet] DB host is $DB_HOST, skipping auto-start"
    return 0
  fi

  local container_name image volume
  container_name="indexer-postgres"
  image="postgres:$(postgres_image_tag)"
  volume="indexer-pg"

  if $RESET_DB; then
    echo "[run-indexer-localnet] --reset-db: removing existing container '$container_name' and volume '$volume'"
    docker rm -f "$container_name" >/dev/null 2>&1 || true
    docker volume rm "$volume" >/dev/null 2>&1 || true
  fi

  # A data volume only opens under the major version that initialized it, and an existing
  # container keeps the image it was created from, so a pin change needs both recreated.
  if docker inspect "$container_name" >/dev/null 2>&1 \
      && [[ "$(docker inspect -f '{{.Config.Image}}' "$container_name")" != "$image" ]]; then
    echo "[run-indexer-localnet] Container '$container_name' runs $(docker inspect -f '{{.Config.Image}}' "$container_name"), not $image." >&2
    echo "Re-run with --reset-db to recreate it and its volume '$volume'." >&2
    return 1
  fi

  if docker inspect "$container_name" >/dev/null 2>&1; then
    if [[ "$(docker inspect -f '{{.State.Running}}' "$container_name")" != "true" ]]; then
      echo "[run-indexer-localnet] Starting existing Postgres container $container_name"
      docker start "$container_name" >/dev/null
    fi
  else
    echo "[run-indexer-localnet] Creating Postgres container $container_name"
    docker run --name "$container_name" \
      -e POSTGRES_USER="$DB_USER" \
      -e POSTGRES_PASSWORD="$DB_PASSWORD" \
      -e POSTGRES_DB="$DB_NAME" \
      -p "$DB_PORT:$DB_PORT" \
      -v "$volume:/var/lib/postgresql/data" \
      -d "$image" \
      -c "port=$DB_PORT" >/dev/null
  fi

  echo "[run-indexer-localnet] Waiting for Postgres readiness"
  local ready=false
  for _ in $(seq 1 60); do
    if docker exec "$container_name" pg_isready -U "$DB_USER" -d "$DB_NAME" -p "$DB_PORT" >/dev/null 2>&1; then
      ready=true
      break
    fi
    sleep 1
  done
  if ! $ready; then
    echo "[run-indexer-localnet] Postgres did not become ready in time" >&2
    return 1
  fi

  # The Postgres image only honors POSTGRES_USER/POSTGRES_PASSWORD/POSTGRES_DB on a *fresh* data
  # volume. If the volume was initialized by a previous run with different credentials, those env
  # vars get silently ignored and auth will fail later inside the JVM. Catch that here.
  if ! PGPASSWORD="$DB_PASSWORD" docker exec -e PGPASSWORD "$container_name" \
        psql -U "$DB_USER" -d "$DB_NAME" -p "$DB_PORT" -c 'SELECT 1' >/dev/null 2>&1; then
    cat >&2 <<EOF
[run-indexer-localnet] Postgres in '$container_name' rejected user='$DB_USER' db='$DB_NAME'.
The data volume '$volume' was likely initialized with different credentials by a previous run.
Re-run with --reset-db to wipe and reinitialize:
  $0 --reset-db ${INDEXER_PROPS[*]:-}
EOF
    return 1
  fi

  echo "[run-indexer-localnet] Postgres ready at $DB_HOST:$DB_PORT/$DB_NAME"
}

check_solana_rpc() {
  echo "[run-indexer-localnet] Checking Solana RPC at $RPC_URL"
  local cluster_version
  if cluster_version=$(solana cluster-version --url "$RPC_URL" 2>/dev/null); then
    echo "[run-indexer-localnet] Solana RPC reachable (cluster version $cluster_version)"
    return 0
  fi
  cat >&2 <<EOF
[run-indexer-localnet] Solana RPC at $RPC_URL is not reachable.
Start a local validator (e.g. \`solana-test-validator\`) or point the indexer at a remote
endpoint with --indexer.rpcUrl=<url>.
EOF
  return 1
}

ensure_local_postgres
check_solana_rpc

cd "$SERVICES_DIR"
echo "[run-indexer-localnet] Building shadow jar..."
./gradlew --quiet indexer:shadowJar

cd "$INDEXER_DIR"
SHADOW_JAR="$INDEXER_DIR/build/libs/indexer-all.jar"
if [[ ! -f "$SHADOW_JAR" ]]; then
  echo "[run-indexer-localnet] Shadow jar not found at $SHADOW_JAR" >&2
  exit 1
fi

echo "[run-indexer-localnet] Starting: java ${INDEXER_PROPS[*]:-} -jar $SHADOW_JAR"
exec java ${INDEXER_PROPS[@]+"${INDEXER_PROPS[@]}"} -jar "$SHADOW_JAR"
