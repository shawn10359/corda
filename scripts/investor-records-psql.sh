#!/usr/bin/env bash
# psql against an environment's investor records database, from a throwaway pod in its namespace,
# as the server admin helm/investor-records-migrations names. SQL comes from stdin.
#
# Usage:
#   scripts/investor-records-psql.sh <environment> [--namespace <ns>] [--kubeconfig <path>] [-- psql args...] < query.sql
#
# <environment> is `local`, `ci` (needs --namespace smoke-test-<build>), or a deployed environment
# (nameable without its cluster prefix, so `devtest` names devnet-devtest). `local`/`ci` run on the
# cluster kubectl already points at; any other environment is reached with `az aks get-credentials`
# into a kubeconfig that lives and dies with the run, so the caller's own context is left alone.
# --kubeconfig names a file to use instead, for an environment az cannot reach.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
cd "$REPO_ROOT"

require_bin kubectl
require_bin helm
require_bin jq
require_bin base64

USAGE="usage: $0 <environment> [--namespace <ns>] [--kubeconfig <path>] [-- psql args...] < query.sql
environments: local, ci, ${DEPLOYED_ENVIRONMENTS[*]} (each of the latter nameable without its cluster prefix)"

ENVIRONMENT=""
NAMESPACE_OVERRIDE=""
KUBECONFIG_FILE=""
PSQL_ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --namespace) NAMESPACE_OVERRIDE="${2:?--namespace needs a name}"; shift 2 ;;
    --kubeconfig) KUBECONFIG_FILE="${2:?--kubeconfig needs a path}"; shift 2 ;;
    --) shift; PSQL_ARGS=("$@"); break ;;
    -*) die "unknown argument: $1
$USAGE" ;;
    *)
      [[ -z "$ENVIRONMENT" ]] || die "one environment at a time, but '$1' was named as well"
      ENVIRONMENT="$1"
      shift
      ;;
  esac
done
[[ -n "$ENVIRONMENT" ]] || die "$USAGE"

require_environment_values() {  # <chart-dir> <environment>
  local file="$1/values-$2.yaml"
  [[ -f "$file" ]] || die "no $file — every environment needs its own overlay for this chart; copy another environment's and adjust it"
}

ENVIRONMENT="$(resolve_environment "$ENVIRONMENT")"
NAMESPACE="${NAMESPACE_OVERRIDE:-$(environment_namespace "$ENVIRONMENT")}"
CHART="$REPO_ROOT/helm/investor-records-migrations"
require_environment_values "$CHART" "$ENVIRONMENT"

# helm is the YAML parser guaranteed to be there: a throwaway chart dumps the merged values as JSON.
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
VALUES="$(helm template dump "$DUMPER" --values "$CHART/values.yaml" --values "$CHART/values-$ENVIRONMENT.yaml" | tail -n1)"
db() { jq -r ".database.$1" <<<"$VALUES"; }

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

SECRET_NAME="$(db passwordSecretName)"
SECRET_KEY="$(db passwordSecretKey)"
DB_PASSWORD="$(kubectl --context "$CONTEXT" -n "$NAMESPACE" get secret "$SECRET_NAME" \
    -o "jsonpath={.data.$SECRET_KEY}" 2>/dev/null | base64 -d)" \
  || die "could not read secret $SECRET_NAME/$SECRET_KEY in $NAMESPACE on $CONTEXT"
[[ -n "$DB_PASSWORD" ]] || die "secret $SECRET_NAME/$SECRET_KEY in $NAMESPACE is empty"

CONNINFO="host=$(db host) port=$(db port) dbname=$(db name) user=$(db user) sslmode=$(db sslmode)"

POD_NAME="investor-records-psql-$$"
warn "psql on $NAMESPACE's $(db host)/$(db name) as $(db user), via throwaway pod $POD_NAME"
kubectl --context "$CONTEXT" -n "$NAMESPACE" run "$POD_NAME" --rm -i --restart=Never \
  --image "postgres:$(postgres_image_tag)" \
  --env "PGPASSWORD=$DB_PASSWORD" \
  --command -- psql "$CONNINFO" -v ON_ERROR_STOP=1 ${PSQL_ARGS[@]+"${PSQL_ARGS[@]}"}
