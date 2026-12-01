# Helpers that need to know what a deployment is made of: the parameters it signs with, its
# Helm overlays, the addresses the initialize phase publishes, and the cluster an environment
# runs on. The general shell, Solana and kubectl helpers live in scripts/lib/common.sh.
#
# Sourcing this brings scripts/lib/common.sh with it, so a deploy script gets both from one
# line:
#
#   set -euo pipefail
#   source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

source "$(dirname "${BASH_SOURCE[0]}")/../scripts/lib/common.sh"

# Every environment layers its own values overlay on top of a chart's values.yaml, so a
# chart with none for the environment being deployed cannot be deployed at all. Named
# here rather than left to helm, whose "no such file or directory" arrives after the
# cluster connect and does not say that writing the file is the fix.
#
# require_environment_values <chart-dir> <environment>
require_environment_values() {
  local file="$1/values-$2.yaml"
  [[ -f "$file" ]] || die "no $file — every environment needs its own overlay for this chart; copy another environment's and adjust it"
}

# Renders the settings for <environment> and prints them, for a caller that needs one before
# the deploy has installed the chart.
#
# render_settings <environment>
render_settings() {
  local environment="$1" chart="$REPO_ROOT/helm/protocol-init"
  require_bin helm
  require_environment_values "$chart" "$environment"
  # --show-only leaves the settings ConfigMap on its own, which renders for every phase and
  # needs no image tag: templates/job.yaml is gated on job.phase, and no values file sets it.
  # The two seds drop the YAML key and the indent helm wrapped the document in.
  helm template protocol-init "$chart" \
    --values "$chart/values.yaml" \
    --values "$chart/values-${environment}.yaml" \
    --show-only templates/settings.yaml \
    | sed -n '/settings.json: |/,$p' | sed '1d; s/^    //' \
    || die "[settings] could not render helm/protocol-init for $environment"
}

# Reads one setting from a settings document on stdin, by its path in the document. Empty
# when the document has no such field.
#
# settings_field <path>, e.g. .oracle.mode
settings_field() {
  require_bin jq
  jq -r "$1 // empty"
}

# Reads one setting for an environment whose chart is not installed yet, by rendering it.
#
# settings_value <environment> <path>
settings_value() {
  local value
  value="$(render_settings "$1" | settings_field "$2")"
  [[ -n "$value" ]] || die "[settings] helm/protocol-init renders no $2 for $1"
  printf '%s' "$value"
}

# Which oracle_wrapper an environment runs - translates the actual config into the required build flag
#
# oracle_mode <environment>
oracle_mode() {
  local vtokenOracleMode
  vtokenOracleMode="$(typed_oracle_mode $1 vtokenOracle)"
  [[ -n "$vtokenOracleMode" ]] || die "[settings] No vtokenOracleMode defined"
  if [ $? -ne 0 ]; then  exit 1; fi
  local stablecoinOracleMode
  stablecoinOracleMode="$(typed_oracle_mode $1 stablecoinOracle)"
  if [ $? -ne 0 ]; then  exit 1; fi
  [[ -n "$stablecoinOracleMode" ]] || die "[settings] No stablecoinOracleMode defined"
  if [[ "$vtokenOracleMode" == "local" || "$stablecoinOracleMode" == "local" ]]; then
    echo "local"
  else
    echo "production"
  fi
}
  
# Which oracle wrapper needs to be built for a type of oracle 
#
# typed_oracle_mode <environment> <oracleType>
typed_oracle_mode() {  
  local mode
  mode="$(settings_value "$1" .vault.initialConfig.$2.mode)"
  case "$mode" in
    local) echo "local" ;;
    chainlinkcache|pyth) echo 'production' ;;
    *) die "[oracle-mode] helm/protocol-init/values-$1.yaml renders initialize.vault.initialConfig.$2.mode as '$mode'. Allowed values are local, chainlinkcache or pyth"; exit 1  ;;
  esac
}

 

# Point kubectl at the cluster for <environment>, unless it is pointed at one already.
#
# local and ci run against whatever the caller set up — a developer's own cluster, or the
# one CI was handed a kubeconfig for — so neither has an AKS cluster to look up. Only a
# real environment names one, and even then a working context is left alone: it is the
# caller's choice, and re-fetching would overwrite it.
#
# connect_to_cluster <environment>
connect_to_cluster() {
  local environment="$1" cluster
  case "$environment" in
    local|ci)
      log "=== using the current kubectl context ($environment) ==="
      require_cluster
      return 0
      ;;
  esac

  log "=== connecting to AKS ($environment) ==="
  # Probe the environment's own namespace, not `cluster-info`: that lists services in kube-system,
  # which a namespace-scoped deployer (mainnet-prod's jenkins-deployer) cannot read, so it would
  # fall through to `az aks get-credentials` on an agent that has no az login.
  kubectl -n "$(environment_namespace "$environment")" get serviceaccount default \
    --request-timeout=5s &>/dev/null && return 0
  require_bin az
  cluster="$(aks_cluster_name "$environment")"
  az aks get-credentials \
    --resource-group "rg-$(environment_infra_name "$environment")-corda-protocol" \
    --name "$cluster" \
    --overwrite-existing \
    || die "could not get credentials for $cluster"
}

