#!/usr/bin/env bash
set -euo pipefail

# Seeds services/indexer/scripts/seed-investor-pnl-demo-data.sql into an environment's indexer
# Postgres, so /api/investor/pnl/* (and corda-rr's /api/investor-pnl route) has real activity to
# show on an otherwise-quiet environment — a devnet one, or a local Docker Desktop deploy done via
# scripts/local/local-deploy.sh.
#
# Usage:
#   scripts/run-investor-pnl-seed.sh <environment> [--investor <pubkey>]
#       [--vault-account <pubkey>] [--vtoken-mint <pubkey>] [--scenario <name>] [--undo]
#       [--kubeconfig <path>]
#
# <environment> is `local`, or a deployed environment (nameable without its cluster prefix, so
# `devtest` names devnet-devtest).
#
# --scenario picks which seed-investor-pnl-*.sql to run — different "shapes" of activity for the
# same investor, each tagged with its own source_event_type/signature prefix so they never
# collide even if run back to back without --undo in between:
#   demo-data      (default) — 2 modest deposits + 1 partial redemption. seed-investor-pnl-demo-data.sql.
#   large-deposits — 2 deposits at a much bigger scale (1,000 then 2,500 USDC), no redemption —
#                    for cost-basis/large-number formatting rather than the exit-fee path.
#                    seed-investor-pnl-large-deposits.sql.
#   full-exit      — 1 deposit, then 2 redemptions that together burn the *entire* position (a
#                    partial exit, then closing out the remainder) — balance ends at exactly 0.
#                    seed-investor-pnl-full-exit.sql.
#   price-only     — no investor/deposit/redemption rows at all, just 6 precisely-placed
#                    vtoken_price_event anchors — for the vault-level "Cumulative return" (7D/
#                    30D/YTD) table, which is mint-scoped only and doesn't care about any of
#                    that. --investor is accepted but unused. seed-investor-pnl-price-only.sql.
#   late-entry     — the same 6 price anchors as price-only, plus 1 deposit made right at the
#                    next-to-last anchor. Shows /portfolio's per-investor return (~+3.41%)
#                    landing far below /vault's inception-to-date return (+36.50%) for the
#                    same vault — purely because this money arrived late, not a bug.
#                    seed-investor-pnl-late-entry.sql.
#   matched-entry  — the same 6 price anchors again, but the deposit lands at the *first*
#                    anchor instead — the control case: /portfolio's return (+36.50%) matches
#                    /vault's ITD, since there's no entry-timing gap left to explain.
#                    seed-investor-pnl-matched-entry.sql.
#
# "Never collide" means never a unique-constraint error — each scenario's rows still land in the
# same mint-scoped vtoken_price_event table everyone else's do, so running a second scenario for
# the same investor without --undo-ing the first blends both scenarios' NAV walks together (same
# calendar dates; whichever was inserted more recently wins each date's price, per
# InvestorPnlDbStore's "last write per date wins" rule) rather than giving you two cleanly
# separate stories. --undo the current scenario (or pick a different --investor) before seeding
# a different one against the same investor+vault.
#
# --investor overrides the seed script's placeholder investor pubkey — pass your own wallet.
# --vault-account / --vtoken-mint likewise override the vault identity, but you normally don't
# need to pass them: when either is omitted, this script auto-discovers both itself from that
# environment's indexer-query `/api/vaults` (port-forwarded briefly for exactly this), the same
# source local-deploy.sh's printed protocol-init JSON and a devnet environment's `/api/vaults` /
# investor-backend's `/v1/vault/{id}` would give you by hand. Discovery only works when the
# environment has exactly one vault; with more than one it lists them and asks you to pass
# --vault-account/--vtoken-mint explicitly. All three are passed straight through to psql as -v,
# so the seed script's own `\if :{?name}` guards fall back to its hardcoded defaults for whichever
# is still not given.
#
# --undo runs undo-investor-pnl.sql instead of the seed file — removes everything any previous
# run of this script inserted, for every scenario at once (--undo ignores --scenario). One
# script covers all scenarios because only one should ever be seeded at a time anyway.
#
# CONNECTING TO THE DATABASE
#   database.host/sslmode/user for <environment> are plain (non-secret) values already checked
#   into helm/indexer-query/values-<environment>.yaml (values-local.yaml for `local`); the
#   password comes from the same `indexer-database`/`password` k8s Secret indexer-query and
#   indexer-ingest already read it from (helm/indexer-query/values.yaml's
#   database.passwordSecretName/Key — matches what deployment/test-stack.sh's deploy_postgres
#   creates for `local` too).
#
#   That database — an Azure Postgres for a devnet environment, the test-postgres Service
#   for `local` — is reachable from inside the cluster but not by its host/DNS name from a
#   laptop, the same way indexer-query and indexer-ingest reach it — so this runs psql from a
#   short-lived pod inside the cluster (`kubectl run --rm`) rather than a local port-forward,
#   which only reaches an in-cluster Service by a locally-bound port, not by the in-cluster
#   hostname the config actually holds. The DB password is passed to that pod as an env var,
#   visible to anyone who can already read pod specs in the namespace — the same access the
#   `kubectl get secret` call below already required.
#
# `local`/`ci` run on whatever cluster kubectl already points at, same as deployment/common.sh's
# connect_to_cluster. Any other environment is reached with `az aks get-credentials` against the
# active subscription, into a kubeconfig that lives and dies with the run, so the caller's own
# kube context is left alone. --kubeconfig names a file to use instead, for an environment az
# cannot reach — mainnet-preprod is in a subscription of its own.

