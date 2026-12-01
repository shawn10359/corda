#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$ROOT_DIR/scripts/lib/common.sh"
CHART="$ROOT_DIR/helm/investor-records-migrations"

usage() {
  cat <<'EOF' >&2
Usage:
  scripts/run-investor-records-localnet.sh [--reset-db]

Starts (or reuses) the local Docker Postgres scripts/run-indexer-localnet.sh runs, creates the
investor_records database and its roles from helm/investor-records-migrations/bootstrap, applies
helm/investor-records-migrations/migrations with Flyway, and prints the INVESTOR_RECORDS_DATABASE_*
exports investor-backend and curator-backend read:

  eval "$(scripts/run-investor-records-localnet.sh)"

Options:
  --reset-db   Remove the container and its volume first. Destroys the local indexer database too.
  --help       Show this help

Requires docker.
EOF
}

RESET_DB=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --help) usage; exit 0 ;;
    --reset-db) RESET_DB=true; shift ;;
    *) echo "[run-investor-records-localnet] Unsupported arg: $1" >&2; usage; exit 1 ;;
  esac
done

require_bin docker

# Shared with scripts/run-indexer-localnet.sh: same container, volume, image and credentials.
CONTAINER="indexer-postgres"
VOLUME="indexer-pg"
IMAGE="postgres:$(postgres_image_tag)"
DB_HOST="127.0.0.1"
DB_PORT="5432"
DB_USER="indexer"
DB_PASSWORD="dev"
DB_NAME="investor_records"

say() { printf '[run-investor-records-localnet] %s\n' "$*" >&2; }

if $RESET_DB; then
  say "--reset-db: removing container $CONTAINER and volume $VOLUME"
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  docker volume rm "$VOLUME" >/dev/null 2>&1 || true
fi

if docker inspect "$CONTAINER" >/dev/null 2>&1 \
    && [[ "$(docker inspect -f '{{.Config.Image}}' "$CONTAINER")" != "$IMAGE" ]]; then
  die "container $CONTAINER runs $(docker inspect -f '{{.Config.Image}}' "$CONTAINER"), not $IMAGE; re-run with --reset-db"
fi

if docker inspect "$CONTAINER" >/dev/null 2>&1; then
  if [[ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER")" != "true" ]]; then
    say "starting existing container $CONTAINER"
    docker start "$CONTAINER" >/dev/null
  fi
else
  say "creating container $CONTAINER ($IMAGE)"
  docker run --name "$CONTAINER" \
    -e POSTGRES_USER="$DB_USER" \
    -e POSTGRES_PASSWORD="$DB_PASSWORD" \
    -e POSTGRES_DB=corda_indexer_dev \
    -p "$DB_PORT:$DB_PORT" \
    -v "$VOLUME:/var/lib/postgresql/data" \
    -d "$IMAGE" \
    -c "port=$DB_PORT" >/dev/null
fi

# Over TCP: the image's first boot runs a socket-only server that would otherwise read as ready.
pg_ready() { docker exec "$CONTAINER" pg_isready -h 127.0.0.1 -p "$DB_PORT" -U "$DB_USER" -d postgres >/dev/null 2>&1; }

say "waiting for Postgres"
for _ in $(seq 1 60); do
  pg_ready && break
  sleep 1
done
pg_ready || die "Postgres in $CONTAINER did not become ready"

psql_in_container() {  # <database> <psql args...>
  local database="$1"; shift
  PGPASSWORD="$DB_PASSWORD" docker exec -i -e PGPASSWORD "$CONTAINER" \
    psql -h 127.0.0.1 -v ON_ERROR_STOP=1 -q -U "$DB_USER" -d "$database" -p "$DB_PORT" "$@"
}

psql_in_container postgres -c 'SELECT 1' >/dev/null 2>&1 \
  || die "Postgres in $CONTAINER rejected user=$DB_USER: volume $VOLUME was initialised with other credentials; re-run with --reset-db"

say "creating $DB_NAME and the service roles"
psql_in_container postgres -v "db=$DB_NAME" -f - <"$CHART/bootstrap/create-database.sql" >/dev/null

say "applying migrations with flyway $(flyway_image_tag)"
FLYWAY_PASSWORD="$DB_PASSWORD" docker run --rm --network "container:$CONTAINER" \
  -e FLYWAY_URL="jdbc:postgresql://127.0.0.1:$DB_PORT/$DB_NAME" \
  -e FLYWAY_USER="$DB_USER" \
  -e FLYWAY_PASSWORD \
  -e FLYWAY_LOCATIONS=filesystem:/flyway/sql \
  -e FLYWAY_VALIDATE_MIGRATION_NAMING=true \
  -e FLYWAY_CLEAN_DISABLED=true \
  -e FLYWAY_CONNECT_RETRIES=10 \
  -v "$CHART/migrations:/flyway/sql:ro" \
  "flyway/flyway:$(flyway_image_tag)" migrate >&2

say "ready at $DB_HOST:$DB_PORT/$DB_NAME"
cat <<EOF
export INVESTOR_RECORDS_DATABASE_HOST=$DB_HOST
export INVESTOR_RECORDS_DATABASE_PORT=$DB_PORT
export INVESTOR_RECORDS_DATABASE_NAME=$DB_NAME
export INVESTOR_RECORDS_DATABASE_USER=$DB_USER
export INVESTOR_RECORDS_DATABASE_PASSWORD=$DB_PASSWORD
export INVESTOR_RECORDS_DATABASE_SSLMODE=disable
EOF
