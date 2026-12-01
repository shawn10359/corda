#!/usr/bin/env bash
set -euo pipefail

# What every service in an environment is configured with, printed to read.
#
# Usage:
#   dump-env-config.sh <environment> [<service>] [--kubeconfig <path>]
#
# <environment> is the environment to read, and may be named without its cluster prefix, so `uat`
# names devnet-uat and `preprod` names mainnet-preprod. <service> narrows the printout to one
# service, named as its Helm release — naming one that is not installed lists the ones that are.
#
# The cluster is reached with `az aks get-credentials` against the active subscription, into a
# kubeconfig that lives and dies with the run, so the caller's own kube context is left alone.
# --kubeconfig names a file to use instead, for an environment az cannot reach — mainnet-preprod is
# in a subscription of its own.
#
# Services are whatever Helm releases are installed, found by the release label every object
# carries, so a service added to the deploy pipeline shows up here without this script being
# told about it. Each one's image, environment, config files and ingress are printed under its
# name. Config files are printed exactly as the cluster holds them.
#
# Secrets are never read, so no secret value can be printed — what a service takes from one shows
# up as the reference the deployment declares, naming the secret and key. Everything else is shown
# as-is, so a credential sitting in a configmap or a plain environment variable will appear, which
# is worth knowing rather than hiding.

source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
cd "$REPO_ROOT"

# Configuration lives in these three. Services and pods are what runs, not what it was told.
KINDS='configmap,deployment,ingress'

# How much of one config file to print before saying where the rest is.
LINE_LIMIT=200

require_bin kubectl
require_bin jq

ENVIRONMENT=""
SERVICE=""
KUBECONFIG_FILE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --kubeconfig) KUBECONFIG_FILE="${2:?--kubeconfig needs a path}"; shift 2 ;;
    -*) die "unknown argument: $1" ;;
    *)
      if [[ -z "$ENVIRONMENT" ]]; then
        ENVIRONMENT="$1"
      elif [[ -z "$SERVICE" ]]; then
        SERVICE="$1"
      else
        die "one environment and one service at a time, but '$1' was named as well"
      fi
      shift
      ;;
  esac
done

[[ -n "$ENVIRONMENT" ]] \
  || die "usage: $0 <environment> [<service>] [--kubeconfig <path>]
environments: ${DEPLOYED_ENVIRONMENTS[*]}, each nameable without its cluster prefix"

# An environment may be named without its cluster prefix, so `demo` names devnet-demo. Nothing
# beyond that shorthand is checked: an environment this script has not heard of is one to read
# rather than to reject.
ENVIRONMENT="$(resolve_environment "$ENVIRONMENT")"

NAMESPACE="$(environment_namespace "$ENVIRONMENT")"

if [[ -n "$KUBECONFIG_FILE" ]]; then
  [[ -f "$KUBECONFIG_FILE" ]] || die "no kubeconfig file at $KUBECONFIG_FILE"
  export KUBECONFIG="$KUBECONFIG_FILE"
  CONTEXT="$(kubectl config current-context 2>/dev/null)" \
    || die "$KUBECONFIG_FILE names no current context"
else
  require_bin az
  CLUSTER="$(aks_cluster_name "$ENVIRONMENT")"
  export KUBECONFIG
  KUBECONFIG="$(mktemp)"
  trap 'rm -f "$KUBECONFIG"' EXIT
  az aks get-credentials --resource-group "rg-$(environment_infra_name "$ENVIRONMENT")-corda-protocol" \
      --name "$CLUSTER" \
      --file "$KUBECONFIG" --overwrite-existing >/dev/null 2>&1 \
    || die "no credentials for $CLUSTER; check the active az subscription, or pass --kubeconfig <path>"
  CONTEXT="$CLUSTER"
fi

# Fetched once. Every section below is a different reading of the same objects, and asking the
# API again per service would be slower and could catch a deploy halfway.
OBJECTS="$(kubectl --context "$CONTEXT" -n "$NAMESPACE" get "$KINDS" -o json)" \
  || die "could not read $NAMESPACE on $CONTEXT"

objects_of() {
  jq --arg release "$1" '
    [ .items[] | select(.metadata.labels["app.kubernetes.io/instance"] == $release) ]' <<<"$OBJECTS"
}

releases() {
  jq -r '[ .items[] | .metadata.labels["app.kubernetes.io/instance"] // empty ] | unique[]' <<<"$OBJECTS"
}

# An environment variable is either a value or a reference to somewhere this must not print.
render_env='
  if has("value") then "    \(.name) = \(.value)"
  elif .valueFrom.secretKeyRef then "    \(.name) <- secret \(.valueFrom.secretKeyRef.name)/\(.valueFrom.secretKeyRef.key)"
  elif .valueFrom.configMapKeyRef then "    \(.name) <- configmap \(.valueFrom.configMapKeyRef.name)/\(.valueFrom.configMapKeyRef.key)"
  elif .valueFrom.fieldRef then "    \(.name) <- field \(.valueFrom.fieldRef.fieldPath)"
  else "    \(.name) <- \(.valueFrom | keys | join(","))"
  end'

print_section() {
  local objects="$1"

  jq -r "
    .[] | select(.kind == \"Deployment\") | .spec.template.spec as \$pod
    | \$pod.containers[]
    | \"  container \(.name)\",
      \"    image = \(.image)\",
      (.env[]? | $render_env),
      (\$pod.volumes[]? | select(.secret) | \"    mounts secret \(.secret.secretName)\"),
      \"\"" <<<"$objects"

  # Printed with jq's raw output so the file arrives with its newlines intact, as stored. Long
  # ones are cut off.
  jq -r --argjson limit "$LINE_LIMIT" --arg namespace "$NAMESPACE" '
    .[] | select(.kind == "ConfigMap") | .metadata.name as $name
    | (.data // {}) | to_entries[]
    | (.value | sub("\n+$"; "") | split("\n")) as $lines
    | "  configmap \($name) / \(.key)",
      "  " + ("─" * 76),
      ( if ($lines | length) > $limit
        then $lines[:$limit] | join("\n"),
             "  … \(($lines | length) - $limit) more lines — kubectl -n \($namespace) get configmap \($name) -o yaml"
        else $lines | join("\n") end ),
      ""' <<<"$objects"

  jq -r '
    .[] | select(.kind == "Ingress") | .spec.rules[]? as $rule
    | $rule.http.paths[]?
    | "  ingress \($rule.host)\(.path) -> \(.backend.service.name):\(.backend.service.port.number)"' <<<"$objects"
}

INSTALLED="$(releases)"
if [[ -n "$SERVICE" ]]; then
  printf '%s\n' "$INSTALLED" | grep -qx "$SERVICE" \
    || die "no service '$SERVICE' in $NAMESPACE. Installed there:
$(printf '%s\n' "$INSTALLED" | sed 's/^/  /')"
  INSTALLED="$SERVICE"
fi

printf '%s\n' "$ENVIRONMENT — namespace $NAMESPACE on $CONTEXT"

for release in $INSTALLED; do
  objects="$(objects_of "$release")"
  chart="$(jq -r 'first(.[].metadata.labels["helm.sh/chart"] // empty) // "?"' <<<"$objects")"
  printf '\n%s\n%s (chart %s)\n%s\n' "$(printf '═%.0s' {1..78})" "$release" "$chart" "$(printf '═%.0s' {1..78})"
  print_section "$objects"
done