source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
cd "$REPO_ROOT"

require_bin kubectl
require_bin helm
require_bin jq
require_bin base64

CHART_DIR="$REPO_ROOT/helm/indexer-query"
SCRIPTS_DIR="$REPO_ROOT/services/indexer/scripts"

ENVIRONMENT=""
INVESTOR=""
VAULT_ACCOUNT=""
VTOKEN_MINT=""
SCENARIO="demo-data"
UNDO=false
KUBECONFIG_FILE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --investor) INVESTOR="${2:?--investor needs a pubkey}"; shift 2 ;;
    --vault-account) VAULT_ACCOUNT="${2:?--vault-account needs a pubkey}"; shift 2 ;;
    --vtoken-mint) VTOKEN_MINT="${2:?--vtoken-mint needs a pubkey}"; shift 2 ;;
    --scenario) SCENARIO="${2:?--scenario needs a name}"; shift 2 ;;
    --undo) UNDO=true; shift ;;
    --kubeconfig) KUBECONFIG_FILE="${2:?--kubeconfig needs a path}"; shift 2 ;;
    -*) die "unknown argument: $1" ;;
    *)
      [[ -z "$ENVIRONMENT" ]] || die "one environment at a time, but '$1' was named as well"
      ENVIRONMENT="$1"
      shift
      ;;
  esac
done

[[ -n "$ENVIRONMENT" ]] \
  || die "usage: $0 <environment> [--investor <pubkey>] [--vault-account <pubkey>] [--vtoken-mint <pubkey>] [--scenario <name>] [--undo] [--kubeconfig <path>]
environments: local, ${DEPLOYED_ENVIRONMENTS[*]} (each of the latter nameable without its cluster prefix)
scenarios: demo-data (default), large-deposits, full-exit, price-only, late-entry, matched-entry"

# Each scenario's own seed file — see the header comment above for what each scenario actually
# seeds. undo-investor-pnl.sql (one file, covers every scenario) is what --undo runs instead.
case "$SCENARIO" in
  demo-data)      SEED_SQL="$SCRIPTS_DIR/seed-investor-pnl-demo-data.sql" ;;
  large-deposits) SEED_SQL="$SCRIPTS_DIR/seed-investor-pnl-large-deposits.sql" ;;
  full-exit)      SEED_SQL="$SCRIPTS_DIR/seed-investor-pnl-full-exit.sql" ;;
  price-only)     SEED_SQL="$SCRIPTS_DIR/seed-investor-pnl-price-only.sql" ;;
  late-entry)     SEED_SQL="$SCRIPTS_DIR/seed-investor-pnl-late-entry.sql" ;;
  matched-entry)  SEED_SQL="$SCRIPTS_DIR/seed-investor-pnl-matched-entry.sql" ;;
  *) die "unknown --scenario '$SCENARIO' — one of: demo-data, large-deposits, full-exit, price-only, late-entry, matched-entry" ;;