# Require VALIDATOR_MODE to be set and be one of the three valid modes: a throwaway
# validator in the cluster or on this machine, or "external" for the real Solana
# network, which nothing here stands up. Deliberately no default: scripts must not
# silently fall back to a mode the caller didn't choose.
require_validator_mode() {
  [[ -n "${VALIDATOR_MODE:-}" ]] \
    || die "VALIDATOR_MODE is not set — copy scripts/local/example.config to scripts/local/local.config and set it (in-cluster or host)"
  case "$VALIDATOR_MODE" in
    in-cluster|host|external) ;;
    *) die "VALIDATOR_MODE must be 'in-cluster', 'host' or 'external' (got: $VALIDATOR_MODE)" ;;
  esac
}

# One address the initialize phase published, by the key it published it under. Empty
# when the namespace holds no such key.
deployed_address() {
  local key="$1" address
  address="$(kubectl -n "$NAMESPACE" get configmap protocol-deploy-addresses \
    -o "jsonpath={.data.${key}}" 2>/dev/null || true)"
  printf '%s' "$address"
}

# The same, for a key whose absence means the deploy has not run. Fails inside the
# command substitution that reads it, which `set -e` turns into the caller's own exit.
require_deployed_address() {
  local address
  address="$(deployed_address "$1")"
  [[ -n "$address" ]] \
    || die "no $1 in configmap protocol-deploy-addresses (namespace $NAMESPACE) — has the deploy run?"
  printf '%s' "$address"
}

deployed_vault_id() { require_deployed_address vault-id; }

# Sets AGENT_RPC_URL to where this machine reaches the validator, forwarding first when
# it runs in the cluster. In host mode it already listens on 8899 and nothing is
# forwarded; in external mode there is no URL to give, because the endpoint is the real
# Solana network and belongs to the caller's Solana CLI configuration.
#
# In-cluster it is forwarded to 18899 rather than 8899, because 8899 belongs to whatever
# `anchor test` may be running on this machine — forwarding onto it would send writes to
# the wrong ledger. The websocket port comes with it.
#
# The caller must have NAMESPACE and VALIDATOR_MODE set and `trap cleanup_run EXIT`
# registered.
forward_test_validator() {
  case "$VALIDATOR_MODE" in
    external) AGENT_RPC_URL=""; return 0 ;;
    host)     AGENT_RPC_URL="http://127.0.0.1:8899"; return 0 ;;
  esac
  log "=== port-forwarding test-validator to 127.0.0.1:18899 (RPC) and :18900 (websocket) ==="
  forward_service test-validator-test-validator 18899:8899 18900:8900
  AGENT_RPC_URL="http://127.0.0.1:18899"
  # Waited on rather than slept through: a pod helm has just called ready can still
  # refuse the connection the forward carries, and the first transaction after that
  # fails with nothing but "error sending request for url".
  wait_for_validator_rpc "$AGENT_RPC_URL" \
    || die "test-validator did not answer on $AGENT_RPC_URL. kubectl port-forward said:
$(cat "$FORWARD_LOG" 2>/dev/null)"
}

# Loads the deploy parameters for <environment>, from deployment/params/. Every assignment in
# those files is `: "${VAR:=…}"`, so a value the caller already exported wins — that is how
# deployment/test-stack.sh puts its own validator in VALIDATOR_MODE.
#
# deploy_params <environment>
deploy_params() {
  local dir="$REPO_ROOT/deployment/params" file
  # The files group by network; ENVIRONMENT names one deployment of that network.
  case "$1" in
    local) file=local ;;
    ci)    file=ci ;;
    devnet-*|mainnet-*)
           is_deployed_environment "$1" \
             || die "unknown ENVIRONMENT '$1'; the deployed environments are ${DEPLOYED_ENVIRONMENTS[*]}"
           file="$(environment_cluster "$1")" ;;
    *) die "unknown ENVIRONMENT '$1' — no network in deployment/params/ covers it" ;;
  esac
  source "$dir/$file.sh"

  # A plain assignment after the environment's file, so no environment and no caller can lower
  # it. Over-funding costs nothing: whatever is left is swept back at the end.
  DEPLOY_AUTHORITY_SOL=15
}