esac
UNDO_SQL="$SCRIPTS_DIR/undo-investor-pnl.sql"
SCRIPT_INPUT="$SEED_SQL"
$UNDO && SCRIPT_INPUT="$UNDO_SQL"
[[ -f "$SCRIPT_INPUT" ]] || die "missing $SCRIPT_INPUT"

# An environment may be named without its cluster prefix, so `devtest` names devnet-devtest —
# same resolution scripts/dump-env-config.sh uses. `local`/`ci` aren't deployed environments and
# match no suffix, so they come back unchanged.
ENVIRONMENT="$(resolve_environment "$ENVIRONMENT")"
# Seeded rows look like real activity to the investors reading their P&L.
[[ "$ENVIRONMENT" != mainnet-prod ]] || die "refusing to seed demo activity into mainnet-prod"

NAMESPACE="$(environment_namespace "$ENVIRONMENT")"
VALUES_FILE="$CHART_DIR/values-$ENVIRONMENT.yaml"
[[ -f "$VALUES_FILE" ]] \
  || die "no $VALUES_FILE — is '$ENVIRONMENT' a real environment? (local, ${DEPLOYED_ENVIRONMENTS[*]})"

# Reading a values file without a YAML parser: the build image this also has to run in carries
# neither yq nor a YAML-capable python, so helm — guaranteed to be there — is the parser. Same
# technique as check-helm-charts.sh's values_json(): render a throwaway chart that just dumps
# .Values back out as JSON, with the real file as its only value source.
DUMPER="$(mktemp -d)"
CLEANUP_PATHS+=("$DUMPER")
trap cleanup_run EXIT
mkdir -p "$DUMPER/templates"
cat >"$DUMPER/Chart.yaml" <<'YAML'
apiVersion: v2
name: values-dump
version: 0.0.0
YAML
printf '{{ .Values | toJson }}\n' >"$DUMPER/templates/dump.yaml"
VALUES_JSON="$(helm template dump "$DUMPER" --values "$VALUES_FILE" | tail -n1)"

DB_HOST="$(jq -r '.database.host // empty' <<<"$VALUES_JSON")"
DB_USER="$(jq -r '.database.user // empty' <<<"$VALUES_JSON")"
DB_SSLMODE="$(jq -r '.database.sslmode // empty' <<<"$VALUES_JSON")"
[[ -n "$DB_HOST" && -n "$DB_USER" ]] || die "$VALUES_FILE has no database.host/user set"

# database.passwordSecretName/Key default to indexer-database/password in helm/indexer-query/
# values.yaml; read the merged value the same way in case an environment ever overrides them.
BASE_VALUES_JSON="$(helm template dump "$DUMPER" --values "$CHART_DIR/values.yaml" --values "$VALUES_FILE" | tail -n1)"
SECRET_NAME="$(jq -r '.database.passwordSecretName' <<<"$BASE_VALUES_JSON")"
SECRET_KEY="$(jq -r '.database.passwordSecretKey' <<<"$BASE_VALUES_JSON")"

if [[ -n "$KUBECONFIG_FILE" ]]; then
  [[ -f "$KUBECONFIG_FILE" ]] || die "no kubeconfig file at $KUBECONFIG_FILE"
  export KUBECONFIG="$KUBECONFIG_FILE"
  CONTEXT="$(kubectl config current-context 2>/dev/null)" \
    || die "$KUBECONFIG_FILE names no current context"
elif [[ "$ENVIRONMENT" == "local" || "$ENVIRONMENT" == "ci" ]]; then
  # Same case deployment/common.sh's connect_to_cluster makes: local and ci run on whatever
  # cluster kubectl already points at (Docker Desktop, a CI kind cluster, ...) — there is no
  # AKS credential to fetch, and no infra_name/aks_cluster_name mapping for either.
  require_cluster
  CONTEXT="$(kubectl config current-context)"
else
  require_bin az
  CLUSTER="$(aks_cluster_name "$ENVIRONMENT")"
  export KUBECONFIG
  KUBECONFIG="$(mktemp)"
  CLEANUP_PATHS+=("$KUBECONFIG")
  az aks get-credentials --resource-group "rg-$(environment_infra_name "$ENVIRONMENT")-corda-protocol" \
      --name "$CLUSTER" \
      --file "$KUBECONFIG" --overwrite-existing >/dev/null 2>&1 \
    || die "no credentials for $CLUSTER; check the active az subscription, or pass --kubeconfig <path>"
  CONTEXT="$CLUSTER"
fi

# Auto-discover vault-account/vtoken-mint from indexer-query's own /api/vaults when either was
# not given — the same release+chart naming (helm/indexer-query's fullname, always installed as
# release "indexer-query") in every environment, so this needs no environment-specific plumbing.
if ! $UNDO && [[ -z "$VAULT_ACCOUNT" || -z "$VTOKEN_MINT" ]]; then
  DISCOVERY_PORT=18180
  log "Discovering vault-account/vtoken-mint from $NAMESPACE's indexer-query (/api/vaults)"
  forward_service indexer-query-indexer-query "$DISCOVERY_PORT:8180"
  wait_for_forwards
  RESPONSE="$(http_probe "http://127.0.0.1:$DISCOVERY_PORT/api/vaults")"
  DISCOVERY_STATUS="$(tail -n1 <<<"$RESPONSE")"
  DISCOVERY_BODY="$(sed '$d' <<<"$RESPONSE")"
  [[ "$DISCOVERY_STATUS" == "200" ]] \
    || die "GET /api/vaults on $NAMESPACE's indexer-query returned HTTP $DISCOVERY_STATUS: $DISCOVERY_BODY"
  VAULT_COUNT="$(jq 'length' <<<"$DISCOVERY_BODY")"
  case "$VAULT_COUNT" in
    0) die "no vaults reported by $NAMESPACE's /api/vaults — has the vault been initialized yet (protocol-init / local-deploy.sh)?" ;;
    1)
      [[ -n "$VAULT_ACCOUNT" ]] || VAULT_ACCOUNT="$(jq -r '.[0].address' <<<"$DISCOVERY_BODY")"
      [[ -n "$VTOKEN_MINT" ]] || VTOKEN_MINT="$(jq -r '.[0].vtokenMint' <<<"$DISCOVERY_BODY")"
      log "Discovered vault-account=$VAULT_ACCOUNT vtoken-mint=$VTOKEN_MINT"
      ;;
    *)
      die "multiple vaults in $NAMESPACE — pass --vault-account/--vtoken-mint explicitly. /api/vaults reported:
$(jq -r '.[] | "  \(.address)  (vtoken mint \(.vtokenMint))"' <<<"$DISCOVERY_BODY")"
      ;;
  esac
fi

DB_PASSWORD="$(kubectl --context "$CONTEXT" -n "$NAMESPACE" get secret "$SECRET_NAME" \
    -o "jsonpath={.data.$SECRET_KEY}" 2>/dev/null | base64 -d)" \
  || die "could not read secret $SECRET_NAME/$SECRET_KEY in $NAMESPACE on $CONTEXT"
[[ -n "$DB_PASSWORD" ]] || die "secret $SECRET_NAME/$SECRET_KEY in $NAMESPACE is empty"

CONNINFO="host=$DB_HOST port=5432 dbname=corda_indexer user=$DB_USER"
[[ -n "$DB_SSLMODE" ]] && CONNINFO+=" sslmode=$DB_SSLMODE"

PSQL_ARGS=(-v 'ON_ERROR_STOP=1')
[[ -n "$INVESTOR" ]] && PSQL_ARGS+=(-v "investor=$INVESTOR")
[[ -n "$VAULT_ACCOUNT" ]] && PSQL_ARGS+=(-v "vault_account=$VAULT_ACCOUNT")
[[ -n "$VTOKEN_MINT" ]] && PSQL_ARGS+=(-v "vtoken_mint=$VTOKEN_MINT")

POD_NAME="investor-pnl-seed-$$"
log "$($UNDO && echo Undoing || echo Seeding) $NAMESPACE's Postgres ($DB_HOST) — scenario '$SCENARIO' — via throwaway pod $POD_NAME"
kubectl --context "$CONTEXT" -n "$NAMESPACE" run "$POD_NAME" --rm -i --restart=Never \
  --image "postgres:$(postgres_image_tag)" \
  --env "PGPASSWORD=$DB_PASSWORD" \
  --command -- psql "$CONNINFO" "${PSQL_ARGS[@]}" \
  < "$SCRIPT_INPUT"

$UNDO || log "Done. indexer-ingest's InvestorPnlDbStore (recompute poll, ~1s interval) will pick up the new rows on its own."
